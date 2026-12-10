import assert from 'node:assert/strict'
import test from 'node:test'
import { readTallies } from '../src/vision.ts'
import { Sheet, rng } from './synth.mjs'

const read = sheet => readTallies(sheet.data, sheet.width, sheet.height)

test('空白紙為 0 票', () => {
  const r = read(new Sheet(320, 200, { gradient: 40 }))
  assert.equal(r.total, 0)
  assert.equal(r.glyphs.length, 0)
})

test('單一正字的每個筆順階段（不同大小、筆寬、傾斜）', () => {
  for (const size of [40, 80, 160]) for (const r of [1.5, 3, 5]) for (const tilt of [-6, 0, 6]) {
    if (r * 2 > size / 8) continue // 筆畫粗到短畫幾乎是方塊，不合理
    for (let n = 0; n <= 5; n++) {
      const sheet = new Sheet(size + 80, size + 80, { seed: n + size, gradient: 30 })
      sheet.tally(40, 40, size, n, { r, tilt, wobble: size * 0.015 })
      const result = read(sheet)
      const label = JSON.stringify({ size, r, tilt, n })
      assert.equal(result.total, n, label)
      if (n) {
        assert.equal(result.glyphs.length, 1, label)
        assert.ok(result.glyphs[0].valid, label)
      }
    }
  }
})

test('不限數量：整張紙 4 排 × 8 個正字，含光線不均與雜訊', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const random = rng(seed * 97)
    const sheet = new Sheet(720, 400, { seed, gradient: 70, noise: 8 })
    let expected = 0
    for (let row = 0; row < 4; row++) for (let col = 0; col < 8; col++) {
      const n = random() < 0.7 ? 5 : 1 + Math.floor(random() * 5)
      expected += n
      sheet.tally(20 + col * 86, 18 + row * 96, 62, n, { r: 2.2, tilt: (random() - 0.5) * 10, wobble: 1.2, jitter: 0.035 })
    }
    const result = read(sheet)
    assert.equal(result.total, expected, `seed ${seed}`)
    assert.equal(result.uncertain, 0, `seed ${seed}`)
  }
})

test('斷筆會被接回，不會多算', () => {
  for (const stroke of [0, 1, 4]) {
    const sheet = new Sheet(200, 200)
    sheet.tally(40, 40, 110, 5, { r: 2.5, gap: { stroke, at: 0.3, len: 5 } })
    assert.equal(read(sheet).total, 5, `stroke ${stroke}`)
  }
})

test('記票紙的表格線不計入', () => {
  const sheet = new Sheet(640, 300, { gradient: 30 })
  for (const y of [10, 150, 290]) sheet.line(5, y, 635, y, { r: 1, ink: 90 })
  for (const x of [10, 630]) sheet.line(x, 5, x, 295, { r: 1, ink: 90 })
  let expected = 0
  for (let row = 0; row < 2; row++) for (let col = 0; col < 6; col++) {
    const n = (row * 6 + col) % 5 + 1
    expected += n
    sheet.tally(40 + col * 96, 35 + row * 140, 80, n, { r: 2.5, wobble: 1 })
  }
  const result = read(sheet)
  assert.equal(result.total, expected)
  assert.ok(result.ruledLines.length >= 5)
})

test('大片深色遮擋（手）會被標示，不會被當成筆畫', () => {
  const sheet = new Sheet(400, 300)
  sheet.tally(30, 40, 90, 5, { r: 2.5 })
  for (let y = 120; y < 300; y++) for (let x = 220; x < 400; x++) sheet.dot(x, y, 0.5, 70)
  const result = read(sheet)
  assert.equal(result.total, 5)
  assert.equal(result.occluded, true)
})

test('筆記本橫線不計入（淺色、深色、只框一小塊）', () => {
  for (const [W, H, lineInk] of [[720, 405, 185], [300, 200, 185], [720, 405, 200], [720, 405, 160]]) {
    const random = rng(5)
    const sheet = new Sheet(W, H, { seed: 3, gradient: 40, noise: 6, paper: 232 })
    const size = W > 400 ? 70 : 60, spacing = size * 0.55
    for (let y = 15; y < H; y += spacing) sheet.line(0, y + (random() - 0.5) * 2, W - 1, y + 3 + (random() - 0.5) * 2, { r: 0.8, ink: lineInk })
    let expected = 0
    for (let x = 20, i = 0; x + size < W; x += size * 1.35, i++) for (let y = 15; y + size < H; y += size * 1.65) {
      const n = (i % 5) + 1
      expected += n
      sheet.tally(x, y, size, n, { r: 2.4, tilt: (random() - 0.5) * 8, wobble: 1.2 })
    }
    assert.equal(read(sheet).total, expected, JSON.stringify({ W, H, lineInk }))
  }
})

test('空白筆記本（只有橫線）為 0 票', () => {
  const sheet = new Sheet(640, 360, { gradient: 30 })
  for (let y = 20; y < 360; y += 32) sheet.line(0, y, 639, y + 2, { r: 0.8, ink: 170 })
  assert.equal(read(sheet).total, 0)
})

// 真實照片（見 tests/photos/README.md）。照片不進版本控制，沒有檔案時跳過這些測試。
import { existsSync, readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
const noPhotos = !existsSync(new URL('./photos/notebook-720.gray.gz', import.meta.url)) && '沒有照片測試資料（tests/photos/，不進版本控制）'
function photo(name, w, h, top = 0) {
  const gray = gunzipSync(readFileSync(new URL(`./photos/${name}`, import.meta.url)))
  const rows = h - top
  const rgba = new Uint8ClampedArray(w * rows * 4)
  for (let i = 0; i < w * rows; i++) {
    const v = gray[top * w + i]
    rgba[4 * i] = rgba[4 * i + 1] = rgba[4 * i + 2] = v
    rgba[4 * i + 3] = 255
  }
  return readTallies(rgba, w, rows)
}

test('真實照片：筆記本上的 3 個正字（整張）', { skip: noPhotos }, () => {
  for (const [name, w, h] of [['notebook-720.gray.gz', 540, 720], ['notebook-1080.gray.gz', 810, 1080]]) {
    const r = photo(name, w, h)
    // 15 畫正字 + 左上角紙邊 1 個真的墨跡記號（不符筆順，標為待確認）
    assert.equal(r.total, 15, name)
    assert.equal(r.complete, 3, name)
    assert.equal(r.uncertain, 1, name)
  }
})

test('真實照片：框選避開紙邊記號後為 15 票', { skip: noPhotos }, () => {
  for (const [name, w, h] of [['notebook-720.gray.gz', 540, 720], ['notebook-1080.gray.gz', 810, 1080]]) {
    const r = photo(name, w, h, Math.round(h * 0.08))
    assert.equal(r.total, 15, name)
    assert.equal(r.complete, 3, name)
    assert.equal(r.uncertain, 0, name)
  }
})

test('螢幕邊角的 L 型線段不是正字的前兩畫', () => {
  const sheet = new Sheet(320, 220)
  sheet.line(40, 40, 130, 40, { r: 2.5 })
  sheet.line(40, 40, 40, 125, { r: 2.5 })
  assert.equal(read(sheet).total, 0)
})

test('未完成字超過候選人數時，不讓可疑殘字灌高票數', () => {
  const sheet = new Sheet(440, 210)
  sheet.tally(25, 45, 80, 5)
  sheet.tally(160, 45, 80, 4)
  sheet.tally(295, 45, 80, 4)
  const count = limit => readTallies(sheet.data, sheet.width, sheet.height, { maxIncomplete: limit })
  assert.equal(count(1).total, 5)
  assert.equal(count(2).total, 13)
  assert.equal(count(1).uncertain, 2)
})

test('全畫面及書寫區從第一筆開始計數', () => {
  const sheet = new Sheet(320, 200)
  sheet.tally(160, 40, 80, 1)
  const read = wholeFrame => readTallies(sheet.data, sheet.width, sheet.height, { wholeFrame, maxIncomplete: 1 })
  assert.equal(read(true).total, 1)
  assert.equal(read(false).total, 1)
  sheet.tally(60, 40, 80, 5)
  assert.equal(read(true).total, 6)
})

// 筆記本上 18 個手寫正字（照片不進版本控制，沒有檔案時跳過）。
// 這份字跡：左短豎比中短橫高、中豎沒碰到底橫、上橫跟中豎分開、上橫描兩次、起筆有小勾、細筆的短豎只有 1 px。
const noEighteen = !existsSync(new URL('./photos/eighteen-540.rgb.gz', import.meta.url)) && '沒有照片測試資料（tests/photos/eighteen-*.rgb.gz）'
test('真實照片：18 個手寫正字為 90 票（手機解析度）', { skip: noEighteen }, () => {
  for (const [name, w, h] of [['eighteen-540.rgb.gz', 540, 720], ['eighteen-720.rgb.gz', 720, 960]]) {
    const rgb = gunzipSync(readFileSync(new URL(`./photos/${name}`, import.meta.url)))
    const rgba = new Uint8ClampedArray(w * h * 4)
    for (let i = 0; i < w * h; i++) {
      rgba[4 * i] = rgb[3 * i]; rgba[4 * i + 1] = rgb[3 * i + 1]; rgba[4 * i + 2] = rgb[3 * i + 2]; rgba[4 * i + 3] = 255
    }
    const r = readTallies(rgba, w, h, { maxIncomplete: 1, wholeFrame: true })
    assert.equal(r.total, 90, name)
    assert.equal(r.complete, 18, name)
    assert.equal(r.uncertain, 0, name)
  }
})

test('直排正字的底橫靠近下一個兩畫字，另有孤立橫線', () => {
  const sheet = new Sheet(320, 360)
  sheet.tally(80, 15, 80, 5, { jitter: 0 })
  const line = (x, y, u, v) => sheet.line(x, y, u, v, { r: 2 })
  line(84, 125, 156, 125)
  line(120, 125, 120, 192)
  line(120, 158, 150, 158)
  line(91, 158, 91, 192)
  line(80, 202, 160, 202)
  line(80, 232, 160, 232)
  line(120, 236, 120, 306)
  line(227, 330, 247, 330)
  const result = readTallies(sheet.data, sheet.width, sheet.height, { wholeFrame: true, maxIncomplete: 1 })
  assert.deepEqual(result.glyphs.filter(g => g.valid).map(g => g.count), [5, 5, 2])
})

test('直排下一字的第一筆算一票，旁邊錯開的橫線不算', () => {
  const sheet = new Sheet(320, 240)
  sheet.tally(50, 30, 80, 5)
  sheet.tally(50, 135, 80, 1)
  sheet.tally(190, 135, 80, 1)
  const r = readTallies(sheet.data, sheet.width, sheet.height, { wholeFrame: true, maxIncomplete: 1 })
  assert.equal(r.total, 6)
})

test('底橫另起筆且稍微下斜：依實際筆跡讀出三、四、五畫', () => {
  const page = new Sheet(340, 280)
  const draw = (x0, y0, x1, y1) => page.line(x0, y0, x1, y1, { r: 2 })
  draw(100, 60, 184, 64)
  draw(139, 72, 137, 126)
  draw(138, 102, 183, 105)
  const count = () => readTallies(page.data, page.width, page.height, { wholeFrame: true, maxIncomplete: 1 }).total
  assert.equal(count(), 3)
  draw(110, 90, 111, 129)
  assert.equal(count(), 4)
  draw(96, 143, 188, 148)
  assert.equal(count(), 5)
})
