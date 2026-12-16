// Decode in display orientation. Keep only the low-resolution RGB patches.
import { mkdirSync, openSync, writeSync, closeSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { proposals, patch } from '../../src/ballot-proposals.ts'
const [dir, source = 'videos'] = process.argv.slice(2)
if (!dir) throw new Error('Usage: node research/detector/collect.mjs OUTPUT_DIR [VIDEO_DIR]')
mkdirSync(dir, { recursive: true })
for (const id of ['0011', '1685', '1686', '1688', '1689', '1696', '1697']) {
  const [start, duration] = id === '0011' ? [300, 155] : id === '1697' ? [120, 160] : [0, 300]
  const [w, h] = id === '0011' ? [1920, 1080] : [1080, 1920]
  const ff = spawn(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-threads',
      '3',
      '-filter_threads',
      '1',
      '-ss',
      String(start),
      '-i',
      join(source, 'IMG_' + id + '.MOV'),
      '-t',
      String(duration),
      '-vf',
      'fps=3',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  )
  const finished = new Promise((resolve, reject) => {
    ff.once('error', reject)
    ff.once('close', (code) => (code === 0 ? resolve() : reject(new Error('FFmpeg failed for ' + id))))
  })
  const frame = Buffer.alloc(w * h * 4)
  const boxes = [],
    out = openSync(join(dir, id + '.rgb'), 'w')
  let n = 0,
    used = 0
  async function collect() {
    for await (const chunk of ff.stdout) {
      for (let offset = 0; offset < chunk.length;) {
        const len = chunk.copy(frame, used, offset)
        used += len
        offset += len
        if (used !== frame.length) continue
        for (const box of proposals(frame, w, h, 1)) {
          boxes.push({ n, ...box })
          writeSync(out, patch(frame, w, h, box))
        }
        used = 0
        n++
      }
    }
    if (used || !n) throw new Error('Incomplete video ' + id)
  }
  try {
    await Promise.all([finished, collect()])
  } finally {
    closeSync(out)
  }
  writeFileSync(join(dir, id + '.json'), JSON.stringify(boxes))
  console.log(id, n, boxes.length)
}
