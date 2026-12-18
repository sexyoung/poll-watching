import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { proposals, patch } from '../src/ballot-proposals.ts'
import { compactGrid, createDetector, detectorCells, withDetection } from '../src/ballot-detector.ts'
import { BallotSession } from '../src/ballot-session.ts'
import { classifyStamps, classifyThreeYellow, classifyTwoYellow } from '../src/stamp-model.ts'

const box = { x: 30, y: 60, w: 180, h: 90, tint: 'yellow' }
const pixels = new Uint8Array(240 * 180 * 4)
for (let y = 60; y < 150; y++) for (let x = 30; x < 210; x++) pixels.set([198, 190, 120, 255], 4 * (y * 240 + x))

test('three-column detector corrects an occluded right edge only with a row of printed numbers', () => {
  const image = new Uint8Array(160 * 120 * 4)
  const sheet = { x: 12, y: 10, w: 118, h: 85, tint: 'yellow' }
  const fill = (x, y, w, h, rgb) => {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++)
      image.set(rgb, (160 * j + i) * 4)
  }
  fill(12, 10, 118, 85, [224, 209, 105])
  fill(47, 32, 5, 40, [201, 112, 55])
  fill(114, 32, 16, 50, [110, 90, 85])
  const read = () => compactGrid(image, 160, 120, sheet, 3)
  const original = read()
  assert.ok(original.centers[2].x < 108)
  const mark = x => {
    fill(x - 1, 27, 3, 6, [65, 63, 33])
    fill(x - 3, 38, 7, 8, [55, 50, 34])
  }
  mark(80)
  mark(100)
  assert.deepEqual(read(), original)
  mark(120)
  const row = read()
  row.centers.forEach((point, i) => assert.ok(Math.abs(point.x - (80 + 20 * i)) <= 2))
})

test('three-column stamp network preserves invisible crops and rejects unrelated layouts', () => {
  const empty = new Uint8Array(400)
  assert.deepEqual(classifyThreeYellow([empty, empty, empty]), [0, 0, 0])
  assert.throws(() => classifyThreeYellow([empty, empty]), RangeError)
  assert.deepEqual(classifyTwoYellow([empty, empty]), [0, 0])
  assert.throws(() => classifyTwoYellow([empty]), RangeError)
})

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

test('a distant yellow row requires its seal and aligned portraits before scoring any column', () => {
  const box = { x: 20, y: 20, w: 94, h: 50, tint: 'yellow' }
  const corners = [{ x: 20, y: 20 }, { x: 114, y: 20 }, { x: 114, y: 70 }, { x: 20, y: 70 }]
  const read = (candidate, seal = true, portraits = 6) => {
    const frame = new Uint8Array(150 * 100 * 4)
    const fill = (x, y, w, h, rgb) => {
      for (let j = y; j < y + h; j++)
        for (let i = x; i < x + w; i++) frame.set(rgb, (150 * j + i) * 4)
    }
    fill(20, 20, 94, 50, [200, 195, 125, 255])
    if (seal) fill(45, 32, 3, 21, [188, 106, 65, 255])
    for (let i = 0; i < portraits; i++) fill(55 + i * 10, 35, 5, 11, [95, 85, 65, 255])
    if (candidate) fill(56 + (candidate - 1) * 10, 25, 3, 3, [162, 154, 110, 255])
    return detectorCells(frame, 150, 100, { box, corners, confidence: 0.99 }, 6)
  }
  for (let n = 0; n <= 6; n++) {
    const scores = classifyStamps(read(n))
    assert.deepEqual(scores.map(score => score >= 0.8), scores.map((_, i) => i + 1 === n))
  }
  assert.equal(read(3, false), undefined)
  assert.equal(read(3, true, 2), undefined)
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

test('compact mode accepts square yellow paper without widening the six-column mask', () => {
  const frame = new Uint8Array(240 * 180 * 4)
  for (let y = 25; y < 145; y++) for (let x = 50; x < 170; x++)
    frame.set([215, 205, 105, 255], 4 * (y * 240 + x))
  assert.equal(proposals(frame, 240, 180, 1, 'yellow', 6).length, 0)
  for (const count of [2, 3]) {
    const [region] = proposals(frame, 240, 180, 1, 'yellow', count)
    assert.equal(region.w, 120)
    const corners = [{x:50,y:25}, {x:170,y:25}, {x:170,y:145}, {x:50,y:145}]
    const cells = detectorCells(frame, 240, 180, { box: region, corners }, count)
    assert.equal(cells.length, count)
    assert.ok(cells.every(c => c[210] === 205))
  }
})

test('short yellow and seven-column white share one compact WASM model', async () => {
  const files = []
  const reader = createDetector(async file => {
    files.push(file)
    return readFileSync(new URL('../public/models/' + file, import.meta.url))
  })
  try {
    await reader.predict(pixels, 240, 180, [box], 3)
    await reader.predict(pixels, 240, 180, [{ ...box, tint: 'white' }], 7)
    assert.deepEqual(files, ['ballot-compact.onnx'])
  } finally {
    await reader.release()
  }
})

test('unconfirmed pink patches cannot lock out the next short yellow ballot', () => {
  const session = new BallotSession(3, true)
  for (const time of [0, 0.15]) session.observe(time, {present:true, paper:'pink', detection:{}, bounds:box})
  assert.equal(session.paper, undefined)
  for (const time of [0.9, 1, 1.2]) session.observe(time, {present:true, paper:'yellow', detection:{}, bounds:box})
  assert.equal(session.paper, 'yellow')
})

test('after colour lock a tilted yellow row still works without an ONNX outline', async () => {
  const detect = (reading) => withDetection({ detect: async () => undefined }, reading, pixels, 240, 180, 3, 1, 'yellow')
  const row = {present:true, bounds:box, match:{candidate:1, score:14, quality:12, scores:[14,0,0]}}
  assert.equal(await detect(row), row)
  assert.equal((await detect({present:true, bounds:box})).present, false)
})

test('a yellow outline without a long grid cannot lock out a calibrated white ballot', () => {
  const s = new BallotSession(14, true)
  const outline = { present: true, bounds: box, paper: 'yellow', detection: { confidence: .99 } }
  for (let i = 0; i < 10; i++) s.observe(i / 10, outline)
  assert.equal(s.paper, undefined)
  assert.equal(s.tracking, false)
  const white = { present: true, bounds: box, paper: 'white', longPaper: { pitch: 20, complete: true } }
  s.observe(1, white)
  s.observe(1.1, white)
  assert.equal(s.paper, 'white')
  s.resetPaper()
  const yellow = { ...outline, stampScores: Array(14).fill(0) }
  s.observe(2, yellow)
  s.observe(2.1, yellow)
  assert.equal(s.paper, 'yellow')
})

test('a two-column camera checks the paper before accepting a bare proposal', async () => {
  const camera = (data, tint, locked) => withDetection({
    detect: async () => ({ box: { ...box, tint }, confidence: .99, corners: [] }),
  }, { present: false }, data, 240, 180, 2, 1, locked)
  assert.equal((await camera(pixels, 'yellow')).present, false)
  assert.equal((await camera(pixels, 'yellow', 'yellow')).present, true)
  assert.equal((await camera(pixels, 'pink')).present, false)
  const sealed = pixels.slice()
  for (let y = 75; y < 124; y++) for (let x = 42; x < 90; x++)
    sealed.set([205, 62, 42, 255], 4 * (y * 240 + x))
  assert.equal((await camera(sealed, 'yellow')).present, true)
  for (let k = 0; k < sealed.length; k += 4) sealed.set([242, 152, 195, 255], k)
  assert.equal((await camera(sealed, 'pink')).present, true)
})

test('short white backgrounds and a pink patch on a long white ballot cannot select the wrong colour', () => {
  const session = new BallotSession(2, true)
  const blank = { present: true, bounds: box, detection: {}, paper: 'white', stampScores: [0, 0] }
  for (let i = 0; i < 12; i++) session.observe(i / 20, blank)
  assert.equal(session.paper, undefined)
  for (let i = 0; i < 10; i++) session.observe(2 + i / 20, { ...blank, stampScores: [.99, .1] })
  assert.equal(session.paper, 'white')
  const long = new BallotSession(14, true)
  assert.equal(long.hasPaper({ present: true, bounds: box, paper: 'pink', detection: {} }), false)
  assert.equal(long.hasPaper({ present: true, bounds: box, paper: 'pink', row: [{}] }), true)
})

test('two adjacent white papers cannot be scored as a single stretched row', async () => {
  const detector = { detect: async () => ({ box: { ...box, w: 207, tint: 'white' }, corners: [], confidence: .99 }) }
  const read = reading => withDetection(detector, reading, pixels, 240, 180, 5, 1, 'white')
  const one = { present: true, paper: 'white', bounds: box, row: Array(5).fill({}) }
  assert.equal(await read(one), one)
  assert.equal((await read({ present: false })).present, false)
  assert.equal((await read({ present: true, bounds: box })).present, false)
})

test('the hand-off gap splits two compact white lifts but retains a brief occlusion', () => {
  const session = new BallotSession(5, true)
  const view = { present: true, bounds: box, paper: 'white', detection: {}, stampScores: [0, 0, .99, 0, 0] }
  for (let i = 0; i < 10; i++) session.observe(i / 20, view)
  assert.equal(session.paper, 'white')
  assert.equal(session.observe(.72, view), null)
  assert.equal(session.observe(1.14, view).candidate, 3)
})

test('a fast lateral pass needs two distinct corroborated views of the same mark', () => {
  const pass = (dx, second = {}, elapsed = .065) => {
    const session = new BallotSession(2, true)
    const view = (x, extra = {}) => ({
      present: true, paper: 'yellow', bounds: { x, y: 80, w: 375, h: 364 },
      detection: { confidence: .98 }, stampScores: [.04, .98], ink: [0, 1], ...extra,
    })
    session.observe(0, view(410, { ink: [0, 0], stampScores: [0, 0] }))
    session.observe(.04, view(390, { ink: [0, 0], stampScores: [0, 0] }))
    session.observe(.08, view(375))
    session.observe(.08 + elapsed, view(375 - dx, second))
    return session.finish()
  }
  assert.equal(pass(80).candidate, 2)
  assert.equal(pass(0), null)
  assert.equal(pass(80, { ink: [0, 0] }), null)
  assert.equal(pass(80, { stampScores: [.96, .02], ink: [1, 0] }), null)
  assert.equal(pass(80, { detection: { confidence: .7 } }), null)
  assert.equal(pass(80, {}, .008), null)
  assert.equal(pass(80, { bounds: { x: 295, y: 205, w: 375, h: 364 } }), null)
})
