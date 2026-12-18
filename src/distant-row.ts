import { components } from './vision.ts'
import type { ColumnReading } from './ballot-columns.ts'
import type { Quad } from './sheet'

import { distantScores } from './distant-model.ts'
import { portraitGrid, type Detection } from './ballot-detector.ts'

// Six portrait columns, with the seal to their left. The sampling origin
// follows each column's paper edge independently of the outline.
export function distantRow(data: Uint8Array | Uint8ClampedArray, width: number, height: number, det: Detection, multiScale = false) {
  const [tl, tr, br, bl] = det.corners
  const unit = (tr.x - tl.x + br.x - bl.x) / (2 * 9.35)
  const aspect = (bl.y - tl.y + br.y - tr.y) / (2 * unit)
  if (det.box.tint !== 'yellow' || unit < 6 || (!multiScale && unit > 30) || aspect < 3.1 || aspect > 7.2) return
  const grid = portraitGrid(data, width, height, det, 6, unit, true)
  if (!grid) return
  const { centers, p, hits, contrast, sealed } = grid
  const cells = new Uint8Array(6 * 144)
  let paper = 0
  for (let j = 0; j < 6; j++) {
    const c = centers[j]
    for (let i = 0; i < 144; i++) {
      const u = (((i % 12) - 5.5) * p) / 12,
        v = ((((i / 12) | 0) - 5.5) * p) / 12
      const x = c.x + u + v * c.shear,
        y = c.y + v + u * c.slope
      if (!(x >= 0 && x < width - 1 && y >= 0 && y < height - 1)) continue
      const a = x % 1,
        b = y % 1,
        k = ((y | 0) * width + (x | 0)) * 4 + 1,
        m = k + width * 4
      const g = data[k]
      if (g > 115 && g - data[k + 1] > 11 && Math.abs(data[k - 1] - g) < 38) paper++
      cells[j * 144 + i] = Math.round(
        (g * (1 - a) + data[k + 4] * a) * (1 - b) + (data[m] * (1 - a) + data[m + 4] * a) * b,
      )
    }
  }
  if (paper < 0.65 * cells.length) return
  return {
    cells,
    pitch: p,
    quality: contrast + hits * 4 + (sealed ? 10 : 0) + (30 * paper) / cells.length,
    sealed,
  }
}

// A tilted sheet and a horizontal stack can be in the same frame. Fit a
// rotated rectangle to the yellow region, then require the printed face.
// Search only inside the configured station, never count a second sheet.
function* outlines(data: Uint8Array | Uint8ClampedArray, width: number, height: number, zone: number, multiScale: boolean) {
  const w = width >> 1,
    h = Math.floor((height * zone) / 2)
  const mask = new Uint8Array(w * h),
    labels = new Int32Array(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = 8 * (y * width + x),
        g = data[i + 1]
      if (g > 122 && data[i] > 132 && g - data[i + 2] > 24 && Math.abs(data[i] - g) < 30) mask[y * w + x] = 1
    }
  for (const [j, b] of components(mask, w, h, labels).entries()) {
    const box = {
      x: 2 * b.x0,
      y: 2 * b.y0,
      w: 2 * (b.x1 - b.x0 + 1),
      h: 2 * (b.y1 - b.y0 + 1),
      tint: 'yellow' as const,
    }
    if (
      box.w < 50 ||
      (!multiScale && box.w > 305) ||
      box.h < 21 ||
      box.h > box.w ||
      b.pixels < 200 ||
      b.pixels < 0.08 * box.w * box.h
    )
      continue
    const rim = []
    for (let x = b.x0; x <= b.x1; x++) {
      let lo = b.y0,
        hi = b.y1
      while (lo <= hi && labels[lo * w + x] !== j + 1) lo++
      while (hi > lo && labels[hi * w + x] !== j + 1) hi--
      if (lo <= hi) rim.push({ x: 2 * x, y: 2 * lo }, { x: 2 * x, y: 2 * hi })
    }
    let area = Infinity,
      corners: Quad | undefined
    for (let angle = -42; angle <= 42; angle += 3) {
      const c = Math.cos((angle * Math.PI) / 180),
        s = Math.sin((angle * Math.PI) / 180)
      let l = Infinity,
        t = Infinity,
        r = -Infinity,
        bottom = -Infinity
      for (const v of rim) {
        const u = v.x * c + v.y * s,
          a = v.y * c - v.x * s
        l = Math.min(l, u)
        r = Math.max(r, u)
        t = Math.min(t, a)
        bottom = Math.max(bottom, a)
      }
      const size = (r - l) * (bottom - t)
      if (size >= area) continue
      area = size
      const pos = (u: number, v: number) => ({ x: u * c - v * s, y: u * s + v * c })
      corners = [pos(l, t), pos(r, t), pos(r, bottom), pos(l, bottom)]
    }
    if (corners && b.pixels * 4 > area * 0.52) yield { box, corners, confidence: 0 }
  }
}

export function sampleRow(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  zone: number,
  reading: ColumnReading,
  multiScale = false,
) {
  if (!reading.present || !reading.bounds) return
  if (reading.detection) {
    const box = { ...reading.bounds, tint: 'yellow' as const }
    const found = distantRow(data, width, height, { ...reading.detection, box }, multiScale)
    if (found?.sealed) return { ...found, box }
  }
  let best
  for (const det of outlines(data, width, height, zone, multiScale)) {
    const row = distantRow(data, width, height, det, multiScale)
    if (!row?.sealed) continue
    if (!best || row.quality > best.quality) best = { ...row, box: det.box }
  }
  return best
}

// Keep the motion window independent of the stamp band. A partially
// lowered sheet can establish motion, but contributes no vote or overlay.
export function measureLift(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  zone: number,
  raisedZone: number,
  reading: ColumnReading,
) {
  const row = sampleRow(data, width, height, zone, reading)
  reading.distant = null
  // The ink classifier may have seen a different rectangle.
  reading.ink = undefined
  if (!row || row.box.y + row.box.h / 2 > raisedZone * height) return
  reading.distant = { pitch: row.pitch, quality: row.quality, scores: distantScores(row.cells) }
  reading.raisedBox = row.box
  return row
}
