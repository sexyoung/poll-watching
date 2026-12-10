import { firstPenStroke } from './pen-ink'
// 辨識排程：把影格送到背景執行緒（worker.ts），收回結果後做跨影格投票（vote.ts）。
// 一次只送一張；做完馬上拍下一張（不必固定等待）。不依賴 React，方便單獨理解與測試。
import { readUpright, type Skew } from "./upright.ts"
import type { TallyReading } from './vision'
import { readSheet, type ColumnReading, type Quad, type SheetReading } from './sheet'
import { Voter, isSteady } from './vote'
import { GlyphFusion } from './fuse'
import type { Capture, FreeMeta, SheetMeta } from './capture'
import type { Job, Result } from './worker'

export interface FreeFrame extends FreeMeta { r: TallyReading; skew: Skew | null }
/** 自由計數的顯示結果：frame 是「讀數等於多數決結果」的最新一張，畫面標示跟數字一致 */
export interface FreeView { frame: FreeFrame; steady: boolean }
export interface SheetView { sheet: SheetReading; steady: boolean }

interface Pending { highRes: boolean; gen: number; free?: FreeMeta; sheet?: SheetMeta }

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
  private waitingForFirst = false
  private busy = false
  private running = false
  private frame = 0
  private nextScanAt = 0
  private voter = new Voter<FreeFrame>()
  private fusion = new GlyphFusion()
  private sheetVoters: Voter<ColumnReading>[] = []

  constructor() {
    // 不支援 Worker 的瀏覽器就直接在主執行緒算
    this.worker = typeof Worker === 'undefined' ? null : new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    this.worker?.addEventListener('message', (event: MessageEvent<Result>) => this.receive(event.data))
    this.worker?.addEventListener('error', () => this.onError('辨識程式載入失敗，請重新整理頁面。'))
  }

  /** 開始連續辨識 */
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
    this.waitingForFirst = false
    this.nextScanAt = 0
    this.voter.clear()
    this.fusion.clear()
    this.sheetVoters = []
  }
  dispose() {
    this.stop()
    this.worker?.terminate()
  }

  /** 辨識一張；忙碌中就等這張做完（receive 會接著排下一張） */
  private request = () => {
    if (!this.running || this.busy) return
    if (performance.now() < this.nextScanAt) {
      this.frame = requestAnimationFrame(this.request)
      return
    }
    const c = this.capture()
    if (!c) {
      // 相機剛開還沒有影像、或記票紙還沒點滿四個角：下一幀再試，迴圈不會停掉
      this.frame = requestAnimationFrame(this.request)
      return
    }
    const id = this.nextJob++
    const job = { ...c.job, id } as Job
    this.pending.set(id, { highRes: job.kind === 'sheet' || !!job.detail, gen: this.generation, ...('free' in c ? { free: c.free } : { sheet: c.sheet }) })
    if (this.waitingForFirst && job.kind === 'free' && 'free' in c) {
      const first = firstPenStroke(job.data, job.width, job.height)
      if (first) {
        const r: TallyReading = { glyphs: [first], strokes: first.strokes, total: 1, complete: 0,
          uncertain: 0, strokeWidth: 1, ruledLines: [], occluded: false, tooDark: false }
        this.onFree({ frame: { ...c.free, r, skew: null }, steady: false })
      }
    }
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
      if (meta.highRes) this.nextScanAt = performance.now() + Math.min(250, Math.max(0, (result.ms - 50) / 2))
      if (result.kind === 'free' && meta.free) this.showFree(result.reading, result.skew, meta.free)
      if (result.kind === 'sheet' && meta.sheet) this.showSheet(result.sheet, meta.sheet)
    }
    if (this.running) {
      cancelAnimationFrame(this.frame)
      this.frame = requestAnimationFrame(this.request)
    }
  }

  private showFree(r: TallyReading, skew: Skew | null, meta: FreeMeta) {
    const frame: FreeFrame = { r, skew, ...meta }
    const now = performance.now()
    // 每個字各自跨影格投票（見 fuse.ts），偶爾一張漏掉的字不會閃掉。太暗的影格不更新字的紀錄。
    const fused: FreeFrame = r.tooDark ? frame : { ...frame, r: this.fusion.push(now, frame) }
    // 總數再做一次投票，只用來判斷「穩不穩定」與「太暗」（太暗的影格記成 -1，多數影格都太暗時才顯示）
    this.voter.push(now, r.tooDark ? -1 : fused.r.total, fused)
    const vote = this.voter.result()!
    this.waitingForFirst = !r.tooDark && fused.r.total === 0
    this.onFree({ frame: vote.value === -1 ? vote.data : fused, steady: isSteady(vote) })
  }

  private showSheet(r: SheetReading, { x0, y0, scale }: SheetMeta) {
    // 格子位置換回影像座標，畫面標示用
    for (const c of r.columns) for (const cell of c.cells) cell.quad = cell.quad.map(p => ({ x: x0 + p.x / scale, y: y0 + p.y / scale })) as Quad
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
