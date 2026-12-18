// Compare raw logits, including all abstentions, before publishing metrics.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { distantScores, readLift, selectNumber } from '../../src/distant-model.ts'

const [work, scoresFile, output] = process.argv.slice(2)
const json = (file) => JSON.parse(readFileSync(file))
const groups = json(work + '/rows.json'),
  replay = json(work + '/result.json')
const { train, held } = json(scoresFile)
const hash = createHash('sha256')
  .update(readFileSync(new URL('../../src/distant-model.json', import.meta.url)))
  .digest('hex')
assert.equal(groups.length, replay.events.length)
assert.equal(train.length, groups.length)
assert.equal(held.length, groups.length)
const validation = ['event,held,model']
let error = 0
for (const [i, group] of groups.entries()) {
  const e = replay.events[i]
  const lift = readLift(
    group.map((row) => ({
      ...row,
      scores: distantScores(Buffer.from(row.cells, 'base64')),
    })),
  )
  assert.equal(lift?.candidate ?? null, e.candidate, 'Replay mismatch #' + e.shot)
  assert.equal(selectNumber(train[i]), e.candidate, 'Training mismatch #' + e.shot)
  if (lift) {
    assert.equal(lift.best.time, e.second)
    error = Math.max(error, ...lift.scores.map((v, j) => Math.abs(v - train[i][j])))
  } else assert(train[i].every((v) => v === -100))
  validation.push([e.shot, selectNumber(held[i]) ?? '', hash.slice(0, 12)].join(','))
}
assert(error < 0.005, 'Logit mismatch ' + error)
writeFileSync(output, validation.join('\n') + '\n')
console.log(groups.length, 'events, maximum logit error', error)
