// Verify the exported classifier in the same WebAssembly execution provider as the browser.
import * as ort from 'onnxruntime-web/wasm'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
const [dir, model = 'public/models/ballot-detector.onnx', validation = './labels.csv'] = process.argv.slice(2)
const labels = readFileSync(new URL(validation, import.meta.url), 'utf8')
  .trim()
  .split(/\r?\n/)
  .slice(1)
  .map((s) => s.split(','))
  .filter((row) => row[0] === 'validation')
ort.env.wasm.numThreads = 1
const session = await ort.InferenceSession.create(readFileSync(model), { executionProviders: ['wasm'] })
for (const video of new Set(labels.map((row) => row[1]))) {
  const boxes = JSON.parse(readFileSync(join(dir, video + '.json'), 'utf8'))
  const index = new Map(boxes.map((b, i) => [[b.n, b.tint, b.x, b.y, b.w, b.h].join(','), i]))
  const data = readFileSync(join(dir, video + '.rgb'))
  const batch = labels.filter((r) => r[1] === video)
  const input = new Float32Array(batch.length * 7680)
  batch.forEach((row, i) => {
    const id = index.get(row.slice(2, 8).join(','))
    if (id === undefined) throw new Error('Missing proposal ' + row)
    input.set(data.subarray(id * 7680, (id + 1) * 7680), i * 7680)
  })
  const patches = new ort.Tensor('float32', input, [batch.length, 3, 40, 64])
  const { detections } = await session.run({ patches })
  const counts = { tp: 0, fp: 0, tn: 0, fn: 0 }
  batch.forEach((row, i) => {
    const actual = Number(row[8])
    const positive = 1 / (1 + Math.exp(-detections.data[i * 9])) >= 0.9
    counts[positive ? (actual ? 'tp' : 'fp') : actual ? 'fn' : 'tn']++
  })
  console.log(video, counts)
  patches.dispose()
  detections.dispose()
}
await session.release()
