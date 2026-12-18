// Re-score saved cell crops through the web model and presentation logic.
// Pass --detector when the original scan used a motion gate.
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { classifyStamps } from '../../src/stamp-model.ts'
import { BallotSession } from '../../src/ballot-session.ts'
import { createInkReader } from '../../src/ballot-ink.ts'
import { CELL_SIZE } from '../../src/stamp-cells.ts'
const {
  positionals: [trace, samples],
  values,
} = parseArgs({
  allowPositionals: true,
  options: {
    'cnn-only': { type: 'boolean' },
    detector: { type: 'boolean' },
    preview: { type: 'boolean' },
    review: { type: 'boolean' },
  },
})
const lines = (path) => readFileSync(path, 'utf8').trim().split('\n')
const [header, ...rows] = lines(samples)
const { count, fps, video } = JSON.parse(header)
const size = CELL_SIZE ** 2
const frames = new Map(
  lines(trace)
    .filter(Boolean)
    .map((line) => JSON.parse(line)),
)
for (const reading of frames.values()) {
  delete reading.stampScores
  delete reading.ink
  if (values['cnn-only']) {
    delete reading.match
    delete reading.confirmation
  }
}
const ink = values.review
  ? await createInkReader(readFileSync(new URL('../../public/models/ballot-ink.onnx', import.meta.url)))
  : undefined
let inkMs = 0
let ms = 0,
  scored = 0
for (const line of rows) {
  const { time, patches } = JSON.parse(line)
  const r = frames.get(Math.round(time * fps))
  if (!r?.present) continue
  const data = Buffer.from(patches, 'base64')
  if (data.length !== size * count) throw new Error('Mismatched crop count')
  const cells = Array.from({ length: count }, (_, i) => data.subarray(i * size, (i + 1) * size))
  const start = performance.now()
  r.stampScores = classifyStamps(cells)
  ms += performance.now() - start
  if (ink) {
    const startInk = performance.now()
    r.ink = await ink.predict(cells)
    inkMs += performance.now() - startInk
  }
  scored++
}
await ink?.release()
const session = new BallotSession(count, values.detector)
const events = []
// Record changes to the visible number, including when it disappears.
// A correct final tally can still conceal a misleading early preview.
const previews = values.preview ? [] : undefined
let n = 0
for (const [index, r] of frames) {
  if (index < n) throw new Error('Out-of-order trace')
  for (; n <= index; n++) {
    const frame = n === index ? r : { present: false }
    const event = session.observe(n / fps, frame)
    if (previews) {
      const candidate = frame.bounds && session.hasPaper(frame) ? session.previewCandidate() : null
      if (candidate !== (previews.at(-1)?.candidate ?? null)) previews.push({ time: n / fps, candidate })
    }
    if (event) events.push(event)
  }
}
const last = session.finish()
if (last) events.push(last)
console.log(
  JSON.stringify({
    video,
    scored,
    ms,
    inkMs: ink ? inkMs : undefined,
    events,
    previews,
    counts: session.counts,
    unresolved: session.unresolved,
  }),
)
