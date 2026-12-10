// 藍色原子筆的細線兩側都看得到紙。先找這些像素，再把交叉點附近的同色墨跡接回。
import { components, readTallies, type Glyph } from './vision.ts'

export function blueInkGlyphs(data: Uint8ClampedArray, w: number, h: number, valid?: Uint8Array): Glyph[] {
  const thin = new Uint8Array(w * h)
  const blue = (p: number) => data[p + 2] - Math.max(data[p], data[p + 1]) > 12
  const paper = (p: number, red: number) => data[p] > Math.max(125, red + 15) && !blue(p)
  let seeds = 0
  for (let y = 4; y < h - 4; y++) for (let x = 4; x < w - 4; x++) {
    const i = y * w + x, p = 4 * i
    if ((valid && !valid[i]) || !blue(p)) continue
    const red = data[p]
    if ((paper(p - 16, red) && paper(p + 16, red)) ||
        (paper(p - 16 * w, red) && paper(p + 16 * w, red))) {
      thin[i] = 1
      seeds++
    }
  }
  if (seeds < 12) return []
  const mask = new Uint8ClampedArray(data.length).fill(255)
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const i = y * w + x, p = 4 * i
    if ((valid && !valid[i]) || !blue(p)) continue
    if (thin[i] || thin[i - 2] || thin[i + 2] || thin[i - 2*w] || thin[i + 2*w]) {
      mask[p] = mask[p + 1] = mask[p + 2] = 0
    }
  }
  return readTallies(mask, w, h).glyphs.filter(g => {
    if (!g.valid) return false
    const top = g.strokes.filter(s => s.orientation === 'h').sort((a, b) => a.y0 - b.y0)[0]
    return top && top.length >= Math.max(10, 0.035 * Math.min(w, h)) &&
      top.length >= 5 * top.pixels / top.length
  })
}

// 第一筆尚在書寫時，淡墨可能只有一兩個像素厚。沿紙面找兩側留白、帶藍墨的單橫。
function firstBlueStroke(data: Uint8ClampedArray, width: number, height: number): Glyph | null {
  const minimum = Math.max(12, 0.035 * Math.min(width, height))
  let best: { x0: number; x1: number; y: number } | undefined
  for (let y = 4; y < height - 4; y++) {
    let start = 0, last = -10, darkBlue = 0, filled = 0
    for (let x = 2; x < width - 2; x++) {
      const p = (y * width + x) * 4
      const blue = data[p + 2] - Math.max(data[p], data[p + 1])
      const paper = Math.max(120, data[p] + 15)
      const above = p - 16 * width, below = p + 16 * width
      if (blue > 4 && data[above] > paper && data[below] > paper &&
          data[above + 2] - data[above] < 12 && data[below + 2] - data[below] < 12) {
        if (x - last > 3) { start = x; darkBlue = 0; filled = 0 }
        filled++
        if (blue > 14) darkBlue++
        last = x
      } else if (x - last === 3) {
        const length = last - start + 1
        if (length < minimum || length > 0.45 * width || darkBlue < 4 || filled < 0.67 * length) continue
        if (best && (Math.abs(y - best.y) > 7 || start > best.x1 || last < best.x0)) return null
        if (!best || length > best.x1 - best.x0 + 1) best = { x0: start, x1: last, y }
      }
    }
  }
  if (!best) return null
  const box = { x0: best.x0, x1: best.x1, y0: best.y - 1, y1: best.y + 1 }
  const length = box.x1 - box.x0 + 1
  return { ...box, valid: true, count: 1, clearFirstStroke: true,
    strokes: [{ ...box, orientation: 'h', length, pixels: length, darkness: length }] }
}

/** 黑色麥克筆先以深淺找完整墨跡，筆寬由實際墨跡決定。 */
export function firstPenStroke(data: Uint8ClampedArray, width: number, height: number): Glyph | null {
  const mask = new Uint8Array(width * height)
  for (let i = 0; i < mask.length; i++) {
    const p = i * 4
    const high = Math.max(data[p], data[p + 1], data[p + 2])
    if (high < 115 && high - Math.min(data[p], data[p + 1], data[p + 2]) < 36) mask[i] = 1
  }
  let first: Glyph | null = null
  for (const c of components(mask, width, height)) {
    const length = c.x1 - c.x0 + 1, heightPx = c.y1 - c.y0 + 1
    const thickness = c.pixels / length
    if (length < Math.max(14, 0.04 * Math.min(width, height)) || length > 0.55 * width ||
        thickness < 2 || length < 4 * heightPx || thickness < 0.45 * heightPx) continue
    const pad = Math.ceil(thickness / 2) + 1
    if (c.y0 < pad || c.y1 + pad >= height || c.x0 === 0 || c.x1 === width - 1) continue
    // 筆畫兩側都要看到較亮的紙面，排除深色物體的邊緣。
    const onPaper = [0.2, 0.5, 0.8].every(fraction => {
      const x = c.x0 + Math.floor(length * fraction)
      return [c.y0 - pad, c.y1 + pad].every(y => {
        const p = 4 * (y * width + x)
        return Math.min(data[p], data[p + 1], data[p + 2]) >= 145
      })
    })
    if (!onPaper) continue
    if (first) return null
    const stroke = { ...c, darkness: c.pixels, length, orientation: 'h' as const }
    first = { ...c, strokes: [stroke], count: 1, valid: true, clearFirstStroke: true }
  }
  return first ?? firstBlueStroke(data, width, height)
}
