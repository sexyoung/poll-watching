// 背景執行緒：辨識在這裡跑，不會卡住主執行緒的相機畫面與動畫。
import { readUpright, type Skew } from "./upright.ts"
import type { TallyReading } from './vision.ts'
import type { DetailFrame } from './distant.ts'
import { readSheet, type Quad, type SheetReading } from './sheet.ts'

export type Job =
  | { id: number; kind: 'free'; wholeFrame: boolean; detail?: DetailFrame; data: Uint8ClampedArray; width: number; height: number }
  | { id: number; kind: 'sheet'; data: Uint8ClampedArray; width: number; height: number; quad: Quad; columns: number }

export type Result =
  | { id: number; kind: 'free'; reading: TallyReading; skew: Skew | null; ms: number }
  | { id: number; kind: 'sheet'; sheet: SheetReading; ms: number }

self.onmessage = (event: MessageEvent<Job>) => {
  const job = event.data
  const t0 = performance.now()
  const result: Result = job.kind === 'free'
    ? { id: job.id, kind: 'free', ...readUpright(job.data, job.width, job.height, { maxIncomplete: 1, wholeFrame: job.wholeFrame }, job.detail), ms: 0 }
    : { id: job.id, kind: 'sheet', sheet: readSheet({ data: job.data, width: job.width, height: job.height }, job.quad, job.columns), ms: 0 }
  result.ms = performance.now() - t0
  ;(self as unknown as Worker).postMessage(result)
}
