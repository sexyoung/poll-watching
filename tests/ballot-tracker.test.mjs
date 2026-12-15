import test from 'node:test'
import assert from 'node:assert/strict'
import { BallotTracker } from '../src/ballot-tracker.ts'
import { BallotSession } from '../src/ballot-session.ts'
import { readColumns } from '../src/ballot-columns.ts'

function frame(shift, marks) {
  const pixels = new Uint8Array(280*180*4).fill(210)
  for (let n = 1; n <= 5; n++) {
    const cx = 32 + n*32 + shift
    for (let y = 40; y < 102; y++) for (let x = -7; x <= 7; x++) {
      const p = 4*(y*280+cx+x)
      if ((Math.abs(x)<2 && Math.abs(y-72)<=4) || y>=84) pixels.set([35,35,35],p)
      if (marks.includes(n) && Math.abs(Math.hypot(x,y-48)-4)<.8)
        pixels.set([198,194,195],p)
    }
  }
  return pixels
}

test('tracking follows moving ink through a missing row without opening another presentation', () => {
  const t = new BallotTracker()
  const session = new BallotSession(5)
  for (const time of [0,.05]) session.observe(time,{present:true, paper:'white'})
  const a = frame(0,[4]), b = frame(4,[4])
  const initial = readColumns(a,280,180,5,1,'white')
  session.observe(.1,t.update(.1,a,280,180,initial))
  a.fill(0) // the decoder can reuse its buffer
  const tracked = t.update(.15,b,280,180,{present:false})
  assert.equal(tracked.confirmation?.candidate,4)
  session.observe(.15,tracked)
  assert.deepEqual(session.finish(),{start:0,end:.1,candidate:4})
  session.observe(.2,tracked)
  assert.equal(session.finish(),null)
  assert.equal(t.update(.5,b,280,180,{present:false}).confirmation,undefined)
})

test('blank and multiply marked rows never gain a single confirmed mark', () => {
  for (const marks of [[],[2,4]]) {
    const t = new BallotTracker()
    for (let i=0; i<5; i++) {
      const a = frame(i,marks)
      const r = readColumns(a,280,180,5,1,'white')
      assert.equal(t.update(i/20,a,280,180,r).confirmation,undefined)
    }
  }
})

test('ambiguous tracks, unconfirmed paper colour and stale votes stay unresolved', () => {
  const s = new BallotSession(5)
  const evidence = candidate => ({present:true, confirmation:{candidate,hits:3,sharp:true,direct:true}})
  s.observe(0,evidence(1))
  s.observe(.05,evidence(1))
  assert.equal(s.finish().candidate,null)
  for (const time of [1,1.05]) s.observe(time,{present:true,paper:'white'})
  s.observe(1.1,evidence(2))
  s.observe(1.15,evidence(3))
  assert.equal(s.finish().candidate,null)
  s.observe(2,{present:true})
  s.observe(2.05,{present:true})
  assert.equal(s.finish().candidate,null)
})
