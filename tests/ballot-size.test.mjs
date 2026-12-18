import test from 'node:test'
import assert from 'node:assert/strict'
import { BallotSizeGuide } from '../src/ballot-size.ts'

const bounds = { x: 200, y: 100, w: 220, h: 100 }
const paper = { bounds, present: true, detection: { confidence: .98 } }
const pitch = value => ({ ...paper, multiScale: { pitch: value } })

function settle(guide, start, reading, count = 6) {
  let size
  for (let i = 0; i <= 5; i++) size = guide.update(start + i / 10, reading, count, 640, 480)
  return size
}

test('estimates column size from the number of candidates, not screen or sheet width alone', () => {
  assert.equal(settle(new BallotSizeGuide(), 0, paper), 'fit')
  const long = { ...paper, bounds: { ...bounds, h: 55 } }
  assert.equal(settle(new BallotSizeGuide(), 0, long, 14), 'small')
  assert.equal(settle(new BallotSizeGuide(), 0, { ...long, longPaper: { pitch: 20 } }, 14), 'fit')
  const row = Array.from({ length: 6 }, (_, i) => ({ x: 220 + 15 * i }))
  assert.equal(settle(new BallotSizeGuide(), 0, { ...paper, row }), 'small')
  assert.equal(settle(new BallotSizeGuide(), 0, pitch(12)), 'small')
})

test('requires stable, distinct observations and clears stale or reset hints', () => {
  const guide = new BallotSizeGuide()
  for (const time of [0, .02, .05, .8, .8, 1.05])
    assert.equal(guide.update(time, pitch(12), 6, 640, 480), undefined)
  assert.equal(guide.update(1.1, pitch(12), 6, 640, 480), 'small')
  assert.equal(guide.update(1.5, undefined, 6, 640, 480), 'small')
  assert.equal(guide.update(4, undefined, 6, 640, 480), undefined)
  assert.equal(settle(guide, 5, paper), 'fit')
  assert.equal(guide.update(0, paper, 6, 640, 480), undefined)
  assert.equal(settle(guide, 1, paper), 'fit')
  guide.reset()
  assert.equal(guide.update(1.6, paper, 6, 640, 480), undefined)
})

test('a dip while lowering or slight zoom changes do not flip the advice', () => {
  const guide = new BallotSizeGuide()
  assert.equal(settle(guide, 0, pitch(15)), 'small')
  assert.equal(settle(guide, .6, pitch(18)), 'small')
  assert.equal(settle(guide, 1.2, pitch(20)), 'fit')
  assert.equal(settle(guide, 1.8, pitch(18)), 'fit')
  for (const time of [2.4, 2.5, 2.6, 2.7])
    assert.equal(guide.update(time, pitch(12), 6, 640, 480), 'fit')
  assert.equal(settle(guide, 2.8, pitch(20)), 'fit')
})

test('does not measure held, ineligible or malformed regions', () => {
  for (const reading of [
    { bounds, held: true }, { ...pitch(12), distant: null },
    { ...paper, bounds: { ...bounds, w: 40 } }, pitch(NaN),
  ]) assert.equal(settle(new BallotSizeGuide(), 0, reading), undefined)
})

test('prioritises fitting the whole selected sheet over zooming in', () => {
  for (const pos of [{ x: 0 }, { y: 0 }, { x: 420 }, { y: 380 }]) {
    const reading = { ...pitch(12), raisedBox: { ...bounds, ...pos } }
    assert.equal(settle(new BallotSizeGuide(), 0, reading), 'edge')
  }
})

test('an uncalibrated long outline can warn, but cannot confirm a good size', () => {
  const guide = new BallotSizeGuide()
  const outline = { ...paper, present: false, bounds: { ...bounds, w: 375 } }
  assert.equal(settle(guide, 0, outline, 14), undefined)
  const clipped = { ...outline, bounds: { ...outline.bounds, x: 0 } }
  assert.equal(settle(guide, 1, clipped, 14), 'edge')
  assert.equal(guide.update(2.4, undefined, 14, 640, 480), undefined)
  const small = { ...outline, bounds: { ...bounds, w: 250, h: 67 } }
  assert.equal(settle(guide, 3, small, 14), 'small')
})
