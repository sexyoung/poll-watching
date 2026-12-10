// 評測樣本的格式與比對規則。標註工具（瀏覽器）與 research/eval.mjs（Node）共用。
//
// 一個樣本 = 一張送進辨識的影像（跟 App 的 captureFree 產生的一模一樣）+ 人工標好的每個正字。
// 標註框的座標是在這張影像上（不是原影片畫面）。
import type { Box, TallyReading } from '../vision.ts'
import type { Skew } from '../upright.ts'

export interface LabelBox extends Box {
  /** 這個字實際的畫數（1～5） */
  count: number
}

export interface Sample {
  id: string
  /** 來源檔案（相對專案根目錄） */
  source: string
  /** 影片時間（秒）；照片為 null */
  time: number | null
  /** 原畫面大小 */
  frame: { w: number; h: number }
  /** 在原畫面中的框選範圍；null 為整個畫面 */
  roi: { x: number; y: number; w: number; h: number } | null
  /** 存下來的辨識影像大小（<id>.png） */
  image: { width: number; height: number }
  /** 是否另有高解析度影像（<id>.detail.png，對應 App 的 detail） */
  detail: boolean
  glyphs: LabelBox[]
  note: string
  createdAt: string
}

export interface Predicted extends Box {
  count: number
  /** false = 待確認（不計入總數） */
  valid: boolean
}

/** 把辨識結果的字框轉回辨識影像的座標（轉正過的要轉回去）。 */
export function predictedGlyphs(reading: TallyReading, skew: Skew | null): Predicted[] {
  return reading.glyphs.map(g => {
    let box: Box = g
    if (skew) {
      const { angle, cx, cy, rx, ry } = skew
      const c = Math.cos(angle), s = Math.sin(angle)
      const pts = [[g.x0, g.y0], [g.x1, g.y0], [g.x1, g.y1], [g.x0, g.y1]].map(([x, y]) => {
        const ux = x - rx, uy = y - ry
        return [c * ux - s * uy + cx, s * ux + c * uy + cy]
      })
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1])
      box = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }
    }
    return { x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1, count: g.valid ? g.strokes.length : g.count, valid: g.valid }
  })
}

export type Outcome =
  | 'ok'        // 抓到，畫數正確
  | 'wrong'     // 抓到，畫數錯
  | 'uncertain' // 只被標成待確認（不計票）
  | 'missed'    // 完全沒抓到
  | 'split'     // 一個字被拆成好幾個

export interface LabelResult { label: LabelBox; outcome: Outcome; predicted: number }
export interface Score {
  labels: LabelResult[]
  /** 不屬於任何標註字的計票框（多抓：表格線、印刷字、雜訊，或兩字併成一個時多出來的） */
  extras: Predicted[]
  truth: number
  total: number
}

const center = (b: Box) => ({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 })

/**
 * 比對：辨識框的中心落在哪個標註框內（框各邊放寬 15%），就歸給那個字；同時落在多個時給中心最近的。
 * total 用辨識結果的 total（App 顯示的數字），不是各字加總。
 */
export function score(labels: LabelBox[], predicted: Predicted[], total: number): Score {
  const owner = predicted.map(p => {
    const c = center(p)
    let best = -1, bestD = Infinity
    labels.forEach((l, i) => {
      const mx = 0.15 * (l.x1 - l.x0), my = 0.15 * (l.y1 - l.y0)
      if (c.x < l.x0 - mx || c.x > l.x1 + mx || c.y < l.y0 - my || c.y > l.y1 + my) return
      const lc = center(l), d = Math.hypot(c.x - lc.x, c.y - lc.y)
      if (d < bestD) { bestD = d; best = i }
    })
    return best
  })
  const results = labels.map((label, i): LabelResult => {
    const mine = predicted.filter((_, j) => owner[j] === i)
    const valid = mine.filter(p => p.valid)
    const sum = valid.reduce((s, p) => s + p.count, 0)
    if (valid.length > 1) return { label, outcome: 'split', predicted: sum }
    if (valid.length === 1) return { label, outcome: sum === label.count ? 'ok' : 'wrong', predicted: sum }
    return { label, outcome: mine.length ? 'uncertain' : 'missed', predicted: 0 }
  })
  return {
    labels: results,
    extras: predicted.filter((p, j) => p.valid && owner[j] < 0),
    truth: labels.reduce((s, l) => s + l.count, 0),
    total,
  }
}
