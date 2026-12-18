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
  excludeRed = false,
  greenLimit = 160,
) {
  const mask = new Uint8Array(width * height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = ((top + y) * w + left + x) * 4
      if (data[i + 1] >= greenLimit) continue
      // A red row on a tally board can mimic evenly spaced portraits after
      // the paper is lowered. Exclude it when tracking a partial row or looking for faded portraits.
      if (excludeRed && data[i] > data[i + 1] + 22 && data[i] > data[i + 2] + 16) continue
      mask[y * width + x] = 1
    }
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
  const heads = portraitTops(data, w, left, top, right - left, bottom - top, pitch, true).filter(({ x, y }) => {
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

// When a thumb covers the last portrait, look for the two distinct printed
// edges between the last two stamp cells. A lone outer border is insufficient.
// Sample above the portraits, allowing the paper to curl toward the hand.
function hasLastDivider(data: Pixels, w: number, h: number, previous: Point, pitch: number, rise: number) {
  const y = previous.y + rise / 2
  const mid = previous.x + pitch / 2
  if (pitch < 10 || y < 1.2 * pitch || y >= h || mid < pitch || mid + pitch >= w) return false
  // Test pairs in whole pixels. An odd gap has a half-pixel midpoint.
  const drift = Math.round(0.14 * pitch)
  for (let gap = Math.round(0.22 * pitch); gap <= Math.round(0.37 * pitch); gap++) {
    const edge = Math.round(mid - gap / 2)
    const half = Math.round(gap / 2)
    for (let offset = -drift; offset <= drift; offset++) {
      for (let tilt = -7; tilt <= 7; tilt++) {
        let hits = 0
        for (let i = 0; i < 12; i++) {
          const dy = pitch * (0.18 + i * 0.084)
          const x = edge + offset - Math.round(dy * tilt * 0.06)
          const p = (Math.round(y - dy) * w + x) * 4
          const q = p + 4 * gap
          const center = p + 4 * half
          const paper = data[center + 1]
          if (paper < 145 || Math.abs(data[center] - paper) > 28 || Math.abs(data[center + 2] - paper) > 30) continue
          const left = data[p + 1], right = data[q + 1]
          if (Math.min(left, right) < 130 || Math.max(left, right) > paper - 5) continue
          if (data[p - 4 * half + 1] < left + 5 || data[q + 4 * half + 1] < right + 5) continue
          if (++hits >= 8) return true
        }
      }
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
  partialSeal = false,
) {
  const expected = unit * (reference?.pitch ?? 1)
  const left = Math.floor(seal.x + unit)
  const top = Math.max(0, Math.floor(seal.y - unit * (1.6 + count * 0.27)))
  const width = Math.min(w - left, Math.ceil(unit * (count + 2) * 1.35))
  const height = Math.min(h - top, Math.ceil(seal.y + unit * (0.8 + count * 0.27)) - top)
  if (width < unit * count * 0.72 || height <= 0) return
  const heads = portraitTops(data, w, left, top, width, height, unit)
  if (partialSeal) {
    const row = straightRow(data, w, h, heads, seal, unit, count, true)
    if (row) return row
    // In bright light the printed portraits can fade into the paper.
    // Only retry inside a plausible white strip next to the seal. Both
    // passes must fit the same grid, and neither changes the stamp pixels.
    let light = 0
    for (let i = 0; i < count; i++) {
      const x = Math.round(seal.x + (i + 2) * unit)
      if (x >= w) break
      const p = (seal.y * w + x) * 4
      const g = data[p + 1]
      if (g > 180 && Math.abs(data[p] - g) < 28 && Math.abs(data[p + 2] - g) < 30) light++
    }
    if (light < count / 2) return
    const faint = portraitTops(data, w, left, top, width, height, unit, true, 175)
    return straightRow(data, w, h, faint, seal, unit, count, true)
  }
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
          // Without calibration, allow a missing final portrait only if all
          // earlier portraits and the last divider are visible. The incomplete
          // row still cannot become a calibration reference.
          if (!reference && n === count - 1 && (skipped || !hasLastDivider(data, w, h, last, dx, dy))) break
          if (++skipped > Math.floor(count * 0.2)) break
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
  // At low resolution several portrait tops can disappear.
  return best ?? (unit <= 20 ? straightRow(data, w, h, heads, seal, unit, count, false) : undefined)
}

// Use the print layout, never the strongest stamp, to establish the column
// numbers. A distorted seal needs a denser row and cannot teach the guide.
function straightRow(
  data: Pixels, w: number, h: number, heads: Point[], seal: Point, unit: number,
  count: number, partialSeal: boolean,
) {
  if (count < 10 || heads.length > (partialSeal ? 6 : 3) * count) return
  let most = Math.ceil(count * (partialSeal ? 0.75 : 0.62)) - 1
  let best: Point[] | undefined
  for (const a of heads) {
    if (Math.abs(a.x - seal.x - 2 * unit) > unit * 0.6 || Math.abs(a.y - seal.y + unit * 0.5) > unit * 0.83) continue
    for (const b of heads) {
      // If a thumb covers the last portrait, use the penultimate portrait
      // only when the two printed edges of the last divider are visible.
      for (const end of partialSeal ? [count - 1, count - 2] : [count - 1]) {
        const dx = (b.x - a.x) / end, dy = (b.y - a.y) / end
        if (dx < Math.max(12, unit * 0.78) || dx > unit * 1.23 || Math.abs(dy) > dx * 0.27) continue
        if (Math.abs(a.x - seal.x - 2 * dx) > 0.29 * dx || a.x + dx * (count - 0.6) >= w) continue
        const row: Point[] = []
        let matches = 0, consecutive = 0
        for (let i = 0; i <= count; i++) {
          const x = a.x + dx * i, y = a.y + dy * i
          const head = heads.find(p => Math.abs(p.x - x) <= dx * 0.2 && Math.abs(p.y - y) <= dx * 0.24)
          if (i === count) {
            // Reject a prefix of a longer row.
            if (!head && matches > most && (end === count - 1 || hasLastDivider(data, w, h, b, dx, dy))) {
              most = matches
              best = row
            }
            break
          }
          if (!head && ++consecutive > 3) break
          if (head) {
            matches++
            consecutive = 0
          }
          row.push({ x, y })
        }
      }
    }
  }
  return best && { row: best, complete: false }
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
export type PaperSeal = { seal: Point; unit: number; partial?: boolean }
export function paperSeals(data: Pixels, w: number, h: number): PaperSeal[] {
  return sealCandidates(data, w, h, false)
}

function sealCandidates(data: Pixels, w: number, h: number, faded: boolean): PaperSeal[] {
  const seals: PaperSeal[] = []
  const sw = Math.ceil(w / 2),
    sh = Math.ceil(h / 2)
  const mask = new Uint8Array(sw * sh)
  for (let y = 0; y < sh; y++)
    for (let x = 0; x < sw; x++) {
      const i = (y * w + x) * 8,
        r = data[i],
        g = data[i + 1]
      if (r > 115 && r - g > (faded ? 36 : 49) && r - data[i + 2] > (faded ? 22 : 36) && g < (faded ? 191 : 162)) mask[y * sw + x] = 1
    }
  for (const c of components(mask, sw, sh)) {
    const bw = c.x1 - c.x0 + 1,
      bh = c.y1 - c.y0 + 1
    // A curved sheet can squeeze the seal, or a finger can join its
    // left side. Its right edge still borders the candidate columns.
    if (!faded && bh >= 12 && bh <= 46 && bw >= bh * 0.4 && bw <= bh * 2 &&
        (bw < 12 || bw / bh < 0.68 || bw / bh > 1.38) &&
        c.pixels >= bw * bh * 0.12 && c.pixels <= bw * bh * 0.81) {
      seals.push({ seal: { x: 2 * c.x1 + 1 - bh, y: c.y0 + c.y1 }, unit: bh, partial: true })
      continue
    }
    if (
      bw < (faded ? 10 : 12) ||
      bw > (faded ? 20 : 44) ||
      bh < (faded ? 10 : 12) ||
      bh > (faded ? 22 : 46) ||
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
  // Always prefer a normal seal. Reuse the first scan for the final
  // right-edge fallback so it adds no extra full-frame colour pass.
  for (const pass of ['normal', 'faded', 'partial']) {
    const faded = pass === 'faded'
    const candidates = faded ? sealCandidates(data, w, h, true) : seals
    for (const { seal, unit, partial = false } of candidates) {
      if (partial !== (pass === 'partial')) continue
      const fit = portraits(data, w, h, seal, unit, count, faded ? undefined : reference, partial)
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
      if (fit.complete && !faded) guide?.observe(seal, row, unit)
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
}
