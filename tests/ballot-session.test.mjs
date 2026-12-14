import test from 'node:test'
import assert from 'node:assert/strict'
import { readColumns } from '../src/ballot-columns.ts'
import { BallotSession } from '../src/ballot-session.ts'

function sample(number, coverPortraits = false) {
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
