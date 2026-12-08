// 畫面位移追蹤
//
// 辨識一張影格需要一點時間，手又會晃；如果只在辨識完成時更新標示框，框會落後在字的後面。
// 這裡每一幀都比對「辨識時的畫面」和「現在的畫面」平移了多少，讓標示框以 60 fps 跟著字移動。
// 只估計平移（手持晃動主要是平移），用縮小的灰階影像做由粗到細的區塊比對，每幀約 1～2 ms。

/** 追蹤用縮圖的寬度（高度依比例） */
export const THUMB_WIDTH = 160
const LEVELS = 3 // 160 → 80 → 40

export interface Level { w: number; h: number; px: Float32Array }
/** 由細到粗：levels[0] 是 THUMB_WIDTH 寬 */
export interface Pyramid { levels: Level[] }

/** RGBA 縮圖 → 灰階金字塔。每層減去平均亮度，曝光改變時比對也不受影響。 */
export function pyramid(data: Uint8ClampedArray, w: number, h: number): Pyramid {
  const base = new Float32Array(w * h)
  for (let i = 0; i < w * h; i++) base[i] = (77 * data[4 * i] + 150 * data[4 * i + 1] + 29 * data[4 * i + 2]) / 256
  const levels: Level[] = [{ w, h, px: base }]
  for (let k = 1; k < LEVELS; k++) {
    const prev = levels[k - 1]
    const lw = prev.w >> 1, lh = prev.h >> 1
    const px = new Float32Array(lw * lh)
    for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) {
      const i = 2 * y * prev.w + 2 * x
      px[y * lw + x] = (prev.px[i] + prev.px[i + 1] + prev.px[i + prev.w] + prev.px[i + prev.w + 1]) / 4
    }
    levels.push({ w: lw, h: lh, px })
  }
  for (const l of levels) {
    let mean = 0
    for (const v of l.px) mean += v
    mean /= l.px.length
    for (let i = 0; i < l.px.length; i++) l.px[i] -= mean
  }
  return { levels }
}

/** 位移 (dx, dy) 時的平均差異（只算重疊部分）；重疊太少回傳 Infinity。 */
function cost(a: Level, b: Level, dx: number, dy: number): number {
  const x0 = Math.max(0, -dx), x1 = Math.min(a.w, b.w - dx)
  const y0 = Math.max(0, -dy), y1 = Math.min(a.h, b.h - dy)
  if ((x1 - x0) * (y1 - y0) < 0.4 * a.w * a.h) return Infinity
  let sum = 0
  for (let y = y0; y < y1; y++) {
    const ra = y * a.w, rb = (y + dy) * b.w + dx
    for (let x = x0; x < x1; x++) sum += Math.abs(a.px[ra + x] - b.px[rb + x])
  }
  return sum / ((x1 - x0) * (y1 - y0))
}

/**
 * 估計 from → to 的平移：from 中位於 p 的東西，在 to 中位於 p + (dx, dy)。
 * 單位是 levels[0]（THUMB_WIDTH 寬縮圖）的像素，可為小數。
 * maxShift：最大可追蹤的位移，佔畫面寬度的比例。
 */
export function estimateShift(from: Pyramid, to: Pyramid, maxShift = 0.2): { dx: number; dy: number } {
  const top = LEVELS - 1
  const coarse = from.levels[top]
  const r = Math.ceil(maxShift * coarse.w)
  let bx = 0, by = 0, best = Infinity
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
    const c = cost(coarse, to.levels[top], dx, dy)
    if (c < best) { best = c; bx = dx; by = dy }
  }
  // 逐層放大，每層只在上一層結果附近 ±1 微調
  for (let k = top - 1; k >= 0; k--) {
    bx *= 2; by *= 2
    const a = from.levels[k], b = to.levels[k]
    let nx = bx, ny = by
    best = Infinity
    for (let dy = by - 1; dy <= by + 1; dy++) for (let dx = bx - 1; dx <= bx + 1; dx++) {
      const c = cost(a, b, dx, dy)
      if (c < best) { best = c; nx = dx; ny = dy }
    }
    bx = nx; by = ny
  }
  // 拋物線內插求小數位移，標示框才不會一格一格跳
  const a = from.levels[0], b = to.levels[0]
  const sub = (cm: number, c0: number, cp: number) => {
    const d = cm - 2 * c0 + cp
    return d > 0 && Number.isFinite(d) ? Math.max(-0.5, Math.min(0.5, (cm - cp) / (2 * d))) : 0
  }
  const c0 = cost(a, b, bx, by)
  return {
    dx: bx + sub(cost(a, b, bx - 1, by), c0, cost(a, b, bx + 1, by)),
    dy: by + sub(cost(a, b, bx, by - 1), c0, cost(a, b, bx, by + 1)),
  }
}
