import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyStamps } from '../src/stamp-model.ts'
import { BallotSession } from '../src/ballot-session.ts'

test('StampNet matches PyTorch on synthetic circles and ignores masked cells', () => {
  const ring = (contrast) =>
    Uint8Array.from({ length: 400 }, (_, i) => {
      const d = (Math.floor(i / 20) - 10) ** 2 + ((i % 20) - 10) ** 2
      return Math.abs(d - 11) <= 4 ? 170 - contrast : 170
    })
  const scores = classifyStamps([ring(10), new Uint8Array(400), ring(30), ring(10)])
  assert.ok(Math.abs(scores[0] - 0.69618809) < 0.00001)
  assert.equal(scores[1], 0)
  assert.ok(Math.abs(scores[2] - 0.68186349) < 0.00001)
  assert.equal(scores[0], scores[3])
})

test('stamp consensus requires repeated evidence and resets between presentations', () => {
  const session = new BallotSession(4)
  const read = (time, scores) => session.observe(time, { present: true, stampScores: scores })
  read(0, [0, 0.9, 0, 0])
  read(0.1, [0, 0, 0, 0])
  assert.equal(session.finish().candidate, null)
  read(1, [0, 0, 0, 0.95])
  assert.equal(session.candidate(), null)
  read(1.1, [0, 0, 0, 0.82])
  assert.equal(session.finish().candidate, 4)
  for (let i = 0; i < 8; i++) read(2 + i / 20, [0.95, 0.84, 0, 0])
  assert.equal(session.finish().candidate, null)
  for (let i = 0; i < 8; i++) read(3 + i / 20, [0.95, i < 2 ? 0.84 : 0, 0, 0])
  assert.equal(session.finish().candidate, 1)
  assert.deepEqual(session.counts, [1, 0, 0, 1])
  assert.equal(session.unresolved, 2)
})

test('without CNN consensus the original reader can still identify the presentation', () => {
  const session = new BallotSession(4)
  const match = { candidate: 2, scores: [0, 15, 0, 0], score: 15, quality: 10 }
  for (let i = 0; i < 5; i++) {
    session.observe(i / 20, { present: true, match, stampScores: [0.4, 0.6, 0, 0] })
  }
  assert.equal(session.finish().candidate, 2)
})

test('a brief clear view can support a number, but competing repeated marks cannot', () => {
  const session = new BallotSession(4)
  for (const rivals of [0, 3]) {
    for (let i = 0; i < 18; i++) {
      session.observe(i / 20, { present: true, stampScores: [0, i < 3 ? 0.97 : 0, i < rivals ? 0.98 : 0, 0] })
    }
    assert.equal(session.finish().candidate, rivals ? null : 2)
  }
})

test('a white row requires strong scores and a steady pose', () => {
  const session = new BallotSession(14, true)
  for (const score of [0.84, 0.99]) {
    const stampScores = Array(14).fill(0)
    stampScores[13] = score
    for (let n = 0; n < 4; n++) {
      session.observe(n / 20, {
        present: true,
        paper: 'white',
        stampScores,
        bounds: { x: 0, y: 0, w: 420, h: 130 },
        longPaper: { pitch: 25, complete: true },
      })
    }
    assert.equal(session.finish().candidate, score === 0.99 ? 14 : null)
  }
})
