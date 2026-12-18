import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
import { createInkReader, InkReview } from '../../src/ballot-ink.ts'
const reader = await createInkReader(readFileSync(new URL('../../public/models/ballot-ink.onnx', import.meta.url)))
const result = {}
try {
  for await (const line of createInterface({ input: process.stdin })) {
    const { video, count, columns, target, patches } = JSON.parse(line)
    const row = new InkReview(count)
    const data = Buffer.from(patches, 'base64')
    const all = await reader.predict(
      Array.from({ length: data.length / 400 }, (_, i) => data.subarray(i * 400, i * 400 + 400)),
    )
    for (let i = 0; i < all.length; i += count) row.add(all.slice(i, i + count))
    // No known candidate is supplied to the review logic.
    const finding = row.result(null)
    const outcome = finding?.reason ?? 'none'
    const stats = ((result[video] ??= {})[target] ??= { n: 0, matched: 0 })
    stats.n++
    stats[outcome] = (stats[outcome] ?? 0) + 1
    if (
      (target === 'empty' && outcome === 'unmarked') ||
      (['one', 'same'].includes(target) && outcome === 'unclear') ||
      (target === outcome && columns.join(',') === finding.columns.join(','))
    )
      stats.matched++
  }
  console.log(JSON.stringify(result, null, 2))
} finally {
  await reader.release()
}
