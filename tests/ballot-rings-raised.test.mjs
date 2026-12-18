import test from 'node:test'
import assert from 'node:assert/strict'
import { raisedRingCandidate, ringCandidate } from '../src/ballot-rings.ts'

// IMG_0079 右側 #003（11.4–12.8 秒）舉高時的遠距圈印分數節錄：
// 第 3 欄多幀以正分領先，平均規則卻因放下時第 6 欄的單幀高分而不報號。
const lifted = [
  [-9.46, -13.17, 0.81, -12.25, -9.93, -7.65],
  [-12.36, -11.59, 0.23, -11.79, -14.66, -9.27],
  [-8.85, -10.68, 2.86, -13.01, -11.43, -7.83],
  [-10.4, -11.06, 3.43, -11.8, -13.2, -8.71],
  [-11.21, -12.32, 1.81, -8.88, -12.53, -7.76],
  [-8.37, -12.21, 1.76, -11.11, -8.09, -8.75],
]
const lowering = [
  [-9.13, -15.73, -8.97, -2.76, -12.88, 8.84],
  [-6.99, -14.37, -12.27, -18.84, -9.91, 2.21],
]

test('遠距圈印：放下時邊欄的單幀高分讓平均規則不報號', () => {
  assert.equal(ringCandidate([...lifted, ...lowering]), null)
})

test('遠距圈印補判：舉高時同一欄多幀正分領先就報號', () => {
  assert.equal(raisedRingCandidate(lifted), 3)
})

test('遠距圈印補判：只有負分領先時不報號', () => {
  const weak = lifted.map(row => row.map(v => v - 5))
  assert.equal(raisedRingCandidate(weak), null)
})

test('遠距圈印補判：另一欄也常以正分領先時不報號', () => {
  const rows = [...lifted, ...lowering, ...lowering]
  assert.equal(raisedRingCandidate(rows), null)
})

test('遠距圈印補判：少於三幀正分領先時不報號', () => {
  assert.equal(raisedRingCandidate(lifted.slice(0, 2)), null)
})
