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
  const compact = count === 2 || count === 3
  const mediumWhite = count >= 4 && count < 10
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
      if (yellow && r >= 145 && g >= 139 && r - b > 21 && g - b > (compact ? 35 : 17) && Math.abs(r - g) < (compact ? 36 : 21)) yellow[y * w + x] = 1
      else if (white && Math.min(r, g, b) > (mediumWhite ? 192 : 220) && Math.max(r, g, b) - Math.min(r, g, b) < 30) white[y * w + x] = 1
      else if (pink && r > 160 && g > 100 && b > 105 && r - g > (compact ? 18 : 24) && r - b > (compact ? 8 : 14) && Math.abs(g - b) < 32)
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
        bw < bh * (compact ? 0.72 : 1.22) ||
        bw > bh * 7.5 ||
        box.pixels < bw * bh * (compact ? 0.35 : 0.46) ||
        box.pixels < 270 ||
        bw > w * 0.95
      )
        continue
      const region = { tint: color, x: box.x0 * step, y: box.y0 * step, w: bw * step, h: bh * step }
      if (count === 6 && color === 'yellow' && (bw > bh * 3.5 || !printedYellow(data, width, region))) continue
      result.push(region)
    }
  }
  // With a grey ceiling behind grey paper, dropping the white threshold
  // connects the ballot to the entire ceiling. Use the printed seal instead.
  // Do not use the legacy portrait fit, its predictions or any reference boxes.
  if (white && count >= 10) {
    for (const { seal, unit, partial } of seals ?? paperSeals(data, width, height)) {
      if (partial) continue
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

// A strip on the tally board can have the same colour and aspect ratio
// as a distant paper. Look for the seal or repeated local dark strokes.
// Do not require a voting mark: a blank ballot still has printed columns.
function printedYellow(data: Pixels, width: number, box: Rect) {
  const { x, y, w, h } = box
  let red = 0, bands = 0
  const step = Math.max(1, Math.floor(w / 80))
  const delta = Math.max(2, Math.round(w / 34)) * 4
  const clipped = x <= step || x + w >= width - step
  for (let v = Math.floor(h * .16); v < h * .8; v += step) {
    for (let u = Math.ceil(w * .05); u < w * .94; u += step) {
      const k = ((y + v) * width + x + u) * 4, g = data[k + 1]
      if (u < w * .34) {
        if (data[k] - g > 38 && g > 50 && g - data[k + 2] > 8) red++
      } else if (Math.min(data[k - delta + 1], data[k + delta + 1]) - g > 12) {
        // One bit per pair of columns on the six-column face.
        bands |= 1 << Math.floor((u / w - .34) / .2)
      }
    }
    // At the edge of the frame, an arm in front of a plain yellow strip
    // can mimic the red seal. Require some print on the visible face too.
    if (bands === 0b111 || (red >= 4 && (!clipped || bands !== 0))) return true
  }
  return false
}

// Distant yellow paper can be almost white under the lights. Keep small
// connected regions, including slanted sheets, for a separate CNN pass.
// Scan just past the display line so it cannot truncate a valid outline.
export function smallYellowProposals(data: Pixels, width: number, height: number, zone: number): Proposal[] {
  const w = width >> 1
  const h = Math.min(height >> 1, Math.ceil((zone * height + 86) / 2))
  const mask = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * width + x) * 8
      const r = data[i], g = data[i + 1], b = data[i + 2]
      if (r > 134 && g > 125 && g - b > 22 && r - b > 24 && Math.abs(r - g) < 32)
        mask[y * w + x] = 1
    }
  }
  const boxes: Proposal[] = []
  const fits = (bw: number, bh: number, pixels: number) =>
    bw >= 28 && bw <= 112 && bh >= 13 && bh <= 86 && bw >= bh && bw <= bh * 3.1 && pixels >= Math.max(190, bw * bh * .34)
  const accept = (c: { x0: number; y0: number; x1: number; y1: number }) => {
    if (c.y0 + c.y1 + 1 > height * zone) return
    const box = { tint: 'yellow' as const, x: c.x0 * 2, y: c.y0 * 2, w: (c.x1 - c.x0 + 1) * 2, h: (c.y1 - c.y0 + 1) * 2 }
    if (printedYellow(data, width, box)) boxes.push(box)
  }
  const joined = new Uint8Array(w * h)
  let anyJoined = false
  for (const c of components(mask, w, h)) {
    const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1
    if (fits(bw, bh, c.pixels)) accept(c)
    else if (bw >= 28 && bh >= 13 && c.pixels >= 190) {
      // A held ballot can touch a thin yellow strip behind it, such as the
      // top rail of a blackboard. Keep only this oversized region for the
      // erosion below, so ballots that already fit are never changed.
      for (let y = c.y0; y <= c.y1; y++)
        for (let x = c.x0; x <= c.x1; x++) joined[y * w + x] = mask[y * w + x]
      anyJoined = true
    }
  }
  if (anyJoined) {
    // Erode along one axis only, so the printed column lines of the ballot
    // never fragment it. Vertical erosion cuts a horizontal bridge up to four
    // half-scale pixels thick; only if that finds nothing is the other axis
    // tried. Grow the box back by the same margin and recount the original
    // mask, so the fill test is unchanged.
    const r = 2
    for (const [dx, dy] of [[0, w], [1, 0]]) {
      const step = dx + dy
      const core = new Uint8Array(w * h)
      for (let y = dy ? r : 0; y < h - (dy ? r : 0); y++)
        for (let x = dx ? r : 0; x < w - (dx ? r : 0); x++) {
          const k = y * w + x
          let keep = joined[k]
          for (let n = 1; keep && n <= r; n++) keep = joined[k - n * step] & joined[k + n * step]
          core[k] = keep
        }
      const before = boxes.length
      for (const c of components(core, w, h)) {
        const g = {
          x0: Math.max(0, c.x0 - (dx ? r : 0)), y0: Math.max(0, c.y0 - (dy ? r : 0)),
          x1: Math.min(w - 1, c.x1 + (dx ? r : 0)), y1: Math.min(h - 1, c.y1 + (dy ? r : 0)),
        }
        let pixels = 0
        for (let y = g.y0; y <= g.y1; y++) for (let x = g.x0; x <= g.x1; x++) pixels += mask[y * w + x]
        if (fits(g.x1 - g.x0 + 1, g.y1 - g.y0 + 1, pixels)) accept(g)
      }
      if (boxes.length > before) break
    }
  }
  return boxes.sort((a, b) => b.w * b.h - a.w * a.h).slice(0, 4)
}
