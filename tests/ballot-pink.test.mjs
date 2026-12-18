import test from 'node:test'
import assert from 'node:assert/strict'
import { pinkScores } from '../src/ballot-pink.ts'
import { withDetection } from '../src/ballot-detector.ts'

const width = 220, height = 160
const row = [125, 157].map(x => ({ x, y: 60, width: 5, height: 8 }))
const bounds = { x: 20, y: 20, w: 158, h: 130 }

function paper(mark, color = [250, 163, 195]) {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const hit = mark && Math.hypot(x - row[mark - 1].x, y - 42) <= 4
    data.set(hit ? [250, 154, 184] : color, 4 * (y * width + x))
  }
  return data
}

test('faint red ink on pink paper is local to one column', () => {
  for (const mark of [1, 2]) {
    const scores = pinkScores(paper(mark), width, height, row)
    assert.ok(scores[mark - 1] > .9)
    assert.equal(scores[2 - mark], 0)
  }
  assert.deepEqual(pinkScores(paper(null), width, height, row), [0, 0])
  assert.equal(pinkScores(paper(1), width, height, row.slice(1)), undefined)
  assert.equal(pinkScores(paper(1), width, height, row.map(p => ({ ...p, y: 7 }))), undefined)
})

test('a locked pink row ignores background digits and preserves an existing match', async () => {
  const detector = { detect: async () => null }
  const read = (image, props = {}, locked = 'pink') => withDetection(detector,
    { present: true, bounds, row, ...props }, image, width, height, 2, 1, locked)
  assert.equal((await read(paper(null, [246, 247, 248]))).present, false)
  assert.ok((await read(paper(2))).stampScores[1] > .9)
  const match = { candidate: 1, score: 25, scores: [25, 0] }
  const result = await read(paper(2), { match })
  assert.equal(result.match, match)
  assert.equal(result.stampScores, undefined)
  assert.equal((await read(paper(1), { paper: 'pink' }, null)).stampScores, undefined)
})
