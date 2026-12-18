// Shared weights for each cell. No column index or event metadata is used.
import weights from './distant-model.json' with { type: 'json' }

const cell = 144
function median(a: number[]) {
  a.sort((x, y) => x - y)
  return (a[a.length / 2 - 1] + a[a.length / 2]) / 2
}

export function distantScores(cells: Uint8Array, parameters = weights) {
  if (cells.length !== 6 * cell) throw new RangeError('Expected six 12 × 12 cells')
  const [hidden, offset, output, bias] = parameters
  const x = new Float32Array(cells.length)
  for (let j = 0; j < x.length; j += cell) {
    let mean = 0,
      contrast = 0
    for (let i = j; i < j + cell; i++) mean += cells[i] / cell
    for (let u = 0; u < 12; u++) {
      const column = []
      for (let i = j + u; i < j + cell; i += 12) column.push(cells[i])
      const base = median(column) + 0.4 * mean
      for (let i = j + u; i < j + cell; i += 12) {
        x[i] = base - 1.4 * cells[i]
        contrast += Math.abs(x[i]) / cell
      }
    }
    for (let i = j; i < j + cell; i++) x[i] = Math.max(-2, Math.min(4, x[i] / Math.max(4, contrast)))
  }
  for (let i = 0; i < cell; i++) {
    const peers = []
    for (let j = i; j < x.length; j += cell) peers.push(x[j])
    const background = 0.6 * median(peers)
    for (let j = i; j < x.length; j += cell) x[j] -= background
  }
  const scores = []
  for (let j = 0; j < x.length; j += cell) {
    let score = bias[0]
    for (let k = 0; k < offset.length; k++) {
      let v = offset[k]
      for (let i = 0; i < cell; i++) v += hidden[k * cell + i] * x[j + i]
      score += Math.max(0, v) * output[k]
    }
    scores.push(score)
  }
  return scores
}

export interface RowEvidence {
  quality: number
  pitch: number
  scores: number[]
}

export function selectNumber(scores: number[]) {
  const [best, next] = [...scores].sort((a, b) => b - a)
  return best >= 0 && best - next >= 2 && next < 1 ? scores.indexOf(best) + 1 : null
}

// Never replace a reported number. In the wider tracking view, accept a
// second opinion only when the original model also prefers that column,
// sees no competing mark and the mean of the two logits is positive.
export function supplement(scores: number[], frames: number, original?: number[]) {
  if (frames < 2) return null
  const candidate = selectNumber(scores)
  if (!candidate || !original) return candidate
  const i = candidate - 1
  const rival = Math.max(...original.filter((_, j) => j !== i))
  if (rival >= 0 || original[i] - rival < 2 || original[i] + scores[i] <= 0) return null
  return candidate
}

// Ignore smaller sheets behind the foreground lift. A single oversized
// proposal can be two overlapping sheets, so use the second largest pitch.
export function readLift<T extends RowEvidence>(rows: T[]) {
  if (!rows.length) return
  const pitches = rows.map((r) => r.pitch).sort((a, b) => b - a)
  const cutoff = 0.84 * (pitches[1] ?? pitches[0])
  const rank = (r: T) => r.quality + 2 * r.pitch
  const chosen = rows
    .filter((r) => r.pitch >= cutoff)
    .sort((a, b) => rank(b) - rank(a))
    .slice(0, 10)
  const weights = [1, 0.9, 0.7].slice(0, chosen.length)
  const norm = weights.reduce((a, b) => a + b, 0)
  const scores = Array.from({ length: 6 }, (_, j) => {
    const top = chosen.map((r) => r.scores[j]).sort((a, b) => b - a)
    return weights.reduce((sum, v, k) => sum + v * top[k], 0) / norm
  })
  const candidate = selectNumber(scores)
  const best = candidate
    ? chosen.reduce((a, b) => (a.scores[candidate - 1] >= b.scores[candidate - 1] ? a : b))
    : chosen[0]
  return { candidate, best, scores, frames: chosen.length }
}
