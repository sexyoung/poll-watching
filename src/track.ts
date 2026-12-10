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

/** 從辨識影格直接對齊當前影格；旋轉中心是整幅影像中心，避免逐幀累積漂移。 */
export function estimateMotion(from: Pyramid, to: Pyramid) {
  const shift = estimateShift(from, to)
  const a = from.levels[1], b = to.levels[1]
  if (a.w !== b.w || a.h !== b.h) return { dx: 0, dy: 0, angle: 0 }
  const cx = (a.w - 1) / 2, cy = (a.h - 1) / 2
  // 固定取樣點，略過無紋理區。亮度在目標影格做雙線性取樣，移動不到一個像素也可比對。
  const points: number[] = []
  for (let y = 2; y < a.h - 2; y += 3) for (let x = 2; x < a.w - 2; x += 3) {
    const i = y * a.w + x
    // 局部墨跡與邊緣能定位紙面；大面積同色的手掌不能。
    const surround = (a.px[i-2] + a.px[i+2] + a.px[i-2*a.w] + a.px[i+2*a.w]) / 4
    const edge = Math.abs(a.px[i-1] - a.px[i+1]) + Math.abs(a.px[i-a.w] - a.px[i+a.w])
    if (surround - a.px[i] > 5 || edge >= 6) points.push(i)
  }
  if (points.length < 12) return { dx: 0, dy: 0, angle: 0 }
  function error(dx: number, dy: number, angle: number) {
    const c = Math.cos(angle), s = Math.sin(angle)
    let sum = 0, used = 0
    for (const i of points) {
      const x = i % a.w - cx, y = Math.floor(i / a.w) - cy
      const u = cx + dx + c*x - s*y, v = cy + dy + s*x + c*y
      if (u < 0 || v < 0 || u >= b.w-1 || v >= b.h-1) continue
      const ix = Math.floor(u), iy = Math.floor(v), j = iy*b.w + ix
      const fx = u-ix, fy = v-iy
      const val = (1-fy)*((1-fx)*b.px[j] + fx*b.px[j+1]) + fy*((1-fx)*b.px[j+b.w] + fx*b.px[j+b.w+1])
      sum += Math.min(60, Math.abs(a.px[i] - val))
      used++
    }
    return used >= points.length * 0.65 ? sum / used : Infinity
  }
  let dx = shift.dx / 2, dy = shift.dy / 2, angle = 0
  let best = error(dx, dy, angle)
  // 大幅轉動時，單純平移的起點可能鎖到相鄰格線，也從畫面中心試一次。
  for (const theta of [-4, 0, 4]) for (const x of [-2, 0, 2]) for (const y of [-2, 0, 2]) {
    const radians = theta * Math.PI / 180
    const score = error(x, y, radians)
    if (score < best) { best = score; angle = radians; dx = x; dy = y }
  }
  for (const step of [4, 2, 1, 0.5]) {
    const baseX = dx, baseY = dy, baseAngle = angle
    for (const da of [-1, 0, 1]) for (const sy of [-1, 0, 1]) for (const sx of [-1, 0, 1]) {
      const x = baseX + sx*step/2, y = baseY + sy*step/2, theta = baseAngle + da*step*Math.PI/180
      const score = error(x, y, theta)
      if (score < best) { best = score; dx = x; dy = y; angle = theta }
    }
  }
  return { dx: dx * 2, dy: dy * 2, angle }
}

// 在字本身的縮圖上核對位移。相機的整體移動只是搜尋起點，手掌遮住字時暫停畫框。
export function locateGlyph(from: Level, to: Level, x: number, y: number, width: number, height: number,
  predictedX: number, predictedY: number, minimumScore = 0.65) {
  if (from.w !== to.w || from.h !== to.h) return null
  const rx = Math.max(2, Math.ceil(width / 2)), ry = Math.max(2, Math.ceil(height / 2))
  const samples: { x: number; y: number; value: number }[] = []
  let sum = 0, square = 0
  for (let j = Math.max(0, Math.round(y) - ry); j <= Math.min(from.h - 1, Math.round(y) + ry); j += Math.max(1, Math.floor(ry / 9))) {
    for (let i = Math.max(0, Math.round(x) - rx); i <= Math.min(from.w - 1, Math.round(x) + rx); i += Math.max(1, Math.floor(rx / 9))) {
      const value = from.px[j * from.w + i]
      samples.push({ x: i, y: j, value })
      sum += value
      square += value * value
    }
  }
  const n = samples.length
  const variance = square - sum * sum / n
  if (!n || variance < 9 * n) return null
  let best = minimumScore, match = null
  for (const [cx, cy] of [[0, 0], [Math.round(predictedX), Math.round(predictedY)]]) {
    for (let dy = cy - 2; dy <= cy + 2; dy++) for (let dx = cx - 2; dx <= cx + 2; dx++) {
      const first = samples[0], last = samples[n - 1]
      if (first.x + dx < 0 || first.y + dy < 0 || last.x + dx >= to.w || last.y + dy >= to.h) continue
      let total = 0, energy = 0, product = 0
      for (const p of samples) {
        const v = to.px[(p.y + dy) * to.w + p.x + dx]
        total += v; energy += v * v; product += v * p.value
      }
      const targetVariance = energy - total * total / n
      if (targetVariance < 9 * n) continue
      const score = (product - sum * total / n) / Math.sqrt(variance * targetVariance)
      if (score > best) { best = score; match = { dx, dy } }
    }
  }
  return match
}

/** 手遮到一側時，兩塊仍可見的筆跡須各自對到相同位移。 */
export function locateCompleteGlyph(from: Level, to: Level, x: number, y: number, w: number, h: number,
  dx: number, dy: number) {
  const whole = locateGlyph(from, to, x, y, w, h, dx, dy, 0.82)
  if (whole || w < 8 || h < 8) return whole
  const votes = []
  for (const sy of [-1, 1]) for (const sx of [-1, 1]) {
    const match = locateGlyph(from, to, x + sx * w / 4, y + sy * h / 4, w / 2, h / 2, dx, dy, 0.82)
    if (!match) continue
    for (const prev of votes) {
      if (Math.hypot(match.dx - prev.dx, match.dy - prev.dy) <= 1.5) {
        return { dx: (match.dx + prev.dx) / 2, dy: (match.dy + prev.dy) / 2 }
      }
    }
    votes.push(match)
  }
  return null
}

// 完整字是否顯示由辨識追蹤決定；逐幀對位只更新綠框的位置。
export class OverlayAnchors {
  private anchors = new Map<number, { x: number; y: number; expires: number; level?: Level; recovered?: { x: number; y: number } }>()

  prune(now: number) {
    for (const [id, point] of this.anchors) if (now > point.expires) this.anchors.delete(id)
  }

  position(id: number | undefined, now: number, predictedX: number, predictedY: number,
    matched: { x: number; y: number } | null, tolerance: number, complete = false,
    preview?: { level: Level; scale: number; w: number; h: number; center?: { x: number; y: number } }) {
    if (matched) {
      if (id !== undefined) this.anchors.set(id, { ...matched, expires: now + (complete ? 900 : 250), level: complete ? preview?.level : undefined })
      return matched
    }
    const last = id === undefined ? undefined : this.anchors.get(id)
    const scanned = preview?.center ?? { x: predictedX, y: predictedY }
    if (!last || now > last.expires) return complete ? scanned : null
    if (complete && preview && last.level) {
      const { level, scale, w, h } = preview
      const shift = locateCompleteGlyph(last.level, level, last.x / scale, last.y / scale, w / scale, h / scale,
        (predictedX - last.x) / scale, (predictedY - last.y) / scale)
      if (shift) {
        last.recovered = { x: last.x + shift.dx * scale, y: last.y + shift.dy * scale }
        return last.recovered
      }
    }
    if (complete) {
      const held = last.recovered ?? last
      // 新掃描若已在另一處找到這個字，就採用該位置；手部造成的預測位移不會拉走舊框。
      if (preview?.center && Math.hypot(scanned.x - held.x, scanned.y - held.y) > Math.min(preview.w, preview.h) / 2) return scanned
      return held
    }
    return Math.hypot(last.x - predictedX, last.y - predictedY) <= tolerance ? last : null
  }
}
