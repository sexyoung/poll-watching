import assert from 'node:assert/strict'
import test from 'node:test'
import { readUpright } from '../src/upright.ts'
import { Sheet } from './synth.mjs'

test('旋轉的書寫區保留一到五畫與框的方向', () => {
  for (const tilt of [-35, -22, 21, 34]) for (const count of [1, 2, 3, 4, 5]) {
    const sheet = new Sheet(260, 240)
    sheet.tally(78, 63, 110, count, { tilt, r: 2.5 })
    const { reading, skew } = readUpright(sheet.data, 260, 240, { maxIncomplete: 1 })
    assert.equal(reading.total, count, `tilt=${tilt}, count=${count}`)
    assert.ok(skew && Math.abs(skew.angle * 180 / Math.PI - tilt) < 5)
  }
})

test('遠景全畫面可讀到搜尋框內五個正字，且不重複計數', async t => {
  const { existsSync, readFileSync } = await import('node:fs')
  const { gunzipSync } = await import('node:zlib')
  const path = h => new URL(`./photos/far-${h}.rgba.gz`, import.meta.url)
  if (![960, 1920].every(h => existsSync(path(h)))) return t.skip('缺少本機遠景截圖')
  const data = h => new Uint8ClampedArray(gunzipSync(readFileSync(path(h))))
  const { reading } = readUpright(data(960), 540, 960, { wholeFrame: true, maxIncomplete: 1 },
    { data: data(1920), width: 1080, height: 1920 })
  assert.equal(reading.total, 25)
  assert.equal(reading.complete, 5)
  for (const g of reading.glyphs.filter(g => g.valid)) {
    assert.ok(g.y0 >= 418 && g.y1 <= 439 && g.x0 >= 210 && g.x1 <= 292)
  }
})

test('格線與筆尖陰影旁的藍筆第一橫可獨立計票', () => {
  const sheet = new Sheet(420, 360, { gradient: 30, noise: 5 })
  for (let y = 40; y < 360; y += 50) sheet.line(0, y, 419, y, { r: 1, ink: 175 })
  sheet.dot(240, 115, 23, [70, 65, 145])
  const read = () => readUpright(sheet.data, 420, 360, { wholeFrame: true, maxIncomplete: 1 }).reading
  assert.equal(read().total, 0)
  sheet.line(120, 136, 203, 138, { r: 1.8, ink: [63, 70, 135] })
  const r = read()
  assert.equal(r.total, 1)
  assert.ok(r.glyphs.find(g => g.valid)?.clearFirstStroke)
})

test('白紙黑色麥克筆逐筆寫五個正字', () => {
  for (const radius of [3, 7, 9]) for (let count = 0; count <= 25; count++) {
    const page = new Sheet(650, 440, { gradient: 55, noise: 4 })
    for (let k = 0; k < 5; k++) {
      page.tally(22 + k % 3 * 200, 22 + Math.floor(k / 3) * 205, 145,
        Math.max(0, Math.min(5, count - 5 * k)), { r: radius, tilt: 3, wobble: 1 })
    }
    const { reading } = readUpright(page.data, page.width, page.height, { wholeFrame: true, maxIncomplete: 1 })
    assert.equal(reading.total, count, JSON.stringify({ radius, count }))
  }
})

test('第一筆預覽支援粗黑筆，空白與大片遮擋維持零票', async () => {
  const { firstPenStroke } = await import('../src/pen-ink.ts')
  const page = new Sheet(420, 320, { gradient: 60 })
  page.dot(330, 200, 38, 40)
  const read = () => firstPenStroke(page.data, page.width, page.height)
  assert.equal(read(), null)
  page.line(70, 95, 165, 98, { r: 8, ink: 35 })
  assert.equal(read()?.count, 1)
})
