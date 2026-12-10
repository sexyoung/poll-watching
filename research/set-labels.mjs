// 直接設定評測樣本的標註（給沒有瀏覽器時用；一般請用 label.html）。
// 用法：node research/set-labels.mjs <樣本 id> '<JSON：[[x0,y0,x1,y1,畫數], ...]>' [備註]
import { readFileSync, writeFileSync } from 'node:fs'
const [id, json, note] = process.argv.slice(2)
const path = new URL(`../tests/eval/samples/${id}.json`, import.meta.url).pathname
const sample = JSON.parse(readFileSync(path, 'utf8'))
sample.glyphs = JSON.parse(json).map(([x0, y0, x1, y1, count]) => ({ x0, y0, x1, y1, count }))
if (note !== undefined) sample.note = note
writeFileSync(path, JSON.stringify(sample, null, 2) + '\n')
console.log(`${id}：${sample.glyphs.length} 個字、${sample.glyphs.reduce((n, g) => n + g.count, 0)} 票`)
