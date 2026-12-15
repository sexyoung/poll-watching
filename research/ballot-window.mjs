// Reproduce the six-column ballot survey from the repository root.
// node research/ballot-window.mjs DJI 20 crop
import { spawn } from 'node:child_process'
import { readColumns } from '../src/ballot-columns.ts'
import { BallotSession } from '../src/ballot-session.ts'

const phone = [900, 500, 100, 0]
const windows = new Map([
  ['DJI', ['DJI_20261128161710_0001_D.MP4', 348, [1080, 720, 500, 0]]],
  ['0008', ['IMG_0008.MOV', 858, phone]],
  ['0009', ['IMG_0009.MOV', 960, phone]],
  ['0010', ['IMG_0010.MOV', 94, phone]],
  ['0011', ['IMG_0011.MOV', 340, phone]],
  ['0011-live', ['IMG_0011.MOV', 331, phone, 46]],
  ['0011-shadow', ['IMG_0011.MOV', 400, phone, 46]],
  ['DJI-live', ['DJI_20261128161710_0001_D.MP4', 588, [1080, 720, 500, 0], 46]],
  ['1685', ['IMG_1685.MOV', 206, [800, 660, 0, 280]]],
])
const [key, rate = '20', mode = 'full'] = process.argv.slice(2)
const fps = Number(rate)
if (!windows.has(key) || ![10, 20, 30].includes(fps) || !['full', 'crop'].includes(mode)) {
  throw new Error(`Usage: node research/ballot-window.mjs ${[...windows.keys()].join('|')} [10|20|30] [full|crop]`)
}
const [file, start, roi, duration = 12] = windows.get(key)
const crop = mode === 'crop'
const fullHD = ['0011-live', '0011-shadow', 'DJI-live'].includes(key)
const [w, h] = crop ? roi : fullHD ? [1920, 1080] : key === '1685' ? [720, 1280] : [1280, 720]
const zone = crop ? 0.95 : fullHD ? 1 : 0.4
const filter = (crop ? 'crop=' + roi.join(':') + ',' : '') + `fps=${fps},scale=${w}:${h}`
const decoder = spawn('ffmpeg', [
  '-nostdin', '-v', 'error', '-threads', '2', '-ss', String(start), '-t', String(duration),
  '-i', 'videos/' + file, '-map', '0:v:0', '-vf', filter, '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1',
], { stdio: ['ignore', 'pipe', 'inherit'] })
const done = new Promise((resolve, reject) => {
  decoder.once('error', reject)
  decoder.once('close', code => code === 0 ? resolve() : reject(new Error('ffmpeg exit ' + code)))
})
const session = new BallotSession(6)
const frame = Buffer.alloc(w * h * 4)
const events = []
let used = 0, frames = 0, present = 0, matches = 0
async function consume() {
  for await (const chunk of decoder.stdout) {
    for (let offset = 0; offset < chunk.length;) {
      const n = chunk.copy(frame, used, offset)
      used += n
      offset += n
      if (used < frame.length) continue
      const reading = readColumns(frame, w, h, 6, zone, session.paper)
      if (reading.present) present++
      if (reading.match) matches++
      const event = session.observe(frames++ / fps, reading)
      if (event) events.push(event)
      used = 0
    }
  }
  if (used || Math.abs(frames - duration * fps) > 1) throw new Error('Incomplete window')
}
await Promise.all([done, consume()])
const last = session.finish()
if (last) events.push(last)
// Event times are relative to the beginning of the window.
console.log(JSON.stringify({ file, start, fps, mode, filter, zone, frames, present, matches, events }))
