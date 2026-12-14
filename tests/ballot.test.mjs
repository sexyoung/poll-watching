import test from 'node:test'
import assert from 'node:assert/strict'
import { readBallot } from '../src/ballot.ts'

function ballot(marks, layout = true) {
  const w = 400, h = 360
  const image = new Uint8Array(w*h*4).fill(245)
  function paint(x, y, color) { image.set(color, 4*(y*w+x)) }
  for (let c=0; layout && c<4; c++) {
    const center = 80+c*80
    for (let y=140; y<158; y++) for (let x=center-3; x<=center+3; x++) paint(x,y,[35,35,35])
    for (let y=174; y<210; y++) for (let x=center-14; x<=center+14; x++) paint(x,y,[55,55,55])
  }
  // An official square seal lies outside the candidate columns.
  for (let y=110; y<145; y++) for (let x=2;x<37;x++) paint(x,y,[210,35,35])
  for (const center of marks) for (let y=85;y<=115;y++) for (let x=center-12;x<=center+12;x++) {
    const radius=Math.hypot(x-center,y-100)
    if (radius>=6 && radius<=9) paint(x,y,[200,32,48])
  }
  return readBallot(image,w,h,4)
}

test('ballot layout and circle positions govern the provisional result', () => {
  assert.equal(ballot([], false).kind,'waiting')
  assert.equal(ballot([], false).bounds, undefined)
  assert.equal(ballot([]).kind,'review')
  const box = ballot([160]).bounds
  assert.ok(box.x === 0 && box.y < 85 && box.w >= 360 && box.y + box.h === 360)
  assert.deepEqual(ballot([240]).bounds, box)
  assert.equal(ballot([160]).kind,'single')
  assert.deepEqual(ballot([160]).numbers,[2])
  assert.equal(ballot([160,240]).kind,'multiple')
  assert.equal(ballot([200]).kind,'review')
  assert.deepEqual(ballot([200]).numbers,[2,3])
})
