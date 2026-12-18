// Verify the exported TypeScript reader on all collected rows. No reference
// numbers are read here. The third recording was never loaded by training.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { readLift, selectNumber, supplement } from '../../src/distant-model.ts'
import { multiScaleScores } from '../../src/multiscale-model.ts'

const [work, logits, previous, output] = process.argv.slice(2)
const json = (file) => JSON.parse(readFileSync(file))
const hash = createHash('sha256')
  .update(readFileSync(new URL('../../src/multiscale-model.json', import.meta.url)))
  .digest('hex')
  .slice(0, 12)
const { replay, held, blocks } = json(logits)
const far = json(previous)
const baseline = readFileSync(new URL('./validation.csv', import.meta.url), 'utf8')
  .trim()
  .split('\n')
  .slice(1)
const lines = ['film,event,start,end,rows,replay,held,fold,model,alone,base']
let index = 0,
  error = 0
for (const key of ['n05', 'n14', 'b15']) {
  const { events } = json(join(work, key, 'result.json'))
  const narrow = key === 'n05'
  const groups = json(join(work, key, narrow ? 'rows.json' : 'scale-rows.json'))
  assert.equal(groups.length, events.length)
  let measured = 0,
    elapsed = 0
  for (const [i, group] of groups.entries()) {
    const e = events[i]
    const rows = group.map((r) => {
      assert(r.time >= e.start && r.time <= e.end)
      const cells = Buffer.from(r.cells, 'base64')
      const t = performance.now()
      const scores = multiScaleScores(cells)
      elapsed += performance.now() - t
      measured++
      return { ...r, scores }
    })
    const lift = readLift(rows)
    const prediction = lift?.candidate ?? null
    const frames = lift?.frames ?? 0
    const combined =
      e.candidate ?? (lift ? supplement(lift.scores, frames, narrow ? far.train[i] : undefined) : null)
    let validation = null,
      fold = null,
      alone = prediction,
      base = e.candidate
    if (key !== 'b15') {
      assert.equal(prediction, selectNumber(replay[index]), 'Prediction mismatch ' + key + ' #' + e.shot)
      if (lift) error = Math.max(error, ...lift.scores.map((s, j) => Math.abs(s - replay[index][j])))
      else assert(replay[index].every((v) => v === -100))
      // Use the same held block for BOTH readers. Mixing an in-sample
      // baseline with held logits would leak labels into the result.
      if (narrow) {
        base = selectNumber(far.held[i])
        const [id, original] = baseline[i].split(',')
        assert.equal(id, e.shot)
        assert.equal(String(base ?? ''), original)
        assert.equal(selectNumber(far.train[i]), e.candidate)
        assert.equal(blocks[index], Math.floor((i * 5) / events.length))
      }
      alone = selectNumber(held[index])
      validation = base ?? supplement(held[index], frames, narrow ? far.held[i] : undefined)
      fold = blocks[index] + 1
      index++
    }
    lines.push(
      [key, e.shot, e.start, e.end, group.length, combined, validation, fold, hash, alone, base].join(','),
    )
  }
  console.log(
    key,
    events.length,
    'events',
    measured,
    'sampled rows, mean scoring ms per row',
    (elapsed / measured).toFixed(3),
  )
}
assert.equal(index, replay.length)
assert.equal(index, held.length)
assert.equal(index, blocks.length)
assert(error < 0.005, 'Unexpected logit difference ' + error)
console.log(hash, 'max logit difference', error)
writeFileSync(output, lines.join('\n') + '\n')
