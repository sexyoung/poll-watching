// Green-channel crops from the stamp band, in paper coordinates. A shared
// classifier sees neither the candidate index nor the printed portrait.
export const CELL_SIZE = 20
export type StampReader = (cells: Uint8Array[], quality: number, paperWidth?: number) => number[] | undefined

export function stampCells(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  count: number,
  first: number,
  spacing: number,
  tall: number,
  slope: number,
  shear: number,
  edge: (x: number) => number,
  end: number,
) {
  const cells: Uint8Array[] = []
  const scale = spacing / CELL_SIZE
  for (let i = 0; i < count; i++) {
    const x = first + spacing * i
    const cell = new Uint8Array(CELL_SIZE ** 2)
    cells.push(cell)
    if (x > end) continue
    const cx = x
    const cy = edge(x) + tall * 0.136
    let paper = 0
    for (let v = 0; v < CELL_SIZE; v++) {
      const dy = (v - 9.5) * scale
      for (let u = 0; u < CELL_SIZE; u++) {
        const dx = (u - 9.5) * scale
        const px = Math.round(cx + dx + shear * dy)
        const py = Math.round(cy + dy + slope * dx)
        if (px < 0 || py < 0 || px >= width || py >= height) continue
        const j = (py * width + px) * 4
        const g = pixels[j + 1]
        if (g > 105 && g - pixels[j + 2] > 30 && pixels[j] - g < 48) paper++
        cell[v * CELL_SIZE + u] = g
      }
    }
    if (paper < cell.length * 0.75) cell.fill(0)
  }
  return cells
}

// Find the printed column borders independently of the portrait detector.
// The right edge of the red seal anchors the first column even when a hand
// hides one or more portraits at the far end.
export function alignGrid(
  gray: (x: number, y: number) => number,
  edge: (x: number) => number,
  origin: number,
  end: number,
  tall: number,
  count: number,
  sealRight: number,
  sealedPitch?: number,
) {
  const pitch = sealedPitch ?? tall / 4.9
  const slope = (edge(end - pitch) - edge(origin + pitch)) / (end - origin - 2 * pitch)
  if (!Number.isFinite(slope) || Math.abs(slope) > 0.55) return
  let best = 0
  let result
  const start = Math.round(sealRight - pitch)
  const length = Math.ceil(end - start)
  if (length < 2 * pitch) return
  const profile = new Float32Array(length)
  const top = Array.from({ length }, (_, i) => edge(start + i))
  for (let tilt = -0.3; tilt < 0.31; tilt += 0.075) {
    const shear = tilt - slope
    const center = sealRight + pitch * 1.04 - shear * tall * 0.42
    // A thin dark rule is flanked by lighter paper on both sides.
    for (let i = 0; i < length; i++) {
      let score = 0
      for (let j = 0; j < 12; j++) {
        const dy = tall * (0.055 + 0.019 * j)
        const x = start + i + shear * (dy - 0.135 * tall)
        const y = top[i] + dy
        const v = gray(x, y)
        score += Math.min(35, Math.max(0, Math.min(gray(x - pitch * 0.105, y), gray(x + pitch * 0.105, y)) - v))
      }
      profile[i] = score / 12
    }
    for (let p = pitch * 0.83; p <= pitch * 1.14; p += 0.5) {
      for (let first = center - 0.52 * pitch; first < center + 0.52 * pitch; first += 1) {
        if (first < origin + 2.75 * p || first > origin + 4.35 * p) continue
        // A compressed grid can skip whole columns. Check the last
        // column against the right margin when both edges are visible.
        if (sealedPitch && Math.abs(first + (count - .28) * p - end) > pitch * .55) continue
        let score = 0
        for (let j = 0; j < count; j++) {
          const i = Math.round(first + (j - 0.5) * p - start)
          if (i < 1 || i >= length - 1) continue
          score += Math.min(18, Math.max(profile[i], profile[i - 1] * 0.89, profile[i + 1] * 0.89))
        }
        score =
          score / count -
          (4 * Math.abs(first - center)) / pitch -
          (4 * Math.abs(p - pitch)) / pitch -
          2 * Math.abs(tilt)
        if (score > best) {
          best = score
          result = { first, spacing: p, shear, slope, quality: score }
        }
      }
    }
  }
  return best >= 3 ? result : undefined
}

// On long white ballots the top of each portrait is a local landmark.
// Follow its neighbours' slope so a bowed sheet need not be flat.
export function longStampCells(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  row: { x: number; y: number }[],
  pitch: number,
) {
  return row.map(({ x, y }, i) => {
    const a = row[Math.max(0, i - 1)],
      b = row[Math.min(i + 1, row.length - 1)]
    const slope = (b.y - a.y) / (b.x - a.x)
    const cell = new Uint8Array(CELL_SIZE ** 2)
    let visible = 0,
      total = 0,
      peak = 0,
      squares = 0
    for (let j = 0; j < CELL_SIZE; j++)
      for (let k = 0; k < CELL_SIZE; k++) {
        const dx = ((k - 9.5) * pitch) / CELL_SIZE,
          dy = ((j - 9.5) / CELL_SIZE - 1) * pitch
        const px = Math.round(x + dx - slope * dy),
          py = Math.round(y + dy + slope * dx)
        if (px < 0 || py < 0 || px >= width || py >= height) continue
        const p = 4 * (py * width + px),
          g = pixels[p + 1]
        if (g > 125 && Math.abs(pixels[p] - g) < 31 && Math.abs(pixels[p + 2] - g) < 36) visible++
        total += g
        squares += g * g
        peak = Math.max(peak, g)
        cell[j * CELL_SIZE + k] = g
      }
    // A bowed or partly hidden row may place the crop over the ceiling.
    // Exclude strong highlights and dark background edges on white paper.
    const mean = total / cell.length
    if (visible < 300 || peak - mean > 32 || squares / cell.length - mean * mean > 15 ** 2) cell.fill(0)
    return cell
  })
}
