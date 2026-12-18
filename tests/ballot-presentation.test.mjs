import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { BallotPresentation, printedSheet } from '../src/ballot-presentation.ts'
import { createDetector } from '../src/ballot-detector.ts'
import { ballotOutline } from '../src/ballot-overlay.ts'

function scene(count = 6, tint = 'yellow') {
  const width = 600, height = 400
  const box = { x: 60, y: 55, w: Math.round((count + 3.35) * 20), h: 96, tint }
  const pixels = new Uint8Array(width * height * 4)
  function fill(x, y, w, h, rgb) {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) pixels.set(rgb, 4 * (j * width + i))
  }
  const paper = tint === 'white' ? [220, 220, 224] : [220, 210, 125]
  fill(box.x, box.y, box.w, box.h, paper)
  const seal = () => fill(81, 86, 23, 36, [193, 60, 35])
  const row = () => {
    for (let i = 0; i < count; i++) fill(127 + i * 20, 84, 6, 23, [100, 87, 49])
  }
  const valid = () => printedSheet(pixels, width, height, count, box, tint)
  return { box, pixels, width, height, paper, fill, seal, row, valid }
}

test('bare fabric and a pile are rejected even when the larger region has a real seal', () => {
  const s = scene()
  assert.equal(s.valid(), false)
  s.seal()
  s.row()
  assert.equal(s.valid(), true)
  s.fill(60, 180, 200, 110, s.paper)
  assert.equal(s.valid(), false)
})

test('an unmarked face and a sheet with an obscured seal can qualify at different column counts', () => {
  for (const [count, tint] of [[6, 'yellow'], [14, 'white'], [18, 'white']]) {
    const s = scene(count, tint)
    s.row()
    assert.equal(s.valid(), true)
    s.seal()
    assert.equal(s.valid(), true)
    s.fill(128, 55, 10, 12, [160, 60, 30])
    assert.equal(s.valid(), true)
  }
})

test('a strip or overlapping red seals cannot qualify as one displayed face', () => {
  const s = scene()
  s.seal()
  s.row()
  assert.equal(printedSheet(s.pixels, s.width, s.height, 6, { ...s.box, h: 24 }, 'yellow'), false)
  s.fill(145, 88, 55, 38, [185, 45, 44])
  assert.equal(s.valid(), false)
})

test('a low sheet must rise before it can start a presentation and stops on lowering', () => {
  const gate = new BallotPresentation()
  const see = (t, y, x = 110, width = 600) => gate.accept(t, width, 400,
    { present: true, bounds: { x, y, w: 162, h: 80 } })
  assert.equal(see(0, 265), false)
  assert.equal(see(.04, 265), false)
  assert.equal(see(.08, 250), false)
  assert.equal(see(.12, 238), true)
  assert.equal(see(.16, 238), true)
  assert.equal(see(.20, 281), false)
  assert.equal(see(.24, 140), true)
  assert.equal(see(.28, 210, 320), false)
  assert.equal(see(.32, 160), true)
  assert.equal(see(.36, 212, 110, 700), false)
  assert.equal(see(.40, 160), true)
  gate.reset()
  assert.equal(see(.44, 212), false)
})

test('small background proposals cannot flash a provisional grey box without a fitted row', () => {
  const bounds = scene().box
  const corners = ballotOutline({ bounds }, true)
  const data = { bounds, detection: { small: true, confidence: .999, corners } }
  assert.equal(ballotOutline(data, true), null)
  assert.deepEqual(ballotOutline({ ...data, rings: [0, 0, 0, 0, 0, 0] }, true), corners)
})

test('a rejected proposal is never sent to ONNX and warm-up shares its session with detection', async () => {
  const files = []
  const detector = createDetector(async (file) => {
    files.push(file)
    return readFileSync(new URL('../public/models/' + file, import.meta.url))
  })
  try {
    const s = scene()
    s.seal()
    s.row()
    let checked = 0
    await detector.detect(s.pixels, s.width, s.height, 1, 'yellow', 6, undefined, () => { checked++; return false })
    assert.ok(checked)
    assert.deepEqual(files, [])
    await Promise.all([detector.prepare(6), detector.predict(s.pixels, s.width, s.height, [s.box], 6)])
    assert.deepEqual(files, ['ballot-detector.onnx'])
  } finally {
    await detector.release()
  }
})
