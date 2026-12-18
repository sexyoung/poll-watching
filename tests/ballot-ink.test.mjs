import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createInkReader, InkReview, describeInk, UNKNOWN } from '../src/ballot-ink.ts'
import { BallotSession } from '../src/ballot-session.ts'

test('production ONNX reads variable row lengths without treating masked cells as empty', async () => {
  const reader = await createInkReader(readFileSync(new URL('../public/models/ballot-ink.onnx', import.meta.url)))
  try {
    for (const count of [6, 14]) {
      const cells = Array.from({ length: count }, () => new Uint8Array(400))
      cells[0].fill(190)
      const row = await reader.predict(cells)
      assert.equal(row.length, count)
      assert.equal(row[0], 0)
      assert.ok(row.slice(1).every((s) => s === UNKNOWN))
    }
    await assert.rejects(reader.predict([new Uint8Array(20)]), RangeError)
  } finally {
    await reader.release()
  }
})

function repeat(row, n = 16) {
  const review = new InkReview(row.length)
  for (let i = 0; i < n; i++) review.add(row)
  return review
}

test('a partial, masked or brief view cannot prove an empty row', () => {
  assert.equal(repeat([0, 0, UNKNOWN]).result(null).reason, 'unclear')
  assert.equal(repeat([0, 0, 0], 5).result(null).reason, 'unclear')
  assert.equal(repeat([0, 0, 0]).result(null).reason, 'unmarked')
  assert.equal(repeat([0, 0, 0]).result(2), undefined)
  assert.equal(repeat([0, 1, 0]).result(null).reason, 'unclear')
  assert.equal(new InkReview(3).result(null), undefined)
})

test('different columns must appear together, movement alone cannot trigger multiple-mark review', () => {
  const s = new InkReview(3)
  for (let i = 0; i < 18; i++) s.add(i % 2 ? [0, 1, 0] : [1, 0, 0])
  s.add([1, 1, 0])
  assert.equal(s.result(null).reason, 'unclear')
  const both = repeat([1, 0, 1]).result(null)
  assert.equal(both.reason, 'multiple')
  assert.deepEqual(both.columns, [1, 3])
  assert.match(describeInk(both), /反印/)
})

test('other ink must persist in a specific column, with evidence reset on every lift', () => {
  const session = new BallotSession(3)
  for (const [k, reason] of [
    [2, 'symbol'],
    [3, 'dense'],
    [1, undefined],
  ]) {
    for (let n = 0; n < 15; n++)
      session.observe(n / 20, { present: true, ink: [0, k, 0], stampScores: [0, 0.99, 0] })
    const event = session.finish()
    assert.equal(event.candidate, 2)
    assert.equal(event.review?.reason, reason)
  }
  assert.deepEqual(session.counts, [0, 3, 0])
  assert.equal(session.unresolved, 0)
})

test('without the optional model the original event format and pending counts are preserved', () => {
  const session = new BallotSession(2)
  for (let n = 0; n < 10; n++) session.observe(n / 20, { present: true, stampScores: [0, 0] })
  assert.deepEqual(session.finish(), { start: 0, end: 0.45, candidate: null })
  assert.equal(session.unresolved, 1)
})
