import type { ColumnReading } from './ballot-columns'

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
  private start = -1
  private end = -1
  private samples = 0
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
    return first.score >= 8 && first.score > next.score * 1.35 && this.wins[first.i] >= 2 ? first.i + 1 : null
  }

  observe(time: number, reading: ColumnReading): Presentation | null {
    const closed = this.end >= 0 && time - this.end > 0.55 ? this.finish() : null
    if (!reading.present) return closed
    if (this.start < 0) this.start = time
    this.end = time
    this.samples++
    if (reading.match) {
      const { scores, candidate, score, quality } = reading.match
      const sorted = [...scores].sort((a, b) => a - b)
      const mid = sorted.length >> 1
      const baseline = (sorted[mid] + sorted[(sorted.length - 1) >> 1]) / 2
      // Motion-blurred portraits also blur the stamp. Limit the influence
      // of those frames, especially as the paper is being lowered.
      const focusWeight = Math.min(1, quality / 8) ** 2
      scores.forEach((value, i) => {
        this.evidence[i] += focusWeight * Math.min(25, Math.max(0, value - baseline - 2))
      })
      if (score > 8) this.wins[candidate - 1]++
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
    this.samples = 0
    this.start = this.end = -1
    this.evidence.fill(0)
    this.wins.fill(0)
    return event
  }
}
