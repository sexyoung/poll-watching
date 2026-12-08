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
