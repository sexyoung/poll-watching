import test from 'node:test'
import assert from 'node:assert/strict'
import { smallYellowProposals } from '../src/ballot-proposals.ts'

// 合成畫面：深綠黑板前一張六欄黃票（紅色關防、直向印刷線），
// 可選擇在票的左側接一條很細的黃色飾條（IMG_0079 右側亮票區的情況）。
function frame({ ballot = true, strip = false } = {}) {
  const width = 400, height = 300
  const data = new Uint8ClampedArray(width * height * 4)
  const paint = (x0, y0, x1, y1, [r, g, b]) => {
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const k = (y * width + x) * 4
        data[k] = r; data[k + 1] = g; data[k + 2] = b; data[k + 3] = 255
      }
  }
  paint(0, 0, width, height, [40, 80, 70])
  if (strip) paint(0, 128, 152, 132, [215, 190, 95])
  if (ballot) {
    paint(150, 100, 278, 164, [215, 190, 95])
    // 關防：紅色方框
    paint(160, 112, 190, 150, [200, 60, 40])
    paint(166, 118, 184, 144, [215, 190, 95])
    // 六欄的直向印刷線。遠距小票的線會糊成比紙色略深的黃色，仍在黃色遮罩內。
    for (let x = 196; x < 276; x += 13) paint(x, 104, x + 2, 160, [195, 168, 80])
  }
  return { data, width, height }
}

const near = (box, x, y, w, h) =>
  Math.abs(box.x - x) <= 8 && Math.abs(box.y - y) <= 8 && Math.abs(box.w - w) <= 12 && Math.abs(box.h - h) <= 12

test('小票候選：單獨的黃票照常提出', () => {
  const { data, width, height } = frame()
  const boxes = smallYellowProposals(data, width, height, 1)
  assert.equal(boxes.length, 1)
  assert.ok(near(boxes[0], 150, 100, 128, 64), JSON.stringify(boxes[0]))
})

test('小票候選：票接到細黃條時切開，仍提出票面', () => {
  const { data, width, height } = frame({ strip: true })
  const boxes = smallYellowProposals(data, width, height, 1)
  assert.equal(boxes.length, 1, JSON.stringify(boxes))
  assert.ok(near(boxes[0], 150, 100, 128, 64), JSON.stringify(boxes[0]))
})

test('小票候選：只有細黃條時不提出候選', () => {
  const { data, width, height } = frame({ ballot: false, strip: true })
  assert.deepEqual(smallYellowProposals(data, width, height, 1), [])
})
