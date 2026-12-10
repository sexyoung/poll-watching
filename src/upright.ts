import { blueInkGlyphs, firstPenStroke } from './pen-ink.ts'
// 轉正：紙張整個斜斜的（手機沒拿正）時，先估計傾斜角度、把影像轉正再辨識。
//
// 辨識本身只容許筆畫傾斜約 16°；而且斜的字用正的框圍，框會比字大很多、跟鄰近的字重疊，
// 上下兩個字容易被併成一個。轉正之後這些問題都消失，畫面標示再轉回原本的角度。
import { distantGlyphs, type DetailFrame } from "./distant.ts"
import { binarize, estimateStrokeWidth, readTallies, type ReadOptions, type TallyReading } from './vision.ts'

/** 傾斜超過這個角度才轉正（小角度辨識本身就能處理，不必多花時間） */
export const MIN_SKEW_DEG = 3

/**
 * 轉正後的座標 u 對應原圖座標 o：o = R(angle)·(u − r) + c
 * angle：紙張在原圖中的傾斜角度（弧度，影像座標 y 向下，正值為順時針）
 */
export interface Skew { angle: number; cx: number; cy: number; rx: number; ry: number }

/**
 * 估計紙張傾斜角度（度，範圍 −45～45）。
 * 投影法：把墨跡點沿各個候選角度投影成直方圖。紙上的筆畫與格線不是橫就是直，
 * 角度對了，它們會疊在少數幾格，直方圖最「尖」（平方和最大）。橫向與直向投影都算，所以週期是 90°。
 * 墨跡太少或對不出明顯的角度時回傳 0（不轉）。
 */
export function estimateSkew(data: Uint8ClampedArray, width: number, height: number): number {
  // 縮小一半就夠準，也比較快
  const w = width >> 1, h = height >> 1
  if (w < 16 || h < 16) return 0
  const small = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = 4 * (y * w + x), p = 4 * (2 * y * width + 2 * x)
    for (let ch = 0; ch < 3; ch++) small[o + ch] = (data[p + ch] + data[p + 4 + ch] + data[p + 4 * width + ch] + data[p + 4 * width + 4 + ch]) >> 2
    small[o + 3] = 255
  }
  const { ink, meanLuma } = binarize(small, w, h)
  if (meanLuma < 40) return 0
  // 依筆寬選擇量測範圍，使粗麥克筆的長邊也能用來估計紙張方向。
  const radius = Math.max(3, Math.min(16, Math.ceil(estimateStrokeWidth(ink, w, h) * 1.5)))
  // 大片深色（桌面、手、陰影）整塊都是墨跡，
  // 它常貼著畫面邊緣，直角邊會把角度拉回 0°。
  const iw = w + 1, integral = new Int32Array(iw * (h + 1))
  for (let y = 0; y < h; y++) {
    let row = 0
    for (let x = 0; x < w; x++) { row += ink[y * w + x]; integral[(y + 1) * iw + x + 1] = integral[y * iw + x + 1] + row }
  }
  const xs: number[] = [], ys: number[] = []
  for (let y = 0; y < h; y++) {
    const ya = Math.max(0, y - radius), yb = Math.min(h, y + radius + 1)
    for (let x = 0; x < w; x++) {
      if (!ink[y * w + x]) continue
      const xa = Math.max(0, x - radius), xb = Math.min(w, x + radius + 1)
      const count = integral[yb * iw + xb] - integral[ya * iw + xb] - integral[yb * iw + xa] + integral[ya * iw + xa]
      if (count * 2 > (yb - ya) * (xb - xa)) continue
      xs.push(x - w / 2); ys.push(y - h / 2)
    }
  }
  if (xs.length < 32) return 0
  // 點太多時抽樣（固定間隔，結果穩定）
  const step = Math.max(1, Math.floor(xs.length / 20000))
  const diag = Math.ceil(Math.hypot(w, h)) + 2
  const hx = new Float64Array(diag), hy = new Float64Array(diag)
  const score = (deg: number) => {
    const a = deg * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a)
    hx.fill(0); hy.fill(0)
    for (let k = 0; k < xs.length; k += step) {
      // 轉正後的座標（逆向旋轉），用線性分配到兩格，讓分數隨角度平滑變化
      const u = c * xs[k] + sn * ys[k] + diag / 2, v = -sn * xs[k] + c * ys[k] + diag / 2
      const u0 = Math.floor(u), v0 = Math.floor(v), fu = u - u0, fv = v - v0
      hx[u0] += 1 - fu; hx[u0 + 1] += fu
      hy[v0] += 1 - fv; hy[v0 + 1] += fv
    }
    let s = 0
    for (let i = 0; i < diag; i++) s += hx[i] * hx[i] + hy[i] * hy[i]
    return s
  }
  // 粗搜每 1°，再在最佳值附近細搜每 0.2°
  let best = 0, bestScore = -1
  const scores: number[] = []
  for (let d = -45; d < 45; d++) {
    const v = score(d)
    scores.push(v)
    if (v > bestScore) { bestScore = v; best = d }
  }
  // 要比典型角度明顯尖銳才可信（沒有方向性的雜點，各角度分數差不多）
  const sorted = [...scores].sort((p, q) => p - q)
  if (bestScore < 1.15 * sorted[sorted.length >> 1]) return 0
  let fine = best
  for (let d = best - 0.8; d <= best + 0.8 + 1e-9; d += 0.2) {
    const v = score(d)
    if (v > bestScore) { bestScore = v; fine = d }
  }
  return ((fine + 45) % 90 + 90) % 90 - 45
}

/**
 * 把影像轉正（逆向旋轉 angle）。輸出尺寸會變大以容納整張原圖；
 * 原圖以外的地方用鏡射補上（亮度銜接自然，不會在邊界產生假的線條），並以 valid 標示哪些像素是原圖的。
 */
export function rotateUpright(data: Uint8ClampedArray, width: number, height: number, angle: number) {
  const cos = Math.cos(angle), sin = Math.sin(angle)
  const rw = Math.ceil(Math.abs(width * cos) + Math.abs(height * sin))
  const rh = Math.ceil(Math.abs(width * sin) + Math.abs(height * cos))
  const cx = width / 2, cy = height / 2, rx = rw / 2, ry = rh / 2
  const out = new Uint8ClampedArray(rw * rh * 4)
  const valid = new Uint8Array(rw * rh)
  const mirror = (v: number, n: number) => {
    if (v < 0) v = -v
    if (v > n - 1) v = 2 * (n - 1) - v
    return Math.min(n - 1, Math.max(0, v))
  }
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      const ux = x + 0.5 - rx, uy = y + 0.5 - ry
      let sx = cos * ux - sin * uy + cx - 0.5, sy = sin * ux + cos * uy + cy - 0.5
      const i = y * rw + x
      // 留 1 px 邊，避免原圖最外圈的半個像素被當成有效
      if (sx >= 1 && sy >= 1 && sx <= width - 2 && sy <= height - 2) valid[i] = 1
      sx = mirror(sx, width); sy = mirror(sy, height)
      const x0 = Math.min(width - 2, Math.floor(sx)), y0 = Math.min(height - 2, Math.floor(sy))
      const ax = sx - x0, ay = sy - y0
      const p = 4 * (y0 * width + x0), o = 4 * i
      for (let ch = 0; ch < 3; ch++) {
        out[o + ch] = (data[p + ch] * (1 - ax) + data[p + 4 + ch] * ax) * (1 - ay)
          + (data[p + 4 * width + ch] * (1 - ax) + data[p + 4 * width + 4 + ch] * ax) * ay
      }
      out[o + 3] = 255
    }
  }
  return { data: out, width: rw, height: rh, valid, skew: { angle, cx, cy, rx, ry } as Skew }
}

/** 先轉正再辨識。回傳的框位於轉正後的座標；skew 為 null 表示沒有轉（座標就是原圖座標）。 */
export function readUpright(data: Uint8ClampedArray, width: number, height: number, options: ReadOptions = {}, detail?: DetailFrame): { reading: TallyReading; skew: Skew | null } {
  const deg = estimateSkew(data, width, height)
  const angle = Math.abs(deg) < MIN_SKEW_DEG ? 0 : deg * Math.PI / 180
  const upright = angle ? rotateUpright(data, width, height, angle) : null
  const reading = upright
    ? readTallies(upright.data, upright.width, upright.height, { ...options, valid: upright.valid })
    : readTallies(data, width, height, options)
  const skew = upright?.skew ?? null
  if (options.wholeFrame !== undefined && !reading.tooDark) {
    const source = upright ?? { data, width, height }
    const blue = blueInkGlyphs(source.data, source.width, source.height, upright?.valid)
    if (!blue.length && !reading.glyphs.some(g => g.valid && g.count >= 2)) {
      const first = firstPenStroke(source.data, source.width, source.height)
      if (first) blue.push(first)
    }
    const partials = blue.filter(g => g.count < 5)
    for (const g of blue) {
      if (g.count < 5 && partials.length > (options.maxIncomplete ?? Infinity)) continue
      if (g.count === 1) g.clearFirstStroke = true
      const intersects = (b: typeof g) => Math.min(g.x1, b.x1) >= Math.max(g.x0, b.x0) &&
        Math.min(g.y1, b.y1) >= Math.max(g.y0, b.y0)
      const existing = reading.glyphs.find(b => b.valid && b.count >= g.count && intersects(b))
      if (existing) {
        if (existing.count === 1 && g.clearFirstStroke) existing.clearFirstStroke = true
        continue
      }
      reading.glyphs = reading.glyphs.filter(b => !intersects(b))
      reading.glyphs.push(g)
    }
  }
  if (detail && !reading.tooDark) {
    const rotated = angle ? rotateUpright(detail.data, detail.width, detail.height, angle) : null
    const source = rotated ?? detail
    const scale = width / detail.width
    const ox = (upright?.width ?? width) / 2 - source.width * scale / 2
    const oy = (upright?.height ?? height) / 2 - source.height * scale / 2
    const map = <T extends { x0: number; y0: number; x1: number; y1: number }>(box: T) => ({
      ...box, x0: ox + scale * box.x0, y0: oy + scale * box.y0,
      x1: ox + scale * box.x1, y1: oy + scale * box.y1,
    })
    for (const g of distantGlyphs(source.data, source.width, source.height, rotated?.valid)) {
      const box = map(g)
      // 已辨識的同一個字只算一次，小圖中的殘字則由完整五畫取代。
      reading.glyphs = reading.glyphs.filter(old => {
        const cx = (old.x0 + old.x1) / 2, cy = (old.y0 + old.y1) / 2
        return cx < box.x0 - 1 || cx > box.x1 + 1 || cy < box.y0 - 1 || cy > box.y1 + 1
      })
      reading.glyphs.push({ ...box, strokes: g.strokes.map(map) })
    }
  }
  if ((detail || options.wholeFrame !== undefined) && !reading.tooDark) {
    reading.strokes = reading.glyphs.filter(g => g.valid).flatMap(g => g.strokes)
    reading.total = reading.strokes.length
    reading.complete = reading.glyphs.filter(g => g.valid && g.count === 5).length
    reading.uncertain = reading.glyphs.filter(g => !g.valid).length
  }
  return { reading, skew }
}
