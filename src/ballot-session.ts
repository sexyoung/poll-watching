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
  private scoredFrames = 0
  private evidence: number[]
  private wins: number[]

  constructor(count: number) {
    this.counts = Array(count).fill(0)
    this.evidence = Array(count).fill(0)
    this.wins = Array(count).fill(0)
  }

  candidate(): number | null {
    const ranked = this.evidence.map((score, i) => ({ score, i })).sort((a, b) => b.score - a.score)
    const [first, next] = ranked
    // Two isolated peaks should not decide a long sequence of ambiguous frames.
    const required = Math.max(2, Math.ceil(this.scoredFrames / 5))
    return first.score >= 8 && first.score > (next?.score ?? 0) * 1.35 && this.wins[first.i] >= required ? first.i + 1 : null
  }

  observe(time: number, reading: ColumnReading): Presentation | null {
    const closed = this.end >= 0 && time - this.end > 0.55 ? this.finish() : null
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

  finish(): Presentation | null {
    if (this.start < 0) return null
    const event = this.samples >= 2 ? { start: this.start, end: this.end, candidate: this.candidate() } : null
    if (event) {
      if (event.candidate === null) this.unresolved++
      else this.counts[event.candidate - 1]++
    }
    this.previousPaper = undefined
    this.samples = 0
    this.scoredFrames = 0
    this.start = this.end = -1
    this.evidence.fill(0)
    this.wins.fill(0)
    return event
  }
}
