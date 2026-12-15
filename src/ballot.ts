// Single-row ballots have a row of ordinals followed by portraits.
// Fit that row before interpreting ink in candidate coordinates.
import { components } from './vision.ts'
import type { Rect } from './geometry'

export const MAX_CANDIDATES = 40

export type PrintedPaper = 'printed-yellow' | 'white' | 'pink' | 'other'

export interface BallotResult {
  paper?: PrintedPaper
  // Single-frame evidence only. BallotSession requires agreement across frames.
  faint?: number[]
  blurred?: boolean
  row?: Anchor[]
  bounds?: Rect
  kind: 'waiting' | 'review' | 'single' | 'multiple'
  numbers: number[]
  text: string
}
export const waiting: BallotResult = { kind: 'waiting', numbers: [], text: '請拍清楚整排號次及圈印' }
export interface Anchor { x: number; y: number; height: number; width: number }
type Pixels = Uint8ClampedArray | Uint8Array

// Link horizontal runs instead of flood-filling each pixel of the dark background.
// Adjacent runs touching diagonally are part of the same 8-connected component.
function printedComponents(ink: Uint8Array, w: number, h: number) {
  interface Region { id: number; x0: number; x1: number; y0: number; y1: number; pixels: number; parent?: Region }
  interface Run { left: number; right: number; region: Region }
  function root(r: Region) {
    while (r.parent) r = r.parent
    return r
  }
  const regions: Region[] = []
  let previous: Run[] = []
  for (let y = 0; y < h; y++) {
    const current: Run[] = []
    const offset = y * w
    let pos = 0
    for (let x = 0; x < w;) {
      if (!ink[offset + x]) { x++; continue }
      const left = x
      while (x < w && ink[offset + x]) x++
      const right = x - 1
      while (pos < previous.length && previous[pos].right < left - 1) pos++
      let region: Region | undefined
      for (let k = pos; k < previous.length && previous[k].left <= x; k++) {
        const other = root(previous[k].region)
        if (!region) region = other
        else if (region !== other) {
          const first: Region = region.id < other.id ? region : other
          const merged: Region = first === region ? other : region
          merged.parent = first
          first.x0 = Math.min(first.x0, merged.x0)
          first.x1 = Math.max(first.x1, merged.x1)
          first.pixels += merged.pixels
          region = first
        }
      }
      if (!region) {
        region = { id: regions.length, x0: left, x1: right, y0: y, y1: y, pixels: 0 }
        regions.push(region)
      }
      region.x0 = Math.min(left, region.x0)
      region.x1 = Math.max(right, region.x1)
      region.y1 = y
      region.pixels += x - left
      current.push({left, right, region})
    }
    previous = current
  }
  return regions.filter(r => !r.parent)
}

function findRow(data: Pixels, w: number, h: number, count: number, zone: number) {
  const ink = new Uint8Array(w*h)
  for (let i=0; i<ink.length; i++) ink[i] = +(Math.max(data[i*4], data[i*4+1]) < 185)
  const anchors: Anchor[] = []
  for (const c of printedComponents(ink,w,h)) {
    const height=c.y1-c.y0+1, width=c.x1-c.x0+1
    if (height<6 || height>Math.min(w,h)/10 || width<2 || width>height || c.pixels<height*1.3) continue
    const x=(c.x0+c.x1)/2, y=(c.y0+c.y1)/2
    // Printed ordinals have paper immediately on both sides.
    if ([x-height*1.2,x+height*1.2].some(side => side<0 || side>=w || ink[Math.round(y)*w+Math.round(side)])) continue
    anchors.push({x,y,height,width})
  }
  // The two digits of a printed ordinal may be disconnected. Merge near
  // neighbours on the same baseline before measuring the column pitch.
  const sorted: Anchor[] = []
  for (const a of anchors.sort((a,b)=>a.x-b.x)) {
    const prev = sorted.at(-1)
    if (count >= 10 && prev && a.x - prev.x < prev.height &&
        Math.abs(a.y - prev.y) < prev.height * .3 && Math.abs(a.height - prev.height) < prev.height * .3) {
      const left = prev.x - prev.width / 2, right = a.x + a.width / 2
      prev.x = (left + right) / 2
      prev.y = (prev.y + a.y) / 2
      prev.width = right - left
    } else sorted.push(a)
  }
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
      const end = row[count-1]
      if ((a.y + end.y) / 2 + pitch > h * zone) continue
      const step = (end.x - a.x) / (count - 1)
      if (step < pitch * .75 || step > pitch * 1.25) continue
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
      if (score <= bestScore) continue
      // Reject partial rows or a pitch that skipped intermediate portraits.
      const extra = sorted.some(c => {
        if (c.height < a.height*.65 || c.height > a.height*1.5) return false
        const col = (c.x - a.x) / step
        if (col < -1.25 || col > count+.25 || row.includes(c)) return false
        if (Math.abs(c.y - a.y - col*(end.y-a.y)/(count-1)) > step*.24) return false
        return Math.abs(col + 1) < .24 || Math.abs(col-count) < .24 ||
          (col > 0 && col < count-1 && row.every(r => Math.abs(c.x-r.x)>step*.36))
      })
      if (!extra) { best=row; bestScore=score }
    }
  }
  return best
}

// With one candidate there is no repeated pitch. Require the square seal,
// a narrow printed ordinal to its right and a darker portrait below it.
// Only these landmarks establish geometry. The stamp is checked separately.
function singleRow(data: Pixels, w: number, h: number, zone: number) {
  const step = Math.max(2, Math.round(Math.max(w, h) / 640))
  const sw = Math.ceil(w / step), sh = Math.ceil(h / step)
  const mask = new Uint8Array(sw * sh)
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    const i = 4 * step * (y*w+x), r = data[i]
    if (r > 115 && r-data[i+1] > 85 && r-data[i+2] > 56) mask[y*sw+x] = 1
  }
  for (const seal of components(mask, sw, sh)) {
    const width = seal.x1-seal.x0+1, height = seal.y1-seal.y0+1
    const density = seal.pixels/(width*height)
    if (height < 12 || width/height < .7 || width/height > 1.35 || density < .15 || density > .7) continue
    const side = step * height, pitch = side / 2
    const cx = step*(seal.x0+seal.x1)/2, cy = step*(seal.y0+seal.y1)/2
    if (cy > zone*h) continue
    const left = Math.round(cx + .72*side), top = Math.round(cy - .62*side)
    if (top < 0 || left + .6*side >= w || top + 1.3*side >= h) continue
    const print = new Uint8Array(side*side)
    for (let y = 0; y < side; y++) for (let x = 0; x < side && left+x < w; x++) {
      const i = 4*((top+y)*w+left+x)
      print[y*side+x] = +(Math.max(data[i],data[i+1]) < 185)
    }
    for (const digit of components(print, side, side)) {
      const dh = digit.y1-digit.y0+1, dw = digit.x1-digit.x0+1
      if (dh < pitch*.17 || dh > pitch*.4 || dw > dh*.72 || digit.pixels < dh*1.15) continue
      const x = left+(digit.x0+digit.x1)/2, y = top+(digit.y0+digit.y1)/2
      if (x-cx > side*1.34 || y > cy-.06*side) continue
      const slope = (y + pitch*.76 - cy)/(x-cx)
      if (Math.abs(slope) > .32) continue
      let portrait = 0
      for (let a = -.2; a <= .2; a += .05) for (let b = .35; b < .9; b += .05) {
        const xx = Math.round(x+pitch*(a-b*slope)), yy = Math.round(y+pitch*b)
        if (xx >= 0 && xx < w && yy >= 0 && yy < h && data[4*(yy*w+xx)] < 175) portrait++
      }
      if (portrait < 12) continue
      const anchor = { x, y, height: dh, width: dw }
      // The second point supplies a local axis only; it isn't a candidate.
      return [anchor, { ...anchor, x: x+pitch, y: y+pitch*slope }]
    }
  }
  return []
}

// Sample the paper beside the printed numbers, avoiding portraits and the seal.
function printedPaper(data: Pixels, w: number, h: number, row: Anchor[], count: number): PrintedPaper | undefined {
  const reds: number[] = [], blues: number[] = []
  for (let n = 0; n < count; n++) {
    const a = row[n]
    for (const side of [-1.2, 1.2]) {
      const x = Math.round(a.x + side * a.height), y = Math.round(a.y)
      if (x < 0 || x >= w || y < 0 || y >= h) continue
      const i = 4 * (y * w + x)
      const r = data[i], g = data[i + 1], b = data[i + 2]
      if (Math.max(r, g) < 185) continue
      reds.push(r - g)
      blues.push(b - g)
    }
  }
  if (reds.length < count) return
  const mid = reds.length >> 1
  const red = reds.sort((a,b) => a-b)[mid], blue = blues.sort((a,b) => a-b)[mid]
  if (red > 32) return 'pink'
  if (blue < -36) return 'printed-yellow'
  return Math.abs(red) < 25 && Math.abs(blue) < 25 ? 'white' : 'other'
}

// On small white ballots motion blur can merge the diagonal and the rim.
// Compare two inner samples per direction with the surrounding paper.
// Keep these weaker observations separate from the sharp ring detector.
export function blurredStampScores(data: Pixels, w: number, h: number, row: Anchor[], pitch: number) {
  const radius = Math.round(pitch * .13)
  const margin = 2 * radius
  const offsets: number[] = []
  for (const r of [radius * 1.7, radius * .8, radius * .45]) {
    for (let k = 0; k < 8; k++) {
      const angle = k * Math.PI / 4
      offsets.push(4 * (Math.round(Math.cos(angle) * r) + w * Math.round(Math.sin(angle) * r)))
    }
  }
  const reach = Math.round(.27 * pitch)
  return row.map(({ x, y }, n) => {
    const i = Math.min(n, row.length - 2)
    const dx = row[i+1].x - row[i].x, dy = row[i+1].y - row[i].y
    let best = 0
    for (let depth = .52; depth <= .96; depth += 1 / pitch) {
      const cy = Math.round(y - depth * dx), cx = Math.round(x + depth * dy)
      if (cy < margin || cy >= h - margin) continue
      search: for (let u = Math.max(margin, cx - reach); u <= Math.min(w - margin - 1, cx + reach); u++) {
        const p = (cy * w + u) * 4
        let red = 0, contrast = 0, support = 0, colour = 0
        let varied = false, low = 255, high = 0, paperMin = 255, paperMax = 0
        for (let k = 0; k < 8; k++) {
          const a = p + offsets[k], b = p + offsets[k+8], c = p + offsets[k+16]
          const paper = data[a+1], rim = data[b+1], inner = data[c+1]
          paperMin = Math.min(paperMin, paper)
          paperMax = Math.max(paperMax, paper)
          if (paper < 150 || paperMax - paperMin > 22 ||
              Math.abs(data[a] - paper) > 28 || Math.abs(data[a+2] - paper) > 32) continue search
          const diff = paper - (rim + inner) / 2
          if (diff >= 2) support++
          else if (k - support >= 2) continue search
          contrast += Math.min(24, Math.max(-8, diff))
          red += Math.min(14, (data[b]-rim + data[c]-inner) / 2 - (data[a]-paper))
          colour += Math.abs(data[b]-rim) + Math.abs(data[c]-inner)
          if (high > low && inner !== low && inner !== high) varied = true
          low = Math.min(low, inner)
          high = Math.max(high, inner)
        }
        // Reject flat fills, grey rules and abrupt edges. A red tint helps,
        // but compression can leave much more luminance than chroma detail.
        if (!varied || colour < 10 || high - low < 2 || high - low > 35 || contrast < 28) continue
        best = Math.max(best, contrast / 8 + Math.min(2, Math.max(0, red / 16)))
      }
    }
    return Math.min(20, best * 2.25)
  })
}

// A pale stamp may be nearly grey after compression. Look for ink around
// a small circle relative to paper just outside it, away from printed rules.
export function faintScores(data: Pixels, w: number, h: number, row: Anchor[]) {
  const scores: number[] = []
  const pitch = (row[row.length - 1].x - row[0].x) / (row.length - 1)
  if (pitch < 20 || pitch > 64) return
  const margin = Math.ceil(pitch * .3)
  const rings: number[][] = []
  for (let rad = Math.round(pitch * .11); rad <= pitch * .17; rad++) {
    const ring: number[] = []
    for (let k = 0; k < 8; k++) {
      const u = Math.cos(k * Math.PI / 4), v = Math.sin(k * Math.PI / 4)
      for (const r of [rad * 1.67, rad]) ring.push((Math.round(v * r) * w + Math.round(u * r)) * 4)
    }
    rings.push(ring)
  }
  for (let n = 0; n < row.length; n++) {
    const a = row[Math.min(n, row.length - 2)], b = row[Math.min(n + 1, row.length - 1)]
    const dx = b.x - a.x, dy = b.y - a.y
    let best = 0
    for (const ring of rings) {
      for (let depth = .47; depth <= .97; depth += 1 / pitch) {
        const cy = Math.round(row[n].y - depth * dx)
        const cx = Math.round(row[n].x + depth * dy)
        if (cy < margin || cy >= h - margin) continue
        const left = Math.max(margin, Math.round(cx - pitch * .22))
        const right = Math.min(w - margin - 1, cx + pitch * .22)
        for (let x = left; x <= right; x++) {
          const p = (cy * w + x) * 4
          let weak = 100, second = 100, total = 0, red = 0, paper = 0
          for (let k = 0; k < 16; k += 2) {
            const outside = p + ring[k], inside = p + ring[k + 1]
            const g = data[outside + 1]
            if (g < 168 || Math.abs(data[outside] - g) > 25 || Math.abs(data[outside + 2] - g) > 30) {
              total = 0
              break
            }
            const contrast = g - data[inside + 1]
            red += data[inside] - data[inside + 1] - (data[outside] - g)
            paper += g
            total += Math.min(25, contrast)
            if (contrast < weak) { second = weak; weak = contrast }
            else if (contrast < second) second = contrast
            if (second < 2) break
          }
          if (second < 2 || total <= 0 || red < 6 || paper / 8 - data[p + 1] > 30) continue
          // The diagonal stroke can cross the centre. Look for paper on either side
          // of it so a uniformly filled spot cannot qualify as a faint ring.
          const inner = Math.max(data[p+1], data[p-3], data[p+5], data[p+1-4*w], data[p+1+4*w])
          if (inner < (paper - total) / 8 + 2) continue
          best = Math.max(best, total / 8 + Math.min(8, red / 8))
        }
      }
    }
    scores.push(best)
  }
  return scores
}

export function readBallot(data: Pixels,w: number,h: number,count: number, zone = 1, detectPaper = false): BallotResult {
  if (!Number.isInteger(count) || count < 1 || count > MAX_CANDIDATES) return waiting
  const row=count === 1 ? singleRow(data,w,h,zone) : findRow(data,w,h,count,zone)
  if (!row.length) return waiting
  // Normalize to column widths, following perspective and the slant of the paper.
  const unit=64, top=1.22, width=count*unit, height=Math.ceil((top-.17)*unit)
  // Limit ink detection to the box above the ordinal. Hands, faces and
  // party symbols below the row must not count as a second stamp.
  const red=new Int16Array(width*height), mask=new Uint8Array(width*height)
  for (let x=0;x<width;x++) {
    const column=(x+.5)/unit-.5
    const k=Math.max(0,Math.min(row.length-2,Math.floor(column)))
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
    if (red[p]<5) continue
    for (let j=0;j<8;j++) {
      const [dx,dy]=offsets[j]
      samples[j]=red[Math.min(height-1,Math.max(0,y+dy))*width+Math.min(width-1,Math.max(0,x+dx))]
    }
    samples.sort()
    if (red[p]-samples[3]>=12) mask[p]=1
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
    // Single-column coordinates are extrapolated from the seal. Near the
    // paper edge the colour transition can resemble a small closed stamp.
    if (count === 1 && (cx < unit*.25 || cx > unit*.75 || cy < unit*.2)) {
      uncertain = true
      continue
    }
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
  const first = row[0], last = row[row.length - 1]
  const dx = (last.x - first.x) / (row.length - 1), dy = (last.y - first.y) / (row.length - 1)
  const corners = [-3.1, count - 0.5].flatMap(col => [-1.22, 3.43].map(depth => ({
    x: first.x + col * dx - depth * dy,
    y: first.y + col * dy + depth * dx,
  })))
  const xs = corners.map(p => p.x), ys = corners.map(p => p.y)
  const x = Math.max(0, Math.min(...xs)), y = Math.max(0, Math.min(...ys))
  const bounds = { x, y, w: Math.min(w, Math.max(...xs)) - x, h: Math.min(h, Math.max(...ys)) - y }
  const ids=[...numbers].sort((a,b)=>a-b)
  const paper = detectPaper ? printedPaper(data, w, h, row, count) : undefined
  if (boundary) return {kind:'review',paper,bounds,numbers:ids,text:ids.join('、')+' 號附近有壓線印記，請覆核'}
  if (ids.length>1) return {kind:'multiple',paper,bounds,numbers:ids,text:ids.join('、')+' 號有印記，疑似無效，請確認反印'}
  const faint = !uncertain && count > 1 ? faintScores(data, w, h, row) : undefined
  if (ids.length && faint?.some((score, i) => i + 1 !== ids[0] && score > 8))
    return {kind:'review',paper,bounds,numbers:ids,text:'其他欄位疑似有淡印，請覆核'}
  if (ids.length===1 && !uncertain) return {kind:'single',paper,bounds,numbers:ids,text:ids[0]+' 號候選人・疑似有效'}
  const track = !ids.length && faint && dx <= 40 ? row : undefined
  if (!ids.length && faint && Math.max(...faint) <= 8) {
    const pitch = (last.x - first.x) / (row.length - 1)
    if (pitch <= 40) {
      const scores = blurredStampScores(data, w, h, row, pitch)
      return {kind:'review',paper,bounds,row:track,faint:scores,blurred:true,numbers:ids,text:'圈印模糊，請覆核'}
    }
  }
  return {kind:'review',paper,bounds,row:track,faint,numbers:ids,text:'圈印不清或未見圈印，請覆核'}
}
