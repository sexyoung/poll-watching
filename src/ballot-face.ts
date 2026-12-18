import type { ColumnReading } from './ballot-columns'

export type InvalidReason = 'blank' | 'between'
export function describeInvalid(reason: InvalidReason) {
  return reason === 'blank' ? '整張票未見圈印，完全空白' : '圈印在兩欄正中間，無法辨別歸屬'
}

// The top band alone cannot establish a blank. Inspect an unobstructed,
// front-facing sheet at native resolution or finer, including both margins.
// Six-column yellow layout only. Find the actual printed rules in each frame.
const W = 224, H = 120, N = W * H
const pitch = 24
const center = (i: number) => 87 + i * pitch
export type Face = { pixels: Uint8Array; borders: number[] }

export function sampleFace(data: Uint8Array | Uint8ClampedArray, width: number, height: number, r: ColumnReading): Face | undefined {
  const b = r.bounds
  if (!b || !r.present || r.paper !== 'yellow' || !r.detection || r.detection.confidence < .96 ||
      b.w < 150 || b.w > W || b.h > H || b.w / b.h < 1.72 || b.w / b.h > 2.05 ||
      b.x < 2 || b.y < 2 || b.x + b.w > width - 2 || b.y + b.h > height - 2) return
  const pixels = new Uint8Array(2 * N)
  const profile = new Float32Array(W)
  let seal = 0
  for (let y = 0; y < H; y++) {
    const py = b.y + Math.floor((y + .5) * b.h / H)
    let paper = 0, run = 0
    for (let x = 0; x < W; x++) {
      const px = b.x + Math.floor((x + .5) * b.w / W)
      const k = (py * width + px) * 4
      const red = data[k], g = data[k + 1], blue = data[k + 2]
      const yellow = g > 120 && g - blue > 22 && Math.abs(red - g) < 32 && g < 251
      if (yellow) paper++
      if (x < 67 && red - g > 50 && g - blue > 10) seal++
      // Require exposed paper at the rim and reject wide occlusions.
      if ((x < 2 || x >= W - 2 || y < 2 || y >= H - 2) && !yellow) return
      run = yellow ? 0 : run + 1
      if (run > 20 && x >= 68) return
      pixels[y * W + x] = g
      pixels[N + y * W + x] = Math.min(255, Math.max(0, red - g + 96))
      profile[x] += g / H
    }
    if (paper < .45 * W) return
  }
  if (seal < 48) return
  const borders: number[] = []
  for (let j = 0; j < 6; j++) {
    for (const side of [-1, 1]) {
      let best = 0, line = 0
      for (let d = 7; d <= 10; d++) {
        const x = center(j) + side * d
        const score = (profile[x - 2] + profile[x + 2]) / 2 - profile[x]
        if (score > best) { best = score; line = x }
      }
      if (best < 14) return
      borders.push(line)
    }
  }
  return { pixels, borders }
}

type Decision = InvalidReason | number
type Reference = { face: Face; column: number }

// A confirmed marked sheet can teach the print of the OTHER columns only.
// Require three separate lifts at every point and never include this lift.
function reference(history: Reference[]) {
  if (history.length < 6) return
  const print = new Uint8Array(2 * N)
  for (let x = 0; x < W; x++) {
    const sources = history.filter(r => Math.abs(center(r.column - 1) - x) > 10)
    if (sources.length < 3) return
    for (let i = x; i < 2 * N; i += W) {
      const values = sources.map(r => r.face.pixels[i]).sort((a, b) => a - b)
      print[i] = values[values.length >> 1]
    }
  }
  return print
}

// A residual must look like a single small ring. Even a weak extra stroke,
// changes in print, a shadow or a shifted edge block automatic invalidation.
function compare(face: Face, print: Uint8Array): Decision | undefined {
  let left = W, right = -1, top = H, bottom = -1
  // Remove a uniform exposure change, but keep local, even faint, ink.
  let exposure = 0, tint = 0
  for (let i = 0; i < N; i++) {
    exposure += print[i] - face.pixels[i]
    tint += face.pixels[i + N] - print[i + N]
  }
  exposure = Math.round(exposure / N)
  tint = Math.round(tint / N)
  if (Math.abs(exposure) > 15 || Math.abs(tint) > 8) return
  const ink = []
  let faint = 0
  for (let i = 0; i < N; i++) {
    const dark = print[i] - face.pixels[i] - exposure
    const red = face.pixels[i + N] - print[i + N] - tint
    if (dark >= 3 || red >= 3) faint++
    if (Math.abs(dark) <= 5 && Math.abs(red) <= 5) continue
    if (dark < -5 || red < -5) return
    const x = i % W, y = Math.floor(i / W)
    left = Math.min(left, x)
    right = Math.max(right, x)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y)
    if (dark >= 22 || red >= 22) ink.push({ x, y })
  }
  if (right < 0) return faint < 5 ? 'blank' : undefined
  const w = right - left + 1, h = bottom - top + 1
  if (Math.min(w, h) < 5 || Math.max(w, h) > 14 || Math.abs(w - h) > 2 || ink.length > .85 * w * h) return
  const cx = (left + right) / 2, cy = (top + bottom) / 2
  const sectors = new Set<number>()
  let bar = 0
  for (const { x, y } of ink) {
    const u = (x - cx) / w, v = (y - cy) / h
    const radius = Math.hypot(u, v)
    if (radius > .61) return
    if (radius >= .31) sectors.add(Math.round(Math.atan2(v, u) * 4 / Math.PI) & 7)
    if (Math.abs(v) <= .12 && Math.abs(u) < .3) bar++
  }
  if (sectors.size < 8 || bar < 2) return
  for (let j = 0; j < 6; j++) {
    const [start, end, next] = face.borders.slice(j * 2)
    if (left > start && right < end) return j + 1
    // Contact with a rule or a mark favouring one side needs review.
    if (left > end && right < next && Math.abs(cx - (end + next) / 2) <= .5) return 'between'
  }
}

export class FaceReview {
  private history: Reference[] = []
  private print?: Uint8Array
  private sample?: Face
  private frames = 0
  private agreed?: Decision

  add(face: Face) {
    this.frames++
    if (this.print) {
      const result = compare(face, this.print)
      if (this.frames === 1) this.agreed = result
      else if (this.agreed !== result) this.agreed = undefined
    } else if (this.frames === 2) this.sample = face
  }

  // Reading a live result must not consume samples or train the reference.
  get decision() {
    return this.frames >= 3 ? this.agreed : undefined
  }

  finish(candidate: number | null, possibleInk: boolean) {
    const { frames, sample, decision } = this
    this.frames = 0
    this.sample = this.agreed = undefined
    if (frames < 3) return
    if (candidate && sample && !this.print) {
      this.history.push({ column: candidate, face: sample })
      if (this.history.length > 12) this.history.shift()
      this.print = reference(this.history)
      if (this.print) this.history = []
    }
    if (decision === 'blank' && possibleInk && !candidate) return
    return decision
  }
}
