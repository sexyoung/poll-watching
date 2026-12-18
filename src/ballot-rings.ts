import type { ColumnReading } from './ballot-columns'
import { compactGrid } from './ballot-detector.ts'

type Pixels = Uint8Array | Uint8ClampedArray

// Sample before any contrast transform, in the coordinate system of the
// printed columns. The same sampler is used for training and inference.
export function sampleRings(data: Pixels, width: number, height: number, reading: ColumnReading) {
  const { bounds, detection } = reading
  if (!reading.present || reading.paper !== 'yellow' || !bounds || !detection ||
      bounds.w > 224 || bounds.w < 96) return
  const box = { ...bounds, tint: 'yellow' as const }
  const grid = compactGrid(data, width, height, box, 6)
  if (!grid) return
  const { centers, p } = grid
  const cells = new Uint8Array(6 * 3 * 256)
  let paper = 0
  for (const [j, c] of centers.entries()) {
    for (let i = 0; i < 256; i++) {
      const u = ((i % 16) - 7.5) * p / 16
      const v = ((i >> 4) - 7.5) * p / 16
      const x = c.x + u + v * c.shear
      const y = c.y + v + u * c.slope
      if (!(x >= 0 && x < width - 1 && y >= 0 && y < height - 1)) continue
      const a = x % 1, b = y % 1
      const k = ((y | 0) * width + (x | 0)) * 4
      const g = data[k + 1]
      if (g > 115 && g - data[k + 2] > 11 && Math.abs(data[k] - g) < 38) paper++
      for (let t = 0; t < 3; t++) {
        const l = k + t, m = l + width * 4
        cells[(3 * j + t) * 256 + i] = Math.round(
          (data[l] * (1 - a) + data[l + 4] * a) * (1 - b) + (data[m] * (1 - a) + data[m + 4] * a) * b,
        )
      }
    }
  }
  if (paper < 256 * 5.1) return
  return cells
}

export async function createRingReader(model: Uint8Array, wasmUrl?: string) {
  const ort = await import('onnxruntime-web/wasm')
  ort.env.wasm.numThreads = 1
  if (wasmUrl) ort.env.wasm.wasmPaths = { wasm: wasmUrl }
  const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] })
  return {
    release: () => session.release(),
    async predict(cells: Uint8Array) {
      const input = new ort.Tensor('uint8', cells, [6, 3, 16, 16])
      try {
        const { scores } = await session.run({ cells: input })
        try {
          return Array.from(scores.data as Float32Array)
        } finally {
          scores.dispose()
        }
      } finally {
        input.dispose()
      }
    },
  }
}

// Fallback for a lift the averaged rule leaves undecided. Only count frames
// where a column leads with a positive score: weak negative leads and a
// single bright frame cannot decide. Abstain unless one column clearly wins.
export function raisedRingCandidate(rows: number[][]) {
  if (rows.length < 2) return null
  const leads = rows[0].map(() => 0)
  for (const row of rows) {
    const best = Math.max(...row)
    if (best > 0) leads[row.indexOf(best)]++
  }
  const top = Math.max(...leads), k = leads.indexOf(top)
  const rival = Math.max(...leads.filter((_, i) => i !== k))
  return top >= 3 && top >= 3 * rival ? k + 1 : null
}

// Pool each column separately, as in training. No strengthening a single
// fleeting peak with low scores from a different column or a later lift.
export function ringCandidate(rows: number[][]) {
  if (rows.length < 2) return null
  const ranked = rows[0].map((_, i) => {
    const top = rows.map(row => row[i]).sort((a, b) => b - a).slice(0, 3)
    return { i, score: top.reduce((a, b) => a + b, 0) / top.length }
  }).sort((a, b) => b.score - a.score)
  const [best, second] = ranked
  if (best.score < -2 || second.score >= 1 || best.score - second.score < 2) return null
  const wins = rows.filter(row => row[best.i] > -4 && row.every((v, i) => i === best.i || v < row[best.i]))
  return wins.length >= 2 ? best.i + 1 : null
}
