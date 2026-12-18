import test from 'node:test'
import assert from 'node:assert/strict'
import { BallotSession } from '../src/ballot-session.ts'
import { selectNumber, supplement } from '../src/distant-model.ts'
import { measureMultiScale, multiScaleScores } from '../src/multiscale-model.ts'
import { normalizeStrip } from '../src/multiscale-row.ts'

function strip(...marks) {
  return Array.from({ length: 6 }, (_, j) =>
    Uint8Array.from({ length: 400 }, (_, i) => {
      const x = i % 20,
        y = Math.floor(i / 20)
      const mark = marks.includes(j + 1) && Math.hypot(x - 9.5, y - 9.5) < 3.6
      return 190 - (mark ? 55 : 0) - (x === 0 || x === 19 || y === 0 ? 18 : 0)
    }),
  )
}

const sheet = {
  present: true,
  paper: 'yellow',
  bounds: { x: 16, y: 20, w: 360, h: 180 },
  stampScores: Array(6).fill(0),
}

test('close crops are aligned before scoring, with no column preference', () => {
  const read = (...marks) => selectNumber(multiScaleScores(normalizeStrip(strip(...marks)).cells))
  for (let i = 1; i <= 6; i++) assert.equal(read(i), i)
  assert.equal(read(), null)
  assert.equal(read(2, 5), null)
  assert.equal(normalizeStrip(strip().slice(1)), undefined)
  const partlyHidden = strip(1)
  for (const cell of partlyHidden.slice(2)) cell.fill(0)
  assert.equal(normalizeStrip(partlyHidden), undefined)
})

test('motion below the raised region cannot supply a close crop to the supplement', () => {
  const pixels = new Uint8Array(400 * 240 * 4)
  const reading = { ...sheet }
  measureMultiScale(pixels, 400, 240, 1, 1, reading, strip(5))
  assert.equal(selectNumber(reading.multiScale.scores), 5)
  const table = { ...sheet }
  measureMultiScale(pixels, 400, 240, 0.85, 0.44, table, strip(5))
  assert.equal(table.distant, null)
  assert.equal(table.multiScale, undefined)
  for (const extra of [{ paper: 'white' }, { present: false }]) {
    assert.equal(measureMultiScale(pixels, 400, 240, 1, 1, { ...sheet, ...extra }, strip(1)), undefined)
  }
})

test('a single frame, conflicting marks or a competing distant reading cannot resolve a number', () => {
  const top = [-4, -4, 5, -4, -4, -4]
  assert.equal(supplement(top, 1), null)
  assert.equal(supplement([5, 4, -3, -3, -3, -3], 5), null)
  assert.equal(supplement(top, 3, [-8, -8, -1, -8, -8, -8]), 3)
  assert.equal(supplement(top, 3, [-8, 1, -1, -8, -8, -8]), null)
  assert.equal(supplement(top, 3, [-8, -2, -1, -8, -8, -8]), null)
  assert.equal(supplement(top, 3, [-9, -9, -6, -9, -9, -9]), null)
})

test('supplement resolves only undecided lifts and clears at hand-off', () => {
  const camera = new BallotSession(6, true, true)
  const extra = { quality: 40, pitch: 37, scores: [-4, -4, 5, -4, -4, -4] }
  function show(t, props) {
    for (const dt of [0, 0.1, 0.2, 0.3]) camera.observe(t + dt, { ...sheet, ...props })
  }
  show(0, { multiScale: extra })
  assert.equal(camera.previewCandidate(), 3)
  assert.equal(camera.finish().candidate, 3)
  show(1, {})
  assert.equal(camera.finish().candidate, null)
  show(2, { multiScale: extra, stampScores: [0, 1, 0, 0, 0, 0] })
  assert.equal(camera.finish().candidate, 2)
  show(3, { distant: null, multiScale: extra })
  assert.equal(camera.finish(), null)
  assert.deepEqual(camera.counts, [0, 1, 1, 0, 0, 0])
})
