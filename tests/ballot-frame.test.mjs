import test from 'node:test'
import assert from 'node:assert/strict'
import { BallotFrameReader, takeVideoFrame } from '../src/ballot-frame.ts'

function mockFrames(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'VideoFrame')
  const frames = []
  class Frame {
    visibleRect = { width: 4, height: 2 }
    format = 'I420'
    colorSpace = { transfer: 'bt709' }
    closed = 0
    constructor(src, init) {
      Object.assign(this, init ?? src)
      frames.push(this)
    }
    close() {
      this.closed++
    }
    allocationSize() {
      return 12
    }
    async copyTo(dst, opts) {
      if (!opts) {
        assert.equal(dst.length, 12)
        return [
          { offset: 0, stride: 4 },
          { offset: 8, stride: 2 },
          { offset: 10, stride: 2 },
        ]
      }
      assert.equal(opts.format, 'RGBA')
      dst.fill(153)
      return [{ offset: 0, stride: 16 }]
    }
  }
  Object.defineProperty(globalThis, 'VideoFrame', { configurable: true, value: Frame })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'VideoFrame', original)
    else delete globalThis.VideoFrame
  })
  return frames
}

test('fall back to canvas for resized, rotated, flipped and unsupported video frames', (t) => {
  const frames = mockFrames(t)
  const video = { videoWidth: 4, videoHeight: 2 }
  assert.equal(takeVideoFrame(video, 2, 1), undefined)
  assert.equal(frames.length, 0)
  for (const prop of [
    { rotation: 180 },
    { flip: true },
    { format: null },
    { format: 'BGRA' },
    { visibleRect: null },
  ]) {
    assert.equal(takeVideoFrame({ ...video, ...prop }, 4, 2), undefined)
    assert.equal(frames.at(-1).closed, 1)
  }
})

test('worker reuses its RGBA buffer and releases each video frame even after a copy error', async (t) => {
  const frames = mockFrames(t)
  const reader = new BallotFrameReader()
  const first = await reader.read(new VideoFrame({}))
  const next = await reader.read(new VideoFrame({}))
  assert.equal(first.data, next.data)
  assert.equal(first.data.length, 32)
  await assert.rejects(reader.read(new VideoFrame({ copyTo: async () => [{ offset: 0, stride: 32 }] })), /layout/)
  await assert.rejects(
    reader.read(
      new VideoFrame({
        copyTo: async () => {
          throw Error('copy failed')
        },
      }),
    ),
    /copy failed/,
  )
  assert.deepEqual(
    frames.map((f) => f.closed),
    [1, 1, 1, 1],
  )
})

test('HDR analysis uses a separate copy preserving range and releases both frames', async (t) => {
  const frames = mockFrames(t)
  const reader = new BallotFrameReader()
  const src = new VideoFrame({ colorSpace: { transfer: 'hlg', fullRange: true }, timestamp: 1000 })
  const out = await reader.read(src)
  assert.equal(src.colorSpace.transfer, 'hlg')
  assert.equal(frames[1].colorSpace.transfer, 'bt709')
  assert.equal(frames[1].colorSpace.fullRange, true)
  assert.equal(frames[1].timestamp, 1000)
  assert.equal(out.data[0], 153)
  assert.deepEqual(
    frames.map((f) => f.closed),
    [1, 1],
  )
})
