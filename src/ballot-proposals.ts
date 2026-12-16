import { paperSeals, type PaperSeal } from './ballot-long.ts'
import { components } from './vision.ts'
import type { Rect } from './geometry'

type Pixels = Uint8ClampedArray | Uint8Array
export type Tint = 'yellow' | 'white' | 'pink'
export interface Proposal extends Rect {
  tint: Tint
}
export const PATCH_WIDTH = 64
export const PATCH_HEIGHT = 40

// Recall first. The trained detector sees surrounding context and rejects
// folded sheets, tally boards, boxes and other similarly coloured objects.
export function proposals(
  data: Pixels,
  width: number,
  height: number,
  zone: number,
  tint?: Tint,
  count = 0,
  seals?: PaperSeal[],
) {
  const step = Math.max(1, Math.round(Math.max(width, height) / 600))
  const w = Math.floor(width / step),
    h = Math.floor(height / step)
  const colors: Tint[] = tint ? [tint] : ['yellow', 'white', 'pink']
  const masks: Partial<Record<Tint, Uint8Array>> = {}
  for (const color of colors) masks[color] = new Uint8Array(w * h)
  const { yellow, white, pink } = masks
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * width + x) * step * 4,
        r = data[i],
        g = data[i + 1],
        b = data[i + 2]
      if (yellow && r >= 145 && g >= 139 && r - b > 21 && g - b > 17 && Math.abs(r - g) < 21) yellow[y * w + x] = 1
      else if (white && Math.min(r, g, b) > 220 && Math.max(r, g, b) - Math.min(r, g, b) < 30) white[y * w + x] = 1
      else if (pink && r > 160 && g > 100 && b > 105 && r - g > 24 && r - b > 14 && Math.abs(g - b) < 32)
        pink[y * w + x] = 1
    }
  const result: Proposal[] = []
  for (const color of colors) {
    for (const box of components(masks[color]!, w, h)) {
      const bw = box.x1 - box.x0 + 1,
        bh = box.y1 - box.y0 + 1
      if (
        ((box.y1 + box.y0) * step) / 2 > height * zone ||
        bw < 30 ||
        bh < 9 ||
        bw < bh * 1.22 ||
        bw > bh * 7.5 ||
        box.pixels < bw * bh * 0.46 ||
        box.pixels < 270 ||
        bw > w * 0.95
      )
        continue
      result.push({ tint: color, x: box.x0 * step, y: box.y0 * step, w: bw * step, h: bh * step })
    }
  }
  // With a grey ceiling behind grey paper, dropping the white threshold
  // connects the ballot to the entire ceiling. Use the printed seal instead.
  // Do not use the legacy portrait fit, its predictions or any reference boxes.
  if (white && count >= 10) {
    for (const { seal, unit } of seals ?? paperSeals(data, width, height)) {
      const pitch = unit * 1.04
      const left = Math.max(0, Math.round(seal.x - 1.2 * pitch))
      const top = Math.max(0, Math.round(seal.y - 2.4 * pitch))
      const right = Math.min(width, Math.round(seal.x + (count + 1.6) * pitch))
      const bottom = Math.min(height, Math.round(seal.y + 2.4 * pitch))
      if ((bottom + top) / 2 > zone * height || right - left < pitch * count * 0.8 || bottom - top < pitch * 3)
        continue
      // A sparse grid tests neutral paper, including underexposed whites,
      // without merging the sheet with similarly coloured background pixels.
      let neutral = 0
      for (let j = 1; j <= 4; j++)
        for (let k = 1; k <= 10; k++) {
          const x = Math.floor(left + ((right - left) * k) / 11)
          const y = Math.floor(top + ((bottom - top) * j) / 5)
          const i = (y * width + x) * 4
          const r = data[i],
            g = data[i + 1],
            b = data[i + 2]
          if (g > 125 && Math.max(r, g, b) - Math.min(r, g, b) < 35) neutral++
        }
      if (neutral >= 24) result.push({ tint: 'white', x: left, y: top, w: right - left, h: bottom - top })
    }
  }
  return result
    .sort((a, b) => Number(b.tint === 'yellow') - Number(a.tint === 'yellow') || b.w * b.h - a.w * a.h)
    .slice(0, 12)
}

// RGB planes. The inner 48 × 24 region is the proposal, with a margin
// around it so a clipped or slightly skewed ballot can be recovered.
export function patch(data: Pixels, width: number, height: number, box: Rect) {
  const plane = PATCH_WIDTH * PATCH_HEIGHT
  const rgb = new Uint8Array(3 * plane)
  for (let y = 0; y < PATCH_HEIGHT; y++) {
    const v = Math.max(0, Math.min(height - 1, Math.floor(box.y + (box.h * (y - 7.5)) / 24)))
    for (let x = 0; x < PATCH_WIDTH; x++) {
      const u = Math.max(0, Math.min(width - 1, Math.floor(box.x + (box.w * (x - 7.5)) / 48)))
      const p = (v * width + u) * 4,
        k = y * PATCH_WIDTH + x
      rgb[k] = data[p]
      rgb[k + plane] = data[p + 1]
      rgb[k + plane * 2] = data[p + 2]
    }
  }
  return rgb
}
