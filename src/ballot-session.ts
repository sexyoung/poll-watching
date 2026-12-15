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

  resetPaper() {
    this.locked = undefined
    this.previousPaper = undefined
  }

  private start = -1
  private end = -1
  private samples = 0
  private hasBlurred = false
  private scoredFrames = 0
  private evidence: number[]
  private wins: number[]
  private tracked: number[]

  constructor(count: number) {
    this.counts = Array(count).fill(0)
    this.evidence = Array(count).fill(0)
    this.tracked = Array(count).fill(0)
    this.wins = Array(count).fill(0)
  }

  candidate(): number | null {
    const ranked = this.evidence.map((score, i) => ({ score, i })).sort((a, b) => b.score - a.score)
    const [first, next] = ranked
    // Two isolated peaks should not decide a long sequence of ambiguous frames.
    // During a hand-off, different sheets can appear in the same presentation.
    // Repeated conflicting readings must not be settled by extra blurry frames.
    if (this.hasBlurred && this.wins.some((wins, i) => i !== first.i && wins >= 2)) return null
    const required = Math.max(2, Math.ceil(this.scoredFrames / 5))
    return first.score >= 8 && first.score > (next?.score ?? 0) * 1.35 && this.wins[first.i] >= required ? first.i + 1 : null
  }

  observe(time: number, reading: ColumnReading): Presentation | null {
    const closed = this.end >= 0 && time - this.end > 0.55 ? this.finish() : null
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
    this.end = time
    this.samples++
    if (reading.match) {
      if (reading.match.blurred) this.hasBlurred = true
      this.scoredFrames++
      const { scores, candidate, score, quality } = reading.match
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
    return closed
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
    this.start = this.end = -1
    this.evidence.fill(0)
    this.wins.fill(0)
    this.tracked.fill(0)
    return event
  }
}
