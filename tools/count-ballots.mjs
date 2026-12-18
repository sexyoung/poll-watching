import { sampleFace } from '../src/ballot-face.ts'
// node tools/count-ballots.mjs <video> <candidate count> [display zone bottom, 0–1]
import { parseArgs } from 'node:util'
import { closeSync, readFileSync, openSync, writeSync } from 'node:fs'
import { basename } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { MAX_CANDIDATES } from '../src/ballot.ts'
import { readColumns } from '../src/ballot-columns.ts'
import { LongPaperGuide } from '../src/ballot-long.ts'
import { BallotTracker } from '../src/ballot-tracker.ts'
import { classifyStamps } from '../src/stamp-model.ts'
import { createDetector, frameSeals, withDetection } from '../src/ballot-detector.ts'
import { measureMultiScale } from '../src/multiscale-model.ts'
import { createRingReader, sampleRings } from '../src/ballot-rings.ts'
import { BallotSession } from '../src/ballot-session.ts'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    detector: { type: 'boolean' },
    small: { type: 'boolean' },
    multiscale: { type: 'boolean' },
    ai: { type: 'boolean' },
    trace: { type: 'string' },
    samples: { type: 'string' },
    start: { type: 'string' },
    duration: { type: 'string' },
  },
})
const offset = Number(values.start ?? 0)
const duration = values.duration === undefined ? undefined : Number(values.duration)
if (!Number.isFinite(offset) || offset < 0 || (duration !== undefined && (!Number.isFinite(duration) || duration <= 0))) {
  throw new Error('請指定非負的開始秒數及正的片段秒數')
}
const [video, columns, bottom = '1'] = positionals
const count = Number(columns),
  raisedZone = Number(bottom)
const multi = values.small || values.multiscale
if (multi && count !== 6) throw new Error('多尺度與遠距小票模式只支援六欄黃票')
const zone = multi && raisedZone === .44 ? .85 : raisedZone
if (!video || !Number.isInteger(count) || count < 1 || count > MAX_CANDIDATES || !(zone > 0 && zone <= 1)) {
  throw new Error(
    `用法：node tools/count-ballots.mjs <影片> <候選人數 1–${MAX_CANDIDATES}> [亮票區下緣比例，例如 0.25] [--ai | --detector | --multiscale | --small] [--trace 檔名] [--start 起秒] [--duration 片長秒數]`,
  )
}
// Ask FFmpeg for the actual display dimensions, including phone rotation.
const meta = JSON.parse(
  execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height:stream_side_data=rotation',
      '-of',
      'json',
      video,
    ],
    { encoding: 'utf8' },
  ),
).streams[0]
let { width: w, height: h } = meta
if (Math.abs(meta.side_data_list?.find((entry) => Number.isFinite(entry.rotation))?.rotation ?? 0) % 180 === 90)
  [w, h] = [h, w]
const scale = Math.min(1, 1920 / Math.max(w, h))
w = Math.round(w * scale)
h = Math.round(h * scale)
const fps = 20
// Only the tiny per-cell crops are written, never full frames.
const trace = values.trace ? openSync(values.trace, 'wx') : undefined
const samples = values.samples ? openSync(values.samples, 'wx') : undefined
if (samples !== undefined) writeSync(samples, JSON.stringify({ video: basename(video), count, zone, fps }) + '\n')
const detector = values.detector || multi
  ? createDetector(async file => readFileSync(new URL('../public/models/'+file, import.meta.url)))
  : undefined
const decoder = spawn(
  'ffmpeg',
  [
    '-nostdin',
    '-v',
    'error',
    ...(values.start !== undefined ? ['-ss', String(offset)] : []),
    ...(duration !== undefined ? ['-t', String(duration)] : []),
    '-i',
    video,
    '-map',
    '0:v:0',
    '-vf',
    `fps=${fps},scale=${w}:${h}`,
    '-pix_fmt',
    'rgba',
    '-f',
    'rawvideo',
    'pipe:1',
  ],
  { stdio: ['ignore', 'pipe', 'inherit'] },
)
const finished = new Promise((resolve, reject) => {
  decoder.once('error', reject)
  decoder.once('close', (code) => (code === 0 ? resolve() : reject(new Error('影片解碼中斷：' + code))))
})
const guide = new LongPaperGuide()
const tracker = new BallotTracker()
const ringReader = values.small
  ? await createRingReader(readFileSync(new URL('../public/models/ballot-rings.onnx', import.meta.url)))
  : undefined
const session = new BallotSession(count, !!detector, multi, values.small)
const events = []
const frame = Buffer.alloc(w * h * 4)
let used = 0,
  frames = 0
async function readFrames() {
  for await (const chunk of decoder.stdout) {
    let from = 0
    while (from < chunk.length) {
      const length = Math.min(frame.length - used, chunk.length - from)
      chunk.copy(frame, used, from, from + length)
      used += length
      from += length
      if (used !== frame.length) continue
      const time = frames++ / fps
      let patches, quality, crops
      const infer = values.ai || detector ? classifyStamps : undefined
      const classify =
        samples === undefined && !multi
          ? infer
          : (cells, q) => {
              quality = q
              crops = cells
              if (samples !== undefined) patches = Buffer.concat(cells).toString('base64')
              return infer?.(cells)
            }
      const paper = multi ? 'yellow' : session.paper
      const seals = frameSeals(frame, w, h, count, paper)
      let reading = readColumns(frame, w, h, count, zone, paper, guide, classify, seals)
      if (detector)
        reading = await withDetection(detector, reading, frame, w, h, count, zone, paper, classify, seals,
          values.small ? raisedZone : undefined)
      if (samples !== undefined && patches) {
        writeSync(samples, JSON.stringify({ time, quality, patches }) + '\n')
      }
      reading = tracker.update(time, frame, w, h, reading)
      if (multi) measureMultiScale(frame, w, h, zone, raisedZone, reading, crops, quality)
      if (ringReader && reading.bounds && reading.bounds.y + reading.bounds.h / 2 <= raisedZone * h) {
        const cells = sampleRings(frame, w, h, reading)
        if (cells) {
          reading.rings = await ringReader.predict(cells)
          reading.face = sampleFace(frame, w, h, reading)
        }
      }
      if (trace !== undefined && (reading.present || reading.held || reading.confirmation)) {
        writeSync(trace, JSON.stringify([frames - 1, reading]) + '\n')
      }
      const event = session.observe(time, reading)
      if (event) events.push(event)
      used = 0
    }
  }
  if (used || !frames) throw new Error('影片沒有完整影格')
}
await Promise.all([finished, readFrames()])
if (samples !== undefined) closeSync(samples)
if (trace !== undefined) closeSync(trace)
await detector?.release()
await ringReader?.release()
const last = session.finish()
if (last) events.push(last)
console.log(
  JSON.stringify({ frames, fps, events, counts: session.counts, unresolved: session.unresolved, invalid: session.invalid }, null, 2),
)
