import test from 'node:test'
import assert from 'node:assert/strict'
import { readColumns } from '../src/ballot-columns.ts'
import { LongPaperGuide, stillRaised } from '../src/ballot-long.ts'
import { BallotTracker } from '../src/ballot-tracker.ts'
import { BallotSession } from '../src/ballot-session.ts'

test('a red row on the tally board cannot hold the previous paper after it is lowered', () => {
  const w = 140, h = 80, pitch = 20
  function row(rgb) {
    const data = new Uint8Array(4 * w * h).fill(203)
    for (let i = 1; i <= 5; i++)
      for (let y = 34; y < 46; y++)
        for (let x = i * pitch; x < i * pitch + 8; x++)
          data.set(rgb, (y * w + x) * 4)
    return stillRaised(data, w, h, { x: 10, y: 10, w: 120, h: 60 }, pitch)
  }
  assert.equal(row([135, 65, 78]), false)
  assert.equal(row([65, 65, 65]), true)
})

// Tiny ordinals do not meet the six-pixel component threshold. Vary the
// candidate count, camera distance and shape without reusing any real votes.
function paper(count, pitch, marks, { seal = true, missing = [], shift = 0, divider = 0, sealScale = 1, portrait = 65 } = {}) {
  const w = (count + 6) * pitch + shift,
    h = 8 * pitch
  const data = new Uint8Array(w * h * 4).fill(208)
  const dot = (x, y, rgb) => data.set(rgb, 4 * (Math.round(y) * w + Math.round(x)))
  const black = [65, 65, 65]
  if (seal)
    for (let y = -pitch; y <= pitch; y++)
      for (let u = 0; u <= 2 * pitch * sealScale; u++)
        if (Math.max(Math.abs(pitch - u / sealScale), Math.abs(y)) >= pitch * 0.83)
          dot(shift + 3 * pitch - u, 4 * pitch + y, [201, 72, 91])
  for (let i = 1; i <= count; i++) {
    const x = shift + (i + 3) * pitch,
      y = Math.round(3.4 * pitch + 2 * Math.sin(i / 3))
    for (let u = -1; u <= 1; u++) for (let v = -2; v <= 2; v++) dot(x + u, y - 0.4 * pitch + v, black)
    if (!missing.includes(i))
      for (let u = -pitch * 0.22; u <= pitch * 0.22; u++)
        for (let v = 0; v < pitch * 0.62; v++) dot(x + u, y + v, [portrait, portrait, portrait])
    if (marks.includes(i)) {
      const radius = Math.round(pitch * 0.14)
      for (let u = -radius - 1; u <= radius + 1; u++)
        for (let v = -radius - 1; v <= radius + 1; v++)
          if (Math.abs(Math.hypot(u, v) - radius) < 0.85) dot(x + u, y - pitch + v, [194, 180, 181])
    }
  }
  // Adjacent boxes have two thin rules. A single outer rule can also
  // belong to a ballot with one fewer candidate.
  const center = shift + (count + 2.5) * pitch
  for (let i = 0; i < divider; i++) {
    for (let y = Math.round(2 * pitch); y < 3.4 * pitch; y++) {
      dot(center + (i - 0.5) * Math.round(pitch * 0.3), y, [185, 185, 185])
    }
  }
  return (guide, expected = count, zone = 1, tracker, time) => {
    const reading = readColumns(data, w, h, expected, zone, 'white', guide)
    return tracker ? tracker.update(time, data, w, h, reading) : reading
  }
}

test('a compressed or broadened seal needs an independent row and cannot calibrate the next ballot', () => {
  for (const [count, pitch, number, sealScale] of [[12, 18, 3, 0.5], [16, 20, 11, 1.6], [22, 26, 21, 0.55]]) {
    const guide = new LongPaperGuide()
    const opts = { sealScale, shift: pitch * 2, missing: [4, count], divider: 2 }
    const read = paper(count, pitch, [number], opts)
    for (let i = 0; i < 3; i++) {
      const r = read(guide)
      assert.equal(r.match?.candidate, number)
      assert.equal(r.longPaper?.complete, false)
    }
    assert.equal(guide.calibrated, false)
    assert.equal(paper(count, pitch, [], opts)(guide).match, undefined)
    assert.equal(paper(count, pitch, [number], { ...opts, divider: 0 })(guide).present, false)
    assert.equal(paper(count, pitch, [number], { ...opts, missing: [1, 2, 3, 4] })(guide).present, false)
    assert.equal(paper(count, pitch, [number], { ...opts, missing: [] })(guide, count - 1).present, false)
    assert.equal(read(guide, count, 0.25).present, false)
  }
})

test('faded portraits on a bright strip still need a seal, a full grid and a unique stamp', () => {
  for (const [count, pitch, number, sealScale] of [[11, 18, 7, 0.5], [15, 22, 4, 1.6]]) {
    const opts = { portrait: 169, sealScale, shift: pitch * 2 }
    const guide = new LongPaperGuide()
    const read = (marks, extra) => paper(count, pitch, marks, { ...opts, ...extra })(guide)
    assert.equal(read([number]).match?.candidate, number)
    assert.equal(read([number]).longPaper?.complete, false)
    assert.equal(guide.calibrated, false)
    assert.equal(read([]).match, undefined)
    assert.equal(read([number, number + 1]).match, undefined)
    assert.equal(read([number], { seal: false }).present, false)
    assert.equal(read([number], { missing: [1, 2, 3, 4] }).present, false)
    assert.equal(read([number], { missing: [count] }).present, false)
  }
})

test('long paper calibration survives motion and scale, but not a change of candidate count', () => {
  const guide = new LongPaperGuide()
  for (const count of [10, 14, 19, 28, 40]) {
    const read = paper(count, 20, [1])
    assert.equal(read(guide).match?.candidate, 1)
    assert.equal(guide.calibrated, false)
    read(guide)
    assert.equal(guide.calibrated, true)
    const moved = paper(count, 28, [count], { shift: 45, missing: [5] })(guide)
    assert.equal(moved.match?.candidate, count)
    assert.ok(moved.bounds.w > count * 28)
    assert.equal(paper(count, 18, [7])(guide).match?.candidate, 7)
  }
  guide.reset()
  assert.equal(guide.calibrated, false)
})

test('distant paper still needs a seal, a credible row, one mark and repeated support', () => {
  const guide = new LongPaperGuide()
  const read = paper(14, 20, [6])
  const session = new BallotSession(14)
  session.observe(0, read(guide))
  assert.equal(session.candidate(), null)
  session.observe(0.05, read(guide))
  assert.equal(session.finish().candidate, 6)
  assert.equal(paper(14, 20, [])(guide).match, undefined)
  assert.equal(paper(14, 20, [3, 9])(guide).match, undefined)
  assert.equal(paper(14, 20, [6], { seal: false })(guide).present, false)
  assert.equal(paper(14, 20, [6], { missing: [3, 4, 5, 6, 7] })(guide).present, false)
  assert.equal(read(guide, 14, 0.25).present, false)
  assert.equal(read(guide, 13).present, false)
  assert.equal(read(guide, 15).present, false)
})

test('an obscured last portrait can use an established layout but cannot establish one', () => {
  const guide = new LongPaperGuide()
  const obscured = paper(14, 20, [9], { missing: [14] })
  const complete = paper(14, 24, [2])
  assert.equal(obscured(guide).present, false)
  complete(guide)
  assert.equal(obscured(guide).present, false)
  complete(guide)
  assert.equal(obscured(guide).match?.candidate, 9)
  guide.reset()
  assert.equal(obscured(guide).present, false)
})

test('a visible pair of printed edges can anchor only the last missing portrait on a cold start', () => {
  for (const [count, pitch] of [[12, 20], [14, 24], [19, 18]]) {
    const guide = new LongPaperGuide()
    const read = paper(count, pitch, [7], { missing: [count], divider: 2 })
    for (let i = 0; i < 3; i++) {
      const r = read(guide)
      assert.equal(r.match?.candidate, 7)
      assert.equal(r.longPaper?.complete, false)
    }
    assert.equal(guide.calibrated, false)
    assert.equal(paper(count, pitch, [7], { missing: [count], divider: 1 })(guide).present, false)
    assert.equal(paper(count, pitch, [7], { missing: [4, count], divider: 2 })(guide).present, false)
    assert.equal(paper(count, pitch, [], { missing: [count], divider: 2 })(guide).match, undefined)
    assert.equal(read(guide, count, 0.25).present, false)
  }
})

test('a partial row bridges a lost seal but cannot add votes or open a presentation', () => {
  const guide = new LongPaperGuide(),
    tracker = new BallotTracker(),
    session = new BallotSession(14)
  const sheet = paper(14, 20, [7]),
    partial = paper(14, 20, [2], { seal: false })
  const read = (f, time) => f(guide, 14, 1, tracker, time)
  assert.equal(read(partial, 0).held, undefined)
  session.observe(0.05, read(sheet, 0.05))
  session.observe(0.1, read(sheet, 0.1))
  for (let n = 3; n < 44; n++) {
    const r = read(partial, n / 20)
    assert.ok(r.held && !r.present && !r.match)
    assert.equal(session.observe(n / 20, r), null)
  }
  assert.equal(session.observe(2.2, read(sheet, 2.2)), null)
  assert.equal(session.observe(2.25, read(sheet, 2.25)), null)
  assert.equal(session.finish().candidate, 7)
  assert.equal(session.counts[6], 1)
  assert.equal(session.counts[1], 0)
  assert.equal(read(partial, 4).held, undefined)
})

test('a moving pass contributes no vote, then a steady paper counts once after lowering', () => {
  const session = new BallotSession(14)
  const still = paper(14, 20, [1])(),
    moving = paper(14, 20, [5])()
  const at = (y) => ({ ...moving, bounds: { ...moving.bounds, y } })
  for (let n = 0; n < 6; n++) session.observe(n / 20, at(180 - n * 24))
  assert.equal(session.candidate(), null)
  assert.equal(session.finish(), null)
  for (let n = 0; n < 6; n++) session.observe(1 + n / 20, at(180 - n * 24))
  session.observe(1.3, still)
  session.observe(1.35, still)
  assert.equal(session.candidate(), 1)
  assert.equal(session.counts[0], 0)
  session.observe(1.4, at(140))
  session.observe(1.45, { present: false, held: true })
  assert.equal(session.observe(1.65, still)?.candidate, 1)
  session.observe(1.7, still)
  assert.equal(session.finish()?.candidate, 1)
  assert.equal(session.counts[0], 2)
  assert.equal(session.counts[4], 0)
})

test('sporadic false rings on a mostly unmarked long paper stay unresolved', () => {
  const session = new BallotSession(14)
  const blank = paper(14, 20, [])(),
    noise = paper(14, 20, [1])()
  for (let i = 0; i < 60; i++) session.observe(i / 20, i % 15 === 0 ? noise : blank)
  assert.equal(session.finish()?.candidate, null)
  assert.equal(session.unresolved, 1)
  assert.ok(session.counts.every((n) => n === 0))
})

test('a few matching edges cannot flash a number on a mostly empty long row', () => {
  const session = new BallotSession(12)
  const blank = paper(12, 20, [])()
  const marked = paper(12, 20, [9])()
  for (let i = 0; i < 10; i++) {
    session.observe(i / 30, [2, 5, 8].includes(i) ? marked : blank)
    assert.equal(session.previewCandidate(), null)
  }
  for (let i = 10; i < 18; i++) session.observe(i / 30, marked)
  assert.equal(session.previewCandidate(), 9)
  assert.equal(session.finish().candidate, 9)
})

test('a distant long row needs both ends and a seal, and cannot calibrate across gaps', () => {
  const guide = new LongPaperGuide()
  const partial = paper(14, 18, [3], { missing: [7, 8, 9, 11] })
  for (let i = 0; i < 3; i++) {
    const view = partial(guide)
    assert.equal(view.longPaper?.complete, false)
    assert.equal(view.match?.candidate, 3)
  }
  assert.equal(guide.calibrated, false)
  assert.equal(partial(guide, 13).longPaper, undefined)
  assert.equal(paper(14, 18, [3], { missing: [5, 6, 7, 8, 9] })(guide).longPaper, undefined)
  assert.equal(paper(14, 18, [3], { missing: [7, 8, 9, 11], seal: false })(guide).longPaper, undefined)
})
