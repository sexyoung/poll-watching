// 命令列標註輔助（給 Claude 用，沒有瀏覽器時）：
//   node research/labeler.mjs prefill <id>                 用混合法的結果預填標註
//   node research/labeler.mjs view <id> out.png [x0 y0 x1 y1] [zoom]   畫出標註框＋編號（黃 = 編號、綠 = 畫數），含座標格線
//   node research/labeler.mjs edit <id> '<ops>'             ops 以分號分隔：del 3 | set 4 5 | add x0 y0 x1 y1 n | note 文字
//   node research/labeler.mjs split <id> val|dev            標記樣本屬於驗證組或開發組
import { readFileSync, writeFileSync } from 'node:fs'
import { encodePng, decodePng } from './png.mjs'
import { loadSamples } from './bench.mjs'
import { METHODS } from './methods.mjs'

const [cmd, id, ...rest] = process.argv.slice(2)
const dir = new URL('../tests/eval/samples/', import.meta.url).pathname
const path = `${dir}${id}.json`
const sample = JSON.parse(readFileSync(path, 'utf8'))
const save = () => writeFileSync(path, JSON.stringify(sample, null, 2) + '\n')
const r1 = v => Math.round(v * 10) / 10

if (cmd === 'prefill') {
  const smp = loadSamples().find(x => x.s.id === id)
  const r = METHODS[rest[0] ?? 'hybrid'](smp.s, smp.main, smp.detail)
  sample.glyphs = r.predicted.filter(p => p.valid).map(p => ({ x0: r1(p.x0), y0: r1(p.y0), x1: r1(p.x1), y1: r1(p.y1), count: Math.min(5, p.count) }))
  save()
  console.log(`預填 ${sample.glyphs.length} 字 ${sample.glyphs.reduce((a, g) => a + g.count, 0)} 票`)
} else if (cmd === 'edit') {
  const del = []
  for (const op of rest.join(' ').split(';').map(s => s.trim()).filter(Boolean)) {
    const [k, ...a] = op.split(/\s+/)
    if (k === 'del') del.push(...a.map(Number))
    else if (k === 'set') sample.glyphs[+a[0]].count = +a[1]
    else if (k === 'add') sample.glyphs.push({ x0: +a[0], y0: +a[1], x1: +a[2], y1: +a[3], count: +a[4] })
    else if (k === 'box') Object.assign(sample.glyphs[+a[0]], { x0: +a[1], y0: +a[2], x1: +a[3], y1: +a[4] })
    else if (k === 'note') sample.note = a.join(' ')
    else throw new Error('未知指令 ' + k)
  }
  sample.glyphs = sample.glyphs.filter((_, i) => !del.includes(i))
  save()
  console.log(`${sample.glyphs.length} 字 ${sample.glyphs.reduce((a, g) => a + g.count, 0)} 票`)
} else if (cmd === 'split') {
  sample.split = rest[0]; save(); console.log(id, '→', rest[0])
} else if (cmd === 'view') {
  const [out, ...nums] = rest
  const main = decodePng(readFileSync(`${dir}${id}.png`))
  const [cx0, cy0, cx1, cy1] = nums.length >= 4 ? nums.slice(0, 4).map(Number) : [0, 0, main.width, main.height]
  const k = nums.length === 5 ? +nums[4] : nums.length === 1 ? +nums[0] : Math.max(0.5, Math.min(4, 1300 / Math.max(cx1 - cx0, cy1 - cy0)))
  const W = Math.round((cx1 - cx0) * k), H = Math.round((cy1 - cy0) * k)
  const img = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = 4 * (Math.min(main.height - 1, Math.floor(cy0 + y / k)) * main.width + Math.min(main.width - 1, Math.floor(cx0 + x / k))), o = 4 * (y * W + x)
    img[o] = main.data[p]; img[o + 1] = main.data[p + 1]; img[o + 2] = main.data[p + 2]; img[o + 3] = 255
  }
  const put = (x, y, c) => { if (x < 0 || y < 0 || x >= W || y >= H) return; const o = 4 * (y * W + x); img[o] = c[0]; img[o + 1] = c[1]; img[o + 2] = c[2] }
  for (let g = Math.ceil(cx0 / 50) * 50; g < cx1; g += 50) for (let y = 0; y < H; y += 4) put(Math.round((g - cx0) * k), y, g % 100 ? [80, 140, 255] : [255, 60, 200])
  for (let g = Math.ceil(cy0 / 50) * 50; g < cy1; g += 50) for (let x = 0; x < W; x += 4) put(x, Math.round((g - cy0) * k), g % 100 ? [80, 140, 255] : [255, 60, 200])
  const FONT = { 0: '111101101101111', 1: '010110010010111', 2: '111001111100111', 3: '111001111001111', 4: '101101111001001', 5: '111100111001111', 6: '111100111101111', 7: '111001001001001', 8: '111101111101111', 9: '111101111001111', ':': '000010000010000' }
  const text = (s, x, y, c) => [...s].forEach((ch, i) => { const f = FONT[ch]; for (let yy = -1; yy < 6; yy++) for (let xx = -1; xx < 4; xx++) for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) put(x + (i * 4 + xx) * 2 + a, y + yy * 2 + b, f && xx >= 0 && xx < 3 && yy >= 0 && yy < 5 && f[yy * 3 + xx] === '1' ? c : [0, 0, 0]) })
  sample.glyphs.forEach((g, i) => {
    const X0 = Math.round((g.x0 - cx0) * k), Y0 = Math.round((g.y0 - cy0) * k), X1 = Math.round((g.x1 - cx0) * k), Y1 = Math.round((g.y1 - cy0) * k)
    for (let x = X0; x <= X1; x++) { put(x, Y0, [0, 230, 90]); put(x, Y1, [0, 230, 90]) }
    for (let y = Y0; y <= Y1; y++) { put(X0, y, [0, 230, 90]); put(X1, y, [0, 230, 90]) }
    text(String(i), X0 + 2, Y0 + 2, [255, 230, 0])
    text(String(g.count), X1 - 8, Y1 - 12, [0, 255, 120])
  })
  writeFileSync(out, encodePng({ data: img, width: W, height: H }))
  console.log(`${sample.glyphs.length} 字 ${sample.glyphs.reduce((a, g) => a + g.count, 0)} 票；放大 ${k.toFixed(2)}`)
}
