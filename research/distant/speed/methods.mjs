// Study only. Same six 16x16 RGB cells and frozen ONNX scorer in each arm.
// None of these operations receives a reference label, future frame or video id.
const size = 256, stride = 3 * size
const clamp = (x, max = 1) => Math.max(0, Math.min(max, x))

export function quality(rgb) {
  const strengths = []
  for (let start = size; start < rgb.length; start += stride) {
    let edges = 0, sum = 0, sq = 0, clipped = 0
    for (let j = 0; j < size; j++) {
      const i = start + j, g = rgb[i]
      sum += g
      sq += g*g
      if (j % 16) edges += Math.abs(g - rgb[i-1])
      if (j >= 16) edges += Math.abs(g - rgb[i-16])
      if (g <= 115 || g >= 251) clipped++
    }
    const deviation = Math.sqrt(Math.max(0, sq/size - (sum/size)**2))
    // A dark stamp in one column should not decide the quality of a row.
    strengths.push(clamp((edges/240/(3+deviation) - .2)/.28) * (1-clipped/size))
  }
  strengths.sort((a,b)=>a-b)
  return (strengths[2]+strengths[3])/2
}

function signal(rgb) {
  const g = new Float32Array(size*6)
  for (let j = 0; j < 6; j++) {
    const start = stride*j + size
    let sum = 0
    for (let i = 0; i < size; i++) sum += rgb[start+i]
    for (let i = 0; i < size; i++) g[j*size+i] = rgb[start+i] - sum/size
  }
  return g
}

// The grid is already rectified by the app. Correct residual shifts up to
// two pixels. Prefer the printed edges to the centre of a possible stamp.
function register(a,b,k) {
  let best = .42, offset
  for (let dy=-2; dy<=2; dy++) for (let dx=-2; dx<=2; dx++) {
    const d = dx+dy*16
    let xy=0, xx=0, yy=0
    for (let y=2; y<14; y++) for (let x=2; x<14; x++) {
      if (x>4 && x<11 && y>4 && y<11) continue
      const i = k+y*16+x, v=a[i], w=b[i+d]
      xy+=v*w
      xx+=v*v
      yy+=w*w
    }
    const score = xy/Math.sqrt(1+xx*yy) - .025*(dx*dx+dy*dy)
    if (score > best) { best=score; offset={dx,dy,d,score} }
  }
  return offset
}

function adjust(out, current, ref, column, weight, subtract) {
  const k = column*size
  const match = register(current,ref,k)
  if (!match) return false
  const {dx,dy,d,score} = match
  const scale = weight * score
  for (let y=Math.max(0,-dy); y<Math.min(16,16-dy); y++) {
    for (let x=Math.max(0,-dx); x<Math.min(16,16-dx); x++) {
      const i = y*16+x
      const delta = scale * (subtract ? -ref[k+i+d] : ref[k+i+d]-current[k+i])
      // Preserve chroma by applying the same small brightness change to RGB.
      const diff = Math.round(Math.max(-16, Math.min(16,delta)))
      for (let t=0; t<3; t++) {
        const j = column*stride+t*size+i
        out[j] = clamp(out[j]+diff,255)
      }
    }
  }
  return true
}

export const modes = ['base','quality','print','fusion','all']

export class Trial {
  constructor(mode) {
    this.weight = mode==='quality'||mode==='all'
    this.remove = mode==='print'||mode==='all'
    this.stack = mode==='fusion'||mode==='all'
    this.print = new Float32Array(6*size)
    this.count = new Uint16Array(6)
    this.frames = []
    this.matches = 0
  }

  // Called only upon closure. Store a single high-quality row from the
  // previous lift and mask the winning column before updating the print.
  close(event) {
    if (this.remove && event?.candidate && event.start === this.start && this.sharp?.q>=.5) {
      const g = this.sharp.g
      for (let j=0; j<6; j++) {
        if (j+1 === event.candidate) continue
        const blend = 1/Math.min(12,++this.count[j])
        for (let k=j*size; k<(j+1)*size; k++) this.print[k] += blend*(g[k]-this.print[k])
      }
    }
    this.frames = []
    this.sharp = undefined
    this.start = undefined
  }

  async predict(reader,rgb,time,start) {
    if (start !== this.start) { this.close(); this.start=start }
    const q = this.weight||this.remove||this.stack ? quality(rgb) : 0
    let input = rgb
    if (this.remove||this.stack) {
      const g=signal(rgb)
      input=rgb.slice()
      if (this.stack) this.frames=this.frames.filter(f=>time>f.time && time-f.time<=.25+1e-6)
      for (let j=0; j<6; j++) {
        if (this.remove && this.count[j]>=4 && adjust(input,g,this.print,j,.7,true)) this.matches++
        if (this.stack) for (const f of this.frames) {
          if (adjust(input,g,f.g,j,.35*f.q,false)) this.matches++
        }
      }
      if (this.stack && q>.25) this.frames=[...this.frames.slice(-1),{g,q,time}]
      if (this.remove && (!this.sharp||this.sharp.q<q)) this.sharp={g,q}
    }
    const scores=await reader.predict(input)
    // Keep every frame. Only vary its contribution to top-three pooling.
    return this.weight ? scores.map(v=>v+3*(q-.5)) : scores
  }
}
