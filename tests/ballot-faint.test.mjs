import test from 'node:test'
import assert from 'node:assert/strict'
import { readColumns } from '../src/ballot-columns.ts'
import { BallotSession } from '../src/ballot-session.ts'

function faintPaper(marks, color = [198,194,195], solid = false) {
  const w = 256, h = 160
  const data = new Uint8Array(w*h*4).fill(210)
  for (let n = 1; n <= 5; n++) {
    const cx = 64 + (n-1)*32
    for (let y = 40; y < 102; y++) for (let x = -7; x <= 7; x++) {
      const p = 4*(y*w+cx+x)
      if ((Math.abs(x)<2 && Math.abs(y-72)<=4) || y>=84) data.set([35,35,35],p)
      const d = Math.hypot(x,y-48)
      if (marks.includes(n) && d<=4.8 && (solid || d>=3.2)) data.set(typeof color === 'function' ? color(n) : color,p)
    }
  }
  return readColumns(data,w,h,5,1,'white')
}

test('faint marks follow the column and still require repeated observations', () => {
  for (let n = 1; n <= 5; n++) {
    const reading = faintPaper([n])
    assert.equal(reading.match?.candidate,n)
    const session = new BallotSession(5)
    session.observe(0,reading)
    assert.equal(session.candidate(),null)
    session.observe(.05,reading)
    assert.equal(session.finish().candidate,n)
  }
})

test('blank, two marks, grey printing and a solid spot stay unresolved', () => {
  for (const reading of [faintPaper([]), faintPaper([1,4]), faintPaper([2],[194,194,194]), faintPaper([3],undefined,true)]) {
    assert.equal(reading.present,true)
    assert.equal(reading.match,undefined)
  }
})

test('a stronger red stamp cannot hide a second faint one', () => {
  const ink = n => n === 1 ? [212,65,70] : [198,194,195]
  assert.equal(faintPaper([1],ink).match?.candidate,1)
  assert.equal(faintPaper([1,3],ink).match,undefined)
})
