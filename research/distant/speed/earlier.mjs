// Replay a BALLOT_TRACE=1 run on identical frame evidence. Only substitute
// the live preview. Assert that the event boundaries and decisions agree.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BallotSession } from '../../../src/ballot-session.ts'

const names = process.argv.slice(3)
for (const name of names.length ? names : ['quick', 'late', 'phone']) {
  const path = join(process.argv[2], name)
  const run = JSON.parse(readFileSync(path + '.json'))
  assert.ok(run.rows.some(r => r.reading), 'Run live.mjs with BALLOT_TRACE=1 first')
  const session = new BallotSession(6, true, true, true)
  const events = []
  for (const row of run.rows) {
    const reading = row.reading ?? { present: false }
    if (reading.face) reading.face.pixels = Uint8Array.from(Object.values(reading.face.pixels))
    const event = session.observe(row.time, reading)
    if (event) events.push(event)
    assert.equal(session.presentationStart, row.lift)
    // Test-only access to the unchanged aggregate, evaluated on the same state.
    row.original = row.visible ? session.standardPreview() : null
    row.preview = row.visible ? session.previewCandidate() : null
  }
  const last = session.finish()
  if (last) events.push(last)
  assert.deepEqual(events, run.events.map(({ closed, ...event }) => event))
  console.log(name, run.rows.length, 'frames,', events.length, 'unchanged events')
  writeFileSync(path + '-new.json', JSON.stringify(run))
}
