import { sampleFace } from '../../src/ballot-face.ts'
// Replay one six-column yellow station with frozen weights. The source is
// a raw 10 fps 960x720 YUV420p crop, in camera order, with no audio stream.
import { readFileSync, writeFileSync, statSync, renameSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { createDetector, withDetection } from '../../src/ballot-detector.ts'
import { smallYellowProposals, patch } from '../../src/ballot-proposals.ts'
import { readColumns } from '../../src/ballot-columns.ts'
import { classifyStamps } from '../../src/stamp-model.ts'
import { BallotTracker } from '../../src/ballot-tracker.ts'
import { BallotSession } from '../../src/ballot-session.ts'
import { measureMultiScale } from '../../src/multiscale-model.ts'
import { readLift } from '../../src/distant-model.ts'
import { createRingReader, sampleRings } from '../../src/ballot-rings.ts'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const [path, action, from, to] = process.argv.slice(2)
const small = process.argv.includes('--small')
const w = 960,
  h = 720,
  zone = process.argv.includes('--wide') ? 0.55 : 0.5,
  fps = 10
const yuv = join(path, 'right.yuv'),
  bytes = (w * h * 3) / 2
const part = (start) => join(path, (zone === 0.55 ? 'wide-' : small ? 'small-' : 'part-') + start + '.json')
const step = 3000
if (zone !== .5 && !small) throw Error('--wide requires --small')
const hash = (file) => createHash('sha256').update(readFileSync(new URL(file, import.meta.url))).digest('hex')
const weights = hash('../../src/multiscale-model.json')
const locator = small && hash('../../public/models/ballot-small.onnx')
async function readFrames(index, end, visit) {
  assert(statSync(yuv).size >= end * bytes)
  const input = spawn(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-filter_threads',
      '1',
      '-threads',
      '1',
      '-skip_initial_bytes',
      String(index * bytes),
      '-f',
      'rawvideo',
      '-pixel_format',
      'yuv420p',
      '-video_size',
      w + 'x' + h,
      '-framerate',
      String(fps),
      '-i',
      yuv,
      '-frames:v',
      String(end - index),
      '-threads',
      '1',
      '-pix_fmt',
      'rgba',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  )
  const done = new Promise((resolve) => input.once('close', resolve))
  const pixels = Buffer.alloc(w * h * 4)
  let used = 0
  for await (const chunk of input.stdout) {
    for (let pos = 0; pos < chunk.length;) {
      const len = chunk.copy(pixels, used, pos)
      used += len
      pos += len
      if (used !== pixels.length) continue
      used = 0
      await visit(pixels, index)
      index++
    }
  }
  assert.equal(await done, 0)
  assert.equal(index, end)
  assert.equal(used, 0)
}

async function collect() {
  const patches = [], boxes = []
  // The final block (from 1300 seconds) is reserved for event testing.
  await readFrames(0, 13000, (pixels, n) => {
    for (const box of smallYellowProposals(pixels, w, h, zone)) {
      patches.push(patch(pixels, w, h, box))
      boxes.push({ n, ...box })
    }
  })
  writeFileSync(join(path, 'small.rgb'), Buffer.concat(patches))
  writeFileSync(join(path, 'small.json'), JSON.stringify(boxes))
  console.log(boxes.length, 'proposals')
}

async function scan(start, end) {
  // A short overlap warms the yellow tracker. Sessions run in chronological
  // order after all frames have been joined, with no resets at chunk edges.
  const index = Math.max(0, start - 20)
  const tracker = new BallotTracker()
  const detector = createDetector(async (file) =>
    readFileSync(new URL('../../public/models/' + file, import.meta.url)),
  )
  const frames = []
  await readFrames(index, end, async (pixels, index) => {
    let cells, quality
    const classify = (c, q) => {
      cells = c
      quality = q
      return classifyStamps(c)
    }
    let r = readColumns(pixels, w, h, 6, zone, 'yellow', undefined, classify)
    r = await withDetection(detector, r, pixels, w, h, 6, zone, 'yellow', classify, undefined, small ? zone : undefined)
    r = tracker.update(index / fps, pixels, w, h, r)
    if (index >= start) {
      measureMultiScale(pixels, w, h, zone, zone, r, cells, quality)
      frames.push(r.present || r.held ? r : null)
    }
  })
  await detector.release()
  writeFileSync(part(start) + '.tmp', JSON.stringify({ frames, weights, locator, zone }))
  renameSync(part(start) + '.tmp', part(start))
  console.log(start, end, frames.filter((r) => r?.multiScale).length)
}
// Keep training examples identical to the original cropped-ROI experiment.
// Inference below uses the full station pixels, exactly as in the worker.
function trainingTile(pixels, r) {
  const b = r.bounds
  const x = Math.max(0, b.x - 38), y = Math.max(0, b.y - 38)
  const tw = Math.min(w - x, b.w + 76), th = Math.min(h - y, b.h + 76)
  const tile = Buffer.alloc(tw * th * 4)
  for (let v = 0; v < th; v++) {
    const start = ((y + v) * w + x) * 4
    pixels.copy(tile, v * tw * 4, start, start + tw * 4)
  }
  return sampleRings(tile, tw, th, { ...r, bounds: { ...b, x: b.x - x, y: b.y - y } })
}

async function combine() {
  const size = statSync(yuv).size / bytes
  const frames = []
  for (let i = 0; i < size; i += step) {
    const chunk = JSON.parse(readFileSync(part(i)))
    assert.equal(chunk.weights, weights)
    assert.equal(chunk.locator, locator)
    assert.equal(chunk.zone, zone)
    const rows = chunk.frames
    assert.equal(rows.length, Math.min(step, size - i))
    frames.push(...rows)
  }
  const ringData = join(path, 'ring-data.json')
  const ringModel = '../../public/models/ballot-rings.onnx'
  const replay = action === 'rings'
  if (replay || action === 'ring-data') {
    assert.equal(zone, .55)
    if (!replay) {
      const rows = [], train = []
      for (let i = 0; i < size; i += step) {
        const limit = Math.min(size, i + step)
        const visible = frames.slice(i, limit).map((r, j) => r?.detection ? i + j : -1).filter(j => j >= 0)
        if (!visible.length) continue
        await readFrames(visible[0], visible.at(-1) + 1, (pixels, index) => {
          const r = frames[index]
          if (!r?.detection) return
          if (index < 13000) {
            const tile = trainingTile(pixels, r)
            if (tile) train.push({ i: index, cells: Buffer.from(tile).toString('base64') })
          }
          const cells = sampleRings(pixels, w, h, r)
          if (cells) {
            const face = sampleFace(pixels, w, h, r)
            rows.push({ i: index, cells: Buffer.from(cells).toString('base64'),
              face: face && { pixels: Buffer.from(face.pixels).toString('base64'), borders: face.borders } })
          }
        })
      }
      writeFileSync(join(path, 'ring-train.json'), JSON.stringify(train))
      writeFileSync(ringData, JSON.stringify(rows))
      console.log(rows.length, 'RGB rows')
      return
    }
    const reader = await createRingReader(readFileSync(new URL(ringModel, import.meta.url)))
    for (const { i, cells, face } of JSON.parse(readFileSync(ringData))) {
      // Identical centre test to the camera worker, including rounded outlines.
      const { y, h: height } = frames[i].bounds
      if (y + height / 2 > zone * h) continue
      frames[i].rings = await reader.predict(Buffer.from(cells, 'base64'))
      if (face) frames[i].face = { ...face, pixels: Buffer.from(face.pixels, 'base64') }
    }
    await reader.release()
  }
  if (small) {
    const slow = new BallotSession(6, true, true)
    const fast = new BallotSession(6, true, true, true)
    const events = [], standardTracking = [], visible = [], rescued = []
    function record(e) {
      if (!e) return
      const lo = Math.round(e.start * fps), hi = Math.round(e.end * fps)
      const group = frames.slice(lo, hi + 1).map((r, j) => ({ r, i: lo + j }))
        .filter(({ r }) => r?.bounds && fast.hasPaper(r))
      const rank = ({ r }) => (r.multiScale?.quality ?? 0) + (r.detection?.confidence ?? 0)
      const { i, r } = group.sort((a, b) => rank(b) - rank(a))[0]
      events.push({ ...e, second: i / fps, box: r.bounds, samples: group.length,
        faceFrames: replay ? group.filter(({ r }) => r.face).length : undefined,
        ringFrames: replay ? group.filter(({ r }) => r.rings).length : undefined,
        rescued: group.filter(({ r }) => r.detection?.small).length })
    }
    for (const [i, r] of frames.entries()) {
      const reading = r ?? { present: false }
      if (fast.hasPaper(reading)) visible.push(i)
      if (reading.detection?.small) rescued.push(i)
      const event = slow.observe(i / fps, reading)
      if (event) standardTracking.push(event)
      record(fast.observe(i / fps, reading))
    }
    const last = slow.finish()
    if (last) standardTracking.push(last)
    record(fast.finish())
    writeFileSync(join(path, replay ? 'rings-result.json' : zone === .5 ? 'small-result.json' : 'wide-result.json'),
      JSON.stringify({ frames: size, fps, zone, weights, locator, rings: replay ? hash(ringModel) : undefined, events, standardTracking, visible, rescued }))
    console.log(size, zone, 'original tracking', standardTracking.length, 'fast', events.length)
    return
  }
  const normal = new BallotSession(6, true),
    multi = new BallotSession(6, true, true)
  const events = []
  function record(a, b) {
    assert.equal(a?.start, b?.start)
    assert.equal(a?.end, b?.end)
    if (!a) return
    const lo = Math.round(a.start * fps),
      hi = Math.round(a.end * fps)
    const visible = frames
      .slice(lo, hi + 1)
      .map((r, i) => ({ r, time: (i + lo) / fps }))
      .filter((f) => f.r && normal.hasPaper(f.r))
    const evidence = visible.flatMap(({ r, time }) => (r.multiScale ? [{ ...r.multiScale, time }] : []))
    const lift = readLift(evidence)
    const rank = (r) =>
      (r.detection?.confidence ?? 0) + Math.max(0, ...(r.stampScores ?? [])) + (r.bounds?.w ?? 0) / w
    const second = lift?.best.time ?? visible.sort((x, y) => rank(y.r) - rank(x.r))[0].time
    const box = frames[Math.round(second * fps)].raisedBox ?? frames[Math.round(second * fps)].bounds
    events.push({
      ...b,
      shot: String(events.length + 1),
      second,
      box,
      base: a.candidate,
      alone: lift?.candidate ?? null,
      rows: evidence.length,
      used: lift?.frames ?? 0,
    })
  }
  for (const [index, r] of frames.entries()) {
    const { multiScale, ...base } = r ?? { present: false }
    record(normal.observe(index / fps, base), multi.observe(index / fps, r ?? base))
  }
  record(normal.finish(), multi.finish())
  const visible = frames.flatMap((r, i) => (r && normal.hasPaper(r) ? [i] : []))
  const model = weights
  const result = { frames: size, fps, w, h, duration: size / fps, model, events, visible }
  writeFileSync(join(path, 'result.json'), JSON.stringify(result))
  console.log(
    size,
    events.length,
    'normal',
    events.filter((e) => e.base).length,
    'alone',
    events.filter((e) => e.alone).length,
    'combined',
    events.filter((e) => e.candidate).length,
  )
}
if (action === 'collect') await collect()
else if (action === 'scan') await scan(Number(from), Number(to))
else if (['combine', 'ring-data', 'rings'].includes(action)) await combine()
else if (action === 'run') {
  const size = statSync(yuv).size / bytes
  assert(Number.isInteger(size))
  for (let i = 0; i < size; i += step) await scan(i, Math.min(size, i + step))
  await combine()
} else throw Error('Expected collect, run, scan, combine, ring-data or rings')
