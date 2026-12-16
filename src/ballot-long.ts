import {longStampCells,type StampReader} from './stamp-cells.ts'
import { components } from './vision.ts'
import type { Rect } from './geometry'
import type { ColumnReading } from './ballot-columns.ts'

type Pixels = Uint8Array | Uint8ClampedArray
type Point = { x: number; y: number }

type Layout = { count: number; pitch: number; first: number; rise: number }

// Learn dimensionless distances from two clear views of the first sheet.
// Never retain a vote, absolute pixel coordinates or a camera buffer.
export class LongPaperGuide {
  private pending?: Layout
  private reference?: Layout

  get calibrated() {
    return !!this.reference
  }

  reset() {
    this.reference = this.pending = undefined
  }

  forCount(count: number) {
    if ((this.reference ?? this.pending)?.count !== count) this.reset()
    return this.reference
  }

  observe(seal: Point, row: Point[], unit: number) {
    if (this.reference) return
    const count = row.length
    const pitch = (row[count - 1].x - row[0].x) / (count - 1)
    const first = (row[0].x - seal.x) / pitch
    const rise = (seal.y - row[0].y) / pitch
    const sample = { count, pitch: pitch / unit, first, rise }
    const prev = this.pending
    if (
      prev &&
      prev.count === count &&
      Math.abs(prev.first - first) < 0.18 &&
      Math.abs(prev.pitch - sample.pitch) < 0.12 &&
      Math.abs(prev.rise - rise) < 0.2
    ) {
      this.reference = {
        count,
        pitch: (prev.pitch + sample.pitch) / 2,
        first: (prev.first + first) / 2,
        rise: (prev.rise + rise) / 2,
      }
    }
    this.pending = sample
  }
}

function portraitTops(
  data: Pixels,
  w: number,
  left: number,
  top: number,
  width: number,
  height: number,
  unit: number,
) {
  const mask = new Uint8Array(width * height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) mask[y * width + x] = +(data[((top + y) * w + left + x) * 4 + 1] < 160)
  const heads: Point[] = []
  for (const c of components(mask, width, height)) {
    const bw = c.x1 - c.x0 + 1,
      bh = c.y1 - c.y0 + 1
    if (
      bw < unit * 0.22 ||
      bw > unit * 0.96 ||
      bh < unit * 0.24 ||
      bh > unit * 1.06 ||
      c.pixels < unit * unit * 0.045
    )
      continue
    heads.push({ x: left + (c.x0 + c.x1) / 2, y: top + c.y0 })
  }
  heads.sort((a, b) => a.x - b.x)
  return heads
}

// A pan or an obscured seal can break the full row while the paper is still
// raised. A partial run can only keep a presentation alive, never vote.
export function stillRaised(data: Pixels, w: number, h: number, bounds: Rect, pitch: number) {
  const left = Math.max(0, Math.floor(bounds.x - bounds.w * 0.45))
  const right = Math.min(w, Math.ceil(bounds.x + bounds.w * 1.45))
  const top = Math.max(0, Math.floor(bounds.y - pitch * 2))
  const bottom = Math.min(h, Math.ceil(bounds.y + bounds.h + pitch))
  const heads = portraitTops(data, w, left, top, right - left, bottom - top, pitch).filter(({ x, y }) => {
    const v = Math.round(y - pitch * 0.7)
    if (v < 0) return false
    const i = (v * w + Math.round(x)) * 4
    const g = data[i + 1]
    return g > 145 && Math.abs(data[i] - g) < 28 && Math.abs(data[i + 2] - g) < 30
  })
  // Follow five evenly spaced portraits, allowing a changing local slope.
  const runs = new Uint8Array(heads.length).fill(1)
  for (let i = 0; i < heads.length; i++) {
    for (let j = i - 1; j >= 0; j--) {
      const dx = heads[i].x - heads[j].x
      if (dx > pitch * 1.26) break
      if (dx < pitch * 0.74 || Math.abs(heads[i].y - heads[j].y) > pitch * 0.36) continue
      runs[i] = Math.max(runs[i], runs[j] + 1)
      if (runs[i] >= 5) return true
    }
  }
  return false
}

// On a distant ballot the digits can be only four pixels tall. Fit the tops
// of the portraits, which are larger and spaced one column apart.
function portraits(
  data: Pixels,
  w: number,
  h: number,
  seal: Point,
  unit: number,
  count: number,
  reference?: Layout,
) {
  const expected = unit * (reference?.pitch ?? 1)
  const left = Math.floor(seal.x + unit)
  const top = Math.max(0, Math.floor(seal.y - unit * (1.6 + count * 0.27)))
  const width = Math.min(w - left, Math.ceil(unit * (count + 2) * 1.35))
  const height = Math.min(h - top, Math.ceil(seal.y + unit * (0.8 + count * 0.27)) - top)
  if (width < unit * count * 0.72 || height <= 0) return
  const heads = portraitTops(data, w, left, top, width, height, unit)
  let best: { row: Point[]; complete: boolean } | undefined,
    bestScore = 0
  for (const a of heads) {
    const initial = (a.x - seal.x) / (reference?.first ?? 2)
    if (
      initial < unit * 0.72 ||
      initial > unit * 1.28 ||
      Math.abs(a.y - seal.y + expected * (reference?.rise ?? 0.6)) > unit * 0.8
    )
      continue
    for (const b of heads) {
      let dx = b.x - a.x,
        dy = b.y - a.y
      if (Math.abs(dx - initial) > unit * (reference ? 0.3 : 0.24) || Math.abs(dy) > unit * 0.35) continue
      const row = [a, b]
      let score = 2 - Math.abs(dx - expected) / unit,
        skipped = 0
      for (let n = 2; n <= count; n++) {
        const last = row[n - 1]
        let nearest: Point | undefined,
          error = unit * 0.36
        for (const p of heads) {
          if (p.x < last.x + unit * 0.5) continue
          if (p.x > last.x + unit * 1.65) break
          const d = Math.abs(p.x - last.x - dx) + Math.abs(p.y - last.y - dy)
          if (d < error) {
            nearest = p
            error = d
          }
        }
        // Do not silently accept a prefix of a longer row.
        if (n === count) {
          if (!nearest && row[count - 1].x < w - unit * 0.35 && score > bestScore) {
            best = { row, complete: skipped === 0 }
            bestScore = score
          }
          break
        }
        if (!nearest) {
          // Without a known layout, require a real last portrait to anchor the right edge.
          if ((!reference && n === count - 1) || ++skipped > Math.floor(count * 0.2)) break
          row.push({ x: last.x + dx, y: last.y + dy })
        } else {
          score += 1 - error / unit
          row.push(nearest)
          const span = Math.min(n, 3)
          dx = (nearest.x - row[n - span].x) / span
          dy = (nearest.y - row[n - span].y) / span
          if (dx < unit * 0.65 || dx > unit * 1.36 || Math.abs(dy) > unit * 0.4) break
        }
      }
    }
  }
  return best
}

// Measure local ink on a small ring above the portrait, relative to the
// paper outside it. Exclude the ordinal below and the vertical rules.
function marks(data: Pixels, w: number, h: number, row: Point[], pitch: number) {
  const rings: number[][] = []
  for (let r = Math.max(2, Math.round(pitch * 0.11)); r <= Math.round(pitch * 0.17); r++) {
    const ring: number[] = []
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4
      for (const radius of [r, 1.7 * r])
        ring.push((Math.round(radius * Math.sin(a)) * w + Math.round(radius * Math.cos(a))) * 4)
    }
    rings.push(ring)
  }
  return row.map(({ x, y }, i) => {
    const a = row[Math.max(0, i - 1)],
      b = row[Math.min(row.length - 1, i + 1)]
    const slope = (b.y - a.y) / (b.x - a.x)
    let best = 0
    for (let v = Math.round(pitch * 0.81); v <= pitch * 1.18; v++) {
      const cy = Math.round(y - v),
        cx = Math.round(x + slope * v)
      if (cy < pitch * 0.4 || cy >= h - pitch * 0.4 || cx < pitch * 0.7 || cx >= w - pitch * 0.7) continue
      for (let u = cx - Math.round(pitch * 0.26); u <= cx + pitch * 0.26; u++) {
        const p = (cy * w + u) * 4
        search: for (const ring of rings) {
          let peak = 0,
            dark = 0,
            red = 0,
            miss = 0,
            paper = 0,
            weak = 100,
            second = 100
          for (let k = 0; k < 16; k += 2) {
            const inner = p + ring[k],
              outer = p + ring[k + 1]
            const g = data[outer + 1],
              ink = data[inner + 1]
            if (g < 145 || Math.abs(data[outer] - g) > 25 || Math.abs(data[outer + 2] - g) > 30) continue search
            const d = g - ink
            if (d < 2 && ++miss > 2) continue search
            if (d < weak) {
              second = weak
              weak = d
            } else if (d < second) second = d
            paper += g
            peak = Math.max(peak, d)
            dark += Math.min(28, d)
            red += data[inner] - ink - (data[outer] - g)
          }
          if ((red < 16 && second < 2) || dark < 34 || paper / 8 - data[p + 1] > 35) continue
          // A dark printed stroke on one side can dominate a weak grey rim.
          if (red < 16 && peak > 40 && peak * 3 > dark) continue
          // Rule lines continue outside the top and bottom of a candidate circle.
          const side = ring[0],
            step = ring[5]
          const upper = data[p - step + side + 1] + data[p - step - side + 1]
          const lower = data[p + step + side + 1] + data[p + step - side + 1]
          if (upper + lower < paper / 2 - 26) continue
          const core = Math.max(data[p + 1], data[p - 3], data[p + 5], data[p + 1 - 4 * w], data[p + 1 + 4 * w])
          if (core < (paper - dark) / 8 + 1) continue
          best = Math.max(best, (dark + Math.min(96, Math.max(0, red))) / 8)
        }
      }
    }
    return best
  })
}

// A seal is a scale and position proposal only. Neither reader should
// count a paper solely because it found a red square.
export type PaperSeal = { seal: Point; unit: number }
export function paperSeals(data: Pixels, w: number, h: number): PaperSeal[] {
  const seals: PaperSeal[] = []
  const sw = Math.ceil(w / 2),
    sh = Math.ceil(h / 2)
  const mask = new Uint8Array(sw * sh)
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < sw; x++) {
      const i = (y * w + x) * 8,
        r = data[i],
        g = data[i + 1]
      if (r > 115 && r - g > 49 && r - data[i + 2] > 36 && g < 162) mask[y * sw + x] = 1
    }
  for (const c of components(mask, sw, sh)) {
    const bw = c.x1 - c.x0 + 1,
      bh = c.y1 - c.y0 + 1
    if (
      bw < 12 ||
      bw > 44 ||
      bh < 12 ||
      bh > 46 ||
      bw / bh < 0.68 ||
      bw / bh > 1.38 ||
      c.pixels < bw * bh * 0.12 ||
      c.pixels > bw * bh * 0.81
    )
      continue
    const seal = { x: c.x0 + c.x1, y: c.y0 + c.y1 }
    const unit = (bw + bh) / 2
    seals.push({seal, unit})
  }
  return seals
}

export function readLongPaper(
  data: Pixels,
  w: number,
  h: number,
  count: number,
  zone: number,
  guide?: LongPaperGuide,
  seals = paperSeals(data, w, h),
  classify?: StampReader,
): ColumnReading | undefined {
  const reference = guide?.forCount(count)
  for (const { seal, unit } of seals) {
    const fit = portraits(data, w, h, seal, unit, count, reference)
    if (!fit) continue
    const { row } = fit
    const last = row[count - 1]
    const pitch = (last.x - row[0].x) / (count - 1)
    const ys = row.map((p) => p.y)
    const y = Math.max(0, Math.min(...ys) - pitch * 1.65),
      bottom = Math.min(h, Math.max(...ys) + pitch * 3.1)
    if ((y + bottom) / 2 > h * zone) continue
    // Require light, neutral paper between the number and the stamp.
    let neutral = 0
    for (const head of row) {
      const px = Math.round(head.x),
        py = Math.round(head.y - 0.68 * pitch)
      if (py < 0 || px >= w) continue
      const i = 4 * (py * w + px),
        g = data[i + 1]
      if (g > 145 && Math.abs(data[i] - g) < 28 && Math.abs(data[i + 2] - g) < 30) neutral++
    }
    if (neutral < count * 0.75) continue
    if (fit.complete) guide?.observe(seal, row, unit)
    const x = Math.max(0, seal.x - pitch * 1.2)
    const bounds = { x, y, w: Math.min(w, last.x + pitch * 0.68) - x, h: bottom - y }
    const scores = marks(data, w, h, row, pitch)
    const score = Math.max(...scores)
    const result: ColumnReading = {
      present: true,
      bounds,
      paper: 'white',
      longPaper: { pitch, complete: fit.complete },
    }
    if (classify) result.stampScores = classify(longStampCells(data, w, h, row, pitch), pitch)
    if (score > 8 && scores.filter((s) => s > 8).length === 1)
      result.match = { candidate: scores.indexOf(score) + 1, score, scores, quality: 8 }
    return result
  }
}
