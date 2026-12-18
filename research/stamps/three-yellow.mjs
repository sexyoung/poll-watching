// Extract manually reviewed training windows only. Recognition scores always
// come from the web page, never from this offline crop collector.
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { proposals } from '../../src/ballot-proposals.ts'
import { detectorCells } from '../../src/ballot-detector.ts'

const [, , source, output, variant = 'three'] = process.argv
if (variant !== 'two' && variant !== 'three') throw new Error('Expected two or three')
const near = variant === 'two', count = near ? 2 : 3
if (!source || !output) throw new Error('Expected video and a destination JSON file')
const rows = readFileSync(new URL(variant + '-yellow.csv', import.meta.url), 'utf8').trim().split('\n').slice(1)
const samples = []
const w = near ? 1080 : 1280, h = near ? 1920 : 720, bytes = w * h * 4
const size = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
  'stream=width,height', '-of', 'csv=p=0', source], { encoding: 'utf8' }).trim()
if (size.split(',').slice(0, 2).join(',') !== [w, h].join(',')) throw new Error('Use the original frame dimensions after rotation')
for (const line of rows) {
  const [id, start, end, label, split] = line.split(',')
  if (split !== 'train') continue
  const input = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-threads', '2', '-filter_threads', '1',
    '-ss', start, '-i', source, '-t', String(end - start), '-an', '-vf', 'fps=15',
    '-pix_fmt', 'rgba', '-f', 'rawvideo', '-'], { maxBuffer: 128 * 1024 * 1024 })
  if (input.length % bytes) throw new Error('Partial frame')
  for (let i = 0; i < input.length; i += bytes) {
    const pixels = input.subarray(i, i + bytes)
    // The hand-checked crop range applies only to this training scene.
    const boxes = proposals(pixels, w, h, near ? 1 : .65, 'yellow', count)
      .filter(o => near
        ? o.x < 450 && o.w > 235 && o.w < 720 && o.h > 220 && o.h < 725
        : o.w > 80 && o.w < 170 && o.h > 50 && o.h < 130 && o.x > 260 && o.x < 787)
    if (boxes.length !== 1) continue
    const box = boxes[0]
    const { x, y, w: bw, h: bh } = box
    const corners = [{ x, y }, { x: x + bw, y }, { x: x + bw, y: y + bh }, { x, y: y + bh }]
    const cells = detectorCells(pixels, w, h, { box, corners }, count)
    if (!cells || !cells[Number(label) - 1].some(v => v)) continue
    samples.push({ id, split, num: Number(label), second: Number(start) + i / bytes / 15,
      grid: Buffer.concat(cells).toString('base64') })
  }
}
writeFileSync(output, JSON.stringify(samples))
