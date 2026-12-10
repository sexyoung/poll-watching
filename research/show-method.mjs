// 把某個方法在某個樣本上的結果畫出來：綠 = 對、橙 = 畫數錯、紅框 = 漏抓的標註、紅色細線 = 多抓（標辨識的畫數）
// 用法：node research/show-method.mjs <方法> <樣本 id 片段> 輸出.png [--crop x0 y0 x1 y1] [--zoom k]
import { writeFileSync } from 'node:fs'
import { encodePng } from './png.mjs'
import { score } from '../src/label/sample.ts'
import { loadSamples } from './bench.mjs'
import { METHODS } from './methods.mjs'
const args = process.argv.slice(2)
const opt = (n, c) => { const i = args.indexOf(n); return i < 0 ? null : args.splice(i, c + 1).slice(1).map(Number) }
const cropArg = opt('--crop', 4), zoomArg = opt('--zoom', 1)
const [name, idPart, out] = args
const smp = loadSamples().find(x => x.s.id.includes(idPart))
const copy = p => p && { ...p, data: new Uint8ClampedArray(p.data) }
const r = METHODS[name](smp.s, copy(smp.main), copy(smp.detail))
const sc = score(smp.s.glyphs, r.predicted, r.total)
const { main } = smp
const [cx0, cy0, cx1, cy1] = cropArg ?? [0, 0, main.width, main.height]
const k = zoomArg?.[0] ?? 1.5
const W = Math.round((cx1 - cx0) * k), H = Math.round((cy1 - cy0) * k)
const img = new Uint8ClampedArray(W * H * 4)
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const p = 4 * (Math.min(main.height - 1, Math.floor(cy0 + y / k)) * main.width + Math.min(main.width - 1, Math.floor(cx0 + x / k))), o = 4 * (y * W + x)
  img[o] = main.data[p]; img[o + 1] = main.data[p + 1]; img[o + 2] = main.data[p + 2]; img[o + 3] = 255
}
const put = (x, y, c) => { if (x < 0 || y < 0 || x >= W || y >= H) return; const o = 4 * (y * W + x); img[o] = c[0]; img[o + 1] = c[1]; img[o + 2] = c[2] }
const rect = (b, c, t) => { const X0 = Math.round((b.x0 - cx0) * k), Y0 = Math.round((b.y0 - cy0) * k), X1 = Math.round((b.x1 - cx0) * k), Y1 = Math.round((b.y1 - cy0) * k)
  for (let d = 0; d < t; d++) { for (let x = X0; x <= X1; x++) { put(x, Y0 - d, c); put(x, Y1 + d, c) } for (let y = Y0; y <= Y1; y++) { put(X0 - d, y, c); put(X1 + d, y, c) } } }
const FONT = { 0: '111101101101111', 1: '010110010010111', 2: '111001111100111', 3: '111001111001111', 4: '101101111001001', 5: '111100111001111' }
const text = (s, x, y, c) => [...s].forEach((ch, i) => { const f = FONT[ch]; if (f) for (let yy = 0; yy < 5; yy++) for (let xx = 0; xx < 3; xx++) if (f[yy * 3 + xx] === '1') for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) put(x + (i * 4 + xx) * 2 + a, y + yy * 2 + b, c) })
const C = { ok: [0, 220, 90], wrong: [255, 160, 40], missed: [255, 40, 40], uncertain: [190, 110, 255], split: [60, 190, 255] }
for (const l of sc.labels) rect(l.label, C[l.outcome], 2)
for (const e of sc.extras) { rect(e, [255, 0, 0], 1); text(String(e.count), Math.round((e.x0 - cx0) * k) + 2, Math.round((e.y0 - cy0) * k) + 2, [255, 0, 0]) }
writeFileSync(out, encodePng({ data: img, width: W, height: H }))
console.log(`真 ${sc.truth} / 辨 ${sc.total}，多抓 ${sc.extras.length}`)
