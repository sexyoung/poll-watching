import test from 'node:test'
import assert from 'node:assert/strict'
import { readColumns } from '../src/ballot-columns.ts'
import { BallotSession } from '../src/ballot-session.ts'

// Synthetic single-row paper with a cropped seal, separate digits and a
// sloping baseline. Put an extra red ring below the portraits as a distractor.
function strip(count, mark, paper, seal = false, shift = 0) {
  const pitch = 44, start = seal ? 144 : 24, w = start + count*pitch, h = 320
  const data = new Uint8Array(w*h*4)
  for (let i = 0; i < w*h; i++) data.set(paper, 4*i)
  function fill(x, y, width, height, rgb) {
    for (let j = y; j < y+height; j++)
      for (let i = x; i < x+width; i++) data.set(rgb, 4*(j*w+i))
  }
  const black = [40, 35, 35], red = [205, 50, 75]
  if (seal) {
    fill(12, 96, 88, 88, red)
    fill(21, 105, 70, 70, paper)
  }
  function ring(cx, cy) {
    for (let y = -8; y <= 8; y++) for (let x = -8; x <= 8; x++)
      if (Math.abs(Math.hypot(x,y) - 6) <= 1.3) fill(cx+x,cy+y,1,1,red)
  }
  for (let n = 1; n <= count; n++) {
    const x = start + (n-1)*pitch, y = 106 + n
    if (n >= 10) fill(x-6,y-5,3,11,black)
    fill(x+(n >= 10 ? 3 : -1),y-5,3,11,black)
    fill(x-9,y+14,19,23,black)
    if (mark === n) ring(x+shift,y-29)
  }
  ring(start,184)
  return (expected = count, zone = 1, paper) => readColumns(data,w,h,expected,zone,paper)
}

test('long single rows: two-digit marks, no seal, different paper colours and display zones', () => {
  for (const [n, mark, colour] of [
    [19,12,[240,240,245]], [22,21,[240,151,211]], [40,40,[231,215,130]],
  ]) {
    const read = strip(n, mark, colour)
    const result = read()
    assert.equal(result.match?.candidate, mark)
    assert.equal(result.bounds.x, 0)
    assert.equal(read(n, .25).present, false)
    assert.equal(read(n-1).match, undefined)
  }
  assert.equal(strip(19,0,[240,240,245])().match, undefined)
})

test('one candidate still needs a visible stamp and repeated evidence', () => {
  const pink = [240,151,211]
  const blank = strip(1,0,pink,true)()
  assert.equal(blank.present, true)
  assert.equal(blank.match, undefined)
  assert.equal(strip(1,1,pink,false)().present, false)
  assert.equal(strip(1,1,pink,true,13)().match, undefined)
  const marked = strip(1,1,pink,true)()
  assert.equal(marked.match?.candidate, 1)
  const session = new BallotSession(1)
  session.observe(0, blank)
  session.observe(.1, blank)
  assert.equal(session.finish().candidate, null)
  session.observe(1, marked)
  assert.equal(session.candidate(), null)
  session.observe(1.1, marked)
  assert.equal(session.finish().candidate, 1)
})

test('the first stable printed row locks its paper, even when the vote is blank', () => {
  for (const [rgb, mode] of [
    [[240,240,245], 'white'], [[240,151,211], 'pink'], [[231,215,130], 'printed-yellow'],
  ]) {
    const session = new BallotSession(19)
    const blank = strip(19,0,rgb)
    session.observe(0, blank())
    assert.equal(session.paper, undefined)
    session.observe(.05, blank())
    assert.equal(session.paper, mode)
    session.observe(1, { present: false })
    assert.equal(session.paper, mode)
    const next = strip(19,12,rgb)(19,1,session.paper)
    assert.equal(next.paper, undefined)
    assert.equal(next.match?.candidate, 12)
    assert.equal(strip(19,12,rgb)(19,1,'yellow').match, undefined)
    session.resetPaper()
    assert.equal(session.paper, undefined)
    assert.equal(session.unresolved, 1)
  }
})
