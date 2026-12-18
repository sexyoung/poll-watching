// Read a single row of candidate boxes, including tilted or bowed paper.
import { readLongPaper, type LongPaperGuide, type PaperSeal } from './ballot-long.ts'
import { alignGrid, stampCells, type StampReader } from './stamp-cells.ts'
import { components } from './vision.ts'
import type { Rect } from './geometry'
import { MAX_CANDIDATES, readBallot, type Anchor, type PrintedPaper } from './ballot.ts'

type Pixels = Uint8Array | Uint8ClampedArray
export interface Match {
  blurred?: boolean
  candidate: number
  score: number
  quality: number
  scores: number[]
}
// Close-up yellow ballots without a visible seal also need the printed row reader.
export type PaperMode = 'yellow' | PrintedPaper
export interface ColumnReading {
  longPaper?: { pitch: number; complete: boolean }
  held?: boolean
  row?: Anchor[]
  confirmation?: { candidate: number; sharp: boolean; hits: number; direct: boolean }
  paper?: PaperMode
  bounds?: Rect
  // Right edge of the printed commission seal, in camera pixels.
  sealRight?: number
  present: boolean
  detection?: { corners: import('./sheet').Quad; confidence: number; small?: boolean }
  // undefined keeps the original reader, null means no eligible row in this frame.
  raisedBox?: Rect
  distant?: import('./distant-model.ts').RowEvidence | null
  multiScale?: import('./distant-model.ts').RowEvidence
  stampScores?: number[]
  face?: import('./ballot-face.ts').Face
  rings?: number[]
  ink?: number[]
  match?: Match
}
const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]

export function readColumns(
  pixels: Pixels,
  width: number,
  height: number,
  count: number,
  zoneBottom = 1,
  locked?: PaperMode,
  guide?: LongPaperGuide,
  classify?: StampReader,
  seals?: PaperSeal[],
  acceptYellow?: (box: Rect) => boolean,
): ColumnReading {
  if (!Number.isInteger(count) || count < 1 || count > MAX_CANDIDATES) return { present: false }
  if (count >= 10 && (!locked || locked === 'white')) {
    const long = readLongPaper(pixels, width, height, count, zoneBottom, guide, seals, classify)
    if (long) return long
  } else guide?.reset()
  if (count === 1 || (locked && locked !== 'yellow'))
    return readPrintedRow(pixels, width, height, count, zoneBottom, !locked)
  const step = Math.max(2, Math.round(Math.max(width, height) / 640))
  const w = Math.ceil(width / step),
    h = Math.ceil(height / step)
  const mask = new Uint8Array(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = 4 * step * (y * width + x)
      const r = pixels[i],
        g = pixels[i + 1],
        b = pixels[i + 2]
      if (g > 105 && r > 130 && Math.min(r, g) - b > 36 && r - g < 48 && g - r < 18) mask[y * w + x] = 1
    }
  const labels = new Int32Array(w * h)
  const regions = components(mask, w, h, labels)
  let present = false
  let readStamps: (() => number[] | undefined) | undefined
  let match: Match | undefined
  let bounds: Rect | undefined
  let sealRight: number | undefined
  for (let id = 0; id < regions.length; id++) {
    const { x0, x1, y0, y1, pixels: area } = regions[id]
    if (((y0 + y1) * step) / 2 > height * zoneBottom) continue
    const bw = x1 - x0 + 1,
      bh = y1 - y0 + 1
    const maxAspect = Math.max(4.5, (count + 5) / 3.5)
    if (area < 140 || bw < 35 || bh < 16 || bw / bh < 1.05 || bw / bh > maxAspect || area < bw * bh * 0.39) continue
    const top: number[] = [],
      spans: number[] = []
    let rightEdge = x0
    for (let x = x0; x <= x1; x++) {
      let lo = y1 + 1,
        hi = y0 - 1
      for (let y = y0; y <= y1; y++)
        if (labels[y * w + x] === id + 1) {
          lo = Math.min(lo, y)
          hi = y
        }
      top.push(lo * step)
      if (hi - lo > bh * 0.45) {
        spans.push((hi - lo + 1) * step)
        rightEdge = x
      }
    }
    if (!spans.length) continue
    const tall = median(spans)
    const heightPitch = tall / 4.65
    const columns = (bw * step) / heightPitch
    if (heightPitch < 13 || columns < count * .88 || (count !== 6 && columns > count + 6)) continue
    // The red commission seal is a landmark for the left margin.
    const sealX: number[] = []
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x < x0 + bw * .34; x++) {
        const i = 4 * step * (y * width + x)
        if (pixels[i] - pixels[i + 1] > 48 && pixels[i + 1] > 50 && pixels[i + 1] - pixels[i + 2] > 12)
          sealX.push(x * step)
      }
    if (sealX.length < area * 0.007) continue
    const sealCenter = median(sealX)
    const rightBorder = sealX[Math.floor(sealX.length * .96)]
    // A narrow strip on the board can touch the bottom of the ballot.
    // Trim the extension only if the seal corroborates the shorter row.
    // Never move the left margin when a hand is covering the seal.
    const origin = x0 * step
    const faceWidth = (rightEdge - x0) * step
    const trim = count === 6 && x1 - rightEdge > .08 * bw && faceWidth > 1.5 * tall &&
      rightBorder - origin > .22 * faceWidth && rightBorder - origin < .29 * faceWidth
    const end = (trim ? rightEdge : x1) * step
    const close = count === 6 && end - origin > 224 && x0 > 0 && end < (w - 1) * step
    const wide = (end - origin + step) / heightPitch > count + 6
    // A tilted ballot loses apparent height. Estimate pitch along the
    // printed row instead, only with a plausible seal and both margins.
    const margin = (rightBorder - origin) / (end - origin)
    const across = (end - rightBorder) / (count + .72)
    const sealedPitch = close && margin > .2 && margin < .3 && tall > 3.2 * across && tall < 5.6 * across
      ? across : undefined
    if (wide && !sealedPitch) continue
    const pitch = sealedPitch ?? heightPitch
    // Keep the whole paper visible even before the portraits are in focus.
    const x = Math.max(0, (x0 - 1) * step), y = Math.max(0, (y0 - 1) * step)
    const paper = { x, y, w: Math.min(width, end + 2 * step) - x, h: Math.min(height, (y1 + 2) * step) - y }
    // A stack can be larger than the held sheet. Reject it before
    // selecting a row or running any stamp readers on this component.
    if (acceptYellow && !acceptYellow(paper)) continue
    present = true
    function edge(x: number) {
      const k = Math.round((x - origin) / step)
      const group = top.slice(Math.max(0, k - 2), Math.min(top.length, k + 3))
      return median(group)
    }
    function gray(x: number, y: number) {
      const i = 4 * (Math.round(y) * width + Math.round(x))
      return pixels[i + 1]
    }
    // Run inference once on the selected paper. The stamp grid can still
    // be visible when a hand obscures too many portraits for a match.
    function selectPaper(portraits?: { first: number; spacing: number; slope: number }) {
      bounds = paper
      if (count === 6) sealRight = rightBorder
      // Reuse the portrait row when a steeply tilted short paper has
      // no outline. Only sample a full row from this same yellow sheet.
      if (count === 3 && locked === 'yellow' && y0 > 0 && classify && portraits &&
          Math.abs(portraits.slope) >= .15 && Math.abs(portraits.slope) < .55) {
        const { first, spacing, slope } = portraits
        const x = first + slope * tall * .26
        readStamps = () => {
          const scores = classify(stampCells(pixels, width, height, count, x, spacing, tall, slope, -slope, edge, end), 0)
          if (!scores) return
          // A tilted projection may drift by a column. Require a strong
          // CNN response to contradict the independently fitted ring.
          const best = Math.max(...scores)
          return best >= .97 || match?.candidate === scores.indexOf(best) + 1 ? scores : undefined
        }
        return
      }
      readStamps = classify && count >= 4 && y0 > 0 ? () => {
        const grid = alignGrid(gray, edge, origin, end, tall, count, rightBorder, sealedPitch)
        if (!grid) {
          // A fold can erase the upper rules while the faces remain visible.
          // This alternative view is for inference only (below training quality).
          if (!portraits || Math.abs(portraits.slope) >= 0.55) return
          const { first, spacing, slope } = portraits
          const x = first + slope * tall * 0.26
          return classify(stampCells(pixels, width, height, count, x, spacing, tall, slope, -slope, edge, end), 0)
        }
        const { first, spacing, slope, shear, quality } = grid
        return classify(stampCells(pixels, width, height, count, first, spacing, tall, slope, shear, edge, end), quality)
      } : undefined
    }
    if (!match && (!bounds || paper.w * paper.h > bounds.w * bounds.h)) selectPaper()
    if (y0 === 0) continue
    // The smaller structure-tensor eigenvalue measures ink variation in two
    // directions. Straight borders and smooth lighting gradients score low.
    function inkTexture(x: number, y: number, spacing: number) {
      let xx = 0,
        yy = 0,
        xy = 0,
        paperPatch = true
      const radius = Math.max(2, Math.round(spacing * 0.07))
      for (let oy = -radius; oy <= radius; oy += radius)
        for (let ox = -radius; ox <= radius; ox += radius) {
          const px = x + ox,
            py = y + oy,
            i = 4 * (py * width + px)
          if (pixels[i + 1] < 150 || pixels[i] - pixels[i + 1] > 40 || pixels[i + 1] - pixels[i + 2] < 30)
            paperPatch = false
          const gx = gray(px + 1, py) - gray(px - 1, py),
            gy = gray(px, py + 1) - gray(px, py - 1)
          xx += gx * gx
          yy += gy * gy
          xy += gx * gy
        }
      if (!paperPatch) return null
      const eigen = (xx + yy - Math.hypot(xx - yy, 2 * xy)) / 18
      return Math.sqrt(Math.max(0, eigen))
    }
    function ringContrast(x: number, y: number, rad: number) {
      const contrasts = []
      let low = 255,
        high = 0,
        outerRed = 0,
        innerRed = 0
      let paper = true
      for (let k = 0; k < 8; k++) {
        const a = (k * Math.PI) / 4,
          dx = Math.cos(a) * rad,
          dy = Math.sin(a) * rad
        const inner = Math.min(
          gray(x + dx * 0.84, y + dy * 0.84),
          gray(x + dx, y + dy),
          gray(x + dx * 1.15, y + dy * 1.15),
        )
        const ix = Math.round(x + dx * 1.65),
          iy = Math.round(y + dy * 1.65)
        if (ix < 0 || iy < 0 || ix >= width || iy >= height) {
          paper = false
          break
        }
        const i = 4 * (iy * width + ix),
          g = pixels[i + 1]
        if (g < 110 || g - pixels[i + 2] < 32 || pixels[i] - g > (g < 135 ? 30 : 42)) {
          paper = false
          break
        }
        low = Math.min(low, g)
        high = Math.max(high, g)
        outerRed += pixels[i] - g
        const j = 4 * (Math.round(y + dy * 0.68) * width + Math.round(x + dx * 0.68))
        innerRed += pixels[j] - pixels[j + 1]
        contrasts.push(g - inner)
      }
      if (!paper || high - low > 28) return null
      contrasts.sort((a, b) => a - b)
      const redGain = (innerRed - outerRed) / 8
      const ring = (contrasts[1] + contrasts[2] + contrasts[3]) / 3
      // Normalize dark ink against the local paper brightness. Cap amplification
      // in shadow and leave the independent colour cue unchanged.
      const gain = Math.min(1.5, Math.max(1, 190 / ((high + low) / 2)))
      return ring * gain + Math.min(12, Math.max(0, redGain)) * 2
    }
    // The repeated portrait band anchors the column centres. Search pitch and
    // offset, rewarding dark portraits flanked by lighter blank paper.
    let best = 0,
      spacing = 0,
      first = 0
    // A hand may hide the last portrait. Allow its centre past the visible
    // edge only if at least four other portraits support the alignment.
    const maxOffset = count >= 5 ? 0.9 : -0.18
    for (let p = pitch * 0.79; p <= pitch * 1.23; p += 0.75) {
      for (let last = end - p * 1.65; last <= end + p * maxOffset; last += 1.5) {
        const start = last - (count - 1) * p
        if (
          start - p * 0.46 < 0 ||
          last + p * 0.46 >= width ||
          start < origin + p * 0.9 ||
          start - sealCenter < p * 1.35 ||
          start - sealCenter > p * 2.65
        )
          continue
        let sum = 0,
          hits = 0
        for (let n = 0; n < count; n++) {
          const x = start + n * p
          if (x > end) break
          const y = edge(x)
          let contrast = 0
          for (const depth of [0.345, 0.39, 0.435])
            for (const offset of [-0.07, 0.07]) {
              const cx = x + offset * p,
                cy = y + tall * depth
              contrast += Math.max(0, (gray(cx - 0.31 * p, cy) + gray(cx + 0.31 * p, cy)) / 2 - gray(cx, cy))
            }
          sum += Math.min(contrast / 6, 80)
          if (contrast / 6 > 10) hits++
        }
        if (hits >= count - 1 && sum > best) {
          best = sum
          spacing = p
          first = start
        }
      }
    }
    if (!spacing || best / count < 17) continue
    const left = edge(first + spacing),
      right = edge(first + (count - 2) * spacing)
    const slope = count > 3 ? (right - left) / ((count - 3) * spacing) : 0
    const candidates: number[] = []
    const sharpness: number[] = []
    for (let n = 0; n < count; n++) {
      let score = 0
      const texture: number[] = []
      let usable = 0,
        trials = 0
      const center = first + n * spacing
      if (center > end) {
        candidates.push(0)
        continue
      }
      // Measure focus on the printed photos independently of the stamp.
      let detail = 0,
        sampleCount = 0
      const portraitY = edge(center) + tall * 0.4
      for (let dy = -spacing * 0.25; dy <= spacing * 0.25; dy += 2)
        for (let dx = -spacing * 0.22; dx <= spacing * 0.22; dx += 2) {
          const x = center + dx,
            y = portraitY + dy
          detail += Math.abs(
            4 * gray(x, y) - gray(x + 1, y) - gray(x - 1, y) - gray(x, y + 1) - gray(x, y - 1),
          )
          sampleCount++
        }
      sharpness.push(detail / sampleCount)
      // A small closed impression darkens opposite sides of a circle. A long
      // printed rule only darkens two sides. Compare with nearby paper.
      // A distant stamp can be just a few pixels across. Skipping its centre
      // by one pixel can make opposite sides look like an open stroke.
      const stride = spacing < 32 ? 1 : 2
      for (let x = Math.ceil(center - spacing * 0.32); x < center + spacing * 0.32; x += stride) {
        const predicted = left + (x - first - spacing) * slope
        const topY = Math.min(edge(x), predicted + tall * 0.025)
        for (let y = Math.ceil(topY + tall * 0.083); y < topY + tall * 0.205; y += stride) {
          if (Math.abs(x - center) < spacing * 0.235 && y < topY + tall * 0.183) {
            const value = inkTexture(x, y, spacing)
            if (value !== null) texture.push(value)
          }
          for (let rad = spacing * 0.11; rad <= spacing * 0.175; rad += 1) {
            trials++
            const value = ringContrast(x, y, rad)
            if (value === null) continue
            usable++
            score = Math.max(score, value)
          }
        }
      }
      texture.sort((a, b) => a - b)
      const ink = texture[Math.floor(texture.length * 0.84)] ?? 0
      const coverage = usable / Math.max(1, trials)
      candidates.push(score + (coverage < 0.38 ? 0 : 2 * ink * coverage))
    }
    const ranked = candidates
      .map((score, n) => ({ candidate: n + 1, score }))
      .sort((a, b) => b.score - a.score)
    if (!match || ranked[0].score > match.score) {
      match = { ...ranked[0], scores: candidates, quality: median(sharpness) }
      const tilt = count === 3 ? (edge(first + 1.6 * spacing) - edge(first + .4 * spacing)) / (1.2 * spacing) : slope
      selectPaper({ first, spacing, slope: tilt })
    }
  }
  if (!present && !locked) return readPrintedRow(pixels, width, height, count, zoneBottom, true)
  const stampScores = readStamps?.()
  return { present, match, bounds, ...(sealRight !== undefined && { sealRight }),
    ...(stampScores && { stampScores }), paper: !locked && match ? 'yellow' : undefined }
}

// This path uses the printed layout regardless of the paper colour. For multiple
// candidates the complete printed row can replace a cropped seal.
function readPrintedRow(pixels: Pixels, width: number, height: number, count: number, zone: number, detectPaper: boolean): ColumnReading {
  const close = readBallot(pixels, width, height, count, zone, detectPaper)
  if (close.faint) {
    const scores = close.faint
    const score = Math.max(...scores)
    if (score > 8 && scores.filter(value => value > 8).length === 1) {
      const candidate = scores.indexOf(score) + 1
      return { present: true, row: close.row, paper: close.paper, bounds: close.bounds, match: { candidate, score, quality: close.blurred ? 6 : 8, scores, blurred: close.blurred } }
    }
  }
  if (close.kind === 'single') {
    const candidate = close.numbers[0], scores = Array(count).fill(0)
    scores[candidate - 1] = 25
    return { present: true, paper: close.paper, bounds: close.bounds, match: { candidate, score: 25, quality: 8, scores } }
  }
  return { present: close.kind !== 'waiting', row: close.row, paper: close.paper, bounds: close.bounds }
}
