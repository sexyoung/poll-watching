// 把分類錯的字拼成一張圖：每格 = 原圖（左）+ 二值化與找到的部件（右），上方標「真→判」。
// 用法：node research/montage.mjs 輸出.png [--all] [--true 5]
import { writeFileSync } from 'node:fs'
import { encodePng } from './png.mjs'
import { glyphSet } from './classify.mjs'
import { countParts, inkMask } from './parts.mjs'

const args = process.argv.slice(2)
const out = args[0]
const only = args.includes('--true') ? Number(args[args.indexOf('--true') + 1]) : null
const items = glyphSet().filter(it => only === null || it.count === only)
  .map(it => ({ it, r: countParts(it.img, it.img.box) }))
  .filter(({ it, r }) => args.includes('--all') || r.count !== it.count)
const CELL = 96, COLS = 6
const W = COLS * CELL * 2, H = Math.ceil(items.length / COLS) * (CELL + 14)
const img = new Uint8ClampedArray(W * H * 4).fill(40)
const put = (x, y, c) => { if (x < 0 || y < 0 || x >= W || y >= H) return; const o = 4 * (y * W + x); img[o] = c[0]; img[o + 1] = c[1]; img[o + 2] = c[2]; img[o + 3] = 255 }
const FONT = { 0: '111101101101111', 1: '010110010010111', 2: '111001111100111', 3: '111001111001111', 4: '101101111001001', 5: '111100111001111', '>': '000100010100000' }
const text = (s, x, y, c) => [...s].forEach((ch, i) => { const f = FONT[ch]; if (f) for (let yy = 0; yy < 5; yy++) for (let xx = 0; xx < 3; xx++) if (f[yy * 3 + xx] === '1') for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) put(x + (i * 4 + xx) * 2 + a, y + yy * 2 + b, c) })
const COLORS = [[255, 60, 60], [60, 200, 255], [255, 200, 0], [200, 90, 255], [60, 255, 120]]
items.forEach(({ it, r }, n) => {
  const gx = (n % COLS) * CELL * 2, gy = Math.floor(n / COLS) * (CELL + 14)
  text(`${it.count}>${r.count}`, gx + 4, gy + 2, r.count === it.count ? [120, 255, 120] : [255, 120, 120])
  const { data, width, height } = it.img
  const s = Math.min(CELL / width, CELL / height)
  const m = inkMask(it.img)
  for (let y = 0; y < CELL; y++) for (let x = 0; x < CELL; x++) {
    const sx = Math.floor(x / s), sy = Math.floor(y / s)
    if (sx >= width || sy >= height) continue
    const p = 4 * (sy * width + sx)
    put(gx + x, gy + 14 + y, [data[p], data[p + 1], data[p + 2]])
    const v = m.ink[sy * width + sx] ? 30 : 230
    put(gx + CELL + x, gy + 14 + y, [v, v, v])
  }
  ;(r.parts ?? []).forEach((p, i) => {
    if (!p) return
    for (let x = Math.floor(p.x0 * s); x <= p.x1 * s; x++) for (let y = Math.floor(p.y0 * s); y <= p.y1 * s; y++)
      if (x === Math.floor(p.x0 * s) || y === Math.floor(p.y0 * s) || x >= Math.floor(p.x1 * s) || y >= Math.floor(p.y1 * s)) put(gx + CELL + x, gy + 14 + y, COLORS[i])
  })
})
writeFileSync(out, encodePng({ data: img, width: W, height: H }))
console.log(`${items.length} 個字`)
