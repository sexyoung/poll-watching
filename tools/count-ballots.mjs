// node tools/count-ballots.mjs <video> <candidate count> [display zone bottom, 0–1]
import { execFileSync, spawn } from 'node:child_process'
import { MAX_CANDIDATES } from '../src/ballot.ts'
import { readColumns } from '../src/ballot-columns.ts'
import { LongPaperGuide } from '../src/ballot-long.ts'
import { BallotTracker } from '../src/ballot-tracker.ts'
import { BallotSession } from '../src/ballot-session.ts'

const [video, columns, bottom = '1'] = process.argv.slice(2)
const count = Number(columns),
  zone = Number(bottom)
if (!video || !Number.isInteger(count) || count < 1 || count > MAX_CANDIDATES || !(zone > 0 && zone <= 1)) {
  throw new Error(`用法：node tools/count-ballots.mjs <影片> <候選人數 1–${MAX_CANDIDATES}> [亮票區下緣比例，例如 0.25]`)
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
if (Math.abs(meta.side_data_list?.[0]?.rotation ?? 0) % 180 === 90) [w, h] = [h, w]
const scale = Math.min(1, 1920 / Math.max(w, h))
w = Math.round(w * scale)
h = Math.round(h * scale)
const fps = 20
const decoder = spawn(
  'ffmpeg',
  [
    '-nostdin',
    '-v',
    'error',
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
const session = new BallotSession(count)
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
      const reading = readColumns(frame, w, h, count, zone, session.paper, guide)
      const event = session.observe(time, tracker.update(time, frame, w, h, reading))
      if (event) events.push(event)
      used = 0
    }
  }
  if (used || !frames) throw new Error('影片沒有完整影格')
}
await Promise.all([finished, readFrames()])
const last = session.finish()
if (last) events.push(last)
console.log(
  JSON.stringify({ frames, fps, events, counts: session.counts, unresolved: session.unresolved }, null, 2),
)
