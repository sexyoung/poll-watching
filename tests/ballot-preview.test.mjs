import test from 'node:test'
import assert from 'node:assert/strict'
import { BallotSession } from '../src/ballot-session.ts'

const fast = () => new BallotSession(6, true, true, true)
const scores = n => Array.from({ length: 6 }, (_, i) => i + 1 === n ? 4 : -9)
const frame = (n, y = 160) => ({
  present: true, paper: 'yellow', bounds: { x: 160, y, w: 166, h: 90 },
  detection: { confidence: .99 }, rings: scores(n),
})

test('three agreeing frames can preview during ascent without opening the counting gate', () => {
  const s = fast()
  for (let i = 0; i < 3; i++) {
    s.observe(i / 30, frame(4, 160 - i * 22))
    assert.equal(s.previewCandidate(), i === 2 ? 4 : null)
  }
  assert.equal(s.candidate(), null)
  assert.equal(s.finish(), null)
  assert.equal(s.previewCandidate(), null)
  assert.equal(s.counts.reduce((a, b) => a + b), 0)
})

test('aligned multi-scale and stamp readings can agree without a clear ring', () => {
  const s = fast()
  const sample = { ...frame(0), stampScores: [0, .97, 0, 0, 0, 0], multiScale: { scores: scores(2) } }
  for (let i = 0; i < 3; i++) s.observe(i / 30, sample)
  assert.equal(s.previewCandidate(), 2)
  s.observe(.1, frame(6))
  assert.equal(s.previewCandidate(), null)
})

test('one or two high scores, tied columns or repeated timestamps cannot force an early number', () => {
  for (const sequence of [[1, 0, 1], [1, 2, 1], [0, 0, 1]]) {
    const s = fast()
    sequence.forEach((n, i) => s.observe(i / 30, frame(n)))
    assert.equal(s.previewCandidate(), null)
  }
  const s = fast()
  for (let i = 0; i < 6; i++) {
    s.observe(0, frame(1))
    assert.equal(s.previewCandidate(), null)
  }
  for (let i = 1; i <= 3; i++) s.observe(i / 30, { ...frame(1), rings: [5, 4, -9, -9, -9, -9] })
  assert.equal(s.previewCandidate(), null)
})

test('a jump, gap, held image or off-zone reading breaks the early quorum', () => {
  for (const [time, sample] of [[.07, frame(3, 10)], [.2, frame(3)], [.07, { ...frame(3), held: true }],
    [.07, { ...frame(3), distant: null }]]) {
    const s = fast()
    s.observe(0, frame(3))
    s.observe(.033, frame(3))
    s.observe(time, sample)
    assert.equal(s.previewCandidate(), null)
  }
})

test('a preview cannot carry over or count twice across consecutive identical lifts', () => {
  const s = fast()
  for (const start of [0, 2]) {
    for (let i = 0; i < 12; i++) {
      s.observe(start + i / 30, frame(2))
      if (!i) assert.equal(s.previewCandidate(), null)
    }
    assert.equal(s.previewCandidate(), 2)
    assert.equal(s.previewCandidate(), 2)
    assert.equal(s.observe(start + 1, { present: false }).candidate, 2)
    assert.equal(s.previewCandidate(), null)
  }
  assert.deepEqual(s.counts, [0, 2, 0, 0, 0, 0])
})

test('ordinary and non-six-column sessions retain the original presentation gate', () => {
  for (const s of [new BallotSession(6, true), new BallotSession(5, true, true, true)]) {
    for (let i = 0; i < 3; i++) s.observe(i / 30, frame(2))
    assert.equal(s.previewCandidate(), null)
  }
})
