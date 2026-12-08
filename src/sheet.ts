// 記票紙模式
//
// 中選會記票紙的格式：每位候選人（含無效票）一欄，每欄分左右 2 小欄 × 10 列 = 20 格，
// 每格寫一個「正」字（5 票），格內印有 5、10…50（左小欄）與 55、60…100（右小欄）。
// 一張紙 100 票寫滿就換下一張，紙上方寫「第 N 張」。
//
// 使用者在畫面上點出「記票格區域」的四個角（左上、右上、右下、左下），並設定欄數，
// 程式以透視校正把每一格切出來，各自數 0～5 畫。
// 記票員一定依序填格，所以「最後一個有字的格子」之前每格都應該是 5 畫：
//   本張票數 = 5 ×（最後有字的格子之前的格數）＋ 最後一格的畫數
// 看到的格子跟這個規則對不上時（中間某格不到 5 畫、中間有空格、被擋住），提示人工確認。

import { matchCellStrokes } from './cell-strokes.ts'
import { readTallies } from './vision.ts'

export interface Point { x: number; y: number }

/** 左上、右上、右下、左下 */
export type Quad = [Point, Point, Point, Point]

export const ROWS = 10
export const SUBCOLUMNS = 2
export const CELLS_PER_COLUMN = ROWS * SUBCOLUMNS
export const VOTES_PER_SHEET = CELLS_PER_COLUMN * 5

export interface CellReading {
  /** 這一欄的第幾格（0 起算，依填寫順序：左小欄由上而下，再右小欄由上而下） */
  index: number
  /** 格內印的數字（5、10…100） */
  printed: number
  /** 看到的畫數；null 表示看不清楚（被擋住、太暗） */
  count: number | null
  /** 格子四個角在影像中的位置，畫面標示用 */
  quad: Quad
}

export interface ColumnReading {
  column: number
  cells: CellReading[]
  /** 依填寫順序推算的本張票數 */
  votes: number
  /** 各格看到的畫數直接加總（跟 votes 不同時表示有格子讀數可疑） */
  observedSum: number
  /** 需要人工確認的原因；空陣列表示沒有問題 */
  warnings: string[]
}

export interface SheetReading {
  columns: ColumnReading[]
}

export interface Image { data: Uint8ClampedArray; width: number; height: number }

/** 單位正方形 (u, v) ∈ [0,1]² 對應到四邊形的透視轉換。 */
export function quadMapper(q: Quad): (u: number, v: number) => Point {
  const [p0, p1, p2, p3] = q
  const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dx3 = p0.x - p1.x + p2.x - p3.x
  const dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, dy3 = p0.y - p1.y + p2.y - p3.y
  let g = 0, h = 0
  if (Math.abs(dx3) > 1e-9 || Math.abs(dy3) > 1e-9) {
    const det = dx1 * dy2 - dx2 * dy1
    g = (dx3 * dy2 - dx2 * dy3) / det
    h = (dx1 * dy3 - dx3 * dy1) / det
  }
  const a = p1.x - p0.x + g * p1.x, b = p3.x - p0.x + h * p3.x, c = p0.x
  const d = p1.y - p0.y + g * p1.y, e = p3.y - p0.y + h * p3.y, f = p0.y
  return (u, v) => {
    const w = g * u + h * v + 1
    return { x: (a * u + b * v + c) / w, y: (d * u + e * v + f) / w }
  }
}

/**
 * 校正後的格點：points[j][i] 是第 j 條橫線與第 i 條直線的交點（單位座標，以使用者點的四邊形為準）。
 * 紙張會彎、會鼓起來，四個角算出的直線網格對不準實際格線，所以每一段格線都在附近找真正的位置。
 */
export interface Grid { columns: number; points: { u: number; v: number }[][] }

/** 取樣一點的「格線分數」：記票紙格線是紅色，用紅色程度；pen 筆跡是黑／藍色，不會被當成格線。 */
function sampler(img: Image) {
  const { data, width, height } = img
  return (p: Point, mode: 'red' | 'dark') => {
    const x = Math.min(width - 1, Math.max(0, Math.round(p.x - 0.5))), y = Math.min(height - 1, Math.max(0, Math.round(p.y - 0.5)))
    const i = 4 * (y * width + x), r = data[i], g = data[i + 1], b = data[i + 2]
    return mode === 'red' ? Math.max(0, r - (g + b) / 2) : 255 - (77 * r + 150 * g + 29 * b) / 256
  }
}

/** 中位數 */
const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : NaN }

export function fitGrid(img: Image, quad: Quad, columns: number): Grid {
  const map = quadMapper(quad), score = sampler(img)
  const K = columns * SUBCOLUMNS
  const du = 1 / K, dv = 1 / ROWS
  const STEPS = 16, SAMPLES = 12

  // 單一段格線的最佳位移。along = 沿線的範圍，cross = 預期位置，range = 搜尋半徑；回傳位移與突出程度。
  const search = (vertical: boolean, cross: number, a0: number, a1: number, range: number, mode: 'red' | 'dark') => {
    const profile: number[] = []
    for (let k = -STEPS; k <= STEPS; k++) {
      const c = cross + range * k / STEPS
      let sum = 0
      for (let n = 0; n < SAMPLES; n++) {
        const a = a0 + (a1 - a0) * (n + 0.5) / SAMPLES
        sum += score(vertical ? map(c, a) : map(a, c), mode)
      }
      profile.push(sum / SAMPLES)
    }
    // 稍微平滑，避免 JPEG 雜點
    const smooth = profile.map((_, k) => (profile[Math.max(0, k - 1)] + 2 * profile[k] + profile[Math.min(profile.length - 1, k + 1)]) / 4)
    let best = 0
    smooth.forEach((v, k) => { if (v > smooth[best]) best = k })
    return { offset: range * (best - STEPS) / STEPS, strength: smooth[best] - med(smooth) }
  }

  // 每一段：直線 i 在第 j 列的位移，橫線 j 在第 i 小欄的位移。
  const fit = (mode: 'red' | 'dark') => {
    // 搜尋太遠會把字的上橫、或隔壁紙條的陰影誤認為格線。
    const radius = mode === 'dark' ? 0.18 : 0.22
    const vert = Array.from({ length: K + 1 }, (_, i) => Array.from({ length: ROWS }, (_, j) =>
      search(true, i * du, (j + 0.15) * dv, (j + 0.85) * dv, radius * du, mode)))
    const horz = Array.from({ length: ROWS + 1 }, (_, j) => Array.from({ length: K }, (_, i) =>
      search(false, j * dv, (i + 0.15) * du, (i + 0.85) * du, radius * dv, mode)))
    return { vert, horz }
  }
  let segs = fit('red')
  const strengths = [...segs.vert.flat(), ...segs.horz.flat()].map(s => s.strength)
  const mode = med(strengths) >= 6 ? 'red' : 'dark'
  if (mode === 'dark') segs = fit('dark')

  // 太弱（被手擋住、沒有格線）或跟同一條線其他段差太多的位移不採用，改用鄰近的值補。
  const clean = (rows: { offset: number; strength: number }[][], unit: number) => {
    const all = rows.flat().map(s => s.strength)
    const floor = Math.max(mode === 'red' ? 4 : 10, 0.35 * med(all))
    return rows.map(line => {
      const ok = line.map(s => s.strength >= floor ? s.offset : NaN)
      const m = med(ok.filter(Number.isFinite))
      const kept = ok.map(o => Number.isFinite(o) && Math.abs(o - m) <= 0.2 * unit ? o : NaN)
      return kept
    })
  }
  const fill = (lines: number[][]) => {
    // 同一條線：用最近的有效段補；整條線都沒有：用相鄰的線補；全都沒有：0。
    const filled = lines.map(line => {
      if (!line.some(Number.isFinite)) return line
      return line.map((o, k) => {
        if (Number.isFinite(o)) return o
        for (let d = 1; d < line.length; d++) {
          const a = line[k - d], b = line[k + d]
          if (Number.isFinite(a) && Number.isFinite(b)) return (a + b) / 2
          if (Number.isFinite(a)) return a
          if (Number.isFinite(b)) return b
        }
        return 0
      })
    })
    return filled.map((line, n) => {
      if (line.some(Number.isFinite)) return line
      for (let d = 1; d < filled.length; d++) {
        for (const m of [n - d, n + d]) if (filled[m]?.some(Number.isFinite)) return filled[m].slice()
      }
      return line.map(() => 0)
    })
  }
  const vert = fill(clean(segs.vert, du))
  const horz = fill(clean(segs.horz, dv))

  const points = Array.from({ length: ROWS + 1 }, (_, j) => Array.from({ length: K + 1 }, (_, i) => {
    const ou = [vert[i][j - 1], vert[i][j]].filter(o => o !== undefined)
    const ov = [horz[j][i - 1], horz[j][i]].filter(o => o !== undefined)
    return {
      u: i * du + ou.reduce((s, o) => s + o, 0) / ou.length,
      v: j * dv + ov.reduce((s, o) => s + o, 0) / ov.length,
    }
  }))
  return { columns, points }
}

/** 一格的映射：(s, t) ∈ [0,1]² → 影像座標，以校正後的四個格點做雙線性內插。 */
export function cellMapper(quad: Quad, grid: Grid, column: number, index: number): (s: number, t: number) => Point {
  const map = quadMapper(quad)
  const sub = Math.floor(index / ROWS), row = index % ROWS
  const k = column * SUBCOLUMNS + sub
  const p = grid.points
  const a = p[row][k], b = p[row][k + 1], c = p[row + 1][k + 1], d = p[row + 1][k]
  return (s, t) => map(
    (a.u * (1 - s) + b.u * s) * (1 - t) + (d.u * (1 - s) + c.u * s) * t,
    (a.v * (1 - s) + b.v * s) * (1 - t) + (d.v * (1 - s) + c.v * s) * t)
}

/** 把四邊形內的一塊（單位座標範圍）以雙線性取樣拉直成 size × size 的影像。 */
function warp(img: Image, map: (u: number, v: number) => Point, u0: number, u1: number, v0: number, v1: number, size: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(size * size * 4)
  const { data, width, height } = img
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const p = map(u0 + (u1 - u0) * (px + 0.5) / size, v0 + (v1 - v0) * (py + 0.5) / size)
      const x = Math.min(width - 1.001, Math.max(0, p.x - 0.5)), y = Math.min(height - 1.001, Math.max(0, p.y - 0.5))
      const ix = Math.floor(x), iy = Math.floor(y), ax = x - ix, ay = y - iy
      const o = 4 * (py * size + px)
      for (let ch = 0; ch < 3; ch++) {
        const i = 4 * (iy * width + ix) + ch
        out[o + ch] = (data[i] * (1 - ax) + data[i + 4] * ax) * (1 - ay) + (data[i + 4 * width] * (1 - ax) + data[i + 4 * width + 4] * ax) * ay
      }
      out[o + 3] = 255
    }
  }
  return out
}

// 每格內縮的比例：避開格線；下緣多縮一些，避開大部分的印刷數字。
const INSET_X = 0.05
const INSET_TOP = 0.08
const INSET_BOTTOM = 0.06
export const PATCH = 72

/** 把一格（扣掉邊緣）拉直成 PATCH × PATCH 的影像。 */
export function cellPatch(img: Image, cell: (s: number, t: number) => Point): Uint8ClampedArray {
  return warp(img, cell, INSET_X, 1 - INSET_X, INSET_TOP, 1 - INSET_BOTTOM, PATCH)
}

/** 數一格裡的正字畫數。 */
export function countCell(img: Image, cell: (s: number, t: number) => Point): number | null {
  const patch = cellPatch(img, cell)
  const r = readTallies(patch, PATCH, PATCH, { minStrokeLength: PATCH * 0.2, borderLinesOnly: 0.15, maxIncomplete: 1 })
  if (r.tooDark || r.occluded) return null
  if (r.total >= 2 && r.glyphs.length === 1) return r.total
  return matchCellStrokes(patch, PATCH)
}

export function readSheet(img: Image, quad: Quad, columns: number, grid = fitGrid(img, quad, columns)): SheetReading {
  const result: ColumnReading[] = []
  for (let column = 0; column < columns; column++) {
    const cells: CellReading[] = []
    for (let index = 0; index < CELLS_PER_COLUMN; index++) {
      const cell = cellMapper(quad, grid, column, index)
      cells.push({
        index,
        printed: (index + 1) * 5,
        count: countCell(img, cell),
        quad: [cell(0, 0), cell(1, 0), cell(1, 1), cell(0, 1)],
      })
    }
    result.push(summarize(column, cells))
  }
  return { columns: result }
}

/** 依「依序填格」的規則推算本張票數，並列出對不上的地方。 */
export function summarize(column: number, cells: CellReading[]): ColumnReading {
  const warnings: string[] = []
  // 依序填格：連續 2 格以上空白之後又出現筆畫，幾乎一定是摺痕、污漬或別欄的字，不算進票數，但提示確認。
  let last = -1, blanks = 0
  const stray: CellReading[] = []
  for (const [i, c] of cells.entries()) {
    if (c.count === 0) { blanks++; continue }
    if (c.count === null) continue
    if (blanks >= 2) stray.push(c)
    else { last = i; blanks = 0 }
  }
  for (const c of stray) warnings.push(`「${c.printed}」格有筆畫，但前面空了好幾格，沒有算進去，請確認`)
  const observedSum = cells.reduce((s, c) => s + Math.min(5, c.count ?? 0), 0)
  if (last < 0) {
    const hidden = cells.filter(c => c.count === null).length
    if (hidden) warnings.push(`${hidden} 格看不清楚（可能被擋住）`)
    return { column, cells, votes: 0, observedSum, warnings }
  }
  const lastCount = Math.min(5, cells[last].count!)
  const votes = last * 5 + lastCount
  for (const c of cells.slice(0, last)) {
    if (c.count === null) warnings.push(`「${c.printed}」格看不清楚`)
    else if (c.count === 0) warnings.push(`「${c.printed}」格是空的，但後面的格子有字`)
    else if (c.count < 5) warnings.push(`「${c.printed}」格只看到 ${c.count} 畫`)
  }
  for (const c of cells) if (c.count !== null && c.count > 5) warnings.push(`「${c.printed}」格看到 ${c.count} 畫（超過 5）`)
  const hiddenAfter = cells.slice(last + 1).filter(c => c.count === null).length
  if (hiddenAfter) warnings.push(`後面有 ${hiddenAfter} 格看不清楚，可能還有票沒算到`)
  return { column, cells, votes, observedSum, warnings }
}

/** 總票數 =（張數 − 1）× 100 ＋ 本張票數 */
export const totalVotes = (sheetNumber: number, votesOnSheet: number) => (Math.max(1, sheetNumber) - 1) * VOTES_PER_SHEET + votesOnSheet
