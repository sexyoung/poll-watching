import { paperSeals, type PaperSeal } from './ballot-long.ts'
import { proposals, patch, PATCH_WIDTH, PATCH_HEIGHT, type Proposal, type Tint } from './ballot-proposals.ts'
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

type ModelFile = 'ballot-detector.onnx' | 'ballot-white-v2.onnx'
type Loader = (file: ModelFile) => Promise<Uint8Array>

// Select a model per proposal, including before the first colour lock.
// A byte array pins a single checkpoint for controlled replay comparisons.
export function createDetector(model: Loader | Uint8Array, wasmUrl?: string) {
  const sessions = new Map<ModelFile, ReturnType<typeof createPredictor>>()
  async function predict(pixels: Pixels, width: number, height: number, boxes: Proposal[], count = 0) {
    if (!boxes.length) return
    const groups = new Map<ModelFile, Proposal[]>()
    for (const box of boxes) {
      const file =
        typeof model === 'function' && count >= 10 && box.tint === 'white'
          ? 'ballot-white-v2.onnx'
          : 'ballot-detector.onnx'
      if (!groups.has(file)) groups.set(file, [])
      groups.get(file)!.push(box)
    }
    let best: Detection | undefined
    for (const [file, regions] of groups) {
      let session = sessions.get(file)
      if (!session) {
        session = createPredictor(typeof model === 'function' ? await model(file) : model, wasmUrl)
        sessions.set(file, session)
      }
      const found = await (await session).predict(pixels, width, height, regions)
      if (found && (!best || found.confidence > best.confidence)) best = found
    }
    return best
  }
  return {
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
    ) {
      const tint: Tint | undefined =
        locked === 'printed-yellow' ? 'yellow' : locked === 'other' ? undefined : locked
      return predict(pixels, width, height, proposals(pixels, width, height, zone, tint, count, seals), count)
    },
    predict,
  }
}

export type BallotDetector = ReturnType<typeof createDetector>

// The outline can miss a curled corner by a whole column. Locate the
// repeated dark portraits independently before sampling the stamp band.
function portraitGrid(data: Pixels, width: number, height: number, det: Detection, count: number, unit: number) {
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
  let best = 6,
    grid
  for (let p = unit * 0.84; p <= unit * 1.32; p += 0.5) {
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
      if (hits >= count - (seal === undefined ? 1 : 2) && score > best) {
        best = score
        grid = { first, p }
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
  if (count < 4 || meanWidth * pitch < 13 || cellHeight < 0.15 || cellHeight > 0.34) return
  const grid = portraitGrid(data, width, height, det, count, pitch * meanWidth)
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
        if (g > 120 && g - data[p + 2] > 13 && Math.abs(data[p] - g) < 36) paper++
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
): Promise<ColumnReading> {
  const det = await detector.detect(pixels, width, height, zone, locked, count, seals)
  if (!det) return reading
  const { box, corners, confidence } = det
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
