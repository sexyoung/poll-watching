// 正字筆畫辨識
//
// 每一畫就是一票，所以不必辨認整個「正」字，也能辨認尚未寫完的正字：
//   1 畫 = 1 橫         2 畫 = 1 橫 1 豎       3 畫 = 2 橫 1 豎
//   4 畫 = 2 橫 2 豎    5 畫 = 3 橫 2 豎
// 流程：自適應二值化 → 估計筆畫粗細 → 以多個角度的直線結構元素做形態學開運算，
// 分出橫畫與豎畫 → 連通元件即為筆畫 → 合併斷筆、排除格線與遮擋 → 依位置分組成字，
// 檢查每組是否為合法的筆順前綴（不合法者標示為「待確認」，不計入總數）。

export type Orientation = 'h' | 'v'

export interface Box { x0: number; y0: number; x1: number; y1: number }

export interface Stroke extends Box {
  orientation: Orientation
  length: number
  /** 墨跡像素數 */
  pixels: number
  /** 墨跡深淺總和（相對對比），除以 pixels 即平均深淺 */
  darkness: number
}

export interface Glyph extends Box {
  clearFirstStroke?: boolean
  trackId?: number
  strokes: Stroke[]
  count: number
  /** 筆畫數量及相對位置符合「正」字的筆順前綴 */
  valid: boolean
}

export interface TallyReading {
  /** 筆畫總數 = 票數 */
  total: number
  strokes: Stroke[]
  glyphs: Glyph[]
  /** 不符合正字筆順、需要人工確認的字組數 */
  uncertain: number
  /** 完整的正字（5 畫）個數 */
  complete: number
  strokeWidth: number
  /** 被當成表格線而略過的長直線 */
  ruledLines: Box[]
  /** 偵測到大片深色區塊（例如手、陰影），結果可能不完整 */
  occluded: boolean
  /** 畫面整體太暗 */
  tooDark: boolean
}

export const tuning = { faint: 0.4, thin: 0.6 }
const VALID_PREFIXES = new Set(['1,0', '1,1', '2,1', '2,2', '3,2'])
const ANGLES = [-16, -8, 0, 8, 16]

function emptyReading(strokeWidth = 0, tooDark = false): TallyReading {
  return { total: 0, strokes: [], glyphs: [], uncertain: 0, complete: 0, strokeWidth, ruledLines: [], occluded: false, tooDark }
}

/** 將 RGBA 影像二值化，回傳墨跡遮罩（1 = 墨跡）。 */
export function binarize(data: Uint8ClampedArray, width: number, height: number, enhanceBlue = false): { ink: Uint8Array; loose: Uint8Array; contrast: Float32Array; meanLuma: number } {
  const n = width * height
  const luma = new Uint8Array(n)
  let sum = 0
  for (let i = 0; i < n; i++) {
    const p = 4 * i
    // 忽略紅色：記票紙的表格線、格內數字（5、10…100）、標題都是紅色印刷，
    // 取「亮度」與「紅色通道」較亮者，紅色印刷會跟白紙一樣亮，黑筆、藍筆仍然是暗的。
    const v = Math.max((77 * data[p] + 150 * data[p + 1] + 29 * data[p + 2]) >> 8, data[p])
    // 藍筆在淡筆畫處仍有色差，保留它與灰色紙線之間的對比。
    const blueInk = Math.max(0, data[p + 2] - Math.max(data[p], data[p + 1]))
    luma[i] = Math.max(0, v - (enhanceBlue ? blueInk : 0))
    sum += luma[i]
  }
  const meanLuma = sum / n

  // 積分影像：以局部平均亮度為基準，能抵抗不均勻的光線與陰影。
  const iw = width + 1
  const integral = new Float64Array(iw * (height + 1))
  for (let y = 0; y < height; y++) {
    let row = 0
    for (let x = 0; x < width; x++) {
      row += luma[y * width + x]
      integral[(y + 1) * iw + x + 1] = integral[y * iw + x + 1] + row
    }
  }
  // 視窗要明顯大於筆畫粗細，否則粗筆畫的中心會被當成紙。
  const r = Math.max(8, Math.min(60, Math.round(Math.min(width, height) / 8)))
  const ink = new Uint8Array(n)
  // 相對對比：比周圍暗多少（比例）。不受整體亮暗影響，可以比較筆跡與格線的深淺。
  const contrast = new Float32Array(n)
  const hist = new Uint32Array(101)
  for (let y = 0; y < height; y++) {
    const ya = Math.max(0, y - r), yb = Math.min(height, y + r + 1)
    for (let x = 0; x < width; x++) {
      const xa = Math.max(0, x - r), xb = Math.min(width, x + r + 1)
      const area = (yb - ya) * (xb - xa)
      const mean = (integral[yb * iw + xb] - integral[ya * iw + xb] - integral[yb * iw + xa] + integral[ya * iw + xa]) / area
      const v = luma[y * width + x]
      const i = y * width + x
      contrast[i] = mean > 0 ? Math.max(0, (mean - v) / mean) : 0
      if (v < mean - Math.max(14, mean * 0.13)) { ink[i] = 1; hist[Math.min(100, Math.round(contrast[i] * 100))]++ }
    }
  }
  // 淡色過濾：筆記本格線、紙背透過來的字，通常比真正的筆跡淡很多。
  // 以「最深的墨跡」（第 90 百分位）為基準，比它淡太多的不算墨跡。
  let inkCount = 0
  for (const c of hist) inkCount += c
  let seen = 0, strong = 0
  for (let k = 100; k >= 0; k--) { seen += hist[k]; if (seen >= inkCount * 0.1) { strong = k / 100; break } }
  const faint = strong * 0.4

  // 去除孤立雜點，保留細筆畫。
  // loose：所有墨跡（用來找格線，才看得到整條線）；ink：去掉淡色後的墨跡（用來數筆畫）。
  const loose = new Uint8Array(n)
  const clean = new Uint8Array(n)
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x
      if (ink[i] && (ink[i - 1] + ink[i + 1] + ink[i - width] + ink[i + width]) >= 1) {
        loose[i] = 1
        if (contrast[i] >= faint) clean[i] = 1
      }
    }
  }
  return { ink: clean, loose, contrast, meanLuma }
}

/**
 * 估計筆畫粗細：統計墨跡橫向與縱向的連續長度，取最常出現的長度（眾數）。
 * 每一畫在垂直於筆畫的方向都會貢獻一段約等於粗細的長度，形成明顯的峰值；
 * 手或陰影等大片深色區塊的長度分散，不會蓋過這個峰值（用中位數則會被拉高）。
 */
export function estimateStrokeWidth(ink: Uint8Array, width: number, height: number): number {
  const hist = new Float64Array(512)
  let total = 0
  const add = (run: number) => { if (run > 0) { hist[Math.min(run, 511)]++; total++ } }
  for (let y = 0; y < height; y++) {
    let run = 0
    for (let x = 0; x < width; x++) {
      if (ink[y * width + x]) run++
      else { add(run); run = 0 }
    }
    add(run)
  }
  for (let x = 0; x < width; x++) {
    let run = 0
    for (let y = 0; y < height; y++) {
      if (ink[y * width + x]) run++
      else { add(run); run = 0 }
    }
    add(run)
  }
  if (!total) return 0
  // 以相對寬度（約 ±20%）平滑，避免粗筆畫的峰值被分散到好幾個長度。
  const windowOf = (len: number) => [Math.max(1, Math.floor(len * 0.8)), Math.ceil(len * 1.2)]
  let best = 1, bestScore = -1
  for (let len = 1; len < 200; len++) {
    const [lo, hi] = windowOf(len)
    let score = 0
    for (let k = lo; k <= hi; k++) score += hist[k]
    score /= Math.sqrt(hi - lo + 1)
    if (score > bestScore) { bestScore = score; best = len }
  }
  // 峰值附近取加權平均，得到非整數的粗細（細筆時差 1 px 就差很多）。
  const [lo, hi] = windowOf(best)
  let sum = 0, weight = 0
  for (let k = lo; k <= hi; k++) { sum += k * hist[k]; weight += hist[k] }
  return weight ? sum / weight : best
}

/** 沿著指定方向補上不超過 gap 像素的小缺口（筆沒水、反光造成的斷筆）。 */
function bridgeGaps(ink: Uint8Array, width: number, height: number, gap: number, orientation: Orientation): Uint8Array {
  if (gap < 1) return ink
  const out = ink.slice()
  const [outer, inner] = orientation === 'h' ? [height, width] : [width, height]
  const index = orientation === 'h' ? (o: number, i: number) => o * width + i : (o: number, i: number) => i * width + o
  for (let o = 0; o < outer; o++) {
    let last = -1
    for (let i = 0; i < inner; i++) {
      if (!ink[index(o, i)]) continue
      if (last >= 0 && i - last > 1 && i - last - 1 <= gap) for (let k = last + 1; k < i; k++) out[index(o, k)] = 1
      last = i
    }
  }
  return out
}

/** 用數個角度的直線結構元素做開運算，只留下能容納長度 L 直線的墨跡。 */
function openLines(ink: Uint8Array, width: number, height: number, length: number, orientation: Orientation): Uint8Array {
  const out = new Uint8Array(width * height)
  const half = length >> 1
  for (const deg of ANGLES) {
    const a = deg * Math.PI / 180
    const dx = orientation === 'h' ? Math.cos(a) : Math.sin(a)
    const dy = orientation === 'h' ? Math.sin(a) : Math.cos(a)
    const offsets: number[] = []
    let mx = 0, my = 0
    for (let k = -half; k <= half; k++) {
      const ox = Math.round(k * dx), oy = Math.round(k * dy)
      const o = oy * width + ox
      if (!offsets.includes(o)) offsets.push(o)
      mx = Math.max(mx, Math.abs(ox)); my = Math.max(my, Math.abs(oy))
    }
    for (let y = my; y < height - my; y++) {
      for (let x = mx; x < width - mx; x++) {
        const i = y * width + x
        if (!ink[i]) continue
        let fits = true
        for (const o of offsets) if (!ink[i + o]) { fits = false; break }
        if (fits) for (const o of offsets) out[i + o] = 1
      }
    }
  }
  return out
}

interface Component extends Box { pixels: number; darkness: number }

export function components(mask: Uint8Array, width: number, height: number, label = new Int32Array(width * height), weight?: Float32Array): Component[] {
  const result: Component[] = []
  const stack: number[] = []
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || label[start]) continue
    const c: Component = { x0: width, y0: height, x1: 0, y1: 0, pixels: 0, darkness: 0 }
    const id = result.length + 1
    label[start] = id
    stack.push(start)
    while (stack.length) {
      const i = stack.pop()!
      const x = i % width, y = (i - x) / width
      c.pixels++
      if (weight) c.darkness += weight[i]
      if (x < c.x0) c.x0 = x
      if (x > c.x1) c.x1 = x
      if (y < c.y0) c.y0 = y
      if (y > c.y1) c.y1 = y
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
          const j = ny * width + nx
          if (mask[j] && !label[j]) { label[j] = id; stack.push(j) }
        }
      }
    }
    result.push(c)
  }
  return result
}

const along = (b: Box, o: Orientation) => o === 'h' ? b.x1 - b.x0 + 1 : b.y1 - b.y0 + 1
const union = (a: Box, b: Box): Box => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) })
const overlaps = (a: Box, b: Box, pad: number) =>
  a.x0 - pad <= b.x1 && b.x0 - pad <= a.x1 && a.y0 - pad <= b.y1 && b.y0 - pad <= a.y1

/** 把因為筆沒水、反光而斷開的同一畫接回來。 */
function mergeBroken(list: Stroke[], orientation: Orientation, t: number): Stroke[] {
  const items = list.map(s => ({ ...s }))
  const gap = 2 * t + 1
  let changed = true
  while (changed) {
    changed = false
    outer: for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i], b = items[j]
        // 必須是「頭尾相接」：橫向（或縱向）的間隙小、幾乎不重疊；
        // 並排的平行筆畫（例如中豎與左短豎）重疊很多，不能合併。
        const endGap = orientation === 'h'
          ? Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1)
          : Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1)
        const sameLine = endGap <= gap && endGap >= -t && (orientation === 'h'
          ? a.y0 - t <= b.y1 && b.y0 - t <= a.y1
          : a.x0 - t <= b.x1 && b.x0 - t <= a.x1)
        // 描兩次的筆畫：一段疊在另一段上（垂直方向的範圍被另一段包住），重疊再多也是同一畫。
        const [c0a, c1a, c0b, c1b] = orientation === 'h' ? [a.y0, a.y1, b.y0, b.y1] : [a.x0, a.x1, b.x0, b.x1]
        const nested = endGap <= gap && (c0b >= c0a - 1 && c1b <= c1a + 1 || c0a >= c0b - 1 && c1a <= c1b + 1)
        if (!sameLine && !nested) continue
        const m = union(a, b)
        items[i] = { ...m, orientation, length: along(m, orientation), pixels: a.pixels + b.pixels, darkness: a.darkness + b.darkness }
        items.splice(j, 1)
        changed = true
        break outer
      }
    }
  }
  return items
}

interface RuledLine extends Box {
  orientation: Orientation
  thickness: number
}

interface LineCandidate {
  orientation: Orientation
  /** 沿線方向的範圍 [a0, a1) */
  a0: number
  a1: number
  /** 在 a0 處的垂直方向座標，與斜率 */
  c0: number
  slope: number
  coverage: number
  /** 頭、尾各四分之一段的覆蓋率（較低者）：格線會延伸到範圍兩端，字的筆畫通常不會 */
  ends: number
  thickness: number
  contrast: number
}

const quantile = (values: number[], q: number) => {
  if (!values.length) return 0
  const sorted = [...values].sort((x, y) => x - y)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]
}
const median = (values: number[]) => quantile(values, 0.5)

/**
 * 以「覆蓋率」掃描接近水平（或垂直）的直線：沿線大部分位置都有墨跡，就是候選格線。
 * 不需要線條連續，所以斷斷續續、被字壓過的格線也找得到；
 * 畫面分成幾段各自掃描，紙張略為彎曲也沒關係。
 */
function scanLines(ink: Uint8Array, contrast: Float32Array, width: number, height: number, orientation: Orientation, valid?: Uint8Array): LineCandidate[] {
  const along = orientation === 'h' ? width : height
  const cross = orientation === 'h' ? height : width
  const horizontal = orientation === 'h'
  const step = horizontal ? width : 1 // 垂直於線的方向，相鄰像素的索引差
  const at = horizontal ? (a: number, c: number) => c * width + a : (a: number, c: number) => a * width + c
  const slabs = Math.max(1, Math.round(along / 240))
  const found: LineCandidate[] = []
  // 「命中」：線上這一點或上下（左右）相鄰一點有墨跡。先算好整張圖，掃描時直接查表。
  const hitMask = new Uint8Array(width * height)
  for (let c = 1; c < cross - 1; c++) for (let a = 0; a < along; a++) {
    const i = horizontal ? c * width + a : a * width + c
    if (ink[i] || ink[i - step] || ink[i + step]) hitMask[i] = 1
  }
  for (let s = 0; s < slabs; s++) {
    const a0 = Math.floor(s * along / slabs), a1 = Math.floor((s + 1) * along / slabs)
    const len = a1 - a0
    if (len < 60) continue
    const raw: LineCandidate[] = []
    const head = a0 + len / 4, tail = a1 - len / 4
    // 線上取樣點：a = a0, a0+2, …（跟逐條檢查時相同）
    const sampleAs: number[] = []
    for (let a = a0; a < a1; a += 2) sampleAs.push(a)
    for (let k = -10; k <= 10; k++) {
      const slope = k * 0.01
      const drift = Math.ceil(Math.abs(slope) * len)
      // 反過來累加：只走訪有命中的點，算出它落在哪一條線（c0）上，替那條線加一票。
      // 線 c0 在 a 的位置是 round(c0 + slope·(a−a0)) = c0 + round(slope·(a−a0))（c0 為整數），
      // 所以命中點 (a, c) 屬於 c0 = c − round(slope·(a−a0))，結果跟逐條檢查完全相同，但跳過空白紙面。
      const offset = drift, size = cross + 2 * drift
      const hits = new Int32Array(size), headHits = new Int32Array(size), tailHits = new Int32Array(size)
      for (const a of sampleAs) {
        const shift = Math.round(slope * (a - a0))
        const zone = a < head ? 1 : a >= tail ? 2 : 0
        for (let c = 1; c < cross - 1; c++) {
          if (!hitMask[horizontal ? c * width + a : a * width + c]) continue
          const bin = c - shift + offset
          if (bin < 0 || bin >= size) continue
          hits[bin]++
          if (zone === 1) headHits[bin]++
          else if (zone === 2) tailHits[bin]++
        }
      }
      // 線要涵蓋 8 成以上的長度（每 2 px 取樣，樣本數至少 0.4·len），命中至少 6 成。
      // 有有效遮罩時（轉正後四角是補的），只看線經過有效區域的部分，涵蓋長度放寬到 0.3·len 以上。
      const minSamples = valid ? len * 0.15 : len * 0.4
      const minHits = 0.6 * Math.ceil(minSamples)
      for (let c0 = -drift; c0 < cross + drift; c0++) {
        const bin = c0 + offset
        if (hits[bin] < minHits) continue
        // 只有可能成立的線才去數「線落在畫面內的取樣點數」
        let samples = 0, headSamples = 0, tailSamples = 0
        for (const a of sampleAs) {
          const c = c0 + Math.round(slope * (a - a0))
          if (c < 1 || c >= cross - 1) continue
          if (valid && !valid[at(a, c)]) continue
          samples++
          if (a < head) headSamples++; else if (a >= tail) tailSamples++
        }
        if (samples < minSamples || hits[bin] < samples * 0.6) continue
        const ends = Math.min(headHits[bin] / Math.max(1, headSamples), tailHits[bin] / Math.max(1, tailSamples))
        raw.push({ orientation, a0, a1, c0, slope, coverage: hits[bin] / samples, ends, thickness: 0, contrast: 0 })
      }
    }
    // 量出每條候選線的粗細與深淺，再做非極大值抑制（同一條線只留覆蓋率最高的）。
    raw.sort((x, y) => y.coverage - x.coverage)
    const kept: LineCandidate[] = []
    const mid = (l: LineCandidate) => l.c0 + l.slope * (l.a1 - l.a0) / 2
    for (const line of raw) {
      // 落在已確認線條範圍內的（同一條粗線的其他位置），不必再量
      if (kept.some(o => Math.abs(mid(o) - mid(line)) < o.thickness / 2 + 2)) continue
      const runs: number[] = [], darkness: number[] = []
      for (let a = line.a0; a < line.a1; a += 2) {
        const c = Math.round(line.c0 + line.slope * (a - line.a0))
        if (c < 1 || c >= cross - 1) continue
        let best = -1
        for (const d of [0, -1, 1]) if (ink[at(a, c + d)] && (best < 0 || contrast[at(a, c + d)] > contrast[at(a, best)])) best = c + d
        if (best < 0) continue
        let lo = best, hi = best
        while (lo > 0 && ink[at(a, lo - 1)]) lo--
        while (hi < cross - 1 && ink[at(a, hi + 1)]) hi++
        runs.push(hi - lo + 1)
        darkness.push(contrast[at(a, best)])
      }
      // 用低百分位數：一排字的底橫常沿著同一條線寫，線上大半段都壓著筆畫，
      // 取中位數會量到筆畫的粗細與深淺；第 15 百分位量到的才是格線本身。
      line.thickness = quantile(runs, 0.15)
      line.contrast = quantile(darkness, 0.15)
      if (kept.some(o => Math.abs(mid(o) - mid(line)) < (o.thickness + line.thickness) / 2 + 2)) continue
      kept.push(line)
    }
    found.push(...kept)
  }
  return found
}

/**
 * 擦掉一條格線：只擦「比格線與筆跡的中間深淺還淡」的像素，筆畫穿過或壓在線上時，較深的筆跡會被保留。
 * 深色格線（跟筆跡差不多深）另外用位置判斷：沒有筆畫碰到的位置整段擦掉。
 * 仍擦不乾淨的細殘渣，之後會因為「比筆畫細很多」而被排除。
 */
function eraseLine(ink: Uint8Array, loose: Uint8Array, contrast: Float32Array, line: LineCandidate, width: number, height: number, penContrast: number, geometric: boolean) {
  const horizontal = line.orientation === 'h'
  const cross = horizontal ? height : width
  const at = (a: number, c: number) => horizontal ? c * width + a : a * width + c
  const r = Math.ceil(line.thickness / 2) + 1
  // 擦除門檻：比「格線與筆跡的中間值」淡，或比筆跡淡兩成以上，就當成格線擦掉。
  const limit = penContrast > 0
    ? Math.max(line.contrast * 1.35, line.contrast + 0.04, (line.contrast + penContrast) / 2, 0.8 * penContrast)
    : Infinity
  const inkAt = (a: number, c: number) => c >= 0 && c < cross && ink[at(a, c)] === 1
  const maxRun = 2 * line.thickness + 2
  // 沿著格線追蹤：手機拍攝有透視變形、紙張也會彎，實際的線會慢慢偏離直線模型。
  // 每個位置在預測點附近找真正的格線（夠細的墨跡），再微調之後的預測位置。
  let drift = 0
  for (let a = line.a0; a < line.a1; a++) {
    const predicted = line.c0 + line.slope * (a - line.a0) + drift
    const p = Math.round(predicted)
    for (const d of [0, -1, 1, -2, 2, -3, 3]) {
      const c = p + d
      if (c < 0 || c >= cross || !loose[at(a, c)]) continue
      let lo = c, hi = c
      while (lo > 0 && loose[at(a, lo - 1)]) lo--
      while (hi < cross - 1 && loose[at(a, hi + 1)]) hi++
      // 太粗的是穿過格線的筆畫，不能拿來校正位置
      if (hi - lo + 1 <= maxRun) drift += ((lo + hi) / 2 - predicted) * 0.5
      break
    }
    drift = Math.max(-6, Math.min(6, drift))
    const c = Math.round(line.c0 + line.slope * (a - line.a0) + drift)
    // 深色格線（geometric）：線的外側沒有連著墨跡 → 沒有筆畫穿過或壓在這裡 → 整段擦掉。
    // 淺色格線只靠深淺分辨就很可靠；細筆的橫畫可能整條落在擦除範圍內，不能整段擦。
    const touched = !geometric || inkAt(a, c - r - 1) || inkAt(a, c + r + 1) || inkAt(a, c - r - 2) || inkAt(a, c + r + 2)
    for (let d = -r; d <= r; d++) {
      const cc = c + d
      if (cc < 0 || cc >= cross) continue
      const i = at(a, cc)
      if (ink[i] && (!touched || contrast[i] <= limit)) ink[i] = 0
    }
  }
}

/**
 * 找出並擦掉格線（記票紙表格、筆記本橫線、方格紙）。
 * 判斷為格線的條件（任一）：比筆跡細很多、比筆跡淡很多、或幾乎橫跨整段畫面。
 * 擦除時只擦「跟格線一樣淡」的像素，寫在線上、顏色較深的筆畫會被保留。
 */
export function removeRuledLines(ink: Uint8Array, loose: Uint8Array, contrast: Float32Array, width: number, height: number, borderOnly = 0, valid?: Uint8Array): { lines: RuledLine[]; penWidth: number; penContrast: number } {
  const all = [...scanLines(loose, contrast, width, height, 'h', valid), ...scanLines(loose, contrast, width, height, 'v', valid)]
  const candidates = borderOnly <= 0 ? all : all.filter(l => {
    const cross = l.orientation === 'h' ? height : width
    const along = l.orientation === 'h' ? width : height
    const mid = l.c0 + l.slope * (l.a1 - l.a0) / 2
    // 格線一定從格子的一邊延伸到另一邊；手寫的「一」再長也不會頂到兩端。
    const r = Math.ceil(l.thickness / 2) + 1
    const inkAt = (a: number) => {
      const c = Math.round(l.c0 + l.slope * (a - l.a0))
      for (let d = -r; d <= r; d++) {
        const cc = c + d
        if (cc < 0 || cc >= cross) continue
        if (loose[l.orientation === 'h' ? cc * width + a : a * width + cc]) return true
      }
      return false
    }
    const edge = Math.max(2, Math.round(along * 0.04))
    const endHas = (from: number, to: number) => { for (let a = from; a < to; a++) if (inkAt(a)) return true; return false }
    const spans = endHas(0, edge) && endHas(along - edge, along)
    return spans && (mid < cross * borderOnly || mid > cross * (1 - borderOnly))
  })
  if (!candidates.length) return { lines: [], penWidth: 0, penContrast: 0 }

  const bandOf = (line: LineCandidate, extra: number) => {
    const r = Math.ceil(line.thickness / 2) + extra
    const cross = line.orientation === 'h' ? height : width
    const pixels: number[] = []
    for (let a = line.a0; a < line.a1; a++) {
      const c = Math.round(line.c0 + line.slope * (a - line.a0))
      for (let d = -r; d <= r; d++) {
        const cc = c + d
        if (cc < 0 || cc >= cross) continue
        pixels.push(line.orientation === 'h' ? cc * width + a : a * width + cc)
      }
    }
    return pixels
  }

  // 筆跡本身的粗細與深淺：排除所有候選線附近的墨跡後估計。
  const penOnly = ink.slice()
  // 排除範圍要比格線寬一些：格線邊緣的細屑數量很多，留著會把筆跡粗細估得太細。
  for (const line of candidates) for (const i of bandOf(line, 3)) penOnly[i] = 0
  const penDarkness: number[] = []
  for (let i = 0; i < penOnly.length; i += 3) if (penOnly[i]) penDarkness.push(contrast[i])
  const hasPen = penDarkness.length > 30
  const penWidth = hasPen ? estimateStrokeWidth(penOnly, width, height) : 0
  const penContrast = median(penDarkness)

  const lines: RuledLine[] = []
  for (const line of candidates) {
    const len = line.a1 - line.a0
    // 比筆跡粗很多的是手、袖子或陰影的邊緣，不是格線；沒延伸到兩端的是字的筆畫。
    if (hasPen && line.thickness > 1.5 * penWidth + 1) continue
    if (line.ends < 0.3) continue
    // 格線＝明顯比筆跡淡（筆記本、方格紙），或幾乎不間斷且比筆跡細（印刷的深色表格線）。
    // 一排對齊的正字上橫也會連成「虛線」，但它們之間有空隙、深淺又跟筆跡一樣，不會符合。
    const light = !hasPen || line.contrast <= 0.7 * penContrast
    const ruled = light || (line.coverage >= 0.9 && line.thickness <= penWidth && len >= 100)
    if (!ruled) continue
    eraseLine(ink, loose, contrast, line, width, height, hasPen ? penContrast : 0, !light)
    const cEnd = line.c0 + line.slope * len
    const lo = Math.round(Math.min(line.c0, cEnd)), hi = Math.round(Math.max(line.c0, cEnd))
    lines.push(line.orientation === 'h'
      ? { x0: line.a0, x1: line.a1 - 1, y0: lo, y1: hi, orientation: 'h', thickness: line.thickness }
      : { y0: line.a0, y1: line.a1 - 1, x0: lo, x1: hi, orientation: 'v', thickness: line.thickness })
  }
  return { lines, penWidth: hasPen ? penWidth : 0, penContrast: hasPen ? penContrast : 0 }
}

/**
 * 擦掉比筆畫粗很多的整塊墨跡，連同周圍一圈。
 * 「核心」：邊長約 3 倍筆寬的正方形內全是墨跡（筆畫再粗、兩筆交叉都放不進去）；
 * 再把核心向外擴張同樣距離，涵蓋整塊的邊緣。回傳是否有擦掉東西。
 */
function removeBlobs(ink: Uint8Array, loose: Uint8Array, width: number, height: number, t: number): boolean {
  const k = Math.max(3, Math.round(1.5 * t))
  const iw = width + 1
  const sum = (src: Uint8Array) => {
    const integral = new Int32Array(iw * (height + 1))
    for (let y = 0; y < height; y++) {
      let row = 0
      for (let x = 0; x < width; x++) { row += src[y * width + x]; integral[(y + 1) * iw + x + 1] = integral[y * iw + x + 1] + row }
    }
    return integral
  }
  const box = (integral: Int32Array, x: number, y: number, r: number) => {
    const xa = Math.max(0, x - r), xb = Math.min(width, x + r + 1), ya = Math.max(0, y - r), yb = Math.min(height, y + r + 1)
    return [integral[yb * iw + xb] - integral[ya * iw + xb] - integral[yb * iw + xa] + integral[ya * iw + xa], (xb - xa) * (yb - ya)]
  }
  const li = sum(loose)
  const core = new Uint8Array(width * height)
  let any = false
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!loose[y * width + x]) continue
    const [c, area] = box(li, x, y, k)
    if (c === area) { core[y * width + x] = 1; any = true }
  }
  if (!any) return false
  const ci = sum(core)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x
    if (loose[i] && box(ci, x, y, 2 * k)[0] > 0) { ink[i] = 0; loose[i] = 0 }
  }
  return true
}

/** 辨識畫面中的正字筆畫。data 為 RGBA（canvas getImageData 的格式）。 */
export interface ReadOptions {
  /** 筆畫最短長度（像素）。在已知大小的格子裡辨識時使用，用來排除格內印刷的小數字。 */
  minStrokeLength?: number
  /**
   * 只擦掉靠近畫面邊緣（這個比例以內）的格線。在單一格子裡辨識時使用：
   * 格線只會因為對位誤差出現在邊緣；格子中間只有一條「一」時，它橫跨整格，看起來跟格線一樣，不能擦。
   */
  borderLinesOnly?: number
  /** 單一候選人只有一個未完成的字。超出此數量時，不猜哪些殘字是真的。 */
  maxIncomplete?: number
  wholeFrame?: boolean
  /** 有效像素遮罩（1 = 原圖內）。轉正後四角是補出來的，那裡的墨跡一律不算。 */
  valid?: Uint8Array
}

export function readTallies(data: Uint8ClampedArray, width: number, height: number, options: ReadOptions = {}): TallyReading {
  if (width < 16 || height < 16 || data.length !== width * height * 4) return emptyReading()
  const { ink, loose, contrast, meanLuma } = binarize(data, width, height, options.wholeFrame !== undefined)
  if (meanLuma < 40) return emptyReading(0, true)
  const valid = options.valid
  if (valid) for (let i = 0; i < valid.length; i++) if (!valid[i]) { ink[i] = 0; loose[i] = 0 }
  const { lines: tableLines, penWidth, penContrast } = removeRuledLines(ink, loose, contrast, width, height, options.borderLinesOnly ?? 0, valid)
  // 有格線時，筆畫粗細用「排除格線附近」的墨跡估計，不會被格線殘渣拉低。
  // （沒有格線時，候選線其實是筆畫本身，排除後估計會失準，直接用全部墨跡估計。）
  const hasLines = tableLines.length > 0
  const t = (hasLines && penWidth) || estimateStrokeWidth(ink, width, height)
  if (!t) return { ...emptyReading(), ruledLines: tableLines }

  // 大片深色（桌面、手、陰影）：先整塊連同邊緣一起擦掉。邊緣是斜的時候，
  // 開運算會把它切成一條條像筆畫的碎片（紙張斜放、畫面角落露出桌面時常見）。
  const blobs = removeBlobs(ink, loose, width, height, t)

  // 結構元素要比筆畫粗細長得多（避免橫畫被當成豎畫），但要比最短的筆畫短。
  const L = Math.max(5, Math.round(2.5 * t + 1)) | 1
  let occluded = blobs
  const raw: Stroke[] = []
  for (const orientation of ['h', 'v'] as const) {
    const pieces: Stroke[] = []
    const bridged = bridgeGaps(ink, width, height, Math.round(t), orientation)
    for (const c of components(openLines(bridged, width, height, L, orientation), width, height, undefined, contrast)) {
      const length = along(c, orientation)
      const thickness = c.pixels / length
      // 大片深色（手、陰影、衣袖）在兩個方向都能通過開運算，不能當成筆畫。
      if (thickness > 3.2 * t + 2) { occluded = true; continue }
      if (length < L) continue
      pieces.push({ x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, orientation, length, pixels: c.pixels, darkness: c.darkness })
    }
    raw.push(...mergeBroken(pieces, orientation, t))
  }

  // 格線已在前面擦掉；這裡只再排除「橫跨大半個畫面的細長直線」，作為保險。
  // （不用「比其他筆畫長很多」判斷：格線殘渣多時，一般筆畫長度會被拉低，正字的筆畫反而被誤判。）
  const ruledLines: Box[] = [...tableLines]
  const candidates: Stroke[] = []
  for (const s of raw) {
    const span = s.orientation === 'h' ? width : height
    if (s.length > 0.75 * span && s.length > 50 * t) ruledLines.push(s)
    else candidates.push(s)
  }
  // 完全落在某條格線範圍內、不比格線粗、又比筆跡淡的片段，是格線擦不乾淨的殘渣。
  // （細筆寫在線上時粗細可能跟格線差不多，但顏色比格線深，不會被誤刪。）
  const penDarkness = (hasLines && penContrast) || median(candidates.map(s => s.darkness / s.pixels))
  const isResidue = (s: Stroke) => tableLines.some(l => {
    if (l.orientation !== s.orientation) return false
    const r = Math.ceil(l.thickness / 2) + 2
    const inside = s.orientation === 'h'
      ? s.y0 >= l.y0 - r && s.y1 <= l.y1 + r && s.x0 >= l.x0 - 2 && s.x1 <= l.x1 + 2
      : s.x0 >= l.x0 - r && s.x1 <= l.x1 + r && s.y0 >= l.y0 - 2 && s.y1 <= l.y1 + 2
    return inside && s.pixels / s.length <= l.thickness + 1 && s.darkness / s.pixels < 0.85 * penDarkness
  })
  // 太細（1 px 的格線碎片）或明顯比筆跡淡（紙背透過來的字、陰影邊緣）的片段不算一畫。
  // 淡色門檻放寬：筆沒水時筆畫會變淡、斷續，實測約只有正常筆跡的一半深。
  const faint = (s: Stroke) => s.darkness / s.pixels < tuning.faint * penDarkness
  const solid = candidates.filter(s => s.pixels / s.length >= tuning.thin * t && !isResidue(s) && !faint(s))
  // 太短的片段（起筆的小勾、頓筆、墨點）不算一畫：正字最短的筆畫（中短橫、左短豎）
  // 約為一般筆畫長度的一半。一般長度要在濾掉碎片「之後」才算，否則會被碎片拉低。
  const typical = median(solid.map(s => s.length))
  const strokes: Stroke[] = []
  for (const s of solid) {
    if (s.length < 0.25 * typical || s.length < (options.minStrokeLength ?? 0)) continue
    // 比一般筆畫長 4 倍以上的直線，是沒被認出的格線（例如比筆跡稍粗的深色表格線）。
    if (s.length > 4 * typical && s.length > 15 * t) { ruledLines.push(s); continue }
    strokes.push(s)
  }

  // 太細而被排除、但其他條件都符合的筆畫，留著給「補缺畫」用（細筆寫的短豎常只有 1 px 寬）。
  const thin = candidates.filter(s => s.pixels / s.length < tuning.thin * t && s.pixels / s.length >= 0.9 &&
    !isResidue(s) && !faint(s) && s.length >= 0.25 * typical && s.length <= 4 * typical)
  const grouped = repairGlyphs(groupGlyphs(strokes, t), thin, t)
  if (options.wholeFrame) {
    const complete = grouped.filter(g => g.valid && g.count === 5)
    for (const g of grouped) {
      // 沒有完整字作尺寸參照時，避開頁首印刷字中形似兩三畫的小碎段。
      if (!complete.length && g.count < 5 && g.x1 - g.x0 + 1 < 0.035 * Math.min(width, height)) g.valid = false
      if (!g.valid || g.count !== 1) continue
      const stroke = g.strokes[0]
      if (grouped.length === 1 && stroke.length >= Math.max(10, 5 * t) &&
          stroke.length < 0.55 * width && stroke.darkness / stroke.pixels > 0.25) {
        g.clearFirstStroke = true
        continue
      }
      // 紙面上還有其他線段時，用鄰近完整字的排列佐證單橫。
      g.valid = complete.some(ref => {
        const width = ref.x1 - ref.x0 + 1
        const gap = Math.max(g.x0 - ref.x1, ref.x0 - g.x1)
        const height = ref.y1 - ref.y0 + 1
        const sameRow = gap >= 0 && gap <= width && Math.abs(g.y0 - ref.y0) <= 0.25 * height
        const below = g.y0 - ref.y1
        const nextRow = below > 0 && below <= 0.65 * height &&
          Math.abs((g.x0 + g.x1) - (ref.x0 + ref.x1)) <= 0.45 * width
        return (sameRow || nextRow) && g.strokes[0].length >= 0.45 * width && g.strokes[0].length <= 1.3 * width
      })
    }
  }
  const ambiguous = grouped.filter(g => g.valid && g.count < 5).length > (options.maxIncomplete ?? Infinity)
  const glyphs = grouped.map(g => ambiguous && g.valid && g.count < 5 ? { ...g, valid: false } : g)
  const accepted = glyphs.filter(g => g.valid).flatMap(g => g.strokes)
  return {
    total: accepted.length,
    strokes: accepted,
    glyphs,
    uncertain: glyphs.filter(g => !g.valid).length,
    complete: glyphs.filter(g => g.valid && g.count === 5).length,
    strokeWidth: t,
    ruledLines,
    occluded,
    tooDark: false,
  }
}

function makeGlyph(strokes: Stroke[], t: number): Glyph {
  const box = strokes.reduce<Box>((b, s) => union(b, s), strokes[0])
  const cy = (s: Stroke) => (s.y0 + s.y1) / 2
  const cx = (s: Stroke) => (s.x0 + s.x1) / 2
  const hs = strokes.filter(s => s.orientation === 'h').sort((a, b) => cy(a) - cy(b))
  const vs = strokes.filter(s => s.orientation === 'v').sort((a, b) => cx(b) - cx(a))
  let valid = VALID_PREFIXES.has(`${hs.length},${vs.length}`)
  const [top, middle, bottom] = hs
  const [stem, left] = vs
  if (valid && stem) {
    const pad = Math.max(2 * t, 0.16 * stem.length)
    // 手寫時上橫常跟中豎分開（中豎從上橫下方一點才開始），空隙容許大一點。
    const topGap = Math.max(2 * t, 0.55 * stem.length, 0.45 * top.length)
    const spans = (h: Stroke, v: Stroke) => cx(v) >= h.x0 - pad && cx(v) <= h.x1 + pad
    // 中豎從上橫的中間附近往下，排除螢幕角落的 L 型邊框。
    valid = Math.abs(cx(stem) - cx(top)) <= 0.33 * top.length &&
      Math.abs(cy(top) - stem.y0) <= topGap && stem.y1 > cy(top) + t &&
      stem.length >= 0.4 * top.length && stem.length <= 2.1 * top.length
    if (middle) valid &&= spans(middle, stem) && cx(middle) >= cx(stem) - t &&
      cy(middle) >= cy(top) + Math.max(t, 0.2 * stem.length) && cy(middle) <= stem.y1 + pad
    if (left) valid &&= cx(left) < cx(stem) - t && cx(left) >= top.x0 - pad &&
      // 左短豎的頂端常比中短橫高（寫成「止」的樣子），只要在上橫下方就好。
      left.y0 > cy(top) + t && left.y0 <= cy(middle) + pad && left.y1 > cy(middle) + t
    // 底橫常另起一筆，略向下彎；容許收筆空隙隨整個字寬改變。
    const bottomGap = Math.max(pad, top.length * 0.25)
    if (bottom) valid &&= spans(bottom, stem) && spans(bottom, left) &&
      cy(bottom) > cy(middle) + t && Math.abs(cy(bottom) - stem.y1) <= Math.max(bottomGap, 0.3 * stem.length) &&
      // 豎畫常穿過底橫一點才收筆
      cy(bottom) - left.y1 <= bottomGap && left.y1 - cy(bottom) <= Math.max(pad, 0.3 * stem.length)
  }
  return { ...box, strokes, count: strokes.length, valid }
}

/**
 * 修補差一點就是正字的字：
 * - 多一小段（起筆的小勾、頓筆被當成一畫）：拿掉最短的那段後是完整正字，就拿掉。
 * - 缺一畫：補上一條字框內、太細而被排除的筆畫後形狀合格，就補上。
 * 只在修補後「形狀合格」時才改，不會憑空多算或少算。
 */
function repairGlyphs(glyphs: Glyph[], thin: Stroke[], t: number): Glyph[] {
  const used = new Set<Stroke>()
  return glyphs.map(g => {
    if (!g.valid && g.count === 6) {
      const longest = Math.max(...g.strokes.map(s => s.length))
      const shortest = g.strokes.reduce((a, b) => a.length <= b.length ? a : b)
      if (shortest.length < 0.35 * longest) {
        const fixed = makeGlyph(g.strokes.filter(s => s !== shortest), t)
        if (fixed.valid) return fixed
      }
    }
    // 缺的若是中間的筆畫（例如有底橫、沒有左短豎），原本的字不是合法筆順；補上後合格就採用。
    let current = g
    while (current.count < 5 && current.count >= 2) {
      const pad = 2 * t + 2
      const next = thin
        .filter(s => !used.has(s) && overlaps(s, current, pad))
        .map(s => ({ s, glyph: makeGlyph([...current.strokes, s], t) }))
        .find(c => c.glyph.valid)
      if (!next) break
      used.add(next.s)
      current = next.glyph
    }
    return current
  })
}

/** 依位置把筆畫分組，辨識正字及其筆順前綴。 */
function groupGlyphs(strokes: Stroke[], t: number): Glyph[] {
  const parent = strokes.map((_, i) => i)
  const find = (i: number): number => parent[i] === i ? i : (parent[i] = find(parent[i]))
  const pad = 1.5 * t + 2
  for (let i = 0; i < strokes.length; i++) {
    for (let j = i + 1; j < strokes.length; j++) {
      if (overlaps(strokes[i], strokes[j], pad)) parent[find(i)] = find(j)
    }
  }
  const groups = new Map<number, Stroke[]>()
  strokes.forEach((s, i) => {
    const root = find(i)
    groups.set(root, [...(groups.get(root) ?? []), s])
  })
  let glyphs = [...groups.values()].map(strokes => makeGlyph(strokes, t))

  // 寫到第 4 畫時，左下短豎還沒被底橫連起來，會單獨成一組：
  // 若它落在某個「2 橫 1 豎」字的範圍內、且在中豎左側，就歸入那個字。
  for (const lone of glyphs.filter(g => g.count === 1 && g.strokes[0].orientation === 'v')) {
    const cx = (lone.x0 + lone.x1) / 2, cy = (lone.y0 + lone.y1) / 2
    const host = glyphs.find(g => {
      if (g === lone || !g.valid) return false
      const h = g.strokes.filter(s => s.orientation === 'h').length
      const vs = g.strokes.filter(s => s.orientation === 'v')
      if (h !== 2 || vs.length !== 1) return false
      return cx >= g.x0 - t && cx < (vs[0].x0 + vs[0].x1) / 2 && cy >= g.y0 && cy <= g.y1 + 2 * t &&
        makeGlyph([...g.strokes, ...lone.strokes], t).valid
    })
    if (!host) continue
    glyphs = glyphs.filter(g => g !== lone && g !== host)
    glyphs.push(makeGlyph([...host.strokes, ...lone.strokes], t))
  }

  // 手寫時筆畫常沒連在一起（例如上橫寫在中豎上方、留了空隙），同一個字會被拆成兩組。
  // 兩組如果位置重疊、或一組就在另一組正上方很近處，而且合起來仍是合法的正字筆順，就合併。
  const near = (a: Glyph, b: Glyph) => {
    const overlapX = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)
    if (overlapX < 0.5 * Math.min(a.x1 - a.x0, b.x1 - b.x0)) return false
    const gapY = Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1)
    return gapY <= 0.5 * Math.max(a.y1 - a.y0, b.y1 - b.y0, 4 * t)
  }
  let merged = true
  while (merged) {
    merged = false
    let best: { a: Glyph; b: Glyph; combined: Glyph; gap: number } | undefined
    for (let i = 0; i < glyphs.length; i++) {
      for (let j = i + 1; j < glyphs.length; j++) {
        const a = glyphs[i], b = glyphs[j]
        if (a.count + b.count > 5 || !near(a, b)) continue
        const combined = makeGlyph([...a.strokes, ...b.strokes], t)
        if (!combined.valid) continue
        const gap = Math.max(0, a.y0 - b.y1, b.y0 - a.y1)
        if (!best || gap < best.gap) best = { a, b, combined, gap }
      }
    }
    if (best) {
      const { a, b, combined } = best
      glyphs = glyphs.filter(g => g !== a && g !== b)
      glyphs.push(combined)
      merged = true
      continue
    }
    // 拆成三塊的字（例如上橫、中豎＋中短橫、左短豎＋底橫各自分開），任兩塊合起來都不合法，要三塊一起合。
    triple: for (let i = 0; i < glyphs.length; i++) {
      for (let j = i + 1; j < glyphs.length; j++) {
        if (glyphs[i].count + glyphs[j].count > 4 || !near(glyphs[i], glyphs[j])) continue
        for (let k = 0; k < glyphs.length; k++) {
          if (k === i || k === j) continue
          const [a, b, c] = [glyphs[i], glyphs[j], glyphs[k]]
          if (a.count + b.count + c.count > 5 || !(near(a, c) || near(b, c))) continue
          const combined = makeGlyph([...a.strokes, ...b.strokes, ...c.strokes], t)
          if (!combined.valid) continue
          glyphs = glyphs.filter(g => g !== a && g !== b && g !== c)
          glyphs.push(combined)
          merged = true
          break triple
        }
      }
    }
  }

  // 由上而下、由左而右排序，方便顯示。
  const heights = glyphs.map(g => g.y1 - g.y0).sort((a, b) => a - b)
  const rowTolerance = Math.max(4 * t, (heights[heights.length >> 1] ?? 0) * 0.6)
  glyphs.sort((a, b) => {
    const dy = (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2
    return Math.abs(dy) > rowTolerance ? dy : a.x0 - b.x0
  })
  return glyphs
}
