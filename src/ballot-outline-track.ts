import type { Quad } from './sheet'

type Pixels = Uint8Array | Uint8ClampedArray
const COLS = 20, ROWS = 10
const SAMPLE_COUNT = COLS * ROWS
const MAX_ERROR = 25 * 3 * SAMPLE_COUNT

// Display-only tracking. Remember a sparse sample of the last detected
// sheet, never the whole frame or a candidate number. Compare against that
// original sample on every miss so the template cannot drift onto a hand.
export class BallotOutlineTrack {
  private anchor?: { corners: Quad; width: number; height: number; time: number }
  private samples = new Int32Array(SAMPLE_COUNT * 4)

  reset() { this.anchor = undefined }

  update(data: Pixels, width: number, height: number, time: number, corners: Quad | null): Quad | undefined {
    const old = this.anchor
    this.reset()
    if (corners) {
      const [a, b, c, d] = corners
      let n = 0
      // Stay inside the sheet when the bounding box includes background
      // along the slanted top and bottom edges.
      for (let j = 0; j < ROWS; j++) {
        const v = .1 + .8 * (j + .5) / ROWS
        for (let i = 0; i < COLS; i++) {
          const u = .06 + .88 * (i + .5) / COLS
          const x = Math.round((a.x * (1 - u) + b.x * u) * (1 - v) + (d.x * (1 - u) + c.x * u) * v)
          const y = Math.round((a.y * (1 - u) + b.y * u) * (1 - v) + (d.y * (1 - u) + c.y * u) * v)
          if (x < 0 || y < 0 || x >= width || y >= height) return
          const p = 4 * (y * width + x)
          this.samples[n++] = p
          this.samples[n++] = data[p]
          this.samples[n++] = data[p + 1]
          this.samples[n++] = data[p + 2]
        }
      }
      this.anchor = { corners, width, height, time }
      return
    }
    if (!old || old.width !== width || old.height !== height || time <= old.time || time - old.time > .2) return

    const [a, b, , d] = old.corners
    const rx = Math.min(36, Math.round((b.x - a.x) * .28))
    const ry = Math.min(30, Math.round((d.y - a.y) * .35))
    const s = this.samples
    let mean = 0
    for (let i = 2; i < s.length; i += 4) mean += s[i]
    const dark = mean / SAMPLE_COUNT - 20
    // Match paper colour and the darker print separately. A plain yellow
    // patch or a newly exposed white wall must not keep the outline alive.
    let best = MAX_ERROR, dx = 0, dy = 0
    const check = (x: number, y: number) => {
      if (Math.abs(x) > rx || Math.abs(y) > ry ||
          old.corners.some(p => p.x + x < 0 || p.y + y < 0 || p.x + x > width || p.y + y > height)) return
      const offset = 4 * (width * y + x)
      // Consecutive portrait columns can look alike. Prefer local motion.
      let error = 32 * (Math.abs(x) + Math.abs(y)), ink = 0, hits = 0
      for (let i = 0; i < s.length; i += 4) {
        const p = s[i] + offset
        const diff = Math.abs(s[i + 1] - data[p]) + Math.abs(s[i + 2] - data[p + 1]) + Math.abs(s[i + 3] - data[p + 2])
        // Limit the influence of a hand covering a few samples.
        error += Math.min(150, diff)
        if (error >= best) return
        if (s[i + 2] < dark) {
          ink++
          if (data[p + 1] < dark + 8 && diff < 120) hits++
        }
      }
      if (hits < 3 || hits < ink * .3) return
      best = error
      dx = x
      dy = y
    }
    check(0, 0)
    if (best > 0) {
      for (let y = -ry; y <= ry; y += 3) for (let x = -rx; x <= rx; x += 3) check(x, y)
      const cx = dx, cy = dy
      for (let y = cy - 2; y <= cy + 2; y++) for (let x = cx - 2; x <= cx + 2; x++) check(x, y)
    }
    if (best >= MAX_ERROR) {
      // A single obscured frame must not destroy the reference. Retry
      // without extending its lifetime or reporting a visual match.
      if (time - old.time <= .08) this.anchor = old
      return
    }
    old.time = time
    this.anchor = old
    if (!dx && !dy) return old.corners
    return old.corners.map(p => ({ x: p.x + dx, y: p.y + dy })) as Quad
  }
}
