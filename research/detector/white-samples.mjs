// One reviewed view per white-paper presentation. The matched negative controls
// use the same locations in the first 84 seconds, before the display starts.
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { patch } from '../../src/ballot-proposals.ts'

const [dir, video = 'videos/IMG_0008.MOV'] = process.argv.slice(2)
if (!dir) throw new Error('Usage: node research/detector/white-samples.mjs NEW_DIR [VIDEO]')
mkdirSync(dir)
const samples = []
for (const row of readFileSync(new URL('./IMG_0008-reference.csv', import.meta.url), 'utf8')
  .trim()
  .split(/\r?\n/)
  .slice(1)) {
  const [event, n, x, y, w, h, selected] = row.split(',').map(Number)
  if (!selected) continue
  const ref = { event, x, y, w, h }
  samples.push({ ...ref, n, target: 1 }, { ...ref, n: (event - 1) * 20, target: 0 })
}
samples.sort((a, b) => a.n - b.n)
const controls = samples.filter((s) => !s.target).length
const select =
  String.raw`lt(n\,${controls * 20})*not(mod(n\,20))+` +
  samples
    .filter((s) => s.target)
    .map((s) => 'eq(n\\,' + s.n + ')')
    .join('+')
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
    'fps=20,select=' + select + ',format=rgba,crop=1320:650:600:0',
    '-fps_mode',
    'passthrough',
    '-frames:v',
    String(samples.length),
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
const frame = Buffer.alloc(1320 * 650 * 4),
  patches = []
let used = 0
async function extract() {
  for await (const chunk of ff.stdout) {
    for (let offset = 0; offset < chunk.length;) {
      const size = chunk.copy(frame, used, offset)
      used += size
      offset += size
      if (used !== frame.length) continue
      const sample = samples[patches.length]
      patches.push(patch(frame, 1320, 650, sample))
      used = 0
    }
  }
  if (used || patches.length !== samples.length) throw new Error('Unexpected number of frames')
}
await Promise.all([done, extract()])
const rgb = Buffer.concat(patches)
writeFileSync(join(dir, '0008.rgb'), rgb)
writeFileSync(join(dir, 'input.json'), JSON.stringify(samples, null, 2))
