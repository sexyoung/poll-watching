// Diagnostic only. The input is an already located white ballot or a matched
// background crop. Do not interpret these scores as detections or vote numbers.
import * as ort from 'onnxruntime-web/wasm'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PATCH_WIDTH as width, PATCH_HEIGHT as height } from '../../src/ballot-proposals.ts'
const [dir, model = 'public/models/ballot-white-v2.onnx'] = process.argv.slice(2)
if (!dir) throw new Error('Usage: node research/detector/white-patches.mjs SAMPLE_DIR [MODEL]')
const samples = JSON.parse(readFileSync(join(dir, 'input.json'), 'utf8'))
const raw = readFileSync(join(dir, '0008.rgb'))
const plane = width * height
if (raw.length !== samples.length * plane * 3) throw new Error('Patch data and metadata disagree')

// Estimate paper luminance inside the proposal, excluding the context margin.
// Raise all three channels equally, preserving colour differences before clipping.
function brighten(rgb) {
  const levels = []
  for (let y = 8; y < 32; y++)
    for (let x = 8; x < 56; x++) {
      const j = y * width + x
      levels.push((rgb[j] + rgb[j + plane] + rgb[j + plane * 2]) / 3)
    }
  levels.sort((a, b) => a - b)
  const shift = Math.min(64, Math.max(0, 225 - levels[Math.floor(levels.length * 0.75)]))
  for (let j = 0; j < rgb.length; j++) rgb[j] = Math.min(255, rgb[j] + shift)
  return shift
}

ort.env.wasm.numThreads = 1
const session = await ort.InferenceSession.create(readFileSync(model), { executionProviders: ['wasm'] })
for (const mode of ['confidence', 'brightened']) {
  const values = Float32Array.from(raw)
  if (mode === 'brightened')
    samples.forEach((s, i) => {
      s.shift = brighten(values.subarray(i * 3 * plane, (i + 1) * 3 * plane))
    })
  const patches = new ort.Tensor('float32', values, [samples.length, 3, height, width])
  const { detections } = await session.run({ patches })
  const counts = { tp: 0, fp: 0, tn: 0, fn: 0 }
  for (const [i, s] of samples.entries()) {
    const score = 1 / (1 + Math.exp(-detections.data[i * 9]))
    s[mode] = score
    counts[score >= 0.9 ? (s.target ? 'tp' : 'fp') : s.target ? 'fn' : 'tn']++
  }
  console.log(mode, counts)
  patches.dispose()
  detections.dispose()
}
await session.release()
writeFileSync(join(dir, '0008.json'), JSON.stringify(samples, null, 2))
