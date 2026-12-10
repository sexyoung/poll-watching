// 實驗：已知每個字的位置（用人工標註框），各種方法判斷「這個字幾畫」的準確率。
// 把「找字」和「數畫數」分開量，才知道瓶頸在哪一段。
//
// 交叉驗證：依來源檔分組（同一張紙的不同樣本不會同時出現在參考與測試），避免作弊。
import { readTallies } from '../src/vision.ts'
import { loadSamples } from './bench.mjs'
import { countParts } from './parts.mjs'

/** 取出字框（放寬 margin）的 RGBA 影像；有 detail 時用高解析度那張 */
export function crop({ main, detail }, box, margin = 0.2) {
  const src = detail ?? main
  const k = src.width / main.width
  const w = box.x1 - box.x0, h = box.y1 - box.y0
  const x0 = Math.max(0, Math.floor((box.x0 - margin * w) * k)), y0 = Math.max(0, Math.floor((box.y0 - margin * h) * k))
  const x1 = Math.min(src.width, Math.ceil((box.x1 + margin * w) * k)), y1 = Math.min(src.height, Math.ceil((box.y1 + margin * h) * k))
  const cw = x1 - x0, ch = y1 - y0
  const data = new Uint8ClampedArray(cw * ch * 4)
  for (let y = 0; y < ch; y++) data.set(src.data.subarray(4 * ((y0 + y) * src.width + x0), 4 * ((y0 + y) * src.width + x1)), 4 * y * cw)
  return { data, width: cw, height: ch, box: { x0: box.x0 * k - x0, y0: box.y0 * k - y0, x1: box.x1 * k - x0, y1: box.y1 * k - y0 } }
}

/** 灰階、紅色當白色（跟 vision.ts 的 binarize 同理）→ 墨跡深度 0..1，縮放到 n×n（保持比例、置中） */
export function inkPatch(img, n = 24) {
  const { data, width, height } = img
  const lum = new Float32Array(width * height)
  for (let i = 0; i < width * height; i++) {
    const p = 4 * i
    lum[i] = Math.max((77 * data[p] + 150 * data[p + 1] + 29 * data[p + 2]) >> 8, data[p])
  }
  // 用 patch 內的亮度分佈正規化：紙 = 高百分位、墨 = 低百分位
  const sorted = Float32Array.from(lum).sort()
  const paper = sorted[Math.floor(0.85 * sorted.length)], dark = sorted[Math.floor(0.02 * sorted.length)]
  const span = Math.max(20, paper - dark)
  const s = Math.max(width, height) / n
  const out = new Float32Array(n * n)
  const ox = (n * s - width) / 2, oy = (n * s - height) / 2
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let sum = 0, cnt = 0
    for (let yy = Math.floor(y * s - oy); yy < Math.ceil((y + 1) * s - oy); yy++) for (let xx = Math.floor(x * s - ox); xx < Math.ceil((x + 1) * s - ox); xx++) {
      if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue
      sum += Math.min(1, Math.max(0, (paper - lum[yy * width + xx]) / span)); cnt++
    }
    out[y * n + x] = cnt ? sum / cnt : 0
  }
  return out
}

export function glyphSet(split = null) {
  const items = []
  for (const smp of loadSamples(split)) {
    for (const g of smp.s.glyphs.filter(g => g.count > 0)) {
      const img = crop(smp, g)
      items.push({ source: smp.s.source, id: smp.s.id, count: g.count, img, patch: inkPatch(crop(smp, g, 0.08)) })
    }
  }
  return items
}

// ── 方法 ──
/** 目前的筆畫流程，只在這個字的範圍裡跑 */
function current(item) {
  const r = readTallies(item.img.data, item.img.width, item.img.height, {})
  const best = r.glyphs.filter(g => g.valid).sort((a, b) => b.count - a.count)[0]
  return best ? best.count : 0
}
function currentAny(item) {
  const r = readTallies(item.img.data, item.img.width, item.img.height, {})
  const best = r.glyphs.sort((a, b) => b.strokes.length - a.strokes.length)[0]
  return best ? Math.min(5, best.strokes.length) : 0
}

/** 「很多正字參考」：最近鄰比對（參考 = 其他來源檔的標註字） */
function knn(k) {
  return (item, refs) => {
    const d = refs.map(r => {
      let s = 0
      for (let i = 0; i < r.patch.length; i++) { const v = r.patch[i] - item.patch[i]; s += v * v }
      return { c: r.count, s }
    }).sort((a, b) => a.s - b.s).slice(0, k)
    const votes = new Map()
    for (const { c } of d) votes.set(c, (votes.get(c) ?? 0) + 1)
    return [...votes.entries()].sort((a, b) => b[1] - a[1])[0][0]
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const items = glyphSet()
  const dist = [1, 2, 3, 4, 5].map(c => `${c}畫×${items.filter(i => i.count === c).length}`).join(' ')
  console.log(`字 ${items.length}（${dist}），來源 ${new Set(items.map(i => i.source)).size} 個\n`)
  const methods = { '部件模型': it => countParts(it.img, it.img.box).count, '目前流程（只算合格字）': current, '目前流程（不管合不合格）': currentAny, '最近鄰 k=1': knn(1), '最近鄰 k=3': knn(3) }
  for (const [name, fn] of Object.entries(methods)) {
    const conf = Array.from({ length: 6 }, () => new Array(6).fill(0))
    let ok = 0
    for (const it of items) {
      const refs = items.filter(r => r.source !== it.source)
      const p = fn(it, refs)
      conf[it.count][p]++
      if (p === it.count) ok++
    }
    const perClass = [1, 2, 3, 4, 5].map(c => { const n = conf[c].reduce((a, b) => a + b, 0); return n ? `${c}:${conf[c][c]}/${n}` : '' }).join(' ')
    console.log(`${name.padEnd(20, '　')} ${(100 * ok / items.length).toFixed(1).padStart(5)}%   ${perClass}`)
  }
}
