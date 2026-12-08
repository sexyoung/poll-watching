import assert from 'node:assert/strict'
import test from 'node:test'
import { Voter, isSteady } from '../src/vote.ts'

// 2026-12-08 螢幕錄影（筆記本上 16 個正字，正確 80 票）每 0.5 秒截一張的讀數
const RECORDED = [80, 80, 78, 79, 80, 79, 80, 81, 80, 79, 81, 79, 81, 80, 81, 80, 82, 79]

test('實際錄影的讀數：投票後跳動變少、顯示正確值的次數變多', () => {
  // 錄影截圖每 0.5 秒一張（實際手機每秒辨識更多次，投票效果會更好）
  const voter = new Voter(1500)
  const shown = RECORDED.map((v, i) => { voter.push(i * 500, v, v); return voter.result().value })
  const changes = xs => xs.slice(1).filter((x, i) => x !== xs[i]).length
  const correct = xs => xs.filter(x => x === 80).length
  // 原始：80 只有 7 次、數字變了 16 次
  assert.equal(correct(RECORDED), 7)
  assert.equal(changes(RECORDED), 16)
  assert.ok(correct(shown) >= 10, `投票後顯示 80 的次數 ${correct(shown)}: ${shown}`)
  assert.ok(changes(shown) <= 8, `投票後數字變動 ${changes(shown)} 次: ${shown}`)
})

test('取出現最多次的讀數，並回傳那一張的完整結果', () => {
  const voter = new Voter(1000)
  voter.push(0, 80, 'a'); voter.push(100, 79, 'b'); voter.push(200, 80, 'c'); voter.push(300, 81, 'd')
  const r = voter.result()
  assert.equal(r.value, 80)
  assert.equal(r.data, 'c') // 讀數 80 中最新的一張
  assert.equal(r.count, 4)
  assert.equal(r.share, 0.5)
  assert.ok(isSteady(r))
})

test('超過時間窗的影格會被丟掉，畫面改變後很快跟上新數字', () => {
  const voter = new Voter(1000)
  for (let t = 0; t < 1000; t += 100) voter.push(t, 80, null)
  for (let t = 1000; t < 1600; t += 100) voter.push(t, 85, null) // 又寫了一個正字
  assert.equal(voter.result().value, 85)
})

test('沒有明顯多數時判定為不穩定', () => {
  const voter = new Voter(1000)
  ;[79, 81, 80, 78, 82, 79, 81, 80].forEach((v, i) => voter.push(i * 100, v, null))
  assert.equal(isSteady(voter.result()), false)
  const one = new Voter(1000); one.push(0, 80, null)
  assert.equal(isSteady(one.result()), false, '影格太少也不算穩定')
})
