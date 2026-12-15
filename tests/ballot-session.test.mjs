import test from 'node:test'
import assert from 'node:assert/strict'
import { readColumns } from '../src/ballot-columns.ts'
import { BallotSession } from '../src/ballot-session.ts'

function sample(number, coverPortraits = false, { hideLast = false, shadow = false } = {}) {
  const w = 500,
    h = 330,
    frame = new Uint8Array(4 * w * h).fill(70)
  function box(x, y, width, height, r, g, b) {
    for (let j = y; j < y + height; j++)
      for (let i = x; i < x + width; i++) frame.set([r, g, b, 255], 4 * (j * w + i))
  }
  box(40, 30, 420, 215, 237, 223, 130)
  box(52, 105, 65, 65, 202, 74, 41)
  box(57, 110, 55, 55, 237, 223, 130)
  for (let n = 1; !coverPortraits && n <= 6; n++) {
    const center = 180 + (n - 1) * 50
    box(center - 19, 35, 1, 200, 146, 132, 77)
    box(center + 18, 35, 1, 200, 146, 132, 77)
    box(center - 19, 35, 38, 1, 146, 132, 77)
    box(center - 2, 85, 4, 10, 74, 64, 31)
    box(center - 9, 103, 18, 24, 85, 74, 51)
    if (n === number)
      for (let x = -8; x <= 8; x++)
        for (let y = -8; y <= 8; y++) {
          if (Math.abs(Math.hypot(x, y) - 6) < 1.1 || (Math.abs(x - y) < 1.1 && Math.abs(x) < 5))
            box(center + x, 59 + y, 1, 1, 181, 118, 73)
        }
  }
  if (hideLast) box(400, 30, 60, 215, 70, 70, 70)
  if (shadow) {
    for (let y = 40; y < 79; y++)
      for (let x = 156; x < 400; x++) {
        const i = 4 * (y * w + x)
        for (let c = 0; c < 3; c++) frame[i + c] = Math.round(frame[i + c] * 0.59)
      }
  }
  return readColumns(frame, w, h, 6)
}

test('reads the stamp independently in every column and abstains on a blank', () => {
  for (let n = 0; n <= 6; n++) {
    const result = sample(n),
      session = new BallotSession(6)
    assert.deepEqual(result.bounds, { x: 38, y: 28, w: 424, h: 220 })
    for (let f = 0; f < 5; f++) session.observe(f / 20, result)
    assert.equal(session.finish()?.candidate, n || null)
  }
})

test('a brief dropout preserves a ballot, consecutive identical votes count separately', () => {
  const session = new BallotSession(6),
    third = sample(3),
    absent = { present: false }
  for (const t of [0, 0.05, 0.12]) session.observe(t, third)
  session.observe(0.25, absent)
  session.observe(0.35, third)
  assert.equal(session.observe(1, absent)?.candidate, 3)
  for (const t of [1.1, 1.2]) session.observe(t, third)
  assert.equal(session.finish()?.candidate, 3)
  assert.deepEqual(session.counts, [0, 0, 2, 0, 0, 0])
  assert.equal(session.finish(), null)
})

test('a visible sheet keeps its outline without a readable portrait row', () => {
  const result = sample(0, true)
  assert.equal(result.present, true)
  assert.deepEqual(result.bounds, sample(3).bounds)
  assert.equal(result.match, undefined)
  const empty = readColumns(new Uint8Array(500 * 330 * 4), 500, 330, 6)
  assert.equal(empty.bounds, undefined)
  assert.equal(empty.present, false)
})

test('a hidden final portrait keeps visible columns aligned, including in shadow', () => {
  for (const shadow of [false, true]) {
    for (const mark of [0, 3, 5, 6]) {
      const result = sample(mark, false, { hideLast: true, shadow })
      const session = new BallotSession(6)
      for (let frame = 0; frame < 5; frame++) session.observe(frame / 20, result)
      assert.equal(session.finish()?.candidate, mark === 0 || mark === 6 ? null : mark, JSON.stringify({ mark, shadow }))
    }
  }
})

test('near ties alone cannot confirm a mark even after repeated frames', () => {
  const session = new BallotSession(6)
  const match = { candidate: 2, score: 9, scores: [7.5, 9, 5, 5, 5, 5], quality: 12 }
  for (let frame = 0; frame < 10; frame++) session.observe(frame / 20, { present: true, match })
  assert.equal(session.finish()?.candidate, null)
})

test('two isolated peaks do not decide a long ambiguous sequence or affect the next ballot', () => {
  const session = new BallotSession(6)
  const peak = { candidate: 2, score: 12, scores: [5, 12, 5, 5, 5, 5], quality: 12 }
  const weak = { candidate: 2, score: 6, scores: [5, 6, 5, 5, 5, 5], quality: 12 }
  for (let frame = 0; frame < 15; frame++) {
    session.observe(frame / 20, { present: true, match: frame < 2 ? peak : weak })
  }
  assert.equal(session.finish()?.candidate, null)
  for (const time of [1, 1.05]) session.observe(time, { present: true, match: peak })
  assert.equal(session.finish()?.candidate, 2)
})

test('yellow paper locks within one showing, survives gaps and resets without losing votes', () => {
  const session = new BallotSession(6)
  const reading = sample(3)
  session.observe(0, reading)
  session.observe(1, { present: false })
  session.observe(2, reading)
  assert.equal(session.paper, undefined)
  session.observe(2.05, reading)
  assert.equal(session.paper, 'yellow')
  session.observe(3, { present: false })
  assert.equal(session.paper, 'yellow')
  session.resetPaper()
  assert.equal(session.paper, undefined)
  assert.equal(session.counts[2], 1)
})

test('the 550 ms gap boundary does not split a presentation at later timestamps', () => {
  const session = new BallotSession(6)
  const reading = sample(3)
  session.observe(491.5, reading)
  session.observe(491.55, reading)
  assert.equal(session.observe(492.1, reading), null)
  assert.deepEqual(session.observe(492.7, reading), { start: 491.5, end: 492.1, candidate: 3 })
})
