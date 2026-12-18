import { blurredStampScores, faintScores, type Anchor } from './ballot.ts'
import { stillRaised } from './ballot-long.ts'
import type { Rect } from './geometry'
import type { ColumnReading } from './ballot-columns'

type Pixels = Uint8Array | Uint8ClampedArray
type Confirmation = NonNullable<ColumnReading['confirmation']>
const pitchOf = (row: Anchor[]) => (row[row.length-1].x - row[0].x) / (row.length - 1)

// Retain sparse ink samples from the digits and portraits, never the camera buffer.
function sample(data: Pixels, w: number, row: Anchor[]) {
  const pitch = pitchOf(row)
  return row.map(({ x, y }) => {
    const points: number[] = []
    for (let v = -4; v <= pitch * .8; v += 2) for (let u = -6; u <= 6; u += 2) {
      const p = 4 * ((Math.round(y) + v) * w + Math.round(x) + u) + 1
      if (data[p] < 183) points.push(p, data[p])
    }
    return points
  })
}

interface Track {
  row: Anchor[]
  points: number[][]
  age: number
  votes: number[]
  sharp: Set<number>
  initial?: number
}

function advance(track: Track, data: Pixels, w: number) {
  const fit = track.points.map(points => {
    let best = Infinity, sx = 0, sy = 0
    if (points.length < 8) return [0, 0, Infinity]
    for (let dy = -15; dy <= 15; dy++) for (let dx = -13; dx <= 13; dx++) {
      let error = 5 * (dx * dx + dy * dy)
      const delta = (dy * w + dx) * 4
      for (let j = 0; j < points.length; j += 2) {
        error += (points[j+1] - data[points[j]+delta]) ** 2
        if (error >= best) break
      }
      if (error < best) { best = error; sx = dx; sy = dy }
    }
    return [sx, sy, best * 2 / points.length]
  })
  const median = (k: number) => fit.map(a => a[k]).sort((a,b) => a-b)[fit.length >> 1]
  if (median(2) > 1000) return false
  const dx = median(0), dy = median(1)
  for (let i = 0; i < fit.length; i++) {
    const [a,b] = fit[i]
    track.row[i].x += Math.abs(a-dx) <= 4 ? a : dx
    track.row[i].y += Math.abs(b-dy) <= 5 ? b : dy
  }
  return true
}

// Additional evidence for low-contrast rims. A partially covered stamp
// needs a curved edge against paper on three sides, with a lighter centre.
function rim(data: Pixels, w: number, row: Anchor[], pitch: number) {
  const radius = Math.round(.14 * pitch)
  const offsets = Array.from({ length: 8 }, (_, k) => {
    const t = k * Math.PI / 4
    return [radius, radius*1.7].map(r => 4*(Math.round(r*Math.cos(t)) + w*Math.round(r*Math.sin(t))))
  })
  return row.map(({x,y}, n) => {
    const i = Math.min(n, row.length-2)
    const dx = row[i+1].x-row[i].x, dy = row[i+1].y-row[i].y
    for (let d = .55; d < 1; d += 1/pitch) for (let u = -.21*pitch; u <= .21*pitch; u++) {
      const p = (Math.round(y-d*dx)*w + Math.round(x+dy*d+u))*4
      let sum = 0, support = 0, red = 0, low = 255, high = 0, tint = 0
      for (const [inside,outside] of offsets) {
        const paper = data[p+outside+1], ink = data[p+inside+1]
        low = Math.min(low,paper)
        high = Math.max(high,paper)
        if (paper > ink) support++
        sum += Math.min(10,paper-ink)
        red += data[p+inside]-ink - (data[p+outside]-paper)
        tint = Math.max(tint,Math.abs(data[p+outside]-paper))
      }
      if (support >= 7 && red >= 2 && tint < 25 && high-low <= 10 && low >= 170 &&
          sum >= 18 && data[p+1] >= (low+high)/2-3) return true
      const centre = data[p]-data[p+1]
      if (centre <= 10 || centre >= 35) continue
      const v = 4*radius*w
      for (const side of [-4*radius,4*radius]) {
        const left = p-2*side, right = p+2*side
        if (data[left]-data[left+1] < 32 || data[right]-data[right+1] > 15 || data[right+1] < 175) continue
        if (data[p-2*v+1]-data[p-v+1] > 6 && data[p+2*v+1]-data[p+v+1] > 6 &&
            data[right+1]-data[p+side+1] > 6 && data[p+1]-Math.min(data[p-v+1],data[p+v+1]) > 2) return true
      }
    }
    return false
  })
}

function observeTrack(t: Track, data: Pixels, w: number, h: number) {
  const pitch = pitchOf(t.row)
  if (pitch < 20 || pitch > 40 || t.row.some(p => p.x < 22 || p.x >= w-22 || p.y < pitch*1.8 || p.y >= h-50)) return false
  t.points = sample(data, w, t.row)
  const scores = faintScores(data,w,h,t.row)
  if (!scores) return false
  const sharp = Math.max(...scores) > 8
  const values = sharp ? scores : blurredStampScores(data,w,h,t.row,pitch)
  const marks = values.map(s => s > 8)
  if (marks.filter(Boolean).length > 1) return !sharp
  let index = marks.indexOf(true)
  if (index < 0) {
    const arcs = rim(data,w,t.row,pitch)
    if (arcs.filter(Boolean).length === 1) index = arcs.indexOf(true)
  }
  if (index >= 0) {
    if (t.age === 0 && marks[index]) t.initial = index
    if (sharp) t.sharp.add(index)
    t.votes[index]++
  }
  return true
}

// Check the old pose only on a missed or incompatible row. A yellow
// background alone cannot keep a lift alive. Sample the seal separately
// from the portraits and retain no pixels or candidate number.
function stillSealed(data: Pixels, w: number, box: Rect, border: number) {
  let yellow = 0, red = 0
  for (let j = 2; j <= 8; j++) {
    const row = Math.floor(box.y + box.h * j / 10) * w
    for (let i = 3; i <= 8; i++) {
      const k = (row + Math.floor(box.x + box.w * i / 10)) * 4
      const g = data[k + 1]
      if (g > 105 && g - data[k + 2] > 30 && Math.abs(data[k] - g) < 48) yellow++
    }
    for (let i = -6; i <= 4; i++) {
      const k = (row + Math.floor(border + box.w * i / 60)) * 4
      const g = data[k + 1]
      if (data[k] - g > 48 && g > 50 && g - data[k + 2] > 12) red++
    }
  }
  return yellow >= 22 && red >= 3
}

// Run before the small-paper detector. A verified close row takes
// priority even when the general detector missed its outline.
export class NearYellowTrack {
  private last?: { time: number; w: number; h: number; box: Rect; border: number }

  reset() { this.last = undefined }

  select(time: number, data: Pixels, w: number, h: number, reading: ColumnReading, zone: number) {
    const old = this.last
    const box = reading.bounds, border = reading.sealRight
    const recent = old && old.w === w && old.h === h && time > old.time && time - old.time <= .2
    if (reading.present && box && (box.w > 224 || recent) && box.y + box.h / 2 <= zone * h &&
        border !== undefined && (reading.match || reading.stampScores)) {
      const seal = (border - box.x) / box.w
      const same = !recent || (
        Math.abs(box.w / old.box.w - 1) < .35 &&
        Math.abs(box.h / box.w - old.box.h / old.box.w) < .16 &&
        Math.abs(box.x + box.w / 2 - old.box.x - old.box.w / 2) < old.box.w * .45 &&
        Math.abs(box.y + box.h / 2 - old.box.y - old.box.h / 2) < old.box.h * .8 &&
        Math.abs(seal - (old.border - old.box.x) / old.box.w) < .08)
      if (seal > .15 && seal < .34) {
        if (!same && stillSealed(data, w, old.box, old.border)) return { present: false, held: true }
        // Allow a smooth zoom across the small-reader boundary.
        if (same || box.w > 224) {
          this.last = { time, w, h, box, border }
          return reading
        }
      }
    }
    if (recent && stillSealed(data, w, old.box, old.border)) return { present: false, held: true }
    this.reset()
  }
}

// Tracking never opens a presentation. Only a visible partial row can extend one.
export class BallotTracker {
  private active: Track[] = []
  private raised?: { bounds: Rect; pitch: number; seen: number }
  private yellow?: { bounds: Rect; seen: number }
  private last = -Infinity
  private width = 0
  private height = 0

  update(time: number, data: Pixels, w: number, h: number, reading: ColumnReading): ColumnReading {
    const reset = time <= this.last || w !== this.width || h !== this.height
    if (reset || time - this.last > 0.15) this.active = []
    if (reset) {
      this.raised = undefined
      this.yellow = undefined
    }
    // Detector dropouts are common when a presenter bends the paper.
    // Bridge only while the interior of the last box is still yellow.
    // The bridge cannot start a count or contribute any stamp scores.
    if (reading.present) {
      this.yellow = reading.detection && reading.paper === 'yellow' && reading.bounds
        ? { bounds: reading.bounds, seen: time } : undefined
    } else if (this.yellow) {
      const { bounds, seen } = this.yellow
      let paper = 0
      if (time - seen <= 0.3 && time - this.last <= 0.15) {
        for (let j = 2; j <= 6; j++) for (let i = 2; i <= 8; i++) {
          const x = Math.floor(bounds.x + bounds.w * i / 10)
          const y = Math.floor(bounds.y + bounds.h * j / 8)
          const k = (y * w + x) * 4
          const g = data[k+1]
          if (g > 120 && g - data[k+2] > 20 && Math.abs(data[k]-g) < 31) paper++
        }
      }
      if (paper >= 22) reading = { ...reading, held: true }
      else this.yellow = undefined
    }
    this.last = time
    this.width = w
    this.height = h
    if (reading.present) {
      this.raised = reading.longPaper && reading.bounds
        ? { bounds: reading.bounds, pitch: reading.longPaper.pitch, seen: time } : undefined
    } else if (this.raised) {
      if (time - this.raised.seen > 0.55 + 1e-9) this.raised = undefined
      else if (stillRaised(data, w, h, this.raised.bounds, this.raised.pitch)) {
        this.raised.seen = time
        reading = { ...reading, held: true }
      }
    }
    const row = reading.row
    // A paper rule can be mistaken for digit one. Do not seed a shifted
    // copy of an active track when the other digits still line up.
    const shifted = row && this.active.some(t => {
      const pitch = pitchOf(row)
      const offset = row[0].x - t.row[0].x
      return Math.abs(Math.abs(offset) - pitch) < pitch*.25 &&
        Math.abs(row[0].y - t.row[0].y) < pitch*.5
    })
    if (!shifted && row && row.length >= 3 && row.length <= 10 && (!reading.paper || reading.paper === 'white')) {
      this.active.push({ row: row.map(p => ({...p})), points: [], age: 0, votes: row.map(() => 0), sharp: new Set() })
    }
    let confirmation: Confirmation | undefined
    this.active = this.active.filter(t => {
      if (t.age && !advance(t,data,w)) return false
      if (!observeTrack(t,data,w,h)) return false
      const hits = Math.max(...t.votes), i = t.votes.indexOf(hits)
      const sharp = t.sharp.has(i)
      if (hits >= (sharp || t.initial === i ? 2 : 3) && t.votes.every((v,k) => k === i || v === 0)) {
        if (!confirmation || (sharp && !confirmation.sharp)) confirmation = { candidate: i+1, sharp, hits, direct: t.initial === i }
      }
      return ++t.age < 4
    })
    return confirmation ? {...reading, confirmation} : reading
  }
}
