// Sequential video-only playback. One independent session per station or ballot type.
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { readColumns } from '../../src/ballot-columns.ts'
import { BallotTracker } from '../../src/ballot-tracker.ts'
import { LongPaperGuide } from '../../src/ballot-long.ts'
import { BallotSession } from '../../src/ballot-session.ts'
import { createDetector, frameSeals, withDetection } from '../../src/ballot-detector.ts'
import { createInkReader, describeInk } from '../../src/ballot-ink.ts'
import { classifyStamps } from '../../src/stamp-model.ts'
import { measureLift } from '../../src/distant-row.ts'
import { readLift } from '../../src/distant-model.ts'
import { compareRows } from '../distant/compare.mjs'
import { sampleMultiScale } from '../../src/multiscale-row.ts'
import { encodePng } from '../png.mjs'

const [id, input, dir, cached] = process.argv.slice(2)
const spec = JSON.parse(readFileSync(new URL('videos.json', import.meta.url)))[id]
const [meta] = JSON.parse(execFileSync('ffprobe', ['-v','error','-select_streams','v:0','-show_entries',
  'stream=width,height:stream_side_data=rotation','-of','json',input])).streams
let {width:w,height:h} = meta
if ((Math.abs(meta.side_data_list?.find(x=>x.rotation)?.rotation ?? 0) % 180 === 90) !== !!spec.rotate) [w,h]=[h,w]
const scale=Math.min(1,1920/Math.max(w,h))
w=Math.round(w*scale); h=Math.round(h*scale)
const fps = cached ? 10 : spec.duration < 1200 || id === 'n28' ? 20 : 10
const path = join(dir,id)
mkdirSync(path,{recursive:true})
const model = file => readFileSync(new URL('../../public/models/'+file, import.meta.url))
const detector = createDetector(async file=>model(file))
const ink = await createInkReader(model('ballot-ink.onnx'))
const frame=Buffer.alloc(w*h*4)
const events=[], trainingRows=[]
const collectScales = process.env.BALLOT_SCALE_ROWS === '1'
const scaleRows = []
function createStream(s) {
  const {count,zone,crop}=s
  const [left,top,width,height]=crop ?? [0,0,w,h]
  const pixels=crop?Buffer.alloc(width*height*4):frame
  const guide=new LongPaperGuide(),tracker=new BallotTracker()
  const detect=!s.control && !s.gridOnly && !['b07','b08','b09','b10','b11','b12','b13'].includes(id)
  const session=new BallotSession(count,detect || s.gridOnly)
  const distant = count === 6 && s.color === 'yellow' && s.raisedZone
  const compare = s.compareDistant && count === 6 && s.color === 'yellow' && !distant
    ? compareRows(width,height,zone) : undefined
  let best, rows=[]
  function save(event) {
    if (!event) return
    if (!best || best.time < event.start || best.time > event.end) throw Error('No matching screenshot '+JSON.stringify(event))
    if (distant) {
      const included = rows.filter(r=>r.time>=event.start && r.time<=event.end)
      const lift = readLift(included)
      if ((lift?.candidate ?? null) !== event.candidate) throw Error('Distant replay and live reader disagree')
      if (lift) {
        best = lift.best.image
        event.rowFrames = lift.frames
      }
      trainingRows.push(included.map(({quality,pitch,time,cells})=>({quality,pitch,time,cells})))
    }
    if (compare) event.comparison=compare.finish(event)
    const shot=String(events.length+1)
    writeFileSync(join(path,shot+'.png'),encodePng(best))
    events.push({...event,shot,second:best.time,box:best.box,station:s.station,
      issue:event.review && describeInk(event.review)})
    best=undefined
  }
  async function observe(time) {
    if(crop)for(let j=0;j<height;j++)frame.copy(pixels,j*width*4,((j+top)*w+left)*4,((j+top)*w+left+width)*4)
    const color=s.color || session.paper
    const seals=frameSeals(pixels,width,height,count,color)
    let cells, gridQuality
    const classify=(c,q)=>{cells=c;gridQuality=q;return classifyStamps(c)}
    let reading=readColumns(pixels,width,height,count,zone,color,guide,classify,seals)
    if(detect)reading=await withDetection(detector,reading,pixels,width,height,count,zone,color,classify,seals)
    if(!distant && cells && reading.stampScores)reading.ink=await ink.predict(cells)
    reading=tracker.update(time,pixels,width,height,reading)
    if (collectScales && !distant && count===6 && (!color || color==='yellow') && session.hasPaper(reading)) {
      const sample=sampleMultiScale(pixels,width,height,zone,s.raisedZone??zone,reading,cells,gridQuality)
      if (sample) scaleRows.push({time,pitch:sample.pitch,quality:sample.quality,cells:Buffer.from(sample.cells).toString('base64')})
    }
    const row = distant && session.hasPaper(reading)
      ? measureLift(pixels,width,height,zone,s.raisedZone,reading) : undefined
    save(session.observe(time,reading))
    if (distant && rows.length && (session.presentationStart===undefined || rows[0].time<session.presentationStart)) rows=[]
    if (compare && session.presentationStart === undefined) compare.reset()
    if(!session.hasPaper(reading) || session.presentationStart === undefined || time < session.presentationStart) return
    compare?.observe(time,pixels,reading)
    // If the original detector only saw a stack, keep the whole
    // presentation area for review instead of showing the tabletop.
    const a=row ? row.box : distant ? {x:0,y:0,w:width,h:Math.ceil(height*s.raisedZone)} :
      reading.bounds ?? {x:0,y:0,w:width,h:height}
    const x=Math.max(0,Math.floor(a.x-a.w*.18)),y=Math.max(0,Math.floor(a.y-a.h*.33))
    const cw=Math.min(width-x,Math.ceil(a.w*1.36)),ch=Math.min(height-y,Math.ceil(a.h*1.66))
    const score=(reading.stampScores ? 2+Math.max(0,...reading.stampScores) : 0)
      +(reading.match ? 1+Math.min(1,reading.match.quality/10) : 0)
      +(reading.detection?.confidence ?? 0)+Math.min(1,cw/width)
    if(row || !best || best.time < session.presentationStart || score>best.score) {
      const data=Buffer.alloc(cw*ch*4)
      for(let j=0;j<ch;j++)pixels.copy(data,j*cw*4,((j+y)*width+x)*4,((j+y)*width+x+cw)*4)
      best={width:cw,height:ch,data,score,time,box:[(left+a.x)/w,(top+a.y)/h,a.w/w,a.h/h]}
      if(row) rows.push({...reading.distant,time,image:best,cells:Buffer.from(row.cells).toString('base64')})
    }
  }
  return {observe,finish:()=>save(session.finish()),session}
}
const stream=createStream(spec)
const raw=join(path,'preview.tmp.mp4')
const filters=(spec.rotate?'transpose=2,':'')+'fps='+fps+',scale='+w+':'+h
const ff=spawn('ffmpeg',['-nostdin','-y','-v','error','-threads','3','-filter_complex_threads','1',
  '-i',input,'-filter_complex','[0:v:0]'+filters+',split=2[full][small];[small]fps=8,scale='+
    (w>=h?'768:-2':'-2:768')+':flags=fast_bilinear,format=yuv420p[preview]',
  '-map','[preview]','-an','-c:v','libx264','-threads','1','-g','12','-preset','ultrafast','-crf','25',raw,
  '-map','[full]','-an','-pix_fmt','rgba','-c:v','rawvideo','-threads','1','-f','rawvideo','pipe:1'],
  {stdio:['ignore','pipe','inherit']})
const done=new Promise((res,rej)=>{ff.once('error',rej);ff.once('close',res)})
let used=0,frames=0
for await(const chunk of ff.stdout) {
  for(let i=0;i<chunk.length;) {
    const len=chunk.copy(frame,used,i)
    i+=len;used+=len
    if(used!==frame.length)continue
    await stream.observe(frames/fps)
    frames++;used=0
    if(frames%(fps*15)===0)writeFileSync(join(path,'progress'),JSON.stringify([frames/fps,events.length]))
  }
}
const code=await done
if(code!==0 || !frames || used) throw Error('Decode error '+code)
stream.finish()
if (collectScales && !spec.raisedZone) writeFileSync(join(path,'scale-rows.json'),JSON.stringify(
  events.map(e=>scaleRows.filter(row=>row.time>=e.start && row.time<=e.end))))
if (trainingRows.length) writeFileSync(join(path,'rows.json'),JSON.stringify(trainingRows))
await detector.release();await ink.release()
renameSync(raw,join(path,'preview.mp4'))
const result={id,frames,fps,w,h,duration:frames/fps,events,cache:!!cached,
  mode:stream.session.paper}
writeFileSync(join(path,'result.tmp'),JSON.stringify(result))
renameSync(join(path,'result.tmp'),join(path,'result.json'))
console.log(id,frames/fps,events.length)
