import type { Rect } from './geometry'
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
  private lastYellow?: Rect
  private pose?: { time: number; x: number; y: number; reading: ColumnReading; used: boolean }
  private samples = 0
  private hasBlurred = false
  private scoredFrames = 0
  private evidence: number[]
  private stampFrames = 0
  private stampHits: number[]
  private stampSupport: number[]
  private strongHits: number[]
  private wins: number[]
  private support: number[]
  private tracked: number[]

  private motion: (Rect & { time: number })[] = []
  private presented = false

  private readonly requirePresentation: boolean

  constructor(count: number, requirePresentation = false) {
    this.requirePresentation = requirePresentation
    this.counts = Array(count).fill(0)
    this.evidence = Array(count).fill(0)
    this.tracked = Array(count).fill(0)
    this.stampHits = Array(count).fill(0)
    this.stampSupport = Array(count).fill(0)
    this.strongHits = Array(count).fill(0)
    this.wins = Array(count).fill(0)
    this.support = Array(count).fill(0)
  }

  // A detector also sees papers during hand-offs. Confirm a short pause
  // or a clear upward movement. Keep the evidence from the entire event
  // so filtering individual moving frames cannot split a vote in two.
  private checkMotion(time: number, reading: ColumnReading) {
    if (!this.requirePresentation || this.presented) return
    if (reading.longPaper) {
      this.presented = true // The long-paper path checks for a pause separately.
      return
    }
    if (!reading.bounds) return
    const { x, y, w, h } = reading.bounds
    const box = { time, x: x + w / 2, y: y + h / 2, w, h }
    this.motion = this.motion.filter(p => time > p.time && time - p.time <= 0.75)
    this.motion.push(box)
    if (this.motion.length < 3) return
    let nearby = 0
    for (let i = this.motion.length - 1; i >= 0; i--) {
      const p = this.motion[i]
      const stable = Math.hypot(p.x - box.x, p.y - box.y) <= h / 3 &&
          Math.abs(p.w - w) <= w / 4 && Math.abs(p.h - h) <= h / 4
      if (stable) nearby++
      const rising = p.y - box.y > Math.max(h, p.h) * 1.5 && Math.abs(p.x - box.x) < w
      if (time - p.time >= 0.25 - 1e-9 && (rising || (stable && nearby >= 3))) {
        this.presented = true
        return
      }
    }
  }

  candidate(): number | null {
    if (this.requirePresentation && !this.presented) return null
    // Reflections and folded corners can score highly for a few frames.
    // Require sustained evidence, and abstain on competing columns.
    if (this.stampFrames) {
      const best = Math.max(...this.stampHits)
      const index = this.stampHits.indexOf(best)
      const quorum = Math.max(2, Math.ceil(this.stampFrames / 3))
      const rival = this.stampHits.reduce((m, n, i) => i === index ? m : Math.max(m, n), 0)
      if (best >= quorum) {
        if (rival >= quorum || (rival >= 3 && rival * 1.4 >= best)) return null
        return index + 1
      }
      // A moving sheet may only be readable during a short pause. Require
      // a clear lead or repeated supporting frames below the hit threshold.
      if (this.raisedY === Infinity) {
        if (best >= Math.max(3, Math.ceil(this.stampFrames / 4)) && best >= 1.75 * rival) return index + 1
        if (best >= Math.max(3, Math.ceil(this.stampFrames / 6)) && best >= 3 * rival) return index + 1
        if (best >= 2 && !rival && this.stampSupport[index] >= quorum) return index + 1
        if (rival >= 3 && best >= this.stampFrames / 5) return null
      }
    }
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

  // A tentative number is visible to the operator immediately. During
  // lift-off, wait for a clear lead if several columns fired at once.
  previewCandidate(): number | null {
    const number = this.candidate()
    if (!number || !this.stampFrames) return number
    const i = number - 1
    const hits = this.stampHits[i]
    // A handful of isolated hits during a long undecided lift are poor
    // live feedback. They can still contribute to the final decision.
    if (hits < 4 && hits * 2 < this.stampFrames && !this.wins[i]) return null
    const others = this.stampHits.reduce((sum, n) => sum + n, 0) - hits
    if (hits >= 5 || hits >= others + 2) return number
    if (this.strongHits[i] >= 3 && this.strongHits.every((n, j) => i === j || n === 0)) return number
    return null
  }

  // In detector mode a patch of yellow on the counting table must not
  // carry a number or keep an earlier vote alive between lifts.
  hasPaper(reading: ColumnReading) {
    return reading.present && (!this.requirePresentation || !!(
      reading.detection || reading.paper || reading.row || reading.longPaper || reading.stampScores || reading.match
    ))
  }

  observe(time: number, reading: ColumnReading): Presentation | null {
    // During a sustained pan the entire row may briefly leave the crop.
    // Use the longer grace only after tracking a partial row for half a second.
    const grace = this.lowered ? 0.2 : this.visible - this.end >= 0.5 ? 1 : 0.55
    // After a detector dropout, yellow pixels alone cannot join two
    // different lifts. Require a return near the original pose within 750 ms.
    const old = this.lastYellow, box = reading.bounds
    const relocated = old && box && reading.present && time - this.end > 0.55 + 1e-9 &&
      Math.hypot(old.x + old.w / 2 - box.x - box.w / 2, old.y + old.h / 2 - box.y - box.h / 2) > old.h
    const expired = time - this.visible > grace + 1e-9 || (old && time - this.end > 0.75 + 1e-9)
    const closed = this.visible >= 0 && (expired || relocated) ? this.finish() : null
    if (reading.held && this.tracking) this.visible = time
    // A tracked frame can corroborate an earlier row, but cannot open a
    // presentation. Keep only the best track per column, avoiding double votes
    // when several overlapping tracks share frames.
    if (this.locked === 'white' && reading.confirmation && this.start >= 0) {
      const { candidate, sharp, direct, hits } = reading.confirmation
      const rank = (sharp ? 10 : direct ? 5 : 0) + hits
      this.tracked[candidate-1] = Math.max(this.tracked[candidate-1], rank)
    }
    if (!this.hasPaper(reading)) return closed
    // Two agreeing views of the same sheet suffice, even for a blank vote.
    // A six-column tally board behind the presenter looks like a white
    // printed row. In detector mode, wait for actual ballot evidence.
    const canLock = !this.requirePresentation || reading.paper !== 'white' ||
      reading.longPaper || (reading.detection && this.presented)
    if (!this.locked && reading.paper && canLock) {
      if (this.previousPaper === reading.paper) this.locked = reading.paper
      this.previousPaper = reading.paper
    }
    this.lastYellow = reading.detection && reading.paper === 'yellow' ? box : undefined
    this.checkMotion(time, reading)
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
    if (reading.stampScores) this.stampFrames++
    reading.stampScores?.forEach((score, i) => {
      // On long white rows, corners and shadows can score moderately
      // in several columns. Require a stronger impression there.
      if (score >= (reading.longPaper ? 0.96 : 0.8)) this.stampHits[i]++
      if (score >= 0.5) this.stampSupport[i]++
      if (score >= 0.95) this.strongHits[i]++
    })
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
    const event = this.samples >= 2 && (!this.requirePresentation || this.presented) ? { start: this.start, end: this.end, candidate: this.candidate() ?? this.trackedCandidate() } : null
    if (event) {
      if (event.candidate === null) this.unresolved++
      else this.counts[event.candidate - 1]++
    }
    this.previousPaper = undefined
    this.motion = []
    this.lastYellow = undefined
    this.presented = false
    this.samples = 0
    this.hasBlurred = false
    this.scoredFrames = 0
    this.pose = undefined
    this.raisedY = Infinity
    this.lowered = false
    this.start = this.end = this.visible = -1
    this.evidence.fill(0)
    this.stampFrames = 0
    this.stampHits.fill(0)
    this.stampSupport.fill(0)
    this.strongHits.fill(0)
    this.wins.fill(0)
    this.support.fill(0)
    this.tracked.fill(0)
    return event
  }
}
