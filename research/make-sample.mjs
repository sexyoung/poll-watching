// 從影片（或照片）用 ffmpeg 擷取一張畫面，裁切、縮放成跟 App（captureFree）一樣的辨識影像，
// 存成評測樣本，標註先填入目前的辨識結果（之後在 label.html 或直接改 JSON 修正）。
// 核對標註用 research/show-sample.mjs 畫出來看。
//
// 用法：node research/make-sample.mjs <影片或照片> <秒數|-> [x y w h]
//   x y w h：原畫面中的框選範圍（像素）；省略 = 整個畫面
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, extname, relative } from 'node:path'
import { readUpright } from '../src/upright.ts'
import { predictedGlyphs } from '../src/label/sample.ts'
import { encodePng as png } from './png.mjs'

const args = process.argv.slice(2)
const [file, timeArg, ...rest] = args
if (!file || !timeArg) { console.error('用法：node research/make-sample.mjs <影片或照片> <秒數|-> [x y w h]'); process.exit(1) }
const time = timeArg === '-' ? null : Number(timeArg)

// ── 擷取原畫面（RGBA）──
const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:stream_side_data=rotation', '-of', 'json', file]).toString())
let { width: W, height: H } = probe.streams[0]
const rotation = Math.abs(probe.streams[0].side_data_list?.find(d => 'rotation' in d)?.rotation ?? 0)
if (rotation === 90 || rotation === 270) [W, H] = [H, W]
const raw = execFileSync('ffmpeg', ['-v', 'error', ...(time === null ? [] : ['-ss', String(time)]), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 1 << 30 })
if (raw.length !== W * H * 4) throw new Error(`畫面大小不符：${raw.length} ≠ ${W}×${H}×4`)
const frame = new Uint8ClampedArray(raw.buffer, raw.byteOffset, raw.length)

// ── 跟 capture.ts 相同的裁切與縮放 ──
const MAX_SIDE = 960, DETAIL_SIDE = 1920
const roi = rest.length === 4 ? { x: +rest[0], y: +rest[1], w: +rest[2], h: +rest[3] } : null
const rect = roi ?? { x: 0, y: 0, w: W, h: H }
const scale = Math.min(1, MAX_SIDE / Math.max(rect.w, rect.h))
const detailScale = Math.min(1, DETAIL_SIDE / Math.max(rect.w, rect.h))

/** 面積平均縮放（近似瀏覽器 drawImage 的高品質縮小） */
function grab(s) {
  const ow = Math.max(16, Math.round(rect.w * s)), oh = Math.max(16, Math.round(rect.h * s))
  const out = new Uint8ClampedArray(ow * oh * 4)
  const fx = rect.w / ow, fy = rect.h / oh
  for (let y = 0; y < oh; y++) {
    const sy0 = rect.y + y * fy, sy1 = sy0 + fy
    for (let x = 0; x < ow; x++) {
      const sx0 = rect.x + x * fx, sx1 = sx0 + fx
      let r = 0, g = 0, b = 0, wsum = 0
      for (let yy = Math.floor(sy0); yy < Math.ceil(sy1); yy++) {
        const wy = Math.min(yy + 1, sy1) - Math.max(yy, sy0)
        if (wy <= 0 || yy < 0 || yy >= H) continue
        for (let xx = Math.floor(sx0); xx < Math.ceil(sx1); xx++) {
          const wx = Math.min(xx + 1, sx1) - Math.max(xx, sx0)
          if (wx <= 0 || xx < 0 || xx >= W) continue
          const p = 4 * (yy * W + xx), w = wx * wy
          r += frame[p] * w; g += frame[p + 1] * w; b += frame[p + 2] * w; wsum += w
        }
      }
      const o = 4 * (y * ow + x)
      out[o] = r / wsum; out[o + 1] = g / wsum; out[o + 2] = b / wsum; out[o + 3] = 255
    }
  }
  return { data: out, width: ow, height: oh }
}
const main = grab(scale)
const detail = detailScale > 1.15 * scale ? grab(detailScale) : undefined

// ── 辨識 ──
const copy = p => p && { ...p, data: new Uint8ClampedArray(p.data) }
const { reading, skew } = readUpright(copy(main).data, main.width, main.height, { maxIncomplete: 1, wholeFrame: !roi }, copy(detail))
const predicted = predictedGlyphs(reading, skew)

// ── 存檔 ──
const name = basename(file, extname(file)).replace(/[^\w.-]+/g, '_').slice(0, 60)
const id = `${name}@${time === null ? 'img' : time.toFixed(2) + 's'}-${roi ? `${roi.x}_${roi.y}` : 'full'}`
const dir = new URL('../tests/eval/samples/', import.meta.url).pathname
mkdirSync(dir, { recursive: true })
writeFileSync(`${dir}${id}.png`, png(main))
if (detail) writeFileSync(`${dir}${id}.detail.png`, png(detail))
const round = v => Math.round(v * 10) / 10
const sample = {
  id, source: relative(new URL('..', import.meta.url).pathname, file), time, frame: { w: W, h: H }, roi,
  image: { width: main.width, height: main.height }, detail: !!detail,
  glyphs: predicted.filter(p => p.valid).map(p => ({ x0: round(p.x0), y0: round(p.y0), x1: round(p.x1), y1: round(p.y1), count: p.count })),
  note: '', createdAt: new Date().toISOString(),
}
writeFileSync(`${dir}${id}.json`, JSON.stringify(sample, null, 2) + '\n')

// 所有辨識框（含待確認；太小的雜點除外），方便人工標註時參考座標
for (const p of predicted) {
  if (!p.valid && (p.x1 - p.x0) * (p.y1 - p.y0) < 100) continue
  console.error(`${p.valid ? '計票' : '待確認'} ${p.count} 畫  [${[p.x0, p.y0, p.x1, p.y1].map(v => Math.round(v)).join(', ')}]`)
}
console.log(JSON.stringify({ id, frame: `${W}x${H}`, image: `${main.width}x${main.height}`, detail: !!detail, skewDeg: skew ? +(skew.angle * 180 / Math.PI).toFixed(1) : 0, total: reading.total, glyphs: sample.glyphs.length, uncertain: predicted.filter(p => !p.valid).length }))
