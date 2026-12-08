// 辨識排程：把影格送到背景執行緒（worker.ts），收回結果後做跨影格投票（vote.ts）。
// 一次只送一張；即時模式下做完馬上拍下一張（不必固定等待）。不依賴 React，方便單獨理解與測試。
import { readUpright, type Skew } from "./upright.ts"
import type { TallyReading } from './vision'
import { readSheet, type ColumnReading, type Quad, type SheetReading } from './sheet'
import { Voter, isSteady } from './vote'
import type { Capture, FreeMeta, SheetMeta } from './capture'
import type { Job, Result } from './worker'

export interface FreeFrame extends FreeMeta { r: TallyReading; skew: Skew | null }
/** 自由計數的顯示結果：frame 是「讀數等於多數決結果」的最新一張，畫面標示跟數字一致 */
export interface FreeView { frame: FreeFrame; steady: boolean }
export interface SheetView { sheet: SheetReading; steady: boolean }

interface Pending { highRes: boolean; gen: number; live: boolean; free?: FreeMeta; sheet?: SheetMeta }

export class Recognizer {
  onFree: (view: FreeView) => void = () => {}
  onSheet: (view: SheetView) => void = () => {}
  onError: (message: string) => void = () => {}
  /** 擷取目前要辨識的影格；影像還沒準備好時回傳 null */
  capture: () => Capture | null = () => null

  private worker: Worker | null
  private pending = new Map<number, Pending>()
  private nextJob = 1
  private generation = 0 // 換畫面來源、模式、範圍時加一，舊的辨識結果就不採用
  private busy = false
  private again = false // 忙碌中又被要求辨識（例如照片模式改了範圍），做完再做一次
  private running = false
  private frame = 0
  private nextScanAt = 0
  private voter = new Voter<FreeFrame>()
  private sheetVoters: Voter<ColumnReading>[] = []

  constructor() {
    // 不支援 Worker 的瀏覽器就直接在主執行緒算
    this.worker = typeof Worker === 'undefined' ? null : new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    this.worker?.addEventListener('message', (event: MessageEvent<Result>) => this.receive(event.data))
    this.worker?.addEventListener('error', () => this.onError('辨識程式載入失敗，請重新整理頁面。'))
  }

  /** 開始連續辨識（即時相機） */
  start() {
    this.running = true
    cancelAnimationFrame(this.frame)
    this.request()
  }
  stop() {
    this.running = false
    cancelAnimationFrame(this.frame)
  }
  /** 畫面來源、模式、範圍改變：丟掉進行中的結果與投票紀錄 */
  restart() {
    this.generation++
    this.again = false
    this.nextScanAt = 0
    this.voter.clear()
    this.sheetVoters = []
  }
  dispose() {
    this.stop()
    this.worker?.terminate()
  }

  /** 辨識一張（忙碌中就排隊，做完再做） */
  request = () => {
    if (this.busy) { this.again = true; return }
    if (this.running && performance.now() < this.nextScanAt) {
      this.frame = requestAnimationFrame(this.request)
      return
    }
    const c = this.capture()
    if (!c) {
      // 相機剛開還沒有影像、或記票紙還沒點滿四個角：即時模式下一幀再試，迴圈不會停掉
      if (this.running) this.frame = requestAnimationFrame(this.request)
      return
    }
    const id = this.nextJob++
    const job = { ...c.job, id } as Job
    this.pending.set(id, { highRes: job.kind === 'sheet' || !!job.detail, gen: this.generation, live: c.live, ...('free' in c ? { free: c.free } : { sheet: c.sheet }) })
    this.busy = true
    if (this.worker) {
      const buffers = [job.data.buffer]
      if (job.kind === 'free' && job.detail) buffers.push(job.detail.data.buffer)
      this.worker.postMessage(job, buffers)
      return
    }
    const t0 = performance.now()
    const result: Result = job.kind === 'free'
      ? { id, kind: 'free', ...readUpright(job.data, job.width, job.height, { maxIncomplete: 1, wholeFrame: job.wholeFrame }, job.detail), ms: 0 }
      : { id, kind: 'sheet', sheet: readSheet({ data: job.data, width: job.width, height: job.height }, job.quad, job.columns), ms: 0 }
    result.ms = performance.now() - t0
    setTimeout(() => this.receive(result))
  }

  private receive(result: Result) {
    const meta = this.pending.get(result.id)
    this.pending.delete(result.id)
    this.busy = false
    if (meta && meta.gen === this.generation) {
      // 保留每張的解析度，昂貴的即時掃描之間留空檔給預覽及框線追蹤。
      if (meta.live && meta.highRes) this.nextScanAt = performance.now() + Math.min(250, Math.max(0, (result.ms - 50) / 2))
      if (result.kind === 'free' && meta.free) this.showFree(result.reading, result.skew, meta.free, meta.live)
      if (result.kind === 'sheet' && meta.sheet) this.showSheet(result.sheet, meta.sheet, meta.live)
    }
    if (this.running || this.again) {
      this.again = false
      cancelAnimationFrame(this.frame)
      this.frame = requestAnimationFrame(this.request)
    }
  }

  private showFree(r: TallyReading, skew: Skew | null, meta: FreeMeta, live: boolean) {
    const frame: FreeFrame = { r, skew, ...meta }
    if (!live) {
      this.voter.clear()
      this.onFree({ frame, steady: true })
      return
    }
    // 太暗的影格記成 -1，多數影格都太暗時才顯示「太暗」
    this.voter.push(performance.now(), r.tooDark ? -1 : r.total, frame)
    const vote = this.voter.result()!
    this.onFree({ frame: vote.data, steady: isSteady(vote) })
  }

  private showSheet(r: SheetReading, { x0, y0, scale }: SheetMeta, live: boolean) {
    // 格子位置換回影像座標，畫面標示用
    for (const c of r.columns) for (const cell of c.cells) cell.quad = cell.quad.map(p => ({ x: x0 + p.x / scale, y: y0 + p.y / scale })) as Quad
    if (!live) {
      this.sheetVoters = []
      this.onSheet({ sheet: r, steady: true })
      return
    }
    // 每一欄各自投票：取最近 1.5 秒內該欄出現最多次的本張票數
    const now = performance.now()
    const votes = r.columns.map((c, i) => {
      this.sheetVoters[i] ??= new Voter<ColumnReading>()
      this.sheetVoters[i].push(now, c.votes, c)
      return this.sheetVoters[i].result()!
    })
    this.onSheet({ sheet: { columns: votes.map(v => v.data) }, steady: votes.every(isSteady) })
  }
}
