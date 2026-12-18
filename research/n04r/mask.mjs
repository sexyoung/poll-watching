// 印出某一幀黃色遮罩的連通區，以及 proposals / smallYellowProposals 各自因哪個條件排除。
// node research/n04r/mask.mjs <影片> <秒> [輸出 png]
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { components } from '../../src/vision.ts'

const [video = 'ballot-media/web/n04r/source.mp4', second = '3.6', out] = process.argv.slice(2)
const meta = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
  'stream=width,height', '-of', 'json', video], { encoding: 'utf8' })).streams[0]
const { width, height } = meta
const data = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-ss', second, '-i', video, '-frames:v', '1',
  '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 1 << 28 })

function describe(name, mask, w, h, scale, test) {
  console.log(`== ${name} (${w}x${h}, 每格 ${scale} 像素)`)
  for (const c of components(mask, w, h)) {
    const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1
    if (c.pixels < 40) continue
    const why = test(c, bw, bh)
    console.log(`  x=${c.x0 * scale} y=${c.y0 * scale} w=${bw * scale} h=${bh * scale} pixels=${c.pixels} fill=${(c.pixels / bw / bh).toFixed(2)} → ${why || '通過形狀檢查'}`)
  }
}

// proposals()：六欄、非 compact
{
  const step = Math.max(1, Math.round(Math.max(width, height) / 600))
  const w = Math.floor(width / step), h = Math.floor(height / step)
  const mask = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * width + x) * step * 4, r = data[i], g = data[i + 1], b = data[i + 2]
    if (r >= 145 && g >= 139 && r - b > 21 && g - b > 17 && Math.abs(r - g) < 21) mask[y * w + x] = 1
  }
  describe('proposals 黃色', mask, w, h, step, (c, bw, bh) => {
    const why = []
    if (bw < 30) why.push('太窄')
    if (bh < 9) why.push('太矮')
    if (bw < bh * 1.22) why.push('不夠扁')
    if (bw > bh * 7.5) why.push('太扁')
    if (c.pixels < bw * bh * 0.46) why.push(`填滿率<0.46`)
    if (c.pixels < 270) why.push('像素<270')
    if (bw > w * 0.95) why.push('太寬')
    if (bw > bh * 3.5) why.push('六欄寬高比>3.5')
    return why.join('、')
  })
  if (out) {
    const png = Buffer.alloc(w * h * 3)
    for (let k = 0; k < w * h; k++) {
      const i = (Math.floor(k / w) * width + (k % w)) * step * 4
      for (let ch = 0; ch < 3; ch++) png[k * 3 + ch] = mask[k] ? (ch === 0 ? 255 : 0) : data[i + ch] >> 1
    }
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${w}x${h}`, '-i', 'pipe:0',
      '-vf', 'scale=iw*2:ih*2:flags=neighbor', out], { input: png })
  }
}
// smallYellowProposals()
{
  const w = width >> 1, h = height >> 1
  const mask = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * width + x) * 8, r = data[i], g = data[i + 1], b = data[i + 2]
    if (r > 134 && g > 125 && g - b > 22 && r - b > 24 && Math.abs(r - g) < 32) mask[y * w + x] = 1
  }
  describe('small 黃色', mask, w, h, 2, (c, bw, bh) => {
    const why = []
    if (bw < 28) why.push('太窄')
    if (bw > 112) why.push('太寬')
    if (bh < 13) why.push('太矮')
    if (bh > 86) why.push('太高')
    if (bw < bh) why.push('不夠扁')
    if (bw > bh * 3.1) why.push('寬高比>3.1')
    if (c.pixels < Math.max(190, bw * bh * .34)) why.push('像素不足')
    return why.join('、')
  })
}
// 票面中央的顏色抽樣
const sample = (x, y) => { const i = (y * width + x) * 4; return [data[i], data[i + 1], data[i + 2]] }
console.log('抽樣', [[230, 220], [260, 240], [200, 250], [280, 215]].map(([x, y]) => `${x},${y}=${sample(x, y)}`).join('  '))
