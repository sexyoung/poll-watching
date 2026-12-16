import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { proposals, patch } from '../src/ballot-proposals.ts'
import { createDetector, detectorCells, withDetection } from '../src/ballot-detector.ts'
import { BallotSession } from '../src/ballot-session.ts'

const box = { x: 30, y: 60, w: 180, h: 90, tint: 'yellow' }
const pixels = new Uint8Array(240 * 180 * 4)
for (let y = 60; y < 150; y++) for (let x = 30; x < 210; x++) pixels.set([198, 190, 120, 255], 4 * (y * 240 + x))

test('proposal masks respect display area, colour lock and channel order', () => {
  assert.deepEqual(proposals(pixels, 240, 180, 1), [box])
  assert.deepEqual(proposals(pixels, 240, 180, 0.5), [])
  assert.deepEqual(proposals(pixels, 240, 180, 1, 'white'), [])
  const data = patch(pixels, 240, 180, box)
  assert.deepEqual(
    [0, 1, 2].map((i) => data[i * 2560 + 20 * 64 + 32]),
    [198, 190, 120],
  )
})

test('production ONNX runs in WASM and rejects a frame with no proposals', async () => {
  const detector = await createDetector(
    readFileSync(new URL('../public/models/ballot-detector.onnx', import.meta.url)),
  )
  try {
    assert.equal(await detector.detect(new Uint8Array(pixels.length), 240, 180, 1), undefined)
    const result = await detector.detect(pixels, 240, 180, 1)
    if (result) assert.equal(result.corners.length, 4)
  } finally {
    await detector.release()
  }
})

test('detector can supply missing cells but cannot replace a different paper', async () => {
  const corners = [
    { x: 30, y: 60 },
    { x: 210, y: 60 },
    { x: 210, y: 150 },
    { x: 30, y: 150 },
  ]
  const model = { detect: async () => ({ box, corners, confidence: 0.999 }) }
  const detect = (r) =>
    withDetection(model, r, pixels, 240, 180, 6, 1, undefined, (cells) => cells.map((cell) => cell[210]))
  const result = await detect({ present: false })
  assert.equal(result.paper, 'yellow')
  assert.deepEqual(result.stampScores, Array(6).fill(190))
  assert.deepEqual(result.detection.corners, corners)
  const first = { present: true, bounds: { x: 0, y: 0, w: 80, h: 30 }, stampScores: [1, 0, 0, 0, 0, 0] }
  assert.equal(await detect(first), first)
})

test('AI session ignores a hand-off and accepts a pause or upward lift without double counting', () => {
  const s = new BallotSession(6, true)
  const see = (t, y) => s.observe(t, { present: true, bounds: { ...box, y }, stampScores: [0, 0, 0, 0, 0.99, 0] })
  see(0, 0)
  see(0.1, 80)
  see(0.3, 160)
  assert.equal(s.finish(), null)
  see(1, 50)
  see(1.1, 53)
  assert.equal(s.candidate(), null)
  see(1.3, 55)
  see(1.4, 140)
  assert.equal(s.finish().candidate, 5)
  see(2, 200)
  see(2.15, 110)
  see(2.3, 30)
  assert.equal(s.finish().candidate, 5)
  assert.equal(s.finish(), null)
  assert.deepEqual(s.counts, [0, 0, 0, 0, 2, 0])
})

function dimPaper() {
  const data = Buffer.alloc(600 * 260 * 4)
  for (let y = 0; y < 260; y++) {
    for (let x = 0; x < 600; x++) {
      // A grey ceiling touches the grey sheet. The seal spans 40 pixels.
      const border = Math.max(Math.abs(x - 90), Math.abs(y - 125))
      data.set(border <= 20 && border >= 16 ? [182, 70, 64, 255] : [190, 185, 180, 255], (600 * y + x) * 4)
    }
  }
  return data
}

test('dim white proposals use the seal, candidate count, zone and colour lock', () => {
  const data = dimPaper()
  const find = (count, zone = 1, paper = 'white') => proposals(data, 600, 260, zone, paper, count)
  assert.deepEqual(find(0), [])
  assert.deepEqual(find(14, 0.3), [])
  assert.deepEqual(find(14, 1, 'yellow'), [])
  assert.equal(find(14).length, 1)
  assert.ok(find(14)[0].w > find(10)[0].w)
  assert.deepEqual(proposals(data, 600, 260, 1, undefined, 14), find(14))
  assert.deepEqual(proposals(Buffer.alloc(data.length), 600, 260, 1, 'white', 14), [])
})

test('only long white proposals use v2, even before colour lock, with one load per model', async () => {
  const files = []
  const reader = createDetector(async (file) => {
    files.push(file)
    return readFileSync(new URL('../public/models/' + file, import.meta.url))
  })
  try {
    const white = dimPaper()
    await reader.detect(white, 600, 260, 1, undefined, 14)
    await reader.detect(white, 600, 260, 1, 'white', 14)
    assert.deepEqual(files, ['ballot-white-v2.onnx'])
    await reader.detect(pixels, 240, 180, 1, 'yellow', 14)
    await reader.detect(pixels, 240, 180, 1, undefined, 6)
    assert.deepEqual(files, ['ballot-white-v2.onnx', 'ballot-detector.onnx'])
  } finally {
    await reader.release()
  }
})

test('a provisional long white outline cannot count votes or change a calibrated position', async () => {
  const paper = dimPaper()
  const [bounds] = proposals(paper, 600, 260, 1, 'white', 14)
  const det = {
    box: bounds,
    confidence: 0.99,
    corners: [
      { x: 65, y: 80 },
      { x: 410, y: 80 },
      { x: 410, y: 180 },
      { x: 65, y: 180 },
    ],
  }
  const detect = (r) => withDetection({ detect: async () => det }, r, paper, 600, 260, 14, 1, 'white')
  const session = new BallotSession(14, true)
  for (let i = 0; i < 12; i++) {
    const reading = await detect({ present: false })
    assert.ok(reading.detection)
    assert.equal(reading.present, false)
    session.observe(i * 0.05, reading)
  }
  assert.equal(session.finish(), null)
  const actual = { ...bounds, x: bounds.x + 8 }
  const fitted = await detect({
    present: true,
    paper: 'white',
    longPaper: { pitch: 20, complete: true },
    bounds: actual,
  })
  assert.equal(fitted.bounds, actual)
  assert.deepEqual(fitted.detection.corners, det.corners)
})

test('a white background row cannot lock the detector before yellow paper appears', () => {
  const session = new BallotSession(6, true)
  for (let i = 0; i < 10; i++) session.observe(i / 20, { present: true, bounds: box, paper: 'white' })
  assert.equal(session.paper, undefined)
  for (let i = 0; i < 2; i++) session.observe(1.5 + i / 20, { present: true, bounds: box, paper: 'yellow' })
  assert.equal(session.paper, 'yellow')
})

test('a yellow detector dropout can bridge a continuous lift but never a blank frame', async () => {
  const { BallotTracker } = await import('../src/ballot-tracker.ts')
  const tracker = new BallotTracker()
  const first = {
    present: true,
    bounds: box,
    paper: 'yellow',
    detection: { confidence: 1 },
    stampScores: [0.95, 0.1],
  }
  tracker.update(0, pixels, 240, 180, first)
  assert.deepEqual(tracker.update(0.1, pixels, 240, 180, { present: false }), { present: false, held: true })
  assert.equal(tracker.update(0.2, new Uint8Array(pixels.length), 240, 180, { present: false }).held, undefined)
  assert.equal(tracker.update(0.25, pixels, 240, 180, { present: false }).held, undefined)
  tracker.update(1, pixels, 240, 180, first)
  for (let i = 1; i <= 4; i++) tracker.update(1 + i / 10, pixels, 240, 180, { present: false })
  assert.equal(tracker.update(1.5, pixels, 240, 180, { present: false }).held, undefined)
})

test('held yellow pixels preserve a pause without joining a new lift at another height', () => {
  const session = new BallotSession(6, true)
  const see = (time, y) =>
    session.observe(time, {
      present: true,
      paper: 'yellow',
      bounds: { ...box, y },
      detection: { confidence: 1 },
      stampScores: [0, 0.99, 0, 0, 0, 0],
    })
  for (const t of [0, 0.15, 0.3]) see(t, 100)
  session.observe(0.55, { present: false, held: true })
  assert.equal(see(0.95, 110), null)
  session.observe(1.2, { present: false, held: true })
  assert.equal(see(1.6, 220).candidate, 2)
  see(1.75, 220)
  see(1.9, 220)
  assert.equal(session.finish().candidate, 2)
  assert.equal(session.counts[1], 2)
})

test('a yellow background cannot join two separate lifts for the same candidate', () => {
  const session = new BallotSession(3, true)
  const background = { present: true, bounds: box }
  assert.equal(session.hasPaper(background), false)
  assert.equal(new BallotSession(3).hasPaper(background), true)
  const events = []
  for (let i = 0; i < 40; i++) {
    const sheet = i % 20 < 8
    const event = session.observe(i / 20, sheet ? { ...background, stampScores: [0, 0.99, 0] } : background)
    if (event) events.push(event.candidate)
  }
  assert.deepEqual(events, [2, 2])
  assert.equal(session.finish(), null)
})

test('preview waits out competing marks during lift-off and resets on a new vote', () => {
  const session = new BallotSession(3, true)
  const observe = (time, stampScores) => session.observe(time, { present: true, bounds: box, stampScores })
  observe(0, [0.9, 0.9, 0])
  observe(0.15, [0.9, 0, 0])
  observe(0.3, [0, 0, 0])
  observe(0.45, [0, 0, 0])
  assert.equal(session.candidate(), 1)
  assert.equal(session.previewCandidate(), null)
  observe(0.6, [0.9, 0, 0])
  assert.equal(session.previewCandidate(), 1)
  assert.equal(session.finish().candidate, 1)
  assert.equal(session.previewCandidate(), null)
  for (let i = 0; i < 10; i++) observe(1 + i / 20, [0.99, 0.99, 0])
  assert.equal(session.previewCandidate(), null)
  assert.equal(session.finish().candidate, null)
})

test('isolated peaks during a noisy lift cannot flash a premature number', () => {
  const session = new BallotSession(3, true)
  for (let i = 0; i < 15; i++) {
    session.observe(i / 20, { present: true, bounds: box, stampScores: [i < 3 ? 0.99 : 0, 0, 0] })
  }
  assert.equal(session.candidate(), 1)
  assert.equal(session.previewCandidate(), null)
  for (let i = 15; i < 26; i++) {
    session.observe(i / 20, { present: true, bounds: box, stampScores: [0, 0.99, 0] })
  }
  assert.equal(session.previewCandidate(), 2)
  assert.equal(session.finish().candidate, 2)
})

test('bright saturated paper gets less contrast gain than washed-out paper', () => {
  const corners = [{ x: 30, y: 60 }, { x: 210, y: 60 }, { x: 210, y: 150 }, { x: 30, y: 150 }]
  const range = (blue) => {
    const data = new Uint8Array(pixels.length)
    for (let i = 0; i < data.length; i += 4) data.set([240, (i / 4) % 2 ? 236 : 240, blue, 255], i)
    const [cell] = detectorCells(data, 240, 180, { box, corners }, 6)
    return Math.max(...cell) - Math.min(...cell)
  }
  assert.equal(range(150), 8)
  assert.equal(range(200), 16)
})
