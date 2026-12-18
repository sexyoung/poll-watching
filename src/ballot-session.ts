import { EarlyPreview } from './ballot-preview.ts'
import { FaceReview, type InvalidReason } from './ballot-face.ts'
import { raisedRingCandidate, ringCandidate } from './ballot-rings.ts'
import { readLift, supplement, type RowEvidence } from './distant-model.ts'
import { InkReview, type InkFinding } from './ballot-ink.ts'
import type { Rect } from './geometry'
import type { ColumnReading, PaperMode } from './ballot-columns'

export interface Presentation {
  start: number
  end: number
  candidate: number | null
  invalid?: InvalidReason
  review?: InkFinding
}

// Time is video time in seconds. The same candidate may win consecutive
// presentations. Only the paper leaving the display area separates them.
export class BallotSession {
  readonly counts: number[]
  unresolved = 0
  invalid = 0
  private face = new FaceReview()
  private locked?: PaperMode
  private previousPaper?: PaperMode

  get paper() { return this.locked }

  get tracking() { return this.start >= 0 && !this.lowered }
  get presentationStart() { return this.start >= 0 ? this.start : undefined }

  resetPaper() {
    this.early?.reset()
    this.face = new FaceReview()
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
  private rows?: RowEvidence[]
  private multiScale?: RowEvidence[]
  private rings: number[][] = []
  // Vertical centre and height of the sheet for each ring row.
  private ringPoses: { y: number; h: number }[] = []
  private smallFrames = 0
  private smallRows: RowEvidence[] = []
  private smallHits: number[]
  private samples = 0
  private hasBlurred = false
  private scoredFrames = 0
  private evidence: number[]
  private ink?: InkReview
  private stampFrames = 0
  private stampHits: number[]
  private stampSupport: number[]
  private strongHits: number[]
  private wins: number[]
  private support: number[]
  private tracked: number[]

  private motion: (Rect & { time: number; confident: boolean; aligned: boolean; verified?: { column: number; score: number } })[] = []
  private presented = false

  private readonly requirePresentation: boolean
  private readonly omitEmptyRows: boolean

  private readonly fast: boolean
  private readonly early?: EarlyPreview

  constructor(count: number, requirePresentation = false, omitEmptyRows = false, fast = false) {
    this.fast = fast && count === 6
    if (this.fast) this.early = new EarlyPreview()
    this.omitEmptyRows = omitEmptyRows
    this.requirePresentation = requirePresentation
    this.counts = Array(count).fill(0)
    this.evidence = Array(count).fill(0)
    this.tracked = Array(count).fill(0)
    this.stampHits = Array(count).fill(0)
    this.smallHits = Array(count).fill(0)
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
    const confident = this.fast && reading.paper === 'yellow' && w <= 224 &&
      (reading.detection?.confidence ?? 0) >= 0.96
    const box: (typeof this.motion)[number] = { time, x: x + w / 2, y: y + h / 2, w, h, confident, aligned: !!reading.multiScale }
    this.motion = this.motion.filter(p => time > p.time && time - p.time <= 0.75)
    // A near ballot moving sideways may never stop. Require both readers
    // to agree twice on an isolated mark, in distinct views of one pass.
    const scores = reading.stampScores
    if (this.counts.length === 2 && this.locked === 'yellow' && reading.paper === 'yellow' &&
        w >= 235 && (reading.detection?.confidence ?? 0) >= .92 && scores?.length === 2) {
      const column = scores[0] > scores[1] ? 0 : 1
      if (scores[column] >= .8 && scores[1 - column] < .25 &&
          reading.ink?.[column] === 1 && reading.ink[1 - column] === 0) {
        box.verified = { column, score: scores[column] }
        for (const p of this.motion) {
          const dt = time - p.time, dx = Math.abs(p.x - box.x)
          if (p.verified?.column === column && Math.max(p.verified.score, scores[column]) >= .9 &&
              dt >= .03 && dt <= .2 && dx >= .04 * w && dx < .65 * w &&
              Math.abs(box.y - p.y) < h * .2 && Math.abs(h - p.h) < h * .25) {
            this.presented = true
            return
          }
        }
      }
    }
    this.motion.push(box)
    // At 10 fps even three consecutive frames span only 200 ms. Two
    // independently aligned views or three strong outlines at one pose
    // can confirm a brief pause. A moving pass or held pixels cannot.
    if (confident) {
      let nearby = 0
      for (let i = this.motion.length - 2; i >= 0; i--) {
        const p = this.motion[i]
        const dt = time - p.time
        if (dt > .25 + 1e-9 || !p.confident || Math.abs(p.w - w) > w * .18 ||
            Math.abs(p.h - h) > h * .25 || Math.hypot(p.x - box.x, p.y - box.y) > h * .28) break
        nearby++
        if (dt >= .09 && ((p.aligned && box.aligned) || (nearby >= 2 && dt >= .15))) {
          this.presented = true
          return
        }
      }
    }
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

  // While a sheet is lifted or lowered the edge column can overlap the
  // background and score highly for a frame or two. Return the rows sampled
  // near the highest pose of this lift, or all rows if too few remain.
  private raisedRings() {
    const ys = this.ringPoses.map(p => p.y).filter(Number.isFinite)
    if (!ys.length) return this.rings
    const top = Math.min(...ys)
    const kept = this.rings.filter((_, k) => {
      const p = this.ringPoses[k]
      return !Number.isFinite(p.y) || p.y - top <= p.h * 0.5
    })
    return kept.length >= 2 ? kept : this.rings
  }

  candidate(): number | null {
    if (this.requirePresentation && !this.presented) return null
    if (this.rings.length) {
      // A sheet may be tiny only while coming into view. Do not let a
      // handful of those crops displace a sustained clear presentation.
      const steady = this.standardCandidate()
      if (steady && this.end - this.start >= .5) {
        const i = steady - 1
        const rival = Math.max(...this.stampHits.filter((_, j) => i !== j))
        if (this.stampHits[i] >= Math.max(6, 2 * rival) && this.strongHits[i] >= 3) return steady
      }
      const decided = ringCandidate(this.rings)
      if (decided) return decided
      // Only an undecided lift is re-read from the raised rows, so an existing
      // number never changes. The stamp reader must not favour another column.
      const rows = this.raisedRings()
      let raised = raisedRingCandidate(rows)
      if (!raised) {
        // Weak but consistent raised rows need an independent reader on the
        // same column: the small-ballot and stamp hits of this lift.
        const averaged = ringCandidate(rows)
        const hits = this.smallHits.map((n, i) => n + this.stampHits[i])
        const k = (averaged ?? 0) - 1
        const rival = Math.max(...hits.filter((_, i) => i !== k))
        if (averaged && hits[k] >= 2 && hits[k] >= 2 * rival) raised = averaged
      }
      if (!raised) return null
      const stamp = this.stampHits[raised - 1]
      return this.stampHits.some((n, i) => i !== raised - 1 && n > stamp) ? null : raised
    }
    const original = this.rows && readLift(this.rows)
    const primary = this.rows ? original?.candidate ?? null : this.standardCandidate()
    if (primary || (this.rows && !original)) return primary
    const extra = this.multiScale && readLift(this.multiScale)
    const number = extra && supplement(extra.scores, extra.frames, original?.scores)
    return number || this.smallCandidate()
  }

  // Keep the rescue pass out of the original stamp quorum. On a previously
  // undecided lift, require support from both scorers on the same column.
  private smallCandidate(): number | null {
    if (!this.smallRows.length || this.rows) return null
    const lift = readLift([...(this.multiScale ?? []), ...this.smallRows])
    if (!lift || lift.frames < 2) return null
    const scores = lift.scores
    const best = Math.max(...scores), k = scores.indexOf(best)
    const hits = this.smallHits.map((v, i) => v + this.stampHits[i])
    const rival = Math.max(...hits.filter((_, i) => i !== k))
    if (lift.candidate && hits[k] && rival <= 2 && rival <= 2 * hits[k]) return lift.candidate
    const next = Math.max(...scores.filter((_, i) => i !== k))
    return best >= -3 && next < 0 && best - next >= 3 &&
      hits[k] >= Math.max(2, 2 * rival) ? k + 1 : null
  }

  private standardCandidate(): number | null {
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
    return this.early ? this.early.current : this.standardPreview()
  }

  private standardPreview(): number | null {
    const number = this.candidate()
    if (this.rings.length) return number
    if (this.rows) return this.rows.length >= 2 ? number : null
    // On a long row without stamp scores, a few matching edges next to a
    // hand can briefly lead on an empty sheet. Include unmarked views in
    // the live quorum without changing how the completed lift is counted.
    if (number && this.raisedY !== Infinity && !this.stampFrames &&
        this.wins[number - 1] < Math.max(3, this.samples / 2)) return null
    if (!number || !this.stampFrames) return number
    if (this.multiScale && this.standardCandidate() === null) return number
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
    if (this.fast && reading.detection?.small) {
      // A yellow sign can be a very confident small proposal. Without a
      // fitted row it must not lock the colour or bridge separate lifts.
      if (reading.distant === null || !(reading.distant || reading.multiScale || reading.rings)) return false
    }
    // A sliver of yellow behind a hand can generate speculative scores
    // even when neither the outline nor the portraits could be verified.
    const box = reading.bounds
    if (this.fast && box && !reading.detection && !reading.match && !reading.row &&
        !reading.longPaper && !reading.distant && reading.multiScale && box.w < 1.4 * box.h) return false
    // On a six-column station the tally board and white objects can stay
    // in view for minutes before the first ballot is raised. An outline
    // by itself must not start a vote or suppress other paper colours.
    if (this.fast && reading.paper === 'white' &&
        !reading.row && !reading.match && !reading.stampScores) return false
    // Long white, yellow and pink ballots can share the scene. An outline from
    // the other station alone says nothing about the selected column count.
    if (this.requirePresentation && this.counts.length >= 10 && (reading.paper === 'yellow' || reading.paper === 'pink') &&
        !reading.match && !reading.row && !reading.stampScores) return false
    return reading.present && (!this.requirePresentation || !!(
      reading.detection || reading.paper || reading.row || reading.longPaper || reading.stampScores || reading.match
    ))
  }

  observe(time: number, reading: ColumnReading): Presentation | null {
    // During a sustained pan the entire row may briefly leave the crop.
    // Use the longer grace only after tracking a partial row for half a second.
    const old = this.lastYellow, box = reading.bounds
    const quick = this.fast && old && old.w <= 224 && this.presented
    // A clear gap between quick lifts is shorter than the grace for an
    // occluded sheet. A held colour patch cannot bridge a jump to a new pose.
    const shortWhite = this.requirePresentation && this.locked === 'white' &&
      this.counts.length >= 4 && this.counts.length < 10
    const grace = this.lowered ? 0.2 : quick || shortWhite ? 0.35 : this.visible - this.end >= 0.5 ? 1 : 0.55
    let relocated = false
    if (old && box && this.hasPaper(reading)) {
      const gap = time - this.end
      const jump = Math.hypot(old.x + old.w / 2 - box.x - box.w / 2, old.y + old.h / 2 - box.y - box.h / 2)
      // When the foreground ballot leaves, the next visible sheet can
      // already be raised farther away. Require a gap as well as a scale jump.
      const scale = (old.w * old.h) / (box.w * box.h)
      relocated = quick
        ? (gap >= 0.3 - 1e-9 && jump > Math.min(old.h, box.h)) ||
          (reading.detection?.small === true && gap >= 0.2 - 1e-9 && (scale > 2 || scale < 0.5) && jump > Math.min(old.h, box.h) * 0.5)
        : gap > 0.55 + 1e-9 && jump > old.h
    }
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
    if (!this.hasPaper(reading)) {
      if (this.early) this.early.current = null
      return closed
    }
    // Two agreeing views of the same sheet suffice, even for a blank vote.
    // A six-column tally board behind the presenter looks like a white
    // printed row. In detector mode, wait for actual ballot evidence.
    // On short rows two isolated detections of a hand can look like pink
    // paper. Only learn its colour once we have seen an actual presentation.
    const needsPause = reading.paper === 'white' || (this.counts.length <= 3 && reading.paper === 'pink')
    const canLock = !this.requirePresentation || !needsPause ||
      reading.longPaper || (reading.detection && this.presented)
    // Wait for a reliable printed row before committing the whole session
    // to white. A blank or undecided sheet can still be reported normally.
    const needsNumber = (this.fast || (this.requirePresentation && this.counts.length === 2)) && reading.paper === 'white'
    if (!this.locked && reading.paper && canLock && (!needsNumber || this.standardCandidate() !== null)) {
      if (this.previousPaper === reading.paper) this.locked = reading.paper
      this.previousPaper = reading.paper
    }
    this.lastYellow = (reading.detection && reading.paper === 'yellow') || (this.fast && reading.multiScale) ? box : undefined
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
    this.early?.update(time, reading, this.standardPreview())
    return closed
  }

  private accumulate(reading: ColumnReading) {
    if (this.fast && reading.face) this.face.add(reading.face)
    if (this.fast && reading.rings) {
      this.rings.push(reading.rings)
      const b = reading.bounds
      this.ringPoses.push(b ? { y: b.y + b.h / 2, h: b.h } : { y: NaN, h: NaN })
    }
    if (reading.detection?.small && reading.distant === undefined) {
      this.smallFrames++
      this.samples++
      if (reading.multiScale) {
        this.smallRows.push(reading.multiScale)
        reading.stampScores?.forEach((score, i) => {
          if (score >= .8) this.smallHits[i]++
        })
      }
      return
    }
    if (reading.multiScale) {
      this.multiScale ??= []
      this.multiScale.push(reading.multiScale)
    }
    if (reading.distant !== undefined) {
      this.rows ??= []
      if (reading.distant) this.rows.push(reading.distant)
    }
    this.samples++
    if (reading.ink) {
      this.ink ??= new InkReview(this.counts.length)
      this.ink.add(reading.ink)
    }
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

  private hasPresentation() {
    // Replay retains the original time windows for matching old IDs.
    // A live camera must not emit a table-only event.
    // A poster can give both detectors high outline confidence. When a
    // presentation relies on the new proposals, require a readable grid
    // or the usual minimum of three independently detected original frames.
    const outlineOnly = this.smallFrames > 0 && this.samples - this.smallFrames < 3 &&
      !this.smallRows.length && !this.multiScale && !this.scoredFrames && !this.stampFrames
    const empty = outlineOnly || (this.omitEmptyRows && this.rows?.length === 0)
    return !empty && this.samples >= 2 && (!this.requirePresentation || this.presented)
  }

  private possibleInk() {
    return this.rings.some(row => row.some(s => s >= -2)) ||
      this.stampHits.some(Boolean) || this.smallHits.some(Boolean)
  }

  // Only consult the open presentation. observe() may have just returned
  // the previous ballot while starting this one.
  previewIssue(candidate: number | null = null): InvalidReason | InkFinding['reason'] | 'conflict' | undefined {
    if (!this.tracking || !this.hasPresentation()) return
    const decision = this.face.decision
    if (candidate !== null && decision !== undefined && decision !== candidate) return 'conflict'
    if (typeof decision === 'string') {
      if (this.candidate() || this.trackedCandidate()) return
      if (decision === 'blank' && this.possibleInk()) return
      return decision
    }
    return this.ink?.result(candidate)?.reason
  }

  finish(): Presentation | null {
    if (this.start < 0) return null
    const event: Presentation | null = this.hasPresentation()
      ? { start: this.start, end: this.end, candidate: this.candidate() ?? this.trackedCandidate() }
      : null
    const decision = this.face.finish(event?.candidate ?? null, this.possibleInk())
    if (event) {
      if (decision !== undefined) {
        // Conflicting readers require a person to decide. Never count
        // the same presentation in both the invalid and numbered totals.
        if (event.candidate && decision !== event.candidate) event.candidate = null
        else if (typeof decision === 'number') event.candidate = decision
        else event.invalid = decision
      }
      // Advisory only. The experimental model must not silently discard votes.
      const review = this.ink?.result(event.candidate)
      if (review) event.review = review
      if (event.invalid) this.invalid++
      else if (event.candidate === null) this.unresolved++
      else this.counts[event.candidate - 1]++
    }
    this.previousPaper = undefined
    this.early?.reset()
    this.motion = []
    this.lastYellow = undefined
    this.presented = false
    this.ink = undefined
    this.rows = undefined
    this.multiScale = undefined
    this.rings = []
    this.ringPoses = []
    this.smallFrames = 0
    this.smallRows = []
    this.smallHits.fill(0)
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
