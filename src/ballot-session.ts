import type { ColumnReading, PaperMode } from './ballot-columns'

export interface Presentation {
  start: number
  end: number
  candidate: number | null
}

// Time is video time in seconds. The same candidate may win consecutive
// presentations. Only the paper leaving the display area separates them.
export class BallotSession {
  readonly counts: number[]
  unresolved = 0
  private locked?: PaperMode
  private previousPaper?: PaperMode

  get paper() { return this.locked }

  get tracking() { return this.start >= 0 && !this.lowered }

  resetPaper() {
    this.locked = undefined
    this.previousPaper = undefined
  }

  private start = -1
  private end = -1
  private visible = -1
  private raisedY = Infinity
  private lowered = false
  private pose?: { time: number; x: number; y: number; reading: ColumnReading; used: boolean }
  private samples = 0
  private hasBlurred = false
  private scoredFrames = 0
  private evidence: number[]
  private wins: number[]
  private support: number[]
  private tracked: number[]

  constructor(count: number) {
    this.counts = Array(count).fill(0)
    this.evidence = Array(count).fill(0)
    this.tracked = Array(count).fill(0)
    this.wins = Array(count).fill(0)
    this.support = Array(count).fill(0)
  }

  candidate(): number | null {
    const ranked = this.evidence.map((score, i) => ({ score, i })).sort((a, b) => b.score - a.score)
    const [first, next] = ranked
    // Two isolated peaks should not decide a long sequence of ambiguous frames.
    // During a hand-off, different sheets can appear in the same presentation.
    // Repeated conflicting readings must not be settled by extra blurry frames.
    if (this.hasBlurred && this.wins.some((wins, i) => i !== first.i && wins >= 2)) return null
    // A long, apparently blank paper can produce a few coincident edges
    // in one column. Include the steady frames with no mark in the quorum.
    if (this.raisedY !== Infinity && this.support[first.i] < this.samples / 10) return null
    const required = Math.max(2, Math.ceil(this.scoredFrames / 5))
    return first.score >= 8 && first.score > (next?.score ?? 0) * 1.35 && this.wins[first.i] >= required ? first.i + 1 : null
  }

  observe(time: number, reading: ColumnReading): Presentation | null {
    // During a sustained pan the entire row may briefly leave the crop.
    // Use the longer grace only after tracking a partial row for half a second.
    const grace = this.lowered ? 0.2 : this.visible - this.end >= 0.5 ? 1 : 0.55
    const closed = this.visible >= 0 && time - this.visible > grace + 1e-9 ? this.finish() : null
    if (reading.held && this.tracking) this.visible = time
    // A tracked frame can corroborate an earlier row, but cannot open a
    // presentation. Keep only the best track per column, avoiding double votes
    // when several overlapping tracks share frames.
    if (this.locked === 'white' && reading.confirmation && this.start >= 0) {
      const { candidate, sharp, direct, hits } = reading.confirmation
      const rank = (sharp ? 10 : direct ? 5 : 0) + hits
      this.tracked[candidate-1] = Math.max(this.tracked[candidate-1], rank)
    }
    if (!reading.present) return closed
    // Two agreeing views of the same sheet suffice, even for a blank vote.
    if (!this.locked && reading.paper) {
      if (this.previousPaper === reading.paper) this.locked = reading.paper
      this.previousPaper = reading.paper
    }
    if (this.start < 0) this.start = time
    this.visible = this.end = time
    if (reading.longPaper && reading.bounds) {
      // Use only pairs that agree on position. Buffer the first frame so
      // even a short two-frame pause can count, but a moving pass cannot.
      const { x, y, w, h } = reading.bounds
      const prev = this.pose
      const current = { time, x: x + w / 2, y: y + h / 2, reading, used: false }
      this.pose = current
      // Once the paper drops, a row on the tally sheet behind it must
      // not keep the old presentation alive through the hand-off.
      this.lowered = current.y - this.raisedY > h * 0.6
      if (this.lowered) {
        this.pose = undefined
        return closed
      }
      if (!prev) return closed
      const dt = time - prev.time
      const tolerance = reading.longPaper.pitch * Math.max(0.4, 12 * dt)
      if (dt <= 0 || dt > 0.2 || Math.hypot(current.x - prev.x, current.y - prev.y) > tolerance) return closed
      this.raisedY = Math.min(this.raisedY, current.y)
      if (!prev.used) this.accumulate(prev.reading)
      current.used = true
    } else this.pose = undefined
    this.accumulate(reading)
    return closed
  }

  private accumulate(reading: ColumnReading) {
    this.samples++
    if (reading.match) {
      if (reading.match.blurred) this.hasBlurred = true
      this.scoredFrames++
      const { scores, candidate, score, quality } = reading.match
      this.support[candidate - 1]++
      const sorted = [...scores].sort((a, b) => a - b)
      const mid = sorted.length >> 1
      const baseline = sorted.length === 1 ? 0 : (sorted[mid] + sorted[(sorted.length - 1) >> 1]) / 2
      // Motion-blurred portraits also blur the stamp. Limit the influence
      // of those frames, especially as the paper is being lowered.
      const focusWeight = Math.min(1, quality / 8) ** 2
      scores.forEach((value, i) => {
        this.evidence[i] += focusWeight * Math.min(25, Math.max(0, value - baseline - 2))
      })
      // Near ties on shadowed paper can swap winners as the sheet moves.
      const runnerUp = sorted.at(-2) ?? 0
      if (score > 8 && score - runnerUp >= 2) this.wins[candidate - 1]++
    }
  }

  private trackedCandidate() {
    const best = Math.max(...this.tracked)
    if (!best || this.tracked.filter(rank => rank > 0 && best-rank < 3).length !== 1) return null
    return this.tracked.indexOf(best)+1
  }

  finish(): Presentation | null {
    if (this.start < 0) return null
    const event = this.samples >= 2 ? { start: this.start, end: this.end, candidate: this.candidate() ?? this.trackedCandidate() } : null
    if (event) {
      if (event.candidate === null) this.unresolved++
      else this.counts[event.candidate - 1]++
    }
    this.previousPaper = undefined
    this.samples = 0
    this.hasBlurred = false
    this.scoredFrames = 0
    this.pose = undefined
    this.raisedY = Infinity
    this.lowered = false
    this.start = this.end = this.visible = -1
    this.evidence.fill(0)
    this.wins.fill(0)
    this.support.fill(0)
    this.tracked.fill(0)
    return event
  }
}
