// 把評測樣本畫成圖：標註框（依辨識結果上色）、辨識框、座標格線，用來核對標註。
//
// 用法：node research/show-sample.mjs <樣本 id> <輸出.png> [--crop x0 y0 x1 y1] [--zoom 倍數]
//   標註框：綠 = 畫數對、橙 = 畫數錯、紅 = 漏抓、紫 = 只標待確認、藍 = 被拆開；左上角數字 = 標註的畫數
//   辨識框：細白線 = 計票、細灰線 = 待確認；多抓（不屬於任何標註）= 紅色細線
//   格線：每 10 px 一個刻度、每 50 px 藍線、每 100 px 粉紅線（樣本影像座標）
import { readFileSync, writeFileSync } from 'node:fs'
import { readUpright } from '../src/upright.ts'
import { predictedGlyphs, score } from '../src/label/sample.ts'
import { decodePng, encodePng } from './png.mjs'

const args = process.argv.slice(2)
const opt = (name, n) => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, n + 1).slice(1).map(Number) }
const crop = opt('--crop', 4)
const zoomArg = opt('--zoom', 1)
const [id, out] = args
if (!id || !out) { console.error('用法：node research/show-sample.mjs <樣本 id> <輸出.png> [--crop x0 y0 x1 y1] [--zoom 倍數]'); process.exit(1) }

const dir = new URL('../tests/eval/samples/', import.meta.url).pathname
const sample = JSON.parse(readFileSync(`${dir}${id}.json`, 'utf8'))
const main = decodePng(readFileSync(`${dir}${id}.png`))
const detail = sample.detail ? decodePng(readFileSync(`${dir}${id}.detail.png`)) : undefined
const copy = p => p && { ...p, data: new Uint8ClampedArray(p.data) }
const { reading, skew } = readUpright(copy(main).data, main.width, main.height, { maxIncomplete: 1, wholeFrame: sample.roi === null }, copy(detail))
const predicted = predictedGlyphs(reading, skew)
const sc = score(sample.glyphs, predicted, reading.total)

const [cx0, cy0, cx1, cy1] = crop ?? [0, 0, main.width, main.height]
const k = zoomArg?.[0] ?? Math.max(1, Math.floor(1400 / Math.max(cx1 - cx0, cy1 - cy0) * 10) / 10)
const pw = Math.round((cx1 - cx0) * k), ph = Math.round((cy1 - cy0) * k)
const img = new Uint8ClampedArray(pw * ph * 4)
for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
  const sx = Math.min(main.width - 1, Math.floor(cx0 + x / k)), sy = Math.min(main.height - 1, Math.floor(cy0 + y / k))
  const p = 4 * (sy * main.width + sx), o = 4 * (y * pw + x)
  img[o] = main.data[p]; img[o + 1] = main.data[p + 1]; img[o + 2] = main.data[p + 2]; img[o + 3] = 255
}
const X = v => Math.round((v - cx0) * k), Y = v => Math.round((v - cy0) * k)
const put = (x, y, c) => { if (x < 0 || y < 0 || x >= pw || y >= ph) return; const o = 4 * (y * pw + x); img[o] = c[0]; img[o + 1] = c[1]; img[o + 2] = c[2] }

// 格線與刻度
for (let g = Math.ceil(cx0 / 10) * 10; g < cx1; g += 10) {
  const c = g % 100 === 0 ? [255, 60, 200] : g % 50 === 0 ? [60, 120, 255] : null
  if (c) for (let y = 0; y < ph; y += 3) put(X(g), y, c)
  for (let y = 0; y < (g % 50 ? 6 : 12); y++) put(X(g), y, [0, 0, 0])
}
for (let g = Math.ceil(cy0 / 10) * 10; g < cy1; g += 10) {
  const c = g % 100 === 0 ? [255, 60, 200] : g % 50 === 0 ? [60, 120, 255] : null
  if (c) for (let x = 0; x < pw; x += 3) put(x, Y(g), c)
  for (let x = 0; x < (g % 50 ? 6 : 12); x++) put(x, Y(g), [0, 0, 0])
}

const rect = (b, c, t) => {
  const x0 = X(b.x0), y0 = Y(b.y0), x1 = X(b.x1), y1 = Y(b.y1)
  for (let d = 0; d < t; d++) {
    for (let x = x0 - d; x <= x1 + d; x++) { put(x, y0 - d, c); put(x, y1 + d, c) }
    for (let y = y0 - d; y <= y1 + d; y++) { put(x0 - d, y, c); put(x1 + d, y, c) }
  }
}
// 3×5 點陣數字（含負號）
const FONT = { 0: '111101101101111', 1: '010110010010111', 2: '111001111100111', 3: '111001111001111', 4: '101101111001001', 5: '111100111001111', 6: '111100111101111', 7: '111001001001001', 8: '111101111101111', 9: '111101111001111' }
const text = (s, x, y, c, z = 3) => {
  for (const [i, ch] of [...s].entries()) {
    const f = FONT[ch]
    for (let yy = -1; yy < 6; yy++) for (let xx = -1; xx < 4; xx++) for (let a = 0; a < z; a++) for (let b = 0; b < z; b++)
      put(x + (i * 4 + xx) * z + a, y + yy * z + b, f && xx >= 0 && xx < 3 && yy >= 0 && yy < 5 && f[yy * 3 + xx] === '1' ? c : [0, 0, 0])
  }
}

for (const p of predicted) if (p.valid || (p.x1 - p.x0) * (p.y1 - p.y0) >= 100) rect(p, p.valid ? [255, 255, 255] : [140, 140, 140], 1)
for (const p of sc.extras) rect(p, [255, 40, 40], 1)
const COLORS = { ok: [0, 220, 90], wrong: [255, 160, 40], missed: [255, 40, 40], uncertain: [190, 110, 255], split: [60, 190, 255] }
for (const r of sc.labels) {
  rect(r.label, COLORS[r.outcome], 2)
  text(String(r.label.count), X(r.label.x0) + 3, Y(r.label.y0) + 4, COLORS[r.outcome])
  if (r.outcome !== 'ok') text(String(r.predicted), X(r.label.x1) - 12, Y(r.label.y1) - 18, [255, 255, 255])
}
writeFileSync(out, encodePng({ data: img, width: pw, height: ph }))
const count = o => sc.labels.filter(r => r.outcome === o).length
console.log(`標註 ${sc.truth} 票 / 辨識 ${sc.total} 票；字：對 ${count('ok')}、畫數錯 ${count('wrong')}、漏抓 ${count('missed')}、待確認 ${count('uncertain')}、拆開 ${count('split')}、多抓 ${sc.extras.length}；放大 ${k} 倍`)
