import test from 'node:test'
import assert from 'node:assert/strict'
import { BallotSession } from '../src/ballot-session.ts'
import { BallotOutlineTrack } from '../src/ballot-outline-track.ts'
import { BallotDisplay, ballotStatus, ballotOutline, drawBallot } from '../src/ballot-overlay.ts'

const bounds = { x: 100, y: 60, w: 200, h: 100 }
const corners = [{ x: 100, y: 75 }, { x: 290, y: 60 }, { x: 300, y: 150 }, { x: 110, y: 160 }]
const detection = { corners, confidence: 0.95 }
const overlay = { width: 720, height: 1280, captured: 100, corners, status: { state: 'pending', label: '確認圈印中' } }

function canvas(width = 1440, height = 2560) {
  return {
    canvas: { width, height },
    points: [], strokes: [], text: [], badges: [],
    save() {}, restore() {}, beginPath() {}, closePath() {}, roundRect() {},
    fill() { this.badgeColor = this.fillStyle },
    moveTo(x, y) { this.points.push([x, y]) },
    lineTo(x, y) { this.points.push([x, y]) },
    stroke() { this.strokes.push([this.strokeStyle, this.lineWidth]) },
    scale(x, y) { this.transform = [x, y] },
    translate(x, y) { this.badge = [x, y]; this.badges.push(this.badge) },
    measureText(value) { return { width: value.length * 15 } },
    fillText(value) { this.text.push(value) },
  }
}

test('outline the detected sheet before a row is readable, never a tracking-only region', () => {
  assert.deepEqual(ballotOutline({ bounds, detection }, false), corners)
  assert.equal(ballotOutline({ bounds, detection, distant: null }, true), null)
  assert.equal(ballotOutline({ bounds, held: true }, false), null)
  assert.equal(ballotOutline({}, true), null)
})

test('prefer the selected raised sheet and the full calibrated long row to detector corners', () => {
  const raisedBox = { x: 30, y: 20, w: 130, h: 60 }
  assert.deepEqual(ballotOutline({ bounds, detection, raisedBox }, true), [
    { x: 30, y: 20 }, { x: 160, y: 20 }, { x: 160, y: 80 }, { x: 30, y: 80 },
  ])
  const standard = ballotOutline({ bounds }, true)
  assert.deepEqual(standard, [
    { x: 100, y: 60 }, { x: 300, y: 60 }, { x: 300, y: 160 }, { x: 100, y: 160 },
  ])
  assert.deepEqual(ballotOutline({ bounds, detection, longPaper: { complete: true } }, true), standard)
})

test('the plain grey tracking outline turns green with the candidate number underneath', () => {
  const pending = canvas()
  drawBallot(pending, 4, overlay, 150)
  assert.deepEqual(pending.transform, [4, 4])
  assert.deepEqual(pending.points, [[46, 33.5], [149, 26], [154, 79], [51, 84]])
  assert.deepEqual(pending.strokes[1], ['#b8bec4', 3])
  assert.ok(pending.strokes[0][1] > 3)
  assert.deepEqual(pending.text, [])
  assert.equal(pending.badge, undefined)

  const numbered = canvas()
  drawBallot(numbered, 4, { ...overlay, status: { state: 'valid', label: 14 } }, 170)
  assert.deepEqual(numbered.points, pending.points)
  assert.deepEqual(numbered.strokes[1], ['#47ffac', 3])
  assert.equal(numbered.badgeColor, '#47ffac')
  assert.deepEqual(numbered.text, ['14'])
  assert.deepEqual(numbered.badge, [100, 103])
})

test('keep the stroke and number in the viewport when the paper touches the edge', () => {
  const ctx = canvas(1280, 720)
  const corners = ballotOutline({ bounds: { x: 1230, y: 680, w: 50, h: 40 } }, true)
  drawBallot(ctx, 2, { ...overlay, corners, status: { state: 'valid', label: 12 }, width: 1280, height: 720 }, 130)
  assert.deepEqual(ctx.points[2], [637, 357])
  assert.deepEqual(ctx.badge, [618, 344])
})

test('framing advice follows the outline, below any number or invalid reason', () => {
  const pending = canvas()
  drawBallot(pending, 4, { ...overlay, size: 'fit' }, 150)
  assert.deepEqual(pending.text, ['票面大小合適'])
  assert.deepEqual(pending.badges, [[100, 101]])
  for (const status of [
    { state: 'valid', label: 14 },
    { state: 'invalid', label: '初判無效票 · 全票未見圈印' },
  ]) {
    const ctx = canvas()
    drawBallot(ctx, 4, { ...overlay, status, size: 'small' }, 150)
    assert.deepEqual(ctx.text, [String(status.label), '票面偏小，請靠近或使用光學變焦'])
    const [result, hint] = ctx.badges
    assert.equal(result[1], 103)
    assert.equal(hint[1] - 13, result[1] + 15 + 4)
    assert.ok(hint[0] > 120) // clamp the wide text away from the left edge
  }
})

test('the entire stack moves above a low ballot, then expires with its outline', () => {
  const ctx = canvas(1280, 720)
  const corners = ballotOutline({ bounds: { x: 900, y: 610, w: 380, h: 110 } }, true)
  const low = { ...overlay, width: 1280, height: 720, corners, size: 'edge', status: { state: 'valid', label: 3 } }
  drawBallot(ctx, 2, low, 150)
  assert.deepEqual(ctx.text, ['3', '票面靠近邊緣，請讓整張票入鏡'])
  assert.ok(ctx.badges[0][1] < ctx.badges[1][1])
  assert.ok(ctx.badges[1][1] + 13 < ctx.points[0][1])
  drawBallot(ctx, 2, low, 301)
  assert.equal(ctx.text.length, 2)
})

test('lost paper, a stalled camera or a rotation cannot leave an old outline or number', () => {
  const ctx = canvas()
  const shown = { ...overlay, status: { state: 'valid', label: 3 } }
  drawBallot(ctx, 4, null, 150)
  drawBallot(ctx, 4, shown, 301)
  drawBallot(ctx, 4, { ...shown, width: 1280, height: 720 }, 180)
  assert.deepEqual(ctx.strokes, [])
  assert.deepEqual(ctx.text, [])
})

test('pending labels follow this lift only and never turn a timeout into an invalid vote', () => {
  const s = new BallotSession(3)
  s.observe(1, { present: true })
  assert.deepEqual(ballotStatus(s, true, 1.1), { state: 'pending', label: '確認圈印中' })
  for (let i = 1; i <= 7; i++) s.observe(1 + i / 10, { present: true })
  assert.deepEqual(ballotStatus(s, true, 1.7), { state: 'pending', label: '號次待確認' })
  assert.equal(s.invalid, 0)
  assert.equal(s.unresolved, 0)
  assert.equal(s.finish().candidate, null)
  assert.equal(s.unresolved, 1)
  s.observe(2, { present: true, stampScores: [0, 1, 0] })
  assert.deepEqual(ballotStatus(s, true, 2), { state: 'pending', label: '確認圈印中' })
  s.observe(2.1, { present: true, stampScores: [0, 1, 0] })
  assert.deepEqual(ballotStatus(s, true, 2.1), { state: 'valid', label: 2 })
  assert.deepEqual(ballotStatus(s, false, 2.2), { state: 'pending', label: '確認白票欄位中' })
})

test('row-only warnings explain what to check without concluding that the ballot is invalid', () => {
  const s = new BallotSession(3)
  for (const [ink, label] of [
    [[0, 0, 0], '圈選列未見圈印 · 待覆核'],
    [[1, 0, 1], '多欄有印記 · 待覆核'],
    [[0, 2, 0], '有異常筆畫 · 待覆核'],
    [[0, 3, 0], '有大片印記 · 待覆核'],
  ]) {
    for (let i = 0; i < 10; i++) s.observe(i / 20, { present: true, ink })
    assert.deepEqual(ballotStatus(s, true, .45), { state: 'pending', label })
    assert.equal(s.finish().invalid, undefined)
    assert.equal(s.previewIssue(), undefined)
  }
  assert.equal(s.invalid, 0)
})

test('invalid ballots use a yellow outline and reason, even on a narrow phone', () => {
  const ctx = canvas(360, 640)
  const label = '初判無效票 · 圈印在兩欄正中間'
  drawBallot(ctx, 2, { ...overlay, status: { state: 'invalid', label } }, 150)
  assert.deepEqual(ctx.strokes[1], ['#ffda24', 3])
  assert.equal(ctx.badgeColor, '#ffda24')
  assert.deepEqual(ctx.text, [label])
  assert.equal(ctx.badge[0], 89)
})

test('a provisional candidate with conflicting multi-column evidence stays grey', () => {
  const s = new BallotSession(3)
  for (let i = 0; i < 6; i++) {
    s.observe(i / 20, { present: true, ink: [1, 0, 1], stampScores: [1, 0, 0] })
  }
  assert.equal(s.previewCandidate(), 1)
  const status = ballotStatus(s, true, .25)
  assert.deepEqual(status, { state: 'pending', label: '多欄有印記 · 待覆核' })
  const ctx = canvas()
  drawBallot(ctx, 4, { ...overlay, status }, 150)
  assert.deepEqual(ctx.strokes[1], ['#b8bec4', 3])
  assert.deepEqual(ctx.text, [])
  assert.equal(s.finish().review.reason, 'multiple')
})

function camera() {
  const session = new BallotSession(3, true)
  const display = new BallotDisplay()
  const paper = { present: true, bounds, detection, paper: 'white', stampScores: [0, 1, 0] }
  const see = (time, data, w = 720, trackedOutline) => {
    session.observe(time, data)
    return display.update(session, data, time, w, 1280, time * 1000, trackedOutline)
  }
  for (let i = 0; i < 7; i++) see(i * .05, paper)
  assert.deepEqual(see(.35, paper).status, { state: 'valid', label: 2 })
  return { session, see, paper }
}

test('a confirmed number survives a missing grid on the same detected ballot without adding votes', () => {
  const { session, see } = camera()
  for (let i = 8; i < 16; i++) {
    const frame = see(i * .05, { present: false, bounds, detection, held: true })
    assert.deepEqual(frame.status, { state: 'valid', label: 2 })
    assert.deepEqual(session.counts, [0, 0, 0])
  }
  assert.equal(see(.8, { present: false }), null)
  assert.equal(see(1.5, { present: false }), null)
  assert.deepEqual(session.counts, [0, 1, 0])
  assert.equal(see(1.55, { present: false, bounds, detection }).status.state, 'pending')
  assert.deepEqual(session.counts, [0, 1, 0])
})

test('held frames cannot renew a stale outline or bridge movement, rotation, or contradictory evidence', () => {
  const { see } = camera()
  const held = { present: false, held: true }
  assert.equal(see(.4, held).status.label, 2)
  assert.equal(see(.45, held), null)
  const gap = { present: false, bounds, detection }
  const moved = { ...detection, corners: corners.map(p => ({ ...p, y: p.y + 90 })) }
  assert.equal(camera().see(.4, { ...gap, detection: moved }).status.state, 'pending')
  assert.equal(camera().see(.4, gap, 1440).status.state, 'pending')
  assert.equal(camera().see(.4, { ...gap, confirmation: { candidate: 1 } }).status.state, 'pending')
  assert.equal(camera().see(.4, { ...gap, distant: null }), null)
  const next = camera()
  for (let i = 8; i < 15; i++) next.see(i * .05, { ...next.paper, ink: [1, 1, 0] })
  assert.equal(next.see(.75, gap).status.state, 'pending')
})

test('a confirmed number tolerates a delayed camera callback but still expires on a stalled feed', () => {
  const { see, paper } = camera()
  const frame = see(.4, paper)
  const ctx = canvas()
  drawBallot(ctx, 2, frame, 670)
  assert.deepEqual(ctx.text, ['2'])
  drawBallot(ctx, 2, frame, 750)
  assert.deepEqual(ctx.text, ['2'])
  assert.equal(see(.45, { present: false }), null)
})

test('a sparse match follows the printed paper but rejects a flat patch, camera change or stall', () => {
  const track = new BallotOutlineTrack()
  const box = ballotOutline({ bounds: { x: 50, y: 40, w: 120, h: 60 } }, true)
  function pixels(dx, dy, printed = true) {
    const data = new Uint8Array(220 * 150 * 4)
    for (let y = 0; y < 60; y++) for (let x = 0; x < 120; x++) {
      const ink = printed && ((x > 12 && x < 28 && y > 15 && y < 45) ||
        (x > 35 && x % 14 < 6 && y > 19 && y < 31))
      data.set(ink ? [100, 75, 48] : [225, 211, 110], ((y + 40 + dy) * 220 + x + 50 + dx) * 4)
    }
    return data
  }
  const initial = pixels(0, 0)
  assert.equal(track.update(initial, 220, 150, 0, box), undefined)
  initial.fill(0)
  const moved = pixels(6, -3)
  const shifted = track.update(moved, 220, 150, .04, null)
  // Sparse samples can fall on the same solid stroke a pixel either way.
  for (const [i, p] of shifted.entries()) {
    assert.ok(Math.abs(p.x - box[i].x - 6) <= 1)
    assert.ok(Math.abs(p.y - box[i].y + 3) <= 1)
  }
  assert.equal(track.update(pixels(6, -3, false), 220, 150, .08, null), undefined)
  assert.ok(track.update(moved, 220, 150, .12, null))
  assert.equal(track.update(moved, 220, 150, .4, null), undefined)
  track.update(moved, 220, 150, .5, box)
  assert.equal(track.update(moved, 150, 220, .55, null), undefined)
})

test('a live match keeps the same grey or confirmed outline through missing rows, never adding a vote', () => {
  const { session, see, paper } = camera()
  const missed = { present: false, distant: null }
  for (let i = 8; i <= 12; i++) {
    const shifted = corners.map(p => ({ ...p, x: p.x + i }))
    const frame = see(i * .05, missed, 720, shifted)
    assert.deepEqual(frame.corners, shifted)
    assert.deepEqual(frame.status, { state: 'valid', label: 2 })
  }
  assert.equal(see(.65, paper).status.label, 2)
  assert.deepEqual(session.counts, [0, 0, 0])
  assert.equal(see(1.3, missed, 720, corners), null)
  assert.deepEqual(session.counts, [0, 1, 0])
  assert.equal(see(1.4, { ...paper, stampScores: undefined }).status.state, 'pending')
  assert.equal(see(1.45, missed, 720, corners).status.state, 'pending')
  assert.equal(see(1.5, missed), null)
  assert.equal(see(1.55, missed, 720, corners), null)
})

test('a matching shape cannot retain a conflicting number or move it to a distant object', () => {
  const miss = { present: false, distant: null }
  const moved = corners.map(p => ({ ...p, y: p.y + 120 }))
  assert.equal(camera().see(.4, miss, 720, moved), null)
  const conflict = { ...miss, confirmation: { candidate: 1 } }
  assert.equal(camera().see(.4, conflict, 720, corners).status.state, 'pending')
})

test('a rapid lift bridges a missed frame without extending its own timeout', () => {
  const session = new BallotSession(3, true)
  const display = new BallotDisplay()
  const see = (time, data) => {
    session.observe(time, data)
    return display.update(session, data, time, 720, 1280, time * 1000)
  }
  const frame = dy => ({
    present: true, paper: 'white', bounds: { ...bounds, y: bounds.y + dy },
    detection: { ...detection, corners: corners.map(p => ({ ...p, y: p.y + dy })) },
  })
  see(0, frame(100))
  const rising = see(.04, frame(65))
  assert.equal(rising.status.state, 'pending')
  assert.deepEqual(see(.08, { present: false }), rising)
  assert.equal(see(.14, { present: false }), null)
})

test('a partial row can bridge a grey frame but cannot create an outline or extend a presentation', () => {
  const session = new BallotSession(3, true)
  const display = new BallotDisplay()
  const see = (time, data) => {
    session.observe(time, data)
    return display.update(session, data, time, 720, 1280, time * 1000)
  }
  const partial = { present: true, bounds }
  assert.equal(see(.01, partial), null)
  const first = see(.05, { ...partial, detection })
  assert.equal(first.status.state, 'pending')
  assert.deepEqual(see(.09, partial), first)
  assert.equal(see(.15, partial), null)
  assert.equal(see(.75, partial), null)
  assert.equal(session.tracking, false)
  assert.equal(session.unresolved, 0)
})
