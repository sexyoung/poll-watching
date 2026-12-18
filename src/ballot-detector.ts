import { pinkRow, pinkScores } from './ballot-pink.ts'
import { paperSeals, type PaperSeal } from './ballot-long.ts'
import { proposals, smallYellowProposals, patch, PATCH_WIDTH, PATCH_HEIGHT, type Proposal, type Tint } from './ballot-proposals.ts'
import type { ColumnReading, PaperMode } from './ballot-columns.ts'
import type { Quad } from './sheet'
import type { StampReader } from './stamp-cells.ts'

type Pixels = Uint8Array | Uint8ClampedArray
export interface Detection {
  box: Proposal
  corners: Quad
  confidence: number
}

function decode(box: Proposal, output: Float32Array, width: number, height: number): Detection | undefined {
  const confidence = 1 / (1 + Math.exp(-output[0]))
  if (!(confidence >= 0.9)) return
  const corners = [0, 1, 2, 3].map((i) => ({
    x: Math.max(0, Math.min(width - 1, box.x + box.w * output[1 + i * 2])),
    y: Math.max(0, Math.min(height - 1, box.y + box.h * output[2 + i * 2])),
  })) as Quad
  // Reject collapsed or crossed edges before sampling any cells.
  for (let i = 0; i < 4; i++) {
    const a = corners[i],
      b = corners[(i + 1) % 4],
      c = corners[(i + 2) % 4]
    if (!((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) > box.w * box.h * 0.2)) return
  }
  return { box, corners, confidence }
}

async function createPredictor(model: Uint8Array, wasmUrl?: string) {
  const ort = await import('onnxruntime-web/wasm')
  ort.env.wasm.numThreads = 1
  if (wasmUrl) ort.env.wasm.wasmPaths = { wasm: wasmUrl }
  const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] })
  async function predict(pixels: Pixels, width: number, height: number, boxes: Proposal[]) {
    if (!boxes.length) return
    const size = PATCH_WIDTH * PATCH_HEIGHT * 3
    const input = new Float32Array(size * boxes.length)
    boxes.forEach((box, i) => input.set(patch(pixels, width, height, box), i * size))
    const tensor = new ort.Tensor('float32', input, [boxes.length, 3, PATCH_HEIGHT, PATCH_WIDTH])
    try {
      const { detections } = await session.run({ patches: tensor })
      try {
        const output = detections.data as Float32Array
        let best: Detection | undefined
        for (const [i, box] of boxes.entries()) {
          const candidate = decode(box, output.subarray(i * 9, i * 9 + 9), width, height)
          if (candidate && (!best || candidate.confidence > best.confidence)) best = candidate
        }
        return best
      } finally {
        detections.dispose()
      }
    } finally {
      tensor.dispose()
    }
  }
  return { release: () => session.release(), predict }
}

type ModelFile = 'ballot-small.onnx' | 'ballot-compact.onnx' | 'ballot-detector.onnx' | 'ballot-white-v2.onnx'
function compactLayout(count: number, tint: Tint) {
  return count === 2 || count === 3 || (count >= 4 && count < 10 && tint === 'white')
}

type Loader = (file: ModelFile) => Promise<Uint8Array>

// Select a model per proposal, including before the first colour lock.
// A byte array pins a single checkpoint for controlled replay comparisons.
export function createDetector(model: Loader | Uint8Array, wasmUrl?: string) {
  const sessions = new Map<ModelFile, ReturnType<typeof createPredictor>>()
  function load(file: ModelFile) {
    let session = sessions.get(file)
    if (!session) {
      session = typeof model === 'function'
        ? model(file).then(bytes => createPredictor(bytes, wasmUrl))
        : createPredictor(model, wasmUrl)
      sessions.set(file, session)
      session.catch(() => sessions.delete(file))
    }
    return session
  }
  async function run(file: ModelFile, pixels: Pixels, width: number, height: number, regions: Proposal[]) {
    if (!regions.length) return
    return (await load(file)).predict(pixels, width, height, regions)
  }
  async function predict(pixels: Pixels, width: number, height: number, boxes: Proposal[], count = 0) {
    if (!boxes.length) return
    const groups = new Map<ModelFile, Proposal[]>()
    for (const box of boxes) {
      let file: ModelFile = 'ballot-detector.onnx'
      if (typeof model === 'function') {
        if (count >= 10 && box.tint === 'white') file = 'ballot-white-v2.onnx'
        else if (compactLayout(count, box.tint)) file = 'ballot-compact.onnx'
      }
      if (!groups.has(file)) groups.set(file, [])
      groups.get(file)!.push(box)
    }
    let best: Detection | undefined
    for (const [file, regions] of groups) {
      const found = await run(file, pixels, width, height, regions)
      if (found && (!best || found.confidence > best.confidence)) best = found
    }
    return best
  }
  return {
    // Filtering empty scenes can otherwise defer WebAssembly startup
    // until the first short presentation is already in progress.
    async prepare(count: number) {
      const file = count >= 10 ? 'ballot-white-v2.onnx' : count <= 3 ? 'ballot-compact.onnx' : 'ballot-detector.onnx'
      await load(file)
    },
    async release() {
      for (const session of sessions.values()) await (await session).release()
      sessions.clear()
    },
    detect(
      pixels: Pixels,
      width: number,
      height: number,
      zone: number,
      locked?: PaperMode,
      count = 0,
      seals?: PaperSeal[],
      accept?: (box: Proposal) => boolean,
    ) {
      const tint: Tint | undefined =
        locked === 'printed-yellow' ? 'yellow' : locked === 'other' ? undefined : locked
      const boxes = proposals(pixels, width, height, zone, tint, count, seals)
      return predict(pixels, width, height, accept ? boxes.filter(accept) : boxes, count)
    },
    small(pixels: Pixels, width: number, height: number, zone: number, accept?: (box: Proposal) => boolean) {
      const boxes = smallYellowProposals(pixels, width, height, zone)
      return run('ballot-small.onnx', pixels, width, height, accept ? boxes.filter(accept) : boxes)
    },
    predict,
  }
}

export type BallotDetector = ReturnType<typeof createDetector>

// Below the usual pitch, a corner error can move a crop to the next
// candidate. Only retry on rows with an independent seal and portrait fit.
const OUTLINE_PITCH = 13
const SMALL_PITCH = 8

// The outline can miss a curled corner by a whole column. Locate the
// repeated dark portraits independently before sampling the stamp band.
export function portraitGrid(data: Pixels, width: number, height: number, det: Detection, count: number, unit: number, distant = false) {
  const [tl, tr, br, bl] = det.corners
  const left = tl.x * 0.6 + bl.x * 0.4,
    right = tr.x * 0.6 + br.x * 0.4
  const y0 = tl.y * 0.6 + bl.y * 0.4,
    y1 = tr.y * 0.6 + br.y * 0.4
  if (right - left < unit * count) return
  const from = Math.max(0, Math.floor(left + unit)),
    to = Math.min(width, Math.ceil(right + unit * 1.5))
  const profile = new Float32Array(to - from)
  for (let x = from; x < to; x++) {
    const y = y0 + ((y1 - y0) * (x - left)) / (right - left)
    let sum = 0
    for (let j = -5; j <= 5; j++) {
      const py = Math.round(y + unit * j * 0.085)
      if (py < 0 || py >= height) continue
      const i = (py * width + x) * 4
      sum += data[i + 1]
    }
    profile[x - from] = sum / 11
  }
  // The seal is about one column to the left of the first portrait.
  // Use its right border even if a hand hides the centre.
  const borders = []
  for (let j = -4; j <= 6; j++) {
    const y = Math.round(y0 + j * 0.13 * unit)
    if (y < 0 || y >= height) continue
    for (let x = Math.min(width - 1, Math.round(left + 3.35 * unit)); x >= Math.max(0, left + 0.55 * unit); x--) {
      const i = (y * width + x) * 4,
        g = data[i + 1]
      if (data[i] - g > 26 && g - data[i + 2] > 24 && g > 80) {
        borders.push(x)
        break
      }
    }
  }
  const seal = borders.length >= 5 ? borders.sort((a, b) => a - b)[borders.length >> 1] : undefined
  const small = !distant && unit < OUTLINE_PITCH
  if (small && seal === undefined) return
  const minHits = count - (small || seal === undefined ? 1 : 2)
  let best = small ? 12 : 6,
    grid
  for (let p = unit * 0.84; p <= unit * 1.32; p += 0.5) {
    if (p < (distant ? 6 : SMALL_PITCH)) continue
    const d = Math.round(p * 0.32),
      k = Math.round(p * 0.075)
    for (let first = Math.round(left + unit * 1.8); first < left + unit * 4.85; first++) {
      const last = first + (count - 1) * p
      if (seal !== undefined && Math.abs(first - seal - p) > 0.55 * p) continue
      if (first - d < from || last + d >= to - 1 || Math.abs(last - right + 0.6 * unit) > unit * 1.25) continue
      let total = 0,
        hits = 0
      for (let j = 0; j < count; j++) {
        const x = Math.round(first + j * p) - from
        const contrast = (profile[x - d] + profile[x + d] - profile[x - k] - profile[x + k]) * 0.5
        if (contrast > 7) hits++
        total += Math.max(-5, Math.min(contrast, 50))
      }
      const score =
        total / count -
        (seal !== undefined ? 15 * Math.abs((first - seal) / p - 1) : 5 * Math.abs((first - left) / unit - 3.63)) -
        4 * Math.abs((right - last) / unit - 0.72) -
        8 * Math.abs(p / unit - 1)
      if (hits >= minHits && score > best) {
        best = score
        grid = { first, p, hits }
      }
    }
  }
  if (!grid) return
  const { first, p } = grid
  const centers = []
  for (let j = 0; j < count; j++) {
    const t = (first + j * p - left) / (right - left)
    const dx = (bl.x - tl.x) * (1 - t) + (br.x - tr.x) * t
    const dy = (bl.y - tl.y) * (1 - t) + (br.y - tr.y) * t
    const slope = (tr.y - tl.y) / (tr.x - tl.x)
    const x = first + j * p - dx * 0.263
    const top = tl.y + (tr.y - tl.y) * t
    const edges = []
    for (let k = -2; k <= 2; k++) {
      const px = Math.round(x + k * p * 0.125)
      if (px < 0 || px >= width) continue
      for (let y = Math.max(0, Math.round(top - p * 0.65)); y < Math.min(height, top + p * 0.65); y++) {
        const i = (y * width + px) * 4,
          g = data[i + 1]
        if (g > 120 && g - data[i + 2] > 20 && Math.abs(data[i] - g) < 31) {
          edges.push(y - (px - x) * slope)
          break
        }
      }
    }
    const edge = edges.length >= 3 ? edges.sort((a, b) => a - b)[edges.length >> 1] : top
    centers.push({ x, y: edge + dy * 0.116, slope, shear: dx / dy })
  }
  return { centers, p, hits: grid.hits, contrast: best, sealed: seal !== undefined }
}

// On compact papers an error in the left corner can shift all candidates by
// a full column. Measure pitch from the seal's right border to the paper edge.
// Both landmarks move together when the left corner is covered by a hand.
export function compactGrid(data: Pixels, width: number, height: number, box: Proposal, count: number) {
  const { x, y, w, h, tint } = box
  const white = tint === 'white'
  const median = (a: number[]) => a.sort((u, v) => u - v)[a.length >> 1]
  function paper(px: number, py: number) {
    if (px < 0 || py < 0 || px >= width || py >= height) return false
    const i = (py * width + px) * 4, r = data[i], g = data[i + 1], b = data[i + 2]
    return white ? g >= 166 && Math.abs(r - g) < 28 && Math.abs(b - g) < 30
      : g >= 120 && g - b > 27 && Math.abs(r - g) < 40
  }
  function top(px: number) {
    const edges = []
    for (let k = -2; k <= 2; k++) {
      const u = Math.round(px + k * w * .012)
      for (let v = y; v < y + h * .52; v++) {
        if (paper(u, v) && paper(u, v + 2)) {
          edges.push(v)
          break
        }
      }
    }
    return edges.length ? median(edges) : NaN
  }
  const slope = (top(x + .85 * w) - top(x + .45 * w)) / (.4 * w)
  if (!Number.isFinite(slope) || Math.abs(slope) > .52) return
  const seals = [], ends = []
  for (let j = 0; j < 20; j++) {
    const py = Math.round(y + (.25 + .024 * j) * h)
    for (let u = Math.floor(x + w * .57); u >= x; u--) {
      const i = (py * width + u) * 4, g = data[i + 1]
      if (data[i] - g > 49 && g > 45 && (white ? data[i + 2] > g : g - data[i + 2] > 15)) {
        seals.push(u + slope * (py - y - .48 * h))
        break
      }
    }
    for (let u = x + w - 1; u >= x + .72 * w; u--) {
      if (paper(u, py)) {
        ends.push(u + slope * (py - y - .48 * h))
        break
      }
    }
  }
  if (ends.length < 8) return
  const end = median(ends)
  const p = seals.length >= 6 ? (end - median(seals)) / (count + .72) : w / (count + 3.35)
  if (p < 12 || p < .105 * h || p > .3 * h) return
  const centers = []
  for (let j = 0; j < count; j++) {
    const mid = end - (count - j - .3) * p
    const u = mid + slope * (y + .48 * h - top(mid) - .6 * p)
    const edge = top(u)
    if (!Number.isFinite(edge)) return
    centers.push({ x: u, y: edge + .62 * p, slope, shear: -slope })
  }
  // Estimate the printed grid from the ordinals above the photographs.
  // On curled papers the slope of the top and shear of columns can differ.
  if (count === 3 && tint === 'yellow' && h >= 55 && seals.length >= 6) {
    const heightFit = h - Math.min(.2 * h, Math.abs(slope) * w * .5)
    const signal = new Float32Array(w), face = new Float32Array(w)
    const left = Math.floor(w * .4)
    for (let i = left; i < w; i++) {
      const px = i + x
      const t = top(px)
      if (!Number.isFinite(t)) continue
      const sample = (a: number, b: number) => {
        let sum = 0
        const d = Math.round(.28 * p)
        if (px + d >= width) return 0
        for (let j = Math.round(t + heightFit * a); j < t + heightFit * b && j < height; j++) {
          const k = (j * width + px) * 4 + 1
          // Only a narrow dark stroke flanked by paper supports a digit.
          // A hand or a paper edge can darken a whole side of the cell.
          const l = data[k - 4 * d], r = data[k + 4 * d]
          if (Math.min(l, r) < 120 && Math.abs(l - r) > 62) continue
          const diff = (l + r) * .5 - data[k]
          sum += Math.min(100, Math.max(0, diff))
        }
        return sum / heightFit
      }
      signal[i] = sample(.19, .314) - sample(.12, .17)
      face[i] = sample(.314, .42)
    }
    const profile = new Float32Array(w)
    for (let i = left; i < w - 1; i++) {
      const d = Math.max(3, Math.round(.28 * p))
      const peak = signal[i] + .6 * (signal[i - 1] + signal[i + 1])
      const support = Math.min(8, Math.max(face[i], face[i - 1], face[i + 1]))
      profile[i] = peak + .65 * support - .5 * (signal[i - d] + (signal[i + d] || 0))
    }
    // Bound the pitch search on close-ups and allocate the row only once.
    const start = Math.round(centers[0].x - x)
    const lo = Math.max(left, Math.round(start - p * .86))
    let best = 10, first = 0, spacing = 0
    for (let pitch = Math.max(10, Math.round(.8 * p)); pitch <= p * 1.37; pitch += Math.max(1, Math.round(p / 40)) / 2) {
      const hi = Math.min(w - 2 * pitch - 2, Math.round(start + p * .86))
      for (let i = lo; i <= hi; i++) {
        const end = i + 2 * pitch
        if (end < w * .77) continue
        const a = profile[i], b = profile[Math.round(i + pitch)], c = profile[end]
        if (Math.min(a, b, c) < 2.2) continue
        const score = Math.min(10, a) + Math.min(10, b) + Math.min(10, c) - .5 * Math.abs(pitch - p)
        if (score > best) {
          first = i
          spacing = pitch
          best = score
        }
      }
    }
    if (spacing) {
      const adjusted = [first, Math.round(first + spacing), first + 2 * spacing].map(u => ({
        x: x + u + slope * spacing * .07,
        y: top(u + x) + heightFit * .13,
        slope,
        shear: -slope,
      }))
      if (adjusted.every(c => Number.isFinite(c.y))) return { centers: adjusted, p: spacing }
    }
  }
  return { centers, p }
}

// Bilinear paper coordinates. Only the stamp strip needs resampling.
export function detectorCells(data: Pixels, width: number, height: number, det: Detection, count: number) {
  const [tl, tr, br, bl] = det.corners
  const pitch = 1 / (count + 3.35)
  const cells: Uint8Array[] = []
  const meanWidth = (tr.x - tl.x + br.x - bl.x) / 2
  const meanHeight = (bl.y - tl.y + br.y - tr.y) / 2
  const cellHeight = (pitch * meanWidth) / meanHeight
  const compact = compactLayout(count, det.box.tint)
  const unit = pitch * meanWidth
  const small = !compact && unit < OUTLINE_PITCH
  if (count < 2 || unit < (compact ? 12 : SMALL_PITCH) || cellHeight < (compact ? 0.1 : 0.15) || cellHeight > 0.34) return
  if (small && (det.box.tint !== 'yellow' || count < 4 || count >= 10)) return
  const grid = compact ? compactGrid(data, width, height, det.box, count)
    : portraitGrid(data, width, height, det, count, unit)
  if ((compact || small) && !grid) return
  for (let i = 0; i < count; i++) {
    const cell = new Uint8Array(400)
    const cx = 1 - (count - i - 0.28) * pitch
    let paper = 0,
      blue = 0,
      total = 0
    for (let v = 0; v < 20; v++) {
      const y = 0.137 + ((v - 9.5) * cellHeight) / 20
      const x0 = tl.x + (bl.x - tl.x) * y,
        x1 = tr.x + (br.x - tr.x) * y
      const y0 = tl.y + (bl.y - tl.y) * y,
        y1 = tr.y + (br.y - tr.y) * y
      for (let u = 0; u < 20; u++) {
        const x = cx + ((u - 9.5) * pitch) / 20
        const c = grid?.centers[i],
          scale = (grid?.p ?? 0) / 22
        const px = Math.round(c ? c.x + scale * (u - 9.5 + c.shear * (v - 9.5)) : x0 + (x1 - x0) * x),
          py = Math.round(c ? c.y + scale * (v - 9.5 + c.slope * (u - 9.5)) : y0 + (y1 - y0) * x)
        if (px < 0 || px >= width || py < 0 || py >= height) continue
        const p = (py * width + px) * 4,
          g = data[p + 1]
        if (det.box.tint === 'white'
          ? g > 145 && Math.abs(data[p] - g) < 35 && Math.abs(data[p + 2] - g) < 35
          : g > 120 && g - data[p + 2] > 13 && Math.abs(data[p] - g) < 36) paper++
        cell[v * 20 + u] = g
        total += g
        blue += data[p + 2]
      }
    }
    const mean = total / 400
    // Expand the small luminance differences on washed-out HDR paper.
    if (paper < 300) cell.fill(0)
    else if (mean > 207) {
      // Vivid yellow retains much more of the print contrast. Applying the
      // full gain here also amplifies compression blocks on blank columns.
      const gain = (total - blue) / 400 > 70 ? 2 : 4
      for (let j = 0; j < 400; j++) cell[j] = Math.max(0, Math.min(255, 185 + (cell[j] - mean) * gain))
    }
    cells.push(cell)
  }
  return cells
}

// Compute the red mask at most once per camera frame. The decoder can
// reuse its pixel buffer on the next frame, so never cache by buffer identity.
export function frameSeals(pixels: Pixels, width: number, height: number, count: number, locked?: PaperMode) {
  return count >= 10 && (!locked || locked === 'white') ? paperSeals(pixels, width, height) : undefined
}

// A camera moving past chairs or a bright window can produce a steady
// outline. For two-column ballots check the left side for an official
// red seal or the pink paper itself before accepting an outline alone.
function printedFace(data: Pixels, width: number, height: number, box: Proposal) {
  let red = 0, pink = 0
  for (let j = 2; j < 18; j++) for (let i = 1; i <= 10; i++) {
    const x = Math.floor(box.x + i * box.w / 20), y = Math.floor(box.y + j * box.h / 20)
    if (x < 0 || y < 0 || x >= width || y >= height) continue
    const k = (y * width + x) * 4, r = data[k], g = data[k + 1], b = data[k + 2]
    if (r > 125 && r - g > 62 && r - b > 48 && g < 164) red++
    if (r > 185 && r - g > 25 && b - g > 4 && b > 125) pink++
  }
  return box.tint === 'pink' ? pink >= 55 : red >= 5
}

export async function withDetection(
  detector: BallotDetector,
  reading: ColumnReading,
  pixels: Pixels,
  width: number,
  height: number,
  count: number,
  zone: number,
  locked: PaperMode | undefined,
  classify?: StampReader,
  seals?: PaperSeal[],
  smallZone?: number,
  accept?: (box: Proposal) => boolean,
): Promise<ColumnReading> {
  let det = await detector.detect(pixels, width, height, zone, locked, count, seals, accept)
  if (det && !locked && count === 2 && !reading.row && !reading.match &&
      !printedFace(pixels, width, height, det.box)) det = undefined
  // A background row must not displace a detected pink ballot.
  if (locked === 'pink' && count === 2 && reading.bounds && !pinkRow(pixels, width, height, reading.bounds)) {
    reading = { present: false }
  }
  // A printed pink row can be readable even if it is below the ONNX
  // threshold. Preserve its own coordinates and scores together.
  if ((count === 2 || count === 3) && (locked ?? reading.paper) === 'pink' &&
      reading.present && (reading.row || reading.match)) {
    // Supplement faint two-column rows only after the paper has been locked.
    if (locked === 'pink' && count === 2 && reading.row && !reading.match && !reading.stampScores) {
      const scores = pinkScores(pixels, width, height, reading.row)
      if (scores) return { ...reading, stampScores: scores }
    }
    return reading
  }
  // The fallback is local to one selected station. Keep existing detections
  // and scored rows, including before the camera has locked the paper colour.
  if (!det && smallZone !== undefined && count === 6 && (!locked || locked === 'yellow') &&
      (!reading.paper || reading.paper === 'yellow') && !reading.match && !reading.stampScores) {
    const small = await detector.small(pixels, width, height, Math.min(zone, smallZone), accept)
    if (small) {
      const { corners, confidence, box } = small
      const result: ColumnReading = {
        present: true, paper: 'yellow', bounds: box, detection: { corners, confidence, small: true },
      }
      if (classify) {
        const cells = detectorCells(pixels, width, height, small, count)
        if (cells) result.stampScores = classify(cells, 0)
      }
      return result
    }
  }
  if (!det) {
    // A strongly tilted yellow ballot can still have a readable portrait
    // row. Do not let a bare background box start or extend a short vote.
    if ((count === 2 || count === 3) && !(reading.match && (locked ?? reading.paper) === 'yellow'))
      return { present: false }
    return reading
  }
  const { box, corners, confidence } = det
  // During a hand-off two white ballots can touch. The merged outline
  // stretches the stamp cells across two rows. Only a separately located
  // printed row can supply a number when the outline exceeds one ballot.
  if (box.tint === 'white' && count >= 4 && count < 10) {
    const joined = box.w > (count + 3.35) * box.h * .22
    if (reading.row && reading.present && (joined || reading.match)) return reading
    if (joined) return { present: false }
  }
  if (compactLayout(count, box.tint)) {
    const result: ColumnReading = { present: true, paper: box.tint, bounds: box, detection: { corners, confidence } }
    if (classify && box.tint !== 'pink') {
      const cells = detectorCells(pixels, width, height, det, count)
      if (cells) result.stampScores = classify(cells, 0, box.w)
    }
    return result
  }
  // Never combine the location from one paper with a different paper's scores.
  if (reading.present && reading.bounds) {
    const a = reading.bounds
    const dx = Math.abs(a.x + a.w / 2 - box.x - box.w / 2),
      dy = Math.abs(a.y + a.h / 2 - box.y - box.h / 2)
    if (dx > box.w * 0.33 || dy > box.h * 0.33) return reading
    if (reading.longPaper) {
      if (box.tint !== 'white' || Math.abs(a.w - box.w) > a.w * 0.3) return reading
      // Keep the calibrated bounds for motion tracking and vote attribution.
      return { ...reading, detection: { corners, confidence } }
    }
  }
  // The CNN can draw a provisional outline during the hand-off. Only the
  // calibrated row reader can open a long white paper event or cast a vote.
  if (count >= 10 && box.tint === 'white' && !reading.present)
    return { ...reading, bounds: box, detection: { corners, confidence } }
  const result: ColumnReading = {
    ...reading,
    present: true,
    bounds: box,
    paper: reading.paper ?? locked ?? box.tint,
    detection: { corners, confidence },
  }
  if (!reading.stampScores && classify && box.tint === 'yellow') {
    const cells = detectorCells(pixels, width, height, det, count)
    if (cells) result.stampScores = classify(cells, 0)
  }
  return result
}
