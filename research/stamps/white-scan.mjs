import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { readColumns } from '../../src/ballot-columns.ts'
import { LongPaperGuide } from '../../src/ballot-long.ts'
import { BallotTracker } from '../../src/ballot-tracker.ts'
import { BallotSession } from '../../src/ballot-session.ts'
import { classifyStamps } from '../../src/stamp-model.ts'
// Right-hand station only. The time range covers the previously reviewed 84 events.
if (!process.argv[2]) throw new Error('Provide an empty output directory')
const d = process.argv[2] + '/',
  guide = new LongPaperGuide(),
  session = new BallotSession(14, true),
  tracker = new BallotTracker(),
  events = []
const w = 1320,
  h = 650,
  frame = Buffer.alloc(w * h * 4)
const p = spawn(
  'ffmpeg',
  [
    '-v',
    'error',
    '-nostdin',
    '-threads',
    '4',
    '-filter_threads',
    '1',
    '-i',
    'videos/IMG_0008.MOV',
    '-t',
    '560',
    '-vf',
    'fps=20,format=rgba,crop=1320:650:600:0',
    '-pix_fmt',
    'rgba',
    '-f',
    'rawvideo',
    'pipe:1',
  ],
  { stdio: ['ignore', 'pipe', 'inherit'] },
)
const done = new Promise((res) => p.on('close', res))
const trace = fs.openSync(d + '0008.trace', 'wx'),
  cells = fs.openSync(d + '0008.cells', 'wx')
fs.writeSync(cells, JSON.stringify({ video: 'IMG_0008.MOV', count: 14, zone: 1, fps: 20 }) + '\n')
let n = 0,
  used = 0
for await (const b of p.stdout)
  for (let i = 0; i < b.length;) {
    const len = b.copy(frame, used, i)
    used += len
    i += len
    if (used < frame.length) continue
    const time = n / 20,
      r = tracker.update(
        time,
        frame,
        w,
        h,
        readColumns(frame, w, h, 14, 1, 'white', guide, (c, q) => {
          fs.writeSync(
            cells,
            JSON.stringify({ time, quality: q, patches: Buffer.concat(c).toString('base64') }) + '\n',
          )
          return classifyStamps(c)
        }),
      )
    if (r.held || r.present || r.confirmation) fs.writeSync(trace, JSON.stringify([n, r]) + '\n')
    const e = session.observe(time, r)
    if (e) events.push(e)
    n++
    used = 0
  }
const e = session.finish()
if (e) events.push(e)
if ((await done) || used || !n) throw new Error('Video decode failed')
fs.writeFileSync(
  d + '0008.json',
  JSON.stringify({ frames: n, fps: 20, events, counts: session.counts, unresolved: session.unresolved }),
  { flag: 'wx' },
)
