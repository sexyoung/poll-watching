// Sample only the displayed video stream. Frame numbers are relative to each window.
import { readFileSync, mkdirSync, openSync, writeSync, closeSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { patch } from '../../src/ballot-proposals.ts'
const [dir, source = 'videos/new', ...ids] = process.argv.slice(2)
if (!dir) throw new Error('Usage: node research/detector/compact-collect.mjs OUTPUT_DIR [VIDEO_DIR] [--expanded] [ID ...]')
mkdirSync(dir, { recursive: true })
// Use the frozen review boxes even if the live proposal mask changes.
const expanded = ids.includes('--expanded')
const files = expanded ? ['compact-labels.csv', 'expanded-labels.csv', 'compact-validation.csv'] : ['compact-labels.csv']
const labels = files.flatMap(file => readFileSync(new URL(file, import.meta.url), 'utf8')
  .trim().split(/\r?\n/).slice(1)).map(line => {
    const parts = line.split(',')
    const [video, frame, tint, x, y, w, h] = parts[0] === 'validation' ? parts.slice(1) : parts
    return { video, n: Number(frame), tint, x: Number(x), y: Number(y), w: Number(w), h: Number(h) }
  })
const windows = [
  ['white', 'joker_1915.mov', 235, 65, 7, 1920, 1080],
  ['two', 'liaomencius711.mp4', 650, 70, 2, 1080, 1920],
  ['three', 'peggyyou0509___.mov', 280, 70, 3, 1080, 1920],
  ['board', 'weiru_z.mov', 580, 65, 3, 1080, 1920],
  ['pink', 'mikeboy125.MOV', 2369, 36, 2, 1920, 1080],
]
if (expanded) windows.push(
  ['new04', 'Fichiers multiples/IMG_0079.mov', 0, 44, 6, 1920, 1080, 3],
  ['new05', 'anthwawuwu.mp4', 4540, 22, 3, 720, 1280, 2],
  ['new06', 'cheerforyou.MOV', 655, 22, 3, 1080, 1920, 2],
  ['new07', 'fucose0725.mp4', 2400, 26, 3, 1920, 1080, 2],
  ['new09', '多個檔案/IMG_1695.mov', 0, 29, 3, 1080, 1920, 2],
  ['new10', '多個檔案/IMG_1697.mov', 0, 13, 3, 1920, 1080, 3],
  ['new11', '多個檔案/IMG_1699.mov', 0, 25, 3, 1080, 1920, 2],
  ['new12', '多個檔案/IMG_1703.mov', 0, 31, 3, 1080, 1920, 3],
  ['new13', 'imannehsieh.MOV', 3070, 23, 3, 1080, 1920, 2],
  ['new14', 'isru______.MOV', 65, 63, 6, 1920, 1080, 3],
  ['new15', 'jgc23005.MP4', 26, 50, 6, 1920, 1080, 3],
  ['new16', 'joker_1915.mov', 465, 65, 7, 1920, 1080, 4],
  ['new17', 'keita12147.mp4', 0, 31, 3, 720, 1280, 2],
  ['new18', 'liaomencius711.mp4', 778, 62, 2, 1080, 1920, 4],
  ['new20', 'mavissyy.mov', 2230, 23, 3, 1920, 1080, 2],
  ['new21', 'miin0309.MOV', 251, 48, 6, 1920, 1080, 3],
  ['new22', 'mikeboy125.MOV', 2470, 50, 2, 1920, 1080, 3],
  ['new24', 'shuang.ma.52-1.mp4', 1250, 27, 3, 1920, 1080, 2],
  ['new25', 'shuang.ma.52-2.mp4', 78, 29, 3, 1920, 1080, 2],
  ['new26', 'stv_huan.mov', 0, 26, 3, 1080, 1920, 3],
  ['new29', '多個檔案 2/20250726_162543.mp4', 0, 26, 3, 894, 1920, 2],
  ['new30', '多個檔案 2/20250726_162822.mp4', 28, 28, 3, 1920, 894, 2],
)
// Separate time windows for the ONNX evaluation only. The trainer reads
// compact-labels.csv and expanded-labels.csv, never compact-validation.csv.
if (expanded) {
  for (const [key, file, start, , count, w, h] of [...windows]) {
    if (['new05', 'new06', 'new13', 'new20', 'new24', 'new25'].includes(key)) {
      windows.push([key.replace('new', 'probe'), file, start + 42, 16, count, w, h, 1])
    }
  }
}
const selected = ids.filter(id => id !== '--expanded')
for (const [id, file, start, duration, count, w, h, fps = 4] of windows) {
  if (selected.length && !selected.includes(id)) continue
  const byFrame = new Map()
  for (const box of labels.filter(b => b.video === id)) {
    if (!byFrame.has(box.n)) byFrame.set(box.n, [])
    byFrame.get(box.n).push(box)
  }
  // The four MOVs in hongleffer.zip are extracted under the output
  // directory so that collection never writes into the original film tree.
  const root = ['new09', 'new10', 'new11', 'new12'].includes(id) ? dir : source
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
      join(root, file),
      '-map',
      '0:v:0',
      '-an',
      '-t',
      String(duration),
      '-vf',
      `fps=${fps},${id === 'new07' ? 'transpose=2,' : ''}scale=${w}:${h}`,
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
        for (const box of byFrame.get(n) ?? []) {
          boxes.push(box)
          writeSync(out, patch(frame, w, h, box))
        }
        used = 0
        n++
      }
    }
    if (used || !n || boxes.length !== labels.filter(b => b.video === id).length) throw new Error('Incomplete video ' + id)
  }
  try {
    await Promise.all([finished, collect()])
  } finally {
    closeSync(out)
  }
  writeFileSync(join(dir, id + '.json'), JSON.stringify(boxes))
  console.log(id, count, n, boxes.length)
}
