import type { ColumnReading } from './ballot-columns'
import type { Rect } from './geometry'

interface View {
  time: number
  box: Rect
  ring: number
  clear: boolean
  stamp: number
  multi: number
}

// Scores use different scales. Count only unambiguous leaders within a reader.
function lead(row: number[] | undefined, threshold: number, gap: number) {
  if (row?.length !== 6) return 0
  const score = Math.max(...row)
  if (score < threshold) return 0
  const i = row.indexOf(score)
  return row.every((v, j) => j === i || score - v >= gap) ? i + 1 : 0
}

// Short, causal window for the six-column yellow reader. Never supplies
// evidence to the final decision, the presentation gate or the ballot count.
export class EarlyPreview {
  private views: View[] = []
  private shown = 0
  private last = -Infinity
  current: number | null = null

  reset() {
    this.views = []
    this.shown = 0
    this.last = -Infinity
    this.current = null
  }

  update(time: number, reading: ColumnReading, normal: number | null) {
    const b = reading.bounds
    if (!b || !reading.present || reading.held || reading.distant === null || reading.paper !== 'yellow') {
      this.reset()
      if (reading.present && !reading.held && reading.distant !== null) this.current = normal
      return
    }
    const old = this.views.at(-1)
    let interrupted = false
    if (old) {
      if (time <= old.time) return
      const p = old.box
      const jump = Math.hypot(b.x - p.x + (b.w - p.w) / 2, b.y - p.y + (b.h - p.h) / 2)
      if (time - old.time > .15 || jump > Math.min(b.h, p.h) * .65 || Math.abs(p.w - b.w) > p.w * .35) {
        const previous = this.views.at(-2)
        interrupted = !!previous && old.time - previous.time < .075
        this.reset()
      }
    }
    const ring = lead(reading.rings, -2, 2)
    const stamp = lead(reading.stampScores, .8, .2)
    const multi = lead(reading.multiScale?.scores, -3, 3)
    const view = { time, box: b, ring, stamp, multi, clear: ring > 0 && (reading.rings?.[ring - 1] ?? -1) >= 0 }
    this.views.push(view)
    this.views = this.views.filter(v => time - v.time <= .26).slice(-9)
    // A stale aggregate must not label the first frame after a tracking break.
    this.current = interrupted ? null : this.decide(view, normal)
  }

  private decide(end: View, normal: number | null) {
    const views = this.views, first = views[0]
    const span = end.time - first.time
    // At low frame rates defer to the existing whole-lift reader.
    if (views.length < 3 || span < .06 || span / (views.length - 1) >= .075) return normal
    if (normal && normal === this.shown) return normal

    const recent = views.slice(-5)
    const b = end.box, p = first.box
    const steady = Math.abs(b.y - p.y) < b.h * .3 && Math.abs(b.x - p.x) < b.w * .25
    const rising = p.y - b.y > b.h * .35 && Math.abs(b.x - p.x) < b.w
    const hits = (key: 'ring' | 'stamp' | 'multi', n: number) => views.filter(v => v[key] === n).length
    for (const n of normal ? [normal] : new Set([end.ring, end.stamp, end.multi])) {
      if (!n) continue
      const r = hits('ring', n), s = hits('stamp', n), m = hits('multi', n)
      const consecutive = recent.slice(-3).every(v => v.ring === n)
      const clear = recent.filter(v => v.clear && v.ring === n).length
      const conflict = recent.some(v => v.clear && v.ring !== n)
      // A switch needs stronger corroboration than the initial number.
      const switchSupported = normal && !conflict && ((s >= 3 && m >= 2) || r >= 4)
      if (this.shown && this.shown !== n && !switchSupported) continue
      // Once the usual presentation gate opens, check for recent support.
      // Before that point require repeated clear rings or agreement between readers.
      const supported = (r > 0 && s > 0 && !conflict) || consecutive || s >= 4 ||
        (r + s + m >= 3 && [r, s, m].filter(Boolean).length >= 2)
      const direct = end.ring === n && r >= 3 && clear >= 2 && (!conflict || clear >= 3) &&
        (s + m > 0 || clear >= 4 || consecutive)
      const agreement = (end.stamp === n || end.multi === n) && ((s >= 3 && m >= 2) || (m >= 3 && r >= 2)) &&
        !conflict && !recent.some(v => v.stamp && v.stamp !== n)
      if ((normal && (supported || b.w > 224)) || ((steady || rising) && (direct || agreement))) {
        this.shown = n
        this.last = end.time
        return n
      }
    }
    // Bridge brief loss of contrast, never a conflicting reading.
    return this.shown && !normal && end.time - this.last <= .2 &&
      !recent.some(v => v.clear && v.ring !== this.shown) ? this.shown : null
  }
}
