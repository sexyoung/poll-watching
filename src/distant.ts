// 在亮底的小字區找連通墨跡，用字旁的紙色與筆寬重新辨識，避免桌面、
// 鍵盤或大字決定整幅畫面的對比門檻。回傳座標與輸入影像相同。
import { readTallies, type Box, type Glyph } from './vision.ts'

export function distantGlyphs(data: Uint8ClampedArray, w: number, h: number, valid?: Uint8Array): Glyph[] {
  const mask = new Uint8Array(w * h)
  const light = (i: number) => data[4 * i] // 紅格線通常比黑色筆跡亮
  for (let y = 5; y < h - 5; y++)
    for (let x = 5; x < w - 5; x++) {
      const i = y * w + x,
        v = light(i)
      const paper = (light(i - 5) + light(i + 5) + light(i - 5 * w) + light(i + 5 * w)) / 4
      if ((!valid || valid[i]) && paper > 125 && paper - v > 18) mask[i] = 1
    }
  const queue = new Int32Array(w * h)
  const boxes: Box[] = []
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start]) continue
    let head = 0,
      tail = 1,
      x0 = w,
      y0 = h,
      x1 = 0,
      y1 = 0
    queue[0] = start
    mask[start] = 0
    while (head < tail) {
      const i = queue[head++],
        x = i % w,
        y = Math.floor(i / w)
      x0 = Math.min(x0, x)
      x1 = Math.max(x1, x)
      y0 = Math.min(y0, y)
      y1 = Math.max(y1, y)
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const j = i + dy * w + dx
          if (mask[j]) {
            mask[j] = 0
            queue[tail++] = j
          }
        }
    }
    const width = x1 - x0 + 1,
      height = y1 - y0 + 1
    if (
      width < 10 ||
      height < 8 ||
      width > 48 ||
      height > 48 ||
      width < 0.55 * height ||
      width > 2 * height ||
      tail < width * height * 0.14 ||
      tail > width * height * 0.75
    )
      continue
    boxes.push({ x0, y0, x1, y1 })
  }
  const found: Glyph[] = []
  for (const vertical of [false, true]) {
    const used = new Set<Box>()
    for (const seed of boxes) {
      if (used.has(seed)) continue
      const width = seed.x1 - seed.x0,
        height = seed.y1 - seed.y0
      const row = boxes.filter(
        (b) =>
          Math.abs(b.y0 - seed.y0) < (vertical ? 10 : 0.45) * height &&
          Math.abs(b.y1 - b.y0 - height) < 0.5 * height &&
          Math.abs(b.x1 - b.x0 - width) < 0.6 * width &&
          Math.abs(b.x0 - seed.x0) < (vertical ? 0.45 : 10) * width,
      )
      if (row.length < 2) continue
      for (const b of row) used.add(b)
      const ox = Math.max(0, Math.min(...row.map((b) => b.x0)) - 2 * width)
      const oy = Math.max(0, Math.min(...row.map((b) => b.y0)) - height)
      const pw = Math.min(w, Math.max(...row.map((b) => b.x1)) + 2 * width + 1) - ox
      const ph = Math.min(h, Math.max(...row.map((b) => b.y1)) + height + 1) - oy
      const patch = new Uint8ClampedArray(pw * ph * 4)
      for (let y = 0; y < ph; y++) {
        const i = ((oy + y) * w + ox) * 4
        patch.set(data.subarray(i, i + 4 * pw), 4 * y * pw)
      }
      const glyphs = readTallies(patch, pw, ph).glyphs.filter(
        (g) =>
          g.valid &&
          g.count === 5 &&
          (vertical
            ? Math.abs(g.x0 + ox - seed.x0) < width * 0.5
            : Math.abs(g.y0 + oy - seed.y0) < height * 0.5),
      )
      if (glyphs.length < 2) continue
      const move = <T extends Box>(b: T) => ({
        ...b,
        x0: b.x0 + ox,
        y0: b.y0 + oy,
        x1: b.x1 + ox,
        y1: b.y1 + oy,
      })
      for (const g of glyphs) {
        if (valid && !valid[Math.round((g.y0 + g.y1) / 2 + oy) * w + Math.round((g.x0 + g.x1) / 2 + ox)])
          continue
        const b = move(g)
        if (!found.some((o) => Math.abs(o.x0 - b.x0) < width / 2 && Math.abs(o.y0 - b.y0) < height / 2))
          found.push({ ...b, strokes: g.strokes.map(move) })
      }
    }
  }
  return found
}

export interface DetailFrame {
  data: Uint8ClampedArray
  width: number
  height: number
}
