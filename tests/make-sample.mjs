// 產生一張合成的記票紙影像，供「上傳照片」或假相機測試使用。
// 用法：node tests/make-sample.mjs 輸出.png [輸出.y4m] [--notebook]
// --notebook：畫在有淺色橫線的筆記本上，底橫壓在線上
// 會在終端機印出正確答案（總票數）。
import { writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { Sheet, rng } from './synth.mjs'

const W = 960, H = 540
const notebook = process.argv.includes('--notebook')
const files = process.argv.slice(2).filter(a => !a.startsWith('--'))
const random = rng(2026)
const sheet = new Sheet(W, H, { seed: 7, gradient: 60, noise: 7 })
let expected = 0
if (notebook) for (let y = 34; y < H; y += 32) sheet.line(0, y, W - 1, y + 4, { r: 0.8, ink: 175 })
for (let row = 0; row < 4; row++) {
  if (!notebook) sheet.line(10, 20 + row * 128, W - 10, 20 + row * 128, { r: 1, ink: 110 })
  for (let col = 0; col < 9; col++) {
    if (row === 3 && col > 4) break
    const n = row < 3 || col < 4 ? 5 : 3
    expected += n
    sheet.tally(30 + col * 102, 38 + row * 128, 76, n, { r: 2.6, tilt: (random() - 0.5) * 10, wobble: 1.4, jitter: 0.035 })
  }
}

function png(data, width, height) {
  const raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = 4 * (y * width + x), q = y * (width * 3 + 1) + 1 + x * 3
    raw[q] = data[p]; raw[q + 1] = data[p + 1]; raw[q + 2] = data[p + 2]
  }
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = buf => { let c = 0xffffffff; for (const b of buf) c = table[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type, body) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(body.length)
    const tb = Buffer.concat([Buffer.from(type), body])
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(tb))
    return Buffer.concat([len, tb, c])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

const out = files[0] ?? 'sample-tally.png'
writeFileSync(out, png(sheet.data, W, H))
if (files[1]) {
  // 給 Chromium 假相機用的 Y4M（灰階）
  const y = Buffer.alloc(W * H), uv = Buffer.alloc(W * H / 2, 128)
  for (let i = 0; i < W * H; i++) y[i] = sheet.data[4 * i]
  const frame = Buffer.concat([Buffer.from('FRAME\n'), y, uv])
  writeFileSync(files[1], Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`), ...Array(10).fill(frame)]))
}
console.log(`已輸出 ${out}，正確答案：${expected} 票`)
