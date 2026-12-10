// 獨立的正字偵測器（不用 App 的候選）：
// 1. 整張圖二值化（紅色當白色）→ 多角度直線偵測，得到所有橫畫、豎畫
// 2. 每條橫畫都當「上橫」試一次（部件模型 fromTop），得到一個字的假設
// 3. 假設依可信度排序，貪婪地挑選：同一畫不能屬於兩個字
// 4. 過濾：大小要跟一般的字一致、墨色不能是紅的、沒被部件解釋的墨跡不能太多、1～2 畫要有鄰居佐證
import { binarize } from '../src/vision.ts'
import { lines, fromTop } from './parts.mjs'

/** 筆畫粗細：墨跡在橫、豎兩個方向的連續長度，取較短那個方向的中位數（筆畫的橫截面） */
function runMedian(ink, width, height) {
  const hist = new Float64Array(64)
  for (let y = 0; y < height; y++) { let r = 0; for (let x = 0; x <= width; x++) { if (x < width && ink[y * width + x]) r++; else { if (r) hist[Math.min(r, 63)]++; r = 0 } } }
  for (let x = 0; x < width; x++) { let r = 0; for (let y = 0; y <= height; y++) { if (y < height && ink[y * width + x]) r++; else { if (r) hist[Math.min(r, 63)]++; r = 0 } } }
  const total = hist.reduce((a, b) => a + b, 0)
  let acc = 0
  for (let i = 1; i < 64; i++) { acc += hist[i]; if (acc >= total / 2) return Math.max(1.5, i) }
  return 2
}
const median = a => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0 }

export function detect(img, opts = {}) {
  const { data, width, height } = img
  const { ink } = binarize(data, width, height, true)
  const t = opts.t ?? runMedian(ink, width, height)
  const m = { ink, width, height, t }
  const minLen = Math.max(6, Math.round((opts.minLenT ?? 3.5) * t))
  const H = lines(m, 'h', minLen), V = lines(m, 'v', minLen)

  // 第一輪：所有橫畫當上橫，找出完整正字，估計字的大小 S
  const hyp = top => ({ top, ...fromTop(top, H, V, t) })
  let all = H.map(hyp)
  // 只用「像真的正字」的完整字估計大小：墨色不紅、幾乎沒有多餘墨跡（印刷小字會被排除）
  const fulls = all.filter(h => h.count === 5 && redness(data, ink, width, h.parts) <= (opts.maxRed ?? 20) &&
    unexplained(ink, width, h.parts, t) <= 0.15)
  const S = opts.S ?? (fulls.length ? median(fulls.map(h => h.L)) : median(all.filter(h => h.count >= 2).map(h => h.L)))
  if (!S) return { glyphs: [], S: 0, t }

  // 只留長度合理的筆畫（格線、長底線排除），重新建立假設
  const maxLen = (opts.maxLenRatio ?? 2.2) * S
  const H2 = H.filter(h => h.len <= maxLen), V2 = V.filter(v => v.len <= maxLen)
  all = H2.filter(h => h.len >= 0.4 * S && h.len <= 1.8 * S).map(top => ({ top, ...fromTop(top, H2, V2, t) }))

  const boxOf = parts => {
    const ps = parts.filter(Boolean)
    return { x0: Math.min(...ps.map(p => p.x0)), y0: Math.min(...ps.map(p => p.y0)), x1: Math.max(...ps.map(p => p.x1)), y1: Math.max(...ps.map(p => p.y1)) }
  }
  const cands = []
  for (const h of all) {
    if (!h.count) continue
    const box = boxOf(h.parts)
    const w = box.x1 - box.x0 + 1, hh = box.y1 - box.y0 + 1
    // 大小
    if (h.count >= 3 && (hh < 0.5 * S || hh > 1.9 * S || w > 2 * S)) continue
    if (h.count <= 2 && (h.L < 0.5 * S || h.L > 1.7 * S)) continue
    // 墨色
    const red = redness(data, ink, width, h.parts)
    if (red > (opts.maxRed ?? 20)) continue
    // 沒被部件解釋的墨跡
    const extra = unexplained(ink, width, h.parts, t)
    if (extra > (opts.maxExtra ?? 0.3)) continue
    cands.push({ ...box, count: h.count, parts: h.parts, extra, red, valid: true })
  }
  // 可信度：畫數多的優先，其次未解釋墨跡少的
  cands.sort((a, b) => b.count - a.count || a.extra - b.extra)
  const used = new Set(), chosen = []
  for (const c of cands) {
    if (c.parts.some(p => p && used.has(p))) continue
    // 跟已選的字框重疊太多也不要（同一個字的不同解釋）
    if (chosen.some(k => overlap(k, c) > 0.4 * area(c))) continue
    c.parts.forEach(p => p && used.add(p))
    chosen.push(c)
  }
  // 1～2 畫要有鄰居佐證：同欄上下或同列左右有 3 畫以上的字（畫面上完全沒有 3 畫以上的字時不檢查）
  let glyphs = chosen
  if (opts.context !== false && chosen.some(c => c.count >= 3)) {
    const cen = f => ({ x: (f.x0 + f.x1) / 2, y: (f.y0 + f.y1) / 2 })
    glyphs = chosen.filter(f => f.count >= 3 || chosen.some(g => {
      if (g.count < 3) return false
      const a = cen(f), b = cen(g)
      return (Math.abs(a.x - b.x) <= 0.7 * S && Math.abs(a.y - b.y) <= 2.6 * S) ||
        (Math.abs(a.y - b.y) <= 0.6 * S && Math.abs(a.x - b.x) <= 3.2 * S)
    }))
  }
  return { glyphs, S, t, H: H2, V: V2 }
}

const area = b => (b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1)
const overlap = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + 1) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) + 1)

function redness(data, ink, width, parts) {
  let sum = 0, n = 0
  for (const p of parts) if (p) for (let y = p.y0; y <= p.y1; y++) for (let x = p.x0; x <= p.x1; x++) {
    const i = y * width + x
    if (!ink[i]) continue
    sum += data[4 * i] - (data[4 * i + 1] + data[4 * i + 2]) / 2; n++
  }
  return n ? sum / n : 0
}

function unexplained(ink, width, parts, t) {
  const ps = parts.filter(Boolean)
  const x0 = Math.min(...ps.map(p => p.x0)), y0 = Math.min(...ps.map(p => p.y0))
  const x1 = Math.max(...ps.map(p => p.x1)), y1 = Math.max(...ps.map(p => p.y1))
  const pad = Math.max(2, Math.round(1.2 * t))
  let all = 0, extra = 0
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (!ink[y * width + x]) continue
    all++
    if (!ps.some(p => x >= p.x0 - pad && x <= p.x1 + pad && y >= p.y0 - pad && y <= p.y1 + pad)) extra++
  }
  return all ? extra / all : 0
}
