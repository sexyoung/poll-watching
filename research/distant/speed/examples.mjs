import { readFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { readColumns } from '../../../src/ballot-columns.ts'
import { BallotTracker } from '../../../src/ballot-tracker.ts'
import { LongPaperGuide } from '../../../src/ballot-long.ts'
import { BallotSession } from '../../../src/ballot-session.ts'
import { frameSeals } from '../../../src/ballot-detector.ts'
import { createInkReader } from '../../../src/ballot-ink.ts'
import { classifyStamps } from '../../../src/stamp-model.ts'
const ink=await createInkReader(readFileSync('public/models/ballot-ink.onnx'))
async function run(file,id,start,duration){
 const spec=JSON.parse(readFileSync('research/timeline/videos.json'))[id]
 const {count,zone,crop}=spec
 const [left,top,width,height]=crop??[0,0,1920,1080]
 const guide=new LongPaperGuide(),tracker=new BallotTracker()
 const session=new BallotSession(count,!!spec.gridOnly)
 const frame=Buffer.alloc(width*height*4)
 const dec=spawn('ffmpeg',['-v','error','-threads','2','-filter_threads','1','-ss',String(start),'-i',spec.file,'-an','-t',String(duration),'-vf','fps=20,crop='+[width,height,left,top].join(':'),'-threads','1','-f','rawvideo','-pix_fmt','rgba','pipe:1'],{stdio:['ignore','pipe','inherit']})
 const done=new Promise(r=>dec.on('close',r))
 let used=0,n=0
 const events=[],rows=[]
 for await(const bytes of dec.stdout)for(let k=0;k<bytes.length;){
  const len=bytes.copy(frame,used,k)
  k+=len;used+=len
  if(used<frame.length)continue
  used=0
  const time=start+n++/20
  const then=performance.now()
  const color=spec.color||session.paper
  const seals=frameSeals(frame,width,height,count,color)
  let cells
  const classify=c=>{cells=c;return classifyStamps(c)}
  let r=readColumns(frame,width,height,count,zone,color,guide,classify,seals)
  if(cells&&r.stampScores)r.ink=await ink.predict(cells)
  r=tracker.update(time,frame,width,height,r)
  const e=session.observe(time,r)
  if(e)events.push({...e,closed:time+(performance.now()-then)/1000})
  const visible=session.hasPaper(r)&&!!r.bounds
  const preview=visible?session.previewCandidate():null
  rows.push({time,elapsed:performance.now()-then,reading:r,preview,lift:session.presentationStart,visible})
 }
 if(await done!==0)throw Error('decoder')
 const e=session.finish()
 if(e)events.push(e)
 const obj={file,width,height,start,duration,count,rows,events}
 console.log(file,n,events)
 writeFileSync(process.argv[2]+'/'+file+'.json',JSON.stringify(obj))
}
await run('near','b13',1,17)
await run('white','b10',302,42)
await ink.release()
