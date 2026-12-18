import test from 'node:test'
import assert from 'node:assert/strict'
import { readLift, distantScores, selectNumber } from '../src/distant-model.ts'
import { sampleRow } from '../src/distant-row.ts'
import { BallotSession } from '../src/ballot-session.ts'

function syntheticRow(...marks) {
  const a = new Uint8Array(6 * 144).fill(191)
  for (let i = 0; i < a.length; i++) {
    const x = i % 12,
      y = Math.floor(i / 12) % 12
    if (Math.hypot(x - 5.5, y - 5.5) < 2.4 && marks.includes(1 + Math.floor(i / 144))) a[i] -= 55
    if (x === 0 || x === 11 || y === 0) a[i] -= 18
  }
  return { quality: 65, pitch: 9, scores: distantScores(a) }
}

test('the same distant classifier works at every position and abstains on competing impressions', () => {
  for (let i = 1; i <= 6; i++) assert.equal(readLift([syntheticRow(i)]).candidate, i)
  assert.equal(readLift([syntheticRow()]).candidate, null)
  assert.equal(readLift([syntheticRow(1, 5)]).candidate, null)
  assert.throws(() => distantScores(new Uint8Array(144)), RangeError)
  assert.equal(readLift([]), undefined)
  assert.equal(selectNumber([0.2, 0.1, -1, -2, -3, -4]), null)
})

test('a smaller sheet behind the main one cannot outvote the foreground lift', () => {
  const near = { ...syntheticRow(3), pitch: 17 }
  const far = syntheticRow(5)
  const lift = readLift([near, near, near, ...Array(12).fill(far)])
  assert.equal(lift.frames, 3)
  assert.equal(lift.candidate, 3)
  assert.equal(lift.best, near)
})

test('no portrait grid can be extracted from a flat rectangle or an absent sheet', () => {
  const data = new Uint8Array(240 * 160 * 4)
  const bounds = { x: 30, y: 46, w: 114, h: 65 }
  for (let y = 46; y < 111; y++) for (let x = 30; x < 144; x++) data.set([205, 191, 122, 255], (y * 240 + x) * 4)
  for (const present of [true, false]) assert.equal(sampleRow(data, 240, 160, 1, { bounds, present }), undefined)
})

test('one lift gets one number and the next lift cannot inherit its result or a table score', () => {
  const session = new BallotSession(6, true)
  const observe = (time, distant) =>
    session.observe(time, {
      present: true,
      paper: 'yellow',
      bounds: { x: 10, y: 14, w: 83, h: 46 },
      stampScores: [1, 0, 0, 0, 0, 0],
      distant,
    })
  for (const t of [0, 0.1, 0.2, 0.3]) observe(t, syntheticRow(4))
  assert.equal(session.previewCandidate(), 4)
  assert.equal(observe(1.2, null).candidate, 4)
  for (const t of [1.3, 1.4, 1.5]) observe(t, null)
  assert.equal(session.finish().candidate, null)
  assert.equal(session.finish(), null)
  assert.deepEqual(session.counts, [0, 0, 0, 1, 0, 0])
})

test('a camera discards table-only windows but retains a short raised row within a longer motion', () => {
  const camera = new BallotSession(6, true, true)
  const sample = (time, raised) =>
    camera.observe(time, {
      present: true,
      paper: 'yellow',
      bounds: { x: 10, y: 14, w: 83, h: 46 },
      stampScores: [1, 0, 0, 0, 0, 0],
      distant: raised ? syntheticRow(4) : null,
    })
  for (const t of [0, 0.1, 0.2, 0.3]) sample(t, false)
  assert.equal(camera.finish(), null)
  assert.equal(camera.unresolved, 0)
  for (const t of [1, 1.1, 1.2, 1.3]) sample(t, t <= 1.2)
  assert.equal(camera.finish().candidate, 4)
  assert.deepEqual(camera.counts, [0, 0, 0, 1, 0, 0])
})
