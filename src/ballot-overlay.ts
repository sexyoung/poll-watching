import type { ColumnReading } from './ballot-columns'
import type { BallotSession } from './ballot-session'
import { sizeHints, type BallotSize } from './ballot-size.ts'
import type { Quad } from './sheet'

export type BallotStatus =
  | { state: 'pending'; label: string }
  | { state: 'valid'; label: number }
  | { state: 'invalid'; label: string }

export interface BallotOverlay {
  corners: Quad
  status: BallotStatus
  width: number
  height: number
  captured: number
  confirmed?: boolean
  size?: BallotSize
}

const OUTLINE_LIFETIME_MS = 200
// A delayed camera callback is different from a frame showing that the
// paper left. Allow a confirmed label to wait for the next result, with
// a hard limit shorter than the fast reader's gap between presentations.
const CONFIRMED_LIFETIME_MS = 320
export function outlineExpired(overlay: BallotOverlay, now: number) {
  return now - overlay.captured > (overlay.confirmed ? CONFIRMED_LIFETIME_MS : OUTLINE_LIFETIME_MS)
}
// A rapid lift can cross the local search area between frames. Bridge at
// most two 25 fps frames without new visual evidence, never renew the gap.
const GAP_MS = 80
const colors = { pending: '#b8bec4', valid: '#47ffac', invalid: '#ffda24' }

export function ballotStatus(session: BallotSession, present: boolean, time: number): BallotStatus {
  if (!present) return { state: 'pending', label: '確認白票欄位中' }
  const candidate = session.previewCandidate()
  // Only a full-sheet decision can turn the outline yellow. Row-level
  // warnings require review, even if a column also has a strong score.
  switch (session.previewIssue(candidate)) {
    case 'blank': return { state: 'invalid', label: '初判無效票 · 全票未見圈印' }
    case 'between': return { state: 'invalid', label: '初判無效票 · 圈印在兩欄正中間' }
    case 'unmarked': return { state: 'pending', label: '圈選列未見圈印 · 待覆核' }
    case 'multiple': return { state: 'pending', label: '多欄有印記 · 待覆核' }
    case 'symbol': return { state: 'pending', label: '有異常筆畫 · 待覆核' }
    case 'dense': return { state: 'pending', label: '有大片印記 · 待覆核' }
    case 'conflict': return { state: 'pending', label: '判讀結果不一致 · 待覆核' }
  }
  if (candidate !== null) return { state: 'valid', label: candidate }
  const start = session.presentationStart
  const label = start !== undefined && time - start >= 0.6 ? '號次待確認' : '確認圈印中'
  return { state: 'pending', label }
}

// Use the same paper as the reader, including the calibrated ends of long
// ballots. A detection can outline a sheet before the row is readable.
export function ballotOutline(reading: ColumnReading, present: boolean): Quad | null {
  if (!reading.bounds || reading.distant === null || (!present && !reading.detection)) return null
  // The small detector deliberately proposes partial yellow objects.
  // A proposal alone must not flash on a hat before the row is checked.
  if (reading.detection?.small && !(reading.multiScale || reading.distant || reading.rings)) return null
  if (reading.detection && !reading.raisedBox && !reading.longPaper) return reading.detection.corners
  const { x, y, w, h } = reading.raisedBox ?? reading.bounds
  return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]
}

// The detector can still see a ballot while a finger hides the last
// column. Never feed a retained number or rectangle back into the tally.
export class BallotDisplay {
  private last?: { start?: number; time: number; overlay: BallotOverlay; moving: boolean }

  reset() {
    this.last = undefined
  }

  update(session: BallotSession, reading: ColumnReading, time: number,
    width: number, height: number, captured: number, trackedOutline?: Quad): BallotOverlay | null {
    const start = session.presentationStart
    const last = this.last
    this.reset()
    if (start !== undefined && !session.tracking) return null
    const present = session.hasPaper(reading)
    const corners = ballotOutline(reading, present)
    const old = last?.overlay
    const same = last && old && last.start === start && time > last.time &&
      old.width === width && old.height === height && captured >= old.captured && !outlineExpired(old, captured)
    // A fresh visual match can move an existing outline, including a grey
    // one. It cannot create an outline, start a lift or supply a new vote.
    const follow = !corners && same && trackedOutline && sameSheet(old.corners, trackedOutline)
    if (reading.distant === null && !follow && !reading.held) return null
    // During a lift, a partial row may still have bounds without passing
    // hasPaper(). Keep an existing grey outline through that gap. A number
    // or invalid reason needs stronger support than a grey outline.
    const gap = same && !corners && !trackedOutline && session.tracking &&
      (reading.held || (!reading.confirmation && (old.status.state === 'pending' || (last.moving && !reading.present)))) &&
      (time - last.time) * 1000 <= GAP_MS && captured - old.captured <= GAP_MS + 20
    const status: BallotStatus = follow && old.status.state === 'valid'
      ? { state: 'pending', label: '持續追蹤同張選票' }
      : ballotStatus(session, present || !!(follow && session.tracking), time)
    const points = corners ?? (follow ? trackedOutline : null)
    const current: BallotOverlay | null = points && { corners: points, status, width, height, captured }
    if (current && status.state === 'valid' && start !== undefined) {
      current.confirmed = session.candidate() === status.label
    }
    if (same && status.state === 'pending' && (!points || sameSheet(old.corners, points))) {
      if (old.status.state === 'valid' && old.confirmed) {
        const number = old.status.label
        const issue = session.previewIssue(number)
        const candidate = session.candidate()
        const conflict = (issue && issue !== 'unclear') || (candidate !== null && candidate !== number) ||
          (reading.confirmation && reading.confirmation.candidate !== number)
        if (!conflict && current && candidate === number) {
          current.status = old.status
          current.confirmed = true
          if (!present && !follow) current.corners = old.corners
        } else if (!conflict && !follow && (corners || gap)) {
          // Without a fresh visual match a held colour alone is weak.
          // Do not renew the original expiry or carry it to another lift.
          if (gap || ((time - last.time) * 1000 <= OUTLINE_LIFETIME_MS &&
              captured - old.captured <= OUTLINE_LIFETIME_MS)) {
            this.last = last
            return { ...old, confirmed: false }
          }
        }
      } else if (follow && current && old.status.state === 'pending') current.status = old.status
      else if (gap && old.status.state !== 'valid') {
        this.last = last
        return old
      }
    }
    // Before the session has verified a paper, don't let a motionless
    // background proposal renew itself indefinitely.
    if (follow && start === undefined) {
      if ((time - last.time) * 1000 > OUTLINE_LIFETIME_MS) return null
      this.last = last
    } else if (current) {
      const [a, , c] = current.corners
      const moving = !!same && Math.hypot(
        a.x + c.x - old.corners[0].x - old.corners[2].x,
        a.y + c.y - old.corners[0].y - old.corners[2].y,
      ) > .15 * Math.abs(c.y - a.y)
      this.last = { start, time, overlay: current, moving }
    }
    return current
  }
}

function sameSheet(a: Quad, b: Quad) {
  const w = Math.hypot(a[1].x - a[0].x, a[1].y - a[0].y)
  const h = Math.hypot(a[3].x - a[0].x, a[3].y - a[0].y)
  return a.every((p, i) => Math.abs(p.x - b[i].x) < w * .3 && Math.abs(p.y - b[i].y) < h * .55)
}

export function drawBallot(ctx: CanvasRenderingContext2D, px: number, overlay: BallotOverlay | null, now = performance.now()) {
  // Drop old results on a stalled stream or while the camera rotates.
  if (!overlay || outlineExpired(overlay, now)) return
  const { status, corners } = overlay
  const color = colors[status.state]
  const width = ctx.canvas.width / px, height = ctx.canvas.height / px
  const sx = width / overlay.width, sy = height / overlay.height
  if (Math.abs(sx / sy - 1) > 0.01) return

  // Work in CSS pixels so zoom, camera resolution and letterboxing don't
  // change the apparent stroke width or the size of the number.
  ctx.save()
  ctx.scale(px, px)
  ctx.lineJoin = 'round'
  ctx.beginPath()
  let left = width, right = 0, top = height, bottom = 0
  for (let i = 0; i < 4; i++) {
    const point = corners[i]
    const x = Math.max(3, Math.min(width - 3, point.x * sx + (i === 0 || i === 3 ? -4 : 4)))
    const y = Math.max(3, Math.min(height - 3, point.y * sy + (i < 2 ? -4 : 4)))
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
    left = Math.min(left, x)
    right = Math.max(right, x)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y)
  }
  ctx.closePath()
  ctx.strokeStyle = 'rgba(14,20,17,.9)'
  ctx.lineWidth = 6
  ctx.stroke()
  ctx.strokeStyle = color
  ctx.lineWidth = 3
  ctx.stroke()

  // Keep the vote and the framing advice in separate rows. Move the whole
  // stack together if it would run off the bottom of the camera image.
  const { size } = overlay
  const result = status.state !== 'pending'
  const stack = (result ? 30 : 0) + (size ? 26 : 0) + (result && size ? 4 : 0)
  const above = size && bottom + 4 + stack > height - 1 && top >= stack + 5
  let y = above ? top - 4 - stack : Math.min(height - stack - 1, bottom + 4)
  function badge(label: string | number, background: string, foreground: string, h: number) {
    ctx.save()
    const fontSize = h === 30 ? 15 : 13
    ctx.font = typeof label === 'number' ? 'bold 21px system-ui'
      : `bold ${fontSize}px "Noto Sans TC", "PingFang TC", system-ui, sans-serif`
    const half = Math.min(width / 2 - 2, typeof label === 'number'
      ? (label >= 10 ? 21 : 15)
      : Math.ceil(ctx.measureText(label).width / 2) + 10)
    const x = Math.max(half + 1, Math.min(width - half - 1, (left + right) / 2))
    ctx.translate(x, y + h / 2)
    ctx.beginPath()
    ctx.roundRect(-half, -h / 2, half * 2, h, 7)
    ctx.fillStyle = background
    ctx.fill()
    ctx.strokeStyle = '#101911'
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.fillStyle = foreground
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(String(label), 0, 1, Math.max(1, half * 2 - 10))
    ctx.restore()
    y += h + 4
  }
  if (result) badge(status.label, color, '#101911', 30)
  if (size) {
    const fit = size === 'fit'
    badge(sizeHints[size], fit ? '#1b3732' : '#ffe1b3', fit ? '#d0ede6' : '#482600', 26)
  }
  ctx.restore()
}
