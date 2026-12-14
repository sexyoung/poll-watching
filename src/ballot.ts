// County/city mayor ballots have a row of ordinals followed by portraits.
// Fit that row before interpreting ink in candidate coordinates.
import { components } from './vision.ts'

import type { Rect } from './geometry'

export interface BallotResult {
  bounds?: Rect
  kind: 'waiting' | 'review' | 'single' | 'multiple'
  numbers: number[]
  text: string
}
export const waiting: BallotResult = { kind: 'waiting', numbers: [], text: '請拍清楚整排號次及圈印' }
interface Anchor { x: number; y: number; height: number; width: number }
type Pixels = Uint8ClampedArray | Uint8Array

function findRow(data: Pixels, w: number, h: number, count: number) {
  const ink = new Uint8Array(w*h)
  for (let i=0; i<ink.length; i++) ink[i] = +(Math.max(data[i*4], data[i*4+1]) < 170)
  const anchors: Anchor[] = []
  for (const c of components(ink,w,h)) {
    const height=c.y1-c.y0+1, width=c.x1-c.x0+1
    if (height<8 || height>Math.min(w,h)/10 || width<2 || width>height || c.pixels<height*1.3) continue
    const x=(c.x0+c.x1)/2, y=(c.y0+c.y1)/2
    // Printed ordinals have paper immediately on both sides.
    if ([x-height,x+height].some(side => side<0 || side>=w || ink[Math.round(y)*w+Math.round(side)])) continue
    anchors.push({x,y,height,width})
  }
  const sorted=anchors.sort((a,b)=>a.x-b.x)
  let best: Anchor[] = [], bestScore=0
  for (let i=0;i<sorted.length;i++) {
    const a=sorted[i]
    if (a.width>a.height*.64) continue
    for (let j=i+1;j<sorted.length;j++) {
      const b=sorted[j], pitch=b.x-a.x
      if (pitch>a.height*9) break
      if (pitch<a.height*3 || Math.abs(b.y-a.y)>pitch*.4 || b.height<a.height*.57 || b.height>a.height*1.6) continue
      const row=[a,b]
      let next=j+1
      while (row.length<count) {
        const last=row[row.length-1], prev=row[row.length-2]
        const tx=last.x+(last.x-prev.x), ty=last.y+(last.y-prev.y)
        let nearest: Anchor | undefined, distance=pitch*.31
        while (next<sorted.length && sorted[next].x<tx+pitch*.3) {
          const c=sorted[next++], error=Math.hypot(c.x-tx,c.y-ty)
          if (error<distance && c.height>=a.height*.55 && c.height<=a.height*1.65) { nearest=c; distance=error }
        }
        if (!nearest) break
        row.push(nearest)
      }
      if (row.length!==count) continue
      let score=0
      for (const c of row) {
        let portrait=0, paper=0
        for (let dx=-.22;dx<=.22;dx+=.05) for (let dy=.28;dy<=.73;dy+=.06) {
          const x=Math.round(c.x+dx*pitch)
          const above=Math.round(c.y-dy*pitch), below=Math.round(c.y+dy*pitch)
          if (x<0||x>=w||above<0||below>=h) continue
          portrait+=ink[below*w+x]; paper+=1-ink[above*w+x]
        }
        if (portrait<7 || paper<54) { score=0; break }
        score+=Math.min(portrait,35)+paper
      }
      if (score>bestScore) { best=row; bestScore=score }
    }
  }
  return best
}

export function readBallot(data: Pixels,w: number,h: number,count: number): BallotResult {
  const row=findRow(data,w,h,count)
  if (!row.length) return waiting
  // Normalize to column widths, following perspective and the slant of the paper.
  const unit=64, top=1.22, width=count*unit, height=Math.ceil((top+2.45)*unit)
  const red=new Int16Array(width*height), mask=new Uint8Array(width*height)
  for (let x=0;x<width;x++) {
    const column=(x+.5)/unit-.5
    const k=Math.max(0,Math.min(count-2,Math.floor(column)))
    const a=row[k], b=row[k+1], dx=b.x-a.x, dy=b.y-a.y
    for (let y=0;y<height;y++) {
      const depth=y/unit-top
      const sx=Math.round(a.x+(column-k)*dx-depth*dy), sy=Math.round(a.y+(column-k)*dy+depth*dx)
      if (sx<0||sx>=w||sy<0||sy>=h) continue
      const i=4*(sy*w+sx)
      red[y*width+x]=data[i]-data[i+1]
    }
  }
  // Local paper colour matters: a faint impression on yellow paper can have
  // very little absolute red, and an entire pink ballot is redder than white.
  const offsets=[[-13,0],[13,0],[0,-13],[0,13],[-10,-10],[10,-10],[-10,10],[10,10]]
  const samples=new Int16Array(8)
  for (let y=2;y<height-2;y++) for (let x=2;x<width-2;x++) {
    const p=y*width+x
    if (red[p]<12) continue
    for (let j=0;j<8;j++) {
      const [dx,dy]=offsets[j]
      samples[j]=red[Math.min(height-1,Math.max(0,y+dy))*width+Math.min(width-1,Math.max(0,x+dx))]
    }
    samples.sort()
    if (red[p]-samples[3]>=10) mask[p]=1
  }
  const numbers=new Set<number>()
  let boundary=false, uncertain=false
  for (const c of components(mask,width,height)) {
    const bw=c.x1-c.x0+1,bh=c.y1-c.y0+1
    if (bw<6 || bh<6 || bw>28 || bh>28 || bw/bh<.6 || bw/bh>1.55) continue
    const density=c.pixels/(bw*bh)
    if (density<.18) continue
    const center=(c.x0+c.x1+1)/2/unit
    const cx=(c.x0+c.x1)/2, cy=(c.y0+c.y1)/2
    // Require ink around the circumference and a lighter interior. Solid red
    // objects and rectangular printed details alone do not identify a vote.
    let sectors=0, interior=0, empty=0
    for (let y=c.y0;y<=c.y1;y++) for (let x=c.x0;x<=c.x1;x++) {
      const nx=(x-cx)*2/bw, ny=(y-cy)*2/bh, rad=nx*nx+ny*ny
      if (rad<.5) { interior++; if (!mask[y*width+x]) empty++ }
      if (rad>.49 && rad<1.35 && mask[y*width+x]) sectors|=1<<(Math.floor((Math.atan2(ny,nx)+Math.PI)*4/Math.PI)%8)
    }
    if (sectors!==255) continue
    const crossesLine=Math.abs(center-Math.round(center)) < bw/(2*unit)+.04
    if ((empty<interior*.10 || density>.86) && !crossesLine) { uncertain=true; continue }
    numbers.add(Math.floor(center)+1)
    if (crossesLine) {
      boundary=true
      for (const n of [Math.round(center),Math.round(center)+1]) if (n>=1 && n<=count) numbers.add(n)
    }
  }
  // Close-ups may crop the paper itself. Extrapolate from the printed row,
  // including the seal margin, and clip the outline to the visible image.
  const first = row[0], last = row[count - 1]
  const dx = (last.x - first.x) / (count - 1), dy = (last.y - first.y) / (count - 1)
  const corners = [-3.1, count - 0.5].flatMap(col => [-1.22, 3.43].map(depth => ({
    x: first.x + col * dx - depth * dy,
    y: first.y + col * dy + depth * dx,
  })))
  const xs = corners.map(p => p.x), ys = corners.map(p => p.y)
  const x = Math.max(0, Math.min(...xs)), y = Math.max(0, Math.min(...ys))
  const bounds = { x, y, w: Math.min(w, Math.max(...xs)) - x, h: Math.min(h, Math.max(...ys)) - y }
  const ids=[...numbers].sort((a,b)=>a-b)
  if (boundary) return {kind:'review',bounds,numbers:ids,text:ids.join('、')+' 號附近有壓線印記，請覆核'}
  if (ids.length>1) return {kind:'multiple',bounds,numbers:ids,text:ids.join('、')+' 號有印記，疑似無效，請確認反印'}
  if (ids.length===1 && !uncertain) return {kind:'single',bounds,numbers:ids,text:ids[0]+' 號候選人・疑似有效'}
  return {kind:'review',bounds,numbers:ids,text:'圈印不清或未見圈印，請覆核'}
}
