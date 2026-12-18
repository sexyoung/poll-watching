import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { ballotStatus } from '../src/ballot-overlay.ts'
import { sampleFace } from '../src/ballot-face.ts'
import { BallotSession } from '../src/ballot-session.ts'
import { createRingReader, ringCandidate, sampleRings } from '../src/ballot-rings.ts'

const bounds = { x: 12, y: 8, w: 224, h: 120 }
const width = 250, height = 140
const xOf = n => 87 + (n - 1) * 24
const scores = n => Array.from({ length: 6 }, (_, i) => n === i + 1 ? 4 : -9)
const reading = {
  present: true, paper: 'yellow', bounds, detection: { confidence: .99 },
  multiScale: { pitch: 24, quality: 80, scores: scores(0) },
}

function sheet(marks = [], cover = false) {
  const data = new Uint8Array(width * height * 4)
  const pixel = (x, y, color) => data.set([...color, 255], ((bounds.y+y)*width + bounds.x+x)*4)
  for (let y = 0; y < bounds.h; y++) {
    for (let x = 0; x < bounds.w; x++) {
      pixel(x, y, [228, 218, 146])
      if (x > 20 && x < 64 && y > 35 && y < 80 && (x < 25 || x > 59 || y < 40 || y > 75))
        pixel(x, y, [202, 113, 65])
      for (let n = 1; n <= 6; n++) {
        const dx = Math.abs(x - xOf(n))
        if (y > 4 && y < 116 && (dx === 8 || (dx < 8 && [5, 30, 115].includes(y)) ||
           (dx < 4 && y > 44 && y < 59))) pixel(x, y, [118, 107, 80])
      }
    }
  }
  for (const [cx, cy, radius = 3, ink = 90] of marks) {
    for (let x = -radius; x <= radius; x++) for (let y = -radius; y <= radius; y++) {
      if (Math.abs(Math.hypot(x,y)-radius) <= .55 || y === 0)
        pixel(cx+x, cy+y, [228-ink, 218-ink, 146-ink])
    }
  }
  if (cover) for (let x = 75; x < 108; x++) pixel(x, 82, [134, 67, 70])
  return data
}

function frame(marks, n = 0, cover = false) {
  return { ...reading, rings: scores(n), face: sampleFace(sheet(marks, cover), width, height, reading) }
}

function lift(s, r, count = 4) {
  for (let i = 0; i < count; i++) s.observe(i / 10, r)
  return s.finish()
}

function calibrated() {
  const session = new BallotSession(6, true, true, true)
  for (const n of [3, 5, 3, 5, 3, 5]) {
    const r = frame([[xOf(n), 16, 4]], n)
    assert.ok(r.face)
    assert.equal(lift(session, r).candidate, n)
  }
  return session
}

test('two independent wins required, veto competing marks and weak scores', () => {
  assert.equal(ringCandidate([scores(5)]), null)
  assert.equal(ringCandidate([scores(3), scores(5), scores(5), scores(3)]), null)
  assert.equal(ringCandidate([scores(3), scores(0), scores(0)]), null)
  assert.equal(ringCandidate([scores(3), scores(0), scores(3)]), 3)
})

test('complete blank and centred gap are distinct invalid reasons, never counted twice', () => {
  const s = calibrated()
  assert.equal(lift(s, frame([])).invalid, 'blank')
  assert.equal(lift(s, frame([[99, 66]])).invalid, 'between')
  assert.equal(s.invalid, 2)
  assert.equal(s.unresolved, 0)
  assert.deepEqual(s.counts, [0, 0, 3, 0, 3, 0])
})

test('below the band remains attributable, touching a line and weak marks need review', () => {
  const s = calibrated()
  assert.equal(lift(s, frame([[xOf(1), 80]])).candidate, 1)
  for (const r of [frame([[98, 65]]), frame([[99, 65, 4]]), frame([[99, 65, 3, 10]]),
    frame([[99, 65], [xOf(5), 95]]), frame([], 0, true), { ...frame([]), rings: [-2,-3,-5,-5,-4,-5] }]) {
    const e = lift(s, r)
    assert.equal(e.invalid, undefined)
    assert.equal(e.candidate, null)
  }
  assert.equal(s.invalid, 0)
  assert.equal(s.unresolved, 6)
})

test('missing reference, short views, clipped sheets and hidden columns cannot confirm blank', () => {
  assert.equal(lift(new BallotSession(6, true, true, true), frame([])).invalid, undefined)
  const s = calibrated()
  assert.equal(lift(s, frame([]), 2).invalid, undefined)
  assert.equal(frame([], 0, true).face, undefined)
  assert.equal(sampleFace(sheet(), width, height, { ...reading, bounds: { ...bounds, y: 0 } }), undefined)
  s.resetPaper()
  assert.equal(lift(s, frame([])).invalid, undefined)
})

test('published WASM model consumes RGB, the same network scores each position', async () => {
  const reader = await createRingReader(readFileSync(new URL('../public/models/ballot-rings.onnx', import.meta.url)))
  try {
    const image = sheet([[xOf(4), 16, 4, 38]])
    assert.equal(sampleRings(image, width, height, { ...reading, paper: 'white' }), undefined)
    const cells = sampleRings(image, width, height, reading)
    assert.equal(cells.length, 6 * 3 * 16 * 16)
    const v = await reader.predict(cells)
    assert.equal(v.indexOf(Math.max(...v)), 3)
    const rotated = new Uint8Array([...cells.slice(768), ...cells.slice(0, 768)])
    const next = await reader.predict(rotated)
    assert.equal(next.indexOf(Math.max(...next)), 2)
  } finally {
    await reader.release()
  }
})

test('a weak lower mark, disagreement after a long pause or conflicting votes block invalidation', () => {
  const s = calibrated()
  assert.equal(lift(s, frame([[87, 75, 3, 4]])).invalid, undefined)
  const blank = frame([])
  for (let i = 0; i < 9; i++) s.observe(i / 10, blank)
  s.observe(.9, frame([[99, 68]]))
  assert.equal(s.finish().invalid, undefined)
  const emptyConflict = lift(s, frame([], 4))
  assert.equal(emptyConflict.candidate, null)
  assert.equal(emptyConflict.invalid, undefined)
  const conflict = lift(s, frame([[99, 66]], 4))
  assert.equal(conflict.candidate, null)
  assert.equal(conflict.invalid, undefined)
  assert.equal(s.unresolved, 4)
})

test('brief distant crops do not override a long, clear reading', () => {
  const s = new BallotSession(6, true, true, true)
  const close = { ...reading, stampScores: [0, 0, 0, 0, .99, 0] }
  s.observe(0, frame([], 3))
  s.observe(.1, frame([], 3))
  for (let i = 2; i < 14; i++) s.observe(i / 10, close)
  assert.equal(s.finish().candidate, 5)
})

test('RGB to WASM to final tally on synthetic full sheets with exposure drift', async () => {
  const reader = await createRingReader(readFileSync(new URL('../public/models/ballot-rings.onnx', import.meta.url)))
  const s = new BallotSession(6, true, true, true)
  async function present(marks, gain = 0) {
    const pixels = sheet(marks)
    if (gain) for (let j = 0; j < pixels.length; j++) if (j % 4 !== 3) pixels[j] += gain
    const rings = await reader.predict(sampleRings(pixels, width, height, reading))
    const face = sampleFace(pixels, width, height, reading)
    return lift(s, { ...reading, rings, face })
  }
  try {
    for (const n of [3, 5, 3, 5, 3, 5]) {
      assert.equal((await present([[xOf(n), 16, 4, 38]])).candidate, n)
    }
    assert.equal((await present([], 6)).invalid, 'blank')
    assert.equal((await present([[99, 66]])).invalid, 'between')
    assert.equal((await present([[xOf(1), 79]])).candidate, 1)
    assert.equal((await present([[99, 66, 3, 4]])).invalid, undefined)
    assert.deepEqual(s.counts, [1, 0, 3, 0, 3, 0])
    assert.equal(s.invalid, 2)
    assert.equal(s.unresolved, 1)
  } finally {
    await reader.release()
  }
})

test('live full-sheet reasons require a consistent current lift and do not consume it', () => {
  const s = calibrated()
  for (const [marks, label, reason] of [
    [[], '初判無效票 · 全票未見圈印', 'blank'],
    [[[99, 66]], '初判無效票 · 圈印在兩欄正中間', 'between'],
  ]) {
    const r = frame(marks)
    s.observe(0, r)
    s.observe(.1, r)
    assert.equal(s.previewIssue(), undefined)
    s.observe(.2, r)
    const before = s.invalid
    assert.deepEqual(ballotStatus(s, true, .2), { state: 'invalid', label })
    assert.deepEqual(ballotStatus(s, true, .2), { state: 'invalid', label })
    assert.equal(s.invalid, before)
    assert.equal(s.finish().invalid, reason)
    assert.equal(s.previewIssue(), undefined)
  }
  assert.equal(s.invalid, 2)
  for (const r of [frame([], 4), { ...frame([]), rings: [-2,-3,-5,-5,-4,-5] }]) {
    for (let i = 0; i < 5; i++) s.observe(i / 10, r)
    assert.equal(s.previewIssue(), undefined)
    assert.equal(ballotStatus(s, true, .4).state, 'pending')
    assert.equal(s.finish().invalid, undefined)
  }
})

test('later contradictory evidence cancels the preview, and a new lift gets its own label', () => {
  const s = calibrated()
  for (let i = 0; i < 4; i++) s.observe(i / 10, frame([]))
  assert.equal(s.previewIssue(), 'blank')
  s.observe(.4, frame([[99, 66]]))
  assert.equal(s.previewIssue(), undefined)
  assert.equal(ballotStatus(s, true, .4).state, 'pending')
  assert.equal(s.finish().invalid, undefined)
  for (let i = 0; i < 4; i++) s.observe(i / 10, frame([]))
  const previous = s.observe(2, frame([[99, 66]]))
  assert.equal(previous.invalid, 'blank')
  assert.deepEqual(ballotStatus(s, true, 2), { state: 'pending', label: '確認圈印中' })
})
