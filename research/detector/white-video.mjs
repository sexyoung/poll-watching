// Right-hand station in IMG_0008, in the same coordinates as the earlier long-paper report.
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync, openSync, closeSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { createDetector, frameSeals, withDetection } from '../../src/ballot-detector.ts'
import { proposals } from '../../src/ballot-proposals.ts'
import { LongPaperGuide } from '../../src/ballot-long.ts'
import { readColumns } from '../../src/ballot-columns.ts'
import { BallotTracker } from '../../src/ballot-tracker.ts'
import { BallotSession } from '../../src/ballot-session.ts'
import { classifyStamps } from '../../src/stamp-model.ts'
const [
  dir,
  video = 'videos/IMG_0008.MOV',
  model = 'public/models/ballot-white-v2.onnx',
  previous = 'public/models/ballot-detector.onnx',
] = process.argv.slice(2)
if (!dir) throw new Error('Usage: node research/detector/white-video.mjs NEW_DIR [VIDEO [MODEL [PREVIOUS_MODEL]]]')
mkdirSync(dir)
const w = 1320,
  h = 650,
  fps = 20
const detector = createDetector(async (file) => readFileSync(file === 'ballot-white-v2.onnx' ? model : previous))
const baseline = createDetector(readFileSync(previous))
const guide = new LongPaperGuide(),
  tracker = new BallotTracker(),
  session = new BallotSession(14, true)
const ff = spawn(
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
    video,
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
const done = new Promise((resolve, reject) => {
  ff.once('error', reject)
  ff.once('close', (code) => (code === 0 ? resolve() : reject(new Error('ffmpeg error ' + code))))
})
const frame = Buffer.alloc(w * h * 4),
  events = [],
  out = openSync(join(dir, 'white.trace'), 'wx')
let used = 0,
  n = 0
async function run() {
  for await (const chunk of ff.stdout) {
    for (let offset = 0; offset < chunk.length;) {
      const size = chunk.copy(frame, used, offset)
      used += size
      offset += size
      if (used !== frame.length) continue
      const time = n / fps
      const seals = frameSeals(frame, w, h, 14, 'white')
      const legacy = readColumns(frame, w, h, 14, 1, 'white', guide, classifyStamps, seals)
      const boxes = proposals(frame, w, h, 1, 'white', 14, seals)
      const ai = await detector.predict(frame, w, h, boxes, 14)
      const old = await baseline.predict(frame, w, h, boxes, 14)
      // Reuse the prediction when combining both readers.
      const reading = await withDetection(
        { detect: async () => ai },
        legacy,
        frame,
        w,
        h,
        14,
        1,
        'white',
        classifyStamps,
      )
      const r = tracker.update(time, frame, w, h, reading)
      const event = session.observe(time, r)
      if (event) events.push(event)
      if (legacy.present || ai || old || boxes.length)
        writeSync(out, JSON.stringify([n, legacy.bounds, ai, boxes, r.bounds, old]) + '\n')
      if (n % 2000 === 0) console.log(n, events.length)
      n++
      used = 0
    }
  }
  if (used || !n) throw new Error('incomplete frame')
}
try {
  await Promise.all([done, run()])
} finally {
  await detector.release()
  await baseline.release()
  closeSync(out)
}
const last = session.finish()
if (last) events.push(last)
writeFileSync(
  join(dir, 'white.json'),
  JSON.stringify({ frames: n, fps, events, counts: session.counts, unresolved: session.unresolved }, null, 2),
)
