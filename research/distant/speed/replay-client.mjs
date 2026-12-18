import { BallotSession } from '../../../src/ballot-session.ts'
import { createRingReader } from '../../../src/ballot-rings.ts'
import { modes, Trial } from './methods.mjs'

function session() { return new BallotSession(6,true,true,true) }

export async function compare(wasm) {
  const reader = await createRingReader(new Uint8Array(await (await fetch('/rings.onnx')).arrayBuffer()),
    new URL(wasm,location.href).href)
  try {
    const {frames,rows} = await (await fetch('/inputs.json')).json()
    const samples=new Map(rows.map(r=>[r.i,Uint8Array.from(atob(r.cells),c=>c.charCodeAt(0))]))
    const tracker=session()
    // The frozen tracker does not use ring scores for lift boundaries.
    // Tag frames online, without access to future frames or event labels.
    const stream=frames.map((r,i)=>{
      const time=i/10
      const a=r??{present:false}
      const e=tracker.observe(time,a)
      const b=a.bounds
      return {a,time,start:tracker.presentationStart,closing:e?.start,
        rgb:b && b.y+b.h/2<=.55*720 ? samples.get(i) : undefined}
    })
    const run=async (mode, collection)=>{
      const exp=new Trial(mode), s=session()
      const events=[], rows=[], cost=[], closureCost=[]
      // If a new presentation starts on the very frame the previous one
      // ends, use the new raw crop first. Never reuse old temporal state.
      for(const {a,time,start,rgb,closing} of collection) {
        let reading=a
        const begin=performance.now()
        if (rgb) reading={...a,rings:await exp.predict(reader,rgb,time,start)}
        const measured=performance.now()-begin
        const e=s.observe(time,reading)
        const visible=s.hasPaper(reading)&&reading.distant!==null&&!!a.bounds
        const preview=visible?s.previewCandidate():null
        if (e) {
          if (e.start!==closing) throw Error('Lift boundaries changed')
          const beginClose=performance.now()
          if(exp.start===e.start) exp.close(e)
          closureCost.push(performance.now()-beginClose)
          events.push({...e,closed:time})
        }
        if (rgb) cost.push(measured)
        if (visible) rows.push({time,preview,lift:s.presentationStart})
      }
      const last=s.finish()
      if(last)events.push({...last,closed:null})
      return {cost,closureCost,events,rows,matches:exp.matches}
    }
    // Warm the scorer and all JS code paths before timing.
    for(const m of modes) await run(m,stream.slice(5030,5740))
    const results={}
    for(const order of [modes,[...modes].reverse()]) for(const m of order) {
      const record=await run(m,stream)
      if(results[m]) {
        if(JSON.stringify(results[m].events)!==JSON.stringify(record.events))throw Error('Nondeterministic replay')
        results[m].cost.push(...record.cost)
        results[m].closureCost.push(...record.closureCost)
      } else results[m]=record
    }
    return results
  } finally { await reader.release() }
}
