// Run after: node tools/count-ballots.mjs <議員開票.mov> 5 > /tmp/council.json
// Compare the human-reviewed samples by time, not just array position.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const { events } = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const reviews = [
  [7,30.05,4], [17,72.05,2], [18,73.55,2], [20,79.4,5],
  [27,123.15,null], [41,226.7,1], [44,273.75,null], [49,365.85,4],
  [50,368.05,null], [58,428.35,null], [76,547.4,4], [81,594.4,null],
  [88,645.65,4], [89,676.85,3], [92,704.4,5], [95,725,4], [96,748.75,2],
]
for (const [id,time,expected] of reviews) {
  const matches = events.filter(e => e.start <= time && e.end >= time)
  assert.equal(matches.length, 1, `#${id} at ${time}s`)
  assert.equal(matches[0].candidate, expected, `#${id} at ${time}s`)
}
console.log('議員開票複核通過，12 段號次吻合，5 段待確認')
