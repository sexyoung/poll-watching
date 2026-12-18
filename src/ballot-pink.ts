import type { Anchor } from './ballot'
import type { Rect } from './geometry'
import weights from './pink-stamp.json' with { type: 'json' }

type Pixels = Uint8Array | Uint8ClampedArray

// Dark red ink on pink paper reduces green and blue, while the red
// channel changes very little. Subtract the surrounding paper in each
// direction to suppress folds, the edge of the sheet and printed rules.
function pinkFeatures(data: Pixels, width: number, height: number,
  digit: Anchor, dx: number, dy: number) {
  const side = 17
  const chroma = new Float32Array(side * side)
  const luma = new Float32Array(side * side)
  let pink = 0
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) {
    const u = (i - 8) / 20, v = (j - 8) / 20 - .56
    const x = Math.round(digit.x + dx * u - dy * v), y = Math.round(digit.y + dy * u + dx * v)
    if (x < 0 || y < 0 || x >= width || y >= height) return
    const k = 4 * (y * width + x), r = data[k], g = data[k + 1], b = data[k + 2]
    if (r > 175 && r - g > 20 && b - g > 4 && b > 125) pink++
    const pos = j * side + i
    chroma[pos] = r - .4 * g - .6 * b
    luma[pos] = r
  }
  if (pink < side * side * .9) return
  function mean(values: Float32Array, k: number) {
    let s = 0
    for (let i = k - side; i <= k + side; i += side) s += values[i - 1] + values[i] + values[i + 1]
    return s / 9
  }
  let best = -Infinity, features
  const diagonal = side * 3
  const offsets = [-5, 5, -side * 5, side * 5, -diagonal - 3, -diagonal + 3, diagonal - 3, diagonal + 3]
  for (let j = 6; j <= 10; j++) for (let i = 6; i <= 10; i++) {
    const k = j * side + i, peak = mean(chroma, k), red = mean(luma, k)
    let strength = 0, low = Infinity, high = -Infinity, variation = 0, supported = 0
    for (const off of offsets) {
      const diff = peak - mean(chroma, k + off)
      strength += diff / 8
      if (diff > 2) supported++
      low = Math.min(low, diff)
      high = Math.max(high, diff)
      variation += Math.abs(mean(luma, k + off) - red) / 8
    }
    const score = strength + .35 * low - .5 * variation
    if (score > best) {
      best = score
      features = [strength, low, high, variation, supported]
    }
  }
  return features
}

export function pinkScores(data: Pixels, width: number, height: number, row: Anchor[]) {
  if (row.length !== 2) return
  const dx = row[1].x - row[0].x, dy = row[1].y - row[0].y
  if (dx < 18 || dx > 40 || Math.abs(dy) > dx * .45) return
  const scores = []
  for (const digit of row) {
    const f = pinkFeatures(data, width, height, digit, dx, dy)
    if (!f) return
    const margin = f.reduce((n, v, i) => n + weights[i + 1] * v, weights[0])
    // Reject large brightness changes and isolated compression edges,
    // even when the fitted colour model gives them a high score.
    scores.push(f[0] >= 3.2 && f[3] < 4 && f[4] >= 5 ? 1 / (1 + Math.exp(-margin)) : 0)
  }
  return scores
}

// A tally sheet behind the presenter also has rows of printed numbers.
// Sample only the expected tint near the candidate row, without relocking.
export function pinkRow(data: Pixels, width: number, height: number, box: Rect) {
  let hits = 0
  for (let j = 2; j <= 4; j++) for (let i = 5; i <= 9; i++) {
    const x = Math.floor(box.x + box.w * i / 10), y = Math.floor(box.y + box.h * j / 10)
    if (x < 0 || y < 0 || x >= width || y >= height) continue
    const k = (y * width + x) * 4
    if (data[k] > 145 && data[k] - data[k + 1] > 17 && data[k + 2] > 100) hits++
  }
  return hits >= 7
}
