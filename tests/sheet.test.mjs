import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { readSheet, summarize, totalVotes } from '../src/sheet.ts'
import { makeTallySheet } from './synth-sheet.mjs'
import { rng } from './synth.mjs'

const QUAD = [{ x: 140, y: 90 }, { x: 1160, y: 130 }, { x: 1110, y: 900 }, { x: 170, y: 860 }]

test('合成記票紙（透視傾斜）：每欄本張票數', () => {
  for (const seed of [1, 2, 3]) {
    const random = rng(seed * 31)
    const votes = Array.from({ length: 7 }, (_, i) => i === 0 ? 0 : Math.floor(random() * 101))
    const sheet = makeTallySheet({ votes, quad: QUAD, seed })
    const r = readSheet(sheet, QUAD, votes.length)
    assert.deepEqual(r.columns.map(c => c.votes), votes, `seed ${seed}`)
  }
})

test('四個角點得不準（差幾個像素）時，會自動對齊格線', () => {
  const votes = [0, 37, 100, 12, 61, 4, 23]
  const sheet = makeTallySheet({ votes, quad: QUAD, seed: 7 })
  const random = rng(5)
  for (let trial = 0; trial < 4; trial++) {
    const tapped = QUAD.map(p => ({ x: p.x + (random() - 0.5) * 24, y: p.y + (random() - 0.5) * 24 }))
    const r = readSheet(sheet, tapped, votes.length)
    assert.deepEqual(r.columns.map(c => c.votes), votes, JSON.stringify(tapped))
  }
})

test('依序填格規則', () => {
  const cells = counts => counts.map((count, index) => ({ index, printed: (index + 1) * 5, count, quad: null }))
  const pad = xs => [...xs, ...Array(20 - xs.length).fill(0)]
  let r = summarize(0, cells(pad([5, 5, 5, 2])))
  assert.equal(r.votes, 17)
  assert.deepEqual(r.warnings, [])

  // 中間某格不足 5 畫：照規則算，但提示
  r = summarize(0, cells(pad([5, 3, 5, 1])))
  assert.equal(r.votes, 16)
  assert.equal(r.warnings.length, 1)

  // 空了好幾格之後的筆畫（摺痕、污漬）不算，但提示
  r = summarize(0, cells(pad([5, 5, 1, 0, 0, 0, 0, 1])))
  assert.equal(r.votes, 11)
  assert.match(r.warnings.join(), /「40」格有筆畫/)

  // 被擋住的格子
  r = summarize(0, cells(pad([5, null, 5, 4])))
  assert.equal(r.votes, 19)
  assert.match(r.warnings.join(), /「10」格看不清楚/)
})

test('總票數 =（張數 − 1）× 100 ＋ 本張票數', () => {
  assert.equal(totalVotes(1, 37), 37)
  assert.equal(totalVotes(4, 76), 376)
  assert.equal(totalVotes(5, 36), 436)
})

// 照片不進版本控制，沒有檔案時跳過
const noPhoto = !existsSync(new URL('./photos/tally-sheet-420x360.rgb.gz', import.meta.url)) && '沒有照片測試資料（tests/photos/，不進版本控制）'
test('真實照片：新聞照片中的記票紙（紙張彎曲、手臂遮擋）', { skip: noPhoto }, () => {
  const W = 420, H = 360
  const rgb = gunzipSync(readFileSync(new URL('./photos/tally-sheet-420x360.rgb.gz', import.meta.url)))
  const data = new Uint8ClampedArray(W * H * 4)
  for (let i = 0; i < W * H; i++) { data[4 * i] = rgb[3 * i]; data[4 * i + 1] = rgb[3 * i + 1]; data[4 * i + 2] = rgb[3 * i + 2]; data[4 * i + 3] = 255 }
  // 四個角：記票格區域（第 1 欄左上 → 無效票欄右下），約略點選
  const quad = [[41, 25], [395, 37], [379, 353], [17, 326]].map(([x, y]) => ({ x, y }))
  const r = readSheet({ data, width: W, height: H }, quad, 7)
  // 照片上方「得票數」寫著：3 號 376（第 4 張）、4 號 1（第 1 張）、5 號 436（第 5 張）
  assert.equal(r.columns[2].votes, 76)
  assert.equal(r.columns[3].votes, 1)
  assert.equal(r.columns[4].votes, 36)
  assert.equal(r.columns[5].votes, 0)
  // 1、2 號被手臂擋住，一定要有提示
  assert.ok(r.columns[0].warnings.length > 0)
  assert.ok(r.columns[1].warnings.length > 0)
})

for (const sample of [
  { file: 'field-clear', width: 1200, height: 1600, corners: [[81,324],[716,293],[743,757],[88,799]], votes: [1,1,50,0,73,0,5], minCorrect: 138 },
  { file: 'field-faint', width: 559, height: 549, corners: [[140,304],[628,301],[647,686],[143,704]], votes: [0,0,27,0,81,2,4], minCorrect: 132 },
]) {
  const path = new URL(`./photos/${sample.file}.rgba.gz`, import.meta.url)
  test(`現場照片逐格辨識：${sample.file}`, { skip: !existsSync(path) && '缺少本機照片素材' }, () => {
    const data = new Uint8ClampedArray(gunzipSync(readFileSync(path)))
    const scale = sample.width / 720
    const quad = sample.corners.map(([x, y]) => ({ x: x * scale, y: y * scale }))
    const { columns } = readSheet({ ...sample, data }, quad, sample.votes.length)
    let correct = 0
    for (const [i, col] of columns.entries()) {
      for (const cell of col.cells) {
        const expected = Math.max(0, Math.min(5, sample.votes[i] - cell.index * 5))
        if (cell.count === expected) correct++
      }
      if (sample.votes[i] === 0) assert.equal(col.observedSum, 0)
    }
    assert.ok(correct >= sample.minCorrect, `${correct}/140`)
  })
}
