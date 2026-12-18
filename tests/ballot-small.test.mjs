import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createDetector, withDetection } from '../src/ballot-detector.ts'
import { proposals, smallYellowProposals } from '../src/ballot-proposals.ts'
import { readColumns } from '../src/ballot-columns.ts'
import { BallotSession } from '../src/ballot-session.ts'
import { NearYellowTrack } from '../src/ballot-tracker.ts'

const bounds = { tint: 'yellow', x: 60, y: 30, w: 88, h: 44 }
const plain = new Uint8Array(240 * 180 * 4)
for (let y = 30; y < 74; y++) {
  for (let x = 60; x < 148; x++) plain.set([199, 170, 114, 255], (y * 240 + x) * 4)
}
const data = plain.slice()
for (let y = 43; y < 61; y++)
  for (let x = 77; x < 80; x++) data.set([194, 85, 38, 255], (y * 240 + x) * 4)

test('flat yellow strips are ignored while a sheet with a covered seal can use printed columns', () => {
  assert.deepEqual(smallYellowProposals(plain, 240, 180, 1), [])
  const tape = new Uint8Array(240 * 180 * 4)
  for (let y = 30; y < 60; y++)
    for (let x = 50; x < 240; x++) tape.set([199, 185, 114, 255], (y * 240 + x) * 4)
  assert.deepEqual(proposals(tape, 240, 180, 1, 'yellow', 6), [])
  const clipped = new Uint8Array(240 * 180 * 4)
  for (let y = 60; y < 100; y++) for (let x = 148; x < 240; x++) {
    const arm = x < 168 && y > 72
    clipped.set(arm ? [198, 94, 61, 255] : [205, 189, 104, 255], (y * 240 + x) * 4)
  }
  assert.deepEqual(smallYellowProposals(clipped, 240, 180, 1), [])
  const printed = plain.slice()
  for (const x of [96, 114, 132]) {
    for (let y = 47; y < 56; y++) printed[(y * 240 + x) * 4 + 1] = 80
  }
  assert.deepEqual(smallYellowProposals(printed, 240, 180, 1), [bounds])
})

test('a foreshortened ballot uses its seal and right edge to keep all six crops in their own columns', () => {
  const w = 720, h = 400
  const pixels = new Uint8ClampedArray(w * h * 4)
  function rect(x, y, width, height, color) {
    for (let v = y; v < y + height; v++) for (let u = x; u < x + width; u++)
      pixels.set(color, (v * w + u) * 4)
  }
  const paper = [207, 194, 76, 255], dark = [95, 86, 28, 255]
  rect(30, 50, 560, 206, paper)
  rect(590, 238, 130, 18, paper) // thin strip touching the bottom right
  rect(150, 105, 24, 80, [198, 96, 40, 255])
  for (let i = 0; i < 6; i++) rect(203 + 62 * i, 55, 4, 188, dark)
  for (let n = 0; n < 6; n++) {
    rect(228 + 62 * n, 69, 17, 17, dark)
    const r = readColumns(pixels, w, h, 6, 1, 'yellow', undefined,
      cells => cells.map(c => c[210] === dark[1] ? 1 : 0))
    assert.ok(r.bounds.x + r.bounds.w < 595)
    assert.deepEqual(r.stampScores, strong(n + 1))
    rect(228 + 62 * n, 69, 17, 17, paper)
  }
})

test('small locator respects the selected zone and lazily loads a separate WASM checkpoint', async () => {
  const files = []
  const detector = createDetector(async file => {
    files.push(file)
    return readFileSync(new URL('../public/models/' + file, import.meta.url))
  })
  try {
    assert.deepEqual(smallYellowProposals(data, 240, 180, .5), [bounds])
    assert.deepEqual(smallYellowProposals(data, 240, 180, .25), [])
    await detector.small(data, 240, 180, .25)
    assert.deepEqual(files, [])
    await detector.small(data, 240, 180, .5)
    await detector.small(data, 240, 180, .5)
    assert.deepEqual(files, ['ballot-small.onnx'])
  } finally {
    await detector.release()
  }
})

test('rescue is opt-in and never replaces another detection, colour, layout or an existing score', async () => {
  let calls = 0, primary
  const det = { box: bounds, corners: [], confidence: .99 }
  const mock = { detect: async () => primary, small: async () => { calls++; return det } }
  const run = (paper, count, zone, reading = { present: false }) =>
    withDetection(mock, reading, data, 240, 180, count, 1, paper, undefined, undefined, zone)
  await run('yellow', 6)
  await run('yellow', 5, .5)
  await run('white', 6, .5)
  await run(undefined, 6, .5, { present: true, paper: 'pink' })
  await run('yellow', 6, .5, { present: true, stampScores: [0, 1] })
  primary = det
  assert.equal((await run('yellow', 6, .5)).detection.small, undefined)
  assert.equal(calls, 0)
  primary = undefined
  assert.equal((await run(undefined, 6, .5)).detection.small, true)
  assert.equal(calls, 1)
})

const strong = i => Array.from({length: 6}, (_, j) => i === j + 1 ? 1 : 0)
const frame = (number = 3, small = true) => ({
  bounds, present: true, paper: 'yellow', detection: { small, confidence: .99 },
  stampScores: strong(number),
  multiScale: { quality: 70, pitch: 10, scores: strong(number).map(s => s ? 4 : -6) },
})
const session = () => new BallotSession(6, true, true, true)

test('the same close yellow paper blocks a jump to a distant patch, without copying scores', () => {
  const track = new NearYellowTrack()
  const w = 720, h = 480
  const pixels = new Uint8Array(w * h * 4)
  const box = { x: 60, y: 60, w: 400, h: 180 }
  const close = { present: true, bounds: box, sealRight: 160, stampScores: strong(2) }
  for (let y = 60; y < 240; y++) for (let x = 60; x < 460; x++) {
    const red = x >= 144 && x <= 160 && y >= 100 && y < 200
    pixels.set(red ? [195, 95, 42, 255] : [201, 178, 83, 255], (y * w + x) * 4)
  }
  const read = (t, r) => track.select(t, pixels, w, h, r, 1)
  const far = { ...frame(4), bounds: { x: 545, y: 380, w: 140, h: 65 }, rings: strong(4) }
  assert.equal(read(0, close), close)
  const tilted = { ...close, bounds: { ...box, x: 70, w: 420, h: 162 }, sealRight: 175 }
  assert.equal(read(.05, tilted), tilted)
  const hold = { present: false, held: true }
  assert.deepEqual(read(.1, far), hold)
  assert.deepEqual(read(.12, { ...close, sealRight: 123 }), hold)
  assert.deepEqual(read(.15, { ...close, bounds: { ...box, h: 76 } }), hold)
  assert.deepEqual(read(.2, { present: false }), hold)
  assert.equal(read(.26, far), undefined, 'a hold cannot renew itself')
  assert.equal(read(.3, close), close)
  pixels.fill(0)
  assert.equal(read(.35, far), undefined, 'release as soon as the old sheet leaves')
  assert.equal(track.select(.4, pixels, w, h, close, .25), undefined, 'respect the raised region')
  assert.equal(read(.5, close), close)
  for (const [t, width] of [[.55, 300], [.6, 216]]) {
    const smaller = { ...close, bounds: { ...box, w: width, h: width / 2 }, sealRight: box.x + width / 4 }
    assert.equal(read(t, smaller), smaller, 'follow a continuous zoom across the far threshold')
  }
  track.reset()
  assert.equal(read(.65, far), undefined)
})
function run(readings, s = session()) {
  readings.forEach((r,i) => s.observe(i / 10, r))
  return s.finish()
}

test('two steady, independently aligned views confirm a short lift only in fast mode', () => {
  assert.equal(run([frame()]), null)
  assert.equal(run([frame(), frame()], new BallotSession(6, true, true)), null)
  assert.equal(run([frame(), frame()]).candidate, 3)
  assert.equal(run([frame(), { ...frame(), bounds: { ...bounds, y: 80 } }]), null)
  assert.equal(run([frame(), { ...frame(), detection: { small: true, confidence: .91 } }]), null)
  assert.equal(run([frame(), { present: false, held: true }]), null)
  assert.equal(run([frame(), frame()].map(r => ({ ...r, distant: null }))), null)
})

test('outline-only rescue cannot turn a poster into a vote, even over a long pause', () => {
  const outline = { ...frame(), multiScale: undefined, stampScores: undefined }
  assert.equal(run(Array(8).fill(outline)), null)
  const old = { ...outline, detection: { confidence: .99 } }
  assert.equal(run([outline, old, old, outline]), null)
  assert.equal(run([outline, frame(), outline]), null)
})

test('fallback requires corroborating stamps and cannot dilute primary evidence', () => {
  const conflicting = { ...frame(3), stampScores: strong(4) }
  assert.equal(run([conflicting, conflicting]).candidate, null)
  assert.equal(run([frame(5,false), frame(5,false), ...Array(6).fill(frame(3))]).candidate, 5)
})

test('held pixels bridge a brief dropout at the same pose but not a relocated new lift', () => {
  const s = session()
  s.observe(0, frame())
  s.observe(.1, frame())
  s.observe(.2, { present: false, held: true })
  assert.equal(s.observe(.3, frame()), null)
  s.observe(.5, { present: false, held: true })
  const other = { ...frame(5), bounds: { ...bounds, y: 95 } }
  assert.equal(s.observe(.6, other).candidate, 3)
  s.observe(.7, other)
  assert.equal(s.finish().candidate, 5)
  assert.deepEqual(s.counts, [0, 0, 1, 0, 1, 0])
})

test('after a clear gap consecutive votes for the same candidate remain separate', () => {
  const s = session()
  s.observe(0, frame())
  s.observe(.1, frame())
  assert.equal(s.observe(.5, frame()).candidate, 3)
  s.observe(.6, frame())
  assert.equal(s.finish().candidate, 3)
  assert.equal(s.counts[2], 2)
})

test('a large change of scale after a gap starts a new rescue track', () => {
  const s = session()
  const near = { ...frame(2, false), bounds: { x: 30, y: 0, w: 160, h: 90 } }
  const far = { ...frame(4), bounds: { ...bounds, y: 66 } }
  s.observe(0, near)
  s.observe(.1, near)
  assert.equal(s.observe(.3, far).candidate, 2)
  s.observe(.4, far)
  assert.equal(s.finish().candidate, 4)
})

test('small yellow signs between two aligned sheets do not bridge or lock', () => {
  const s = session()
  const sign = { present: true, paper: 'yellow', bounds, detection: { small: true, confidence: .999 } }
  for (let i = 0; i < 10; i++) s.observe(i / 20, sign)
  assert.equal(s.paper, undefined)
  assert.equal(s.tracking, false)
  s.observe(1, frame())
  s.observe(1.1, frame())
  const events = []
  for (let i = 12; i < 20; i++) {
    const e = s.observe(i / 10, sign)
    if (e) events.push(e.candidate)
  }
  assert.deepEqual(events, [3])
  s.observe(2, frame())
  s.observe(2.1, frame())
  assert.equal(s.finish().candidate, 3)
  assert.equal(s.counts[2], 2)
  assert.equal(s.unresolved, 0)
})

test('a near-square fragment without portraits cannot trigger a new presentation', () => {
  const s = session()
  const fragment = { ...frame(5, false), detection: undefined, bounds: { ...bounds, h: 82 } }
  assert.equal(s.hasPaper(fragment), false)
  assert.equal(s.hasPaper({ ...fragment, detection: { confidence: .995 } }), true)
})

test('a stationary white outline before counting cannot lock a six-column yellow station', () => {
  const s = session()
  const board = { present: true, paper: 'white', bounds, detection: { confidence: .999 } }
  for (let i = 0; i < 15; i++) s.observe(i / 10, board)
  assert.equal(s.tracking, false)
  assert.equal(s.paper, undefined)
  for (let i = 0; i < 10; i++) s.observe(2 + i / 10, { ...board, stampScores: Array(6).fill(0) })
  assert.equal(s.paper, undefined)
  s.observe(4, frame(5))
  s.observe(4.1, frame(5))
  assert.equal(s.paper, 'yellow')
  assert.equal(s.finish().candidate, 5)
})

test('a numbered six-column white sheet still locks after repeated support', () => {
  const s = session()
  const sheet = { present: true, paper: 'white', bounds, detection: { confidence: .99 }, stampScores: strong(2) }
  for (let i = 0; i < 8; i++) s.observe(i / 10, sheet)
  assert.equal(s.paper, 'white')
  assert.equal(s.finish().candidate, 2)
  assert.equal(s.paper, 'white')
})
