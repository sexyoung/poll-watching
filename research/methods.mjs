// 研究用的辨識方法集合。baseline 跟 App（worker.ts）完全一樣；其他是對照實驗。
import { readUpright } from '../src/upright.ts'
import { readTallies } from '../src/vision.ts'
import { predictedGlyphs } from '../src/label/sample.ts'

const app = (opts = {}) => (s, main, detail) => {
  const { reading, skew } = readUpright(main.data, main.width, main.height, { maxIncomplete: 1, wholeFrame: s.roi === null, ...opts }, opts.noDetail ? undefined : detail)
  return { total: reading.total, predicted: predictedGlyphs(reading, skew) }
}

/** 不經過判斷：所有字框都當成計票（看「找得到字」的上限，以及畫數本身數得準不準） */
const acceptAll = inner => (s, main, detail) => {
  const r = inner(s, main, detail)
  const predicted = r.predicted.map(p => ({ ...p, valid: p.count >= 1 && p.count <= 5 }))
  return { total: predicted.filter(p => p.valid).reduce((a, p) => a + p.count, 0), predicted }
}

export const METHODS = {
  baseline: app(),
  'no-maxIncomplete': app({ maxIncomplete: Infinity }),
  'no-detail': app({ noDetail: true }),
  'tallies-only': (s, main) => {
    const r = readTallies(main.data, main.width, main.height, { maxIncomplete: Infinity })
    return { total: r.total, predicted: predictedGlyphs(r, null) }
  },
  'accept-all(1..5)': acceptAll(app({ maxIncomplete: Infinity })),
}

// ── 混合法：用目前流程找候選位置（含待確認），每個候選用部件模型重新數畫數 ──
import { countParts } from './parts.mjs'
import { crop } from './classify.mjs'

const median = a => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0 }

export function hybrid(opts = {}) {
  return (s, main, detail) => {
    const { reading, skew } = readUpright(main.data, main.width, main.height, { maxIncomplete: Infinity, wholeFrame: s.roi === null }, detail)
    const cands = predictedGlyphs(reading, skew).filter(p => p.x1 - p.x0 >= 3 || p.y1 - p.y0 >= 3)
    // 字的大小：合格完整字的中位數；沒有就用所有候選框的中位數
    const full = cands.filter(p => p.valid && p.count === 5)
    const S = median((full.length >= 2 ? full : cands).map(p => Math.max(p.x1 - p.x0, p.y1 - p.y0)))
    if (!S) return { total: 0, predicted: [] }
    const found = []
    for (const p of cands) {
      const cx = (p.x0 + p.x1) / 2, cy = (p.y0 + p.y1) / 2
      // 以候選框為中心、比一個字大一點的範圍
      const region = { x0: cx - 0.6 * S, y0: cy - 0.6 * S, x1: cx + 0.6 * S, y1: cy + 0.6 * S }
      const img = crop({ main, detail }, region, opts.margin ?? 0.15)
      const r = countParts(img, img.box)
      if (!r.count || r.unexplained > (opts.maxExtra ?? 0.2)) continue
      const k = img.width / (region.x1 - region.x0) / (1 + 2 * (opts.margin ?? 0.15)) // crop 像素 / main 像素（近似）
      const ox = region.x0 - (opts.margin ?? 0.15) * (region.x1 - region.x0), oy = region.y0 - (opts.margin ?? 0.15) * (region.y1 - region.y0)
      const ps = r.parts.filter(Boolean)
      const box = {
        x0: Math.max(0, ox) + Math.min(...ps.map(q => q.x0)) / k, y0: Math.max(0, oy) + Math.min(...ps.map(q => q.y0)) / k,
        x1: Math.max(0, ox) + Math.max(...ps.map(q => q.x1)) / k, y1: Math.max(0, oy) + Math.max(...ps.map(q => q.y1)) / k,
      }
      const size = Math.max(box.x1 - box.x0, box.y1 - box.y0)
      if (opts.gates !== false) {
        // 大小要跟一般的字差不多（頁首印刷字較小）
        if (size < (r.count >= 3 ? 0.6 : 0.45) * S || size > 1.7 * S) continue
        // 墨色：紅色印刷（R 明顯比 G、B 高）不是筆跡
        if (redness(img, r) > (opts.maxRed ?? 18)) continue
      } else if (r.count === 1 && box.x1 - box.x0 < 0.55 * S) continue
      found.push({ ...box, count: r.count, valid: true })
    }
    // 重疊的取畫數多的（同一個字被多個候選找到）
    found.sort((a, b) => b.count - a.count || (b.x1 - b.x0) - (a.x1 - a.x0))
    const kept = []
    for (const f of found) {
      const cx = (f.x0 + f.x1) / 2, cy = (f.y0 + f.y1) / 2
      if (kept.some(k => cx >= k.x0 && cx <= k.x1 && cy >= k.y0 && cy <= k.y1)) continue
      if (kept.some(k => { const kx = (k.x0 + k.x1) / 2, ky = (k.y0 + k.y1) / 2; return kx >= f.x0 && kx <= f.x1 && ky >= f.y0 && ky <= f.y1 })) continue
      kept.push(f)
    }
    // 1～2 畫的字要有鄰居佐證：同一欄上下、或同一列左右，有 3 畫以上的字
    let final = kept
    if (opts.gates !== false && kept.some(f => f.count >= 3)) {
      const c = f => ({ x: (f.x0 + f.x1) / 2, y: (f.y0 + f.y1) / 2 })
      final = kept.filter(f => f.count >= 3 || kept.some(g => {
        if (g.count < 3) return false
        const a = c(f), b = c(g)
        return (Math.abs(a.x - b.x) <= 0.6 * S && Math.abs(a.y - b.y) <= 2.3 * S) ||
          (Math.abs(a.y - b.y) <= 0.5 * S && Math.abs(a.x - b.x) <= 2.6 * S)
      }))
    }
    return { total: final.reduce((a, f) => a + f.count, 0), predicted: final }
  }
}

/** 部件上墨跡的平均「偏紅程度」：R − (G+B)/2 */
function redness(img, r) {
  const { mask } = r, { data, width } = img
  let sum = 0, n = 0
  for (const p of r.parts.filter(Boolean)) for (let y = p.y0; y <= p.y1; y++) for (let x = p.x0; x <= p.x1; x++) {
    const i = y * width + x
    if (!mask.ink[i]) continue
    sum += data[4 * i] - (data[4 * i + 1] + data[4 * i + 2]) / 2; n++
  }
  return n ? sum / n : 0
}
METHODS.hybrid = hybrid()
METHODS['hybrid(no-gates)'] = hybrid({ gates: false })

// ── 獨立偵測器（detect.mjs）──
import { detect } from './detect.mjs'
export const detector = (opts = {}) => (s, main) => {
  const r = detect(main, opts)
  return { total: r.glyphs.reduce((a, g) => a + g.count, 0), predicted: r.glyphs }
}
METHODS.detect = detector()

// ── 保留 App 結果＋救回：App 判合格的字照用，只把「待確認」的字用部件模型重新檢查 ──
export function rescue(opts = {}) {
  return (s, main, detail) => {
    const { reading, skew } = readUpright(main.data, main.width, main.height, { maxIncomplete: 1, wholeFrame: s.roi === null }, detail)
    const preds = predictedGlyphs(reading, skew)
    const kept = preds.filter(p => p.valid).map(p => ({ ...p }))
    const sizeOf = p => Math.max(p.x1 - p.x0, p.y1 - p.y0)
    const S0 = kept.filter(p => p.count === 5).length >= 2 ? median(kept.filter(p => p.count === 5).map(sizeOf)) : 0
    const cands = []
    for (const p of preds) {
      if (p.valid) continue
      const own = sizeOf(p)
      if (own < (opts.minPx ?? 8)) continue
      const side = Math.max(own, S0) * (opts.grow ?? 1.35)
      const cx = (p.x0 + p.x1) / 2, cy = (p.y0 + p.y1) / 2
      const region = { x0: cx - side / 2, y0: cy - side / 2, x1: cx + side / 2, y1: cy + side / 2 }
      const img = crop({ main, detail }, region, 0.1)
      const r = countParts(img, { x0: img.box.x0, y0: img.box.y0, x1: img.box.x1, y1: img.box.y1 })
      if (!r.count || r.unexplained > (opts.maxExtra ?? 0.2)) continue
      const ps = r.parts.filter(Boolean)
      // crop 座標 → main 座標
      const k = img.width / Math.max(1, (img.box.x1 - img.box.x0)) * ((region.x1 - region.x0) / (region.x1 - region.x0))
      const kx = (img.box.x1 - img.box.x0) / (region.x1 - region.x0)
      const map = (x, y) => ({ x: region.x0 + (x - img.box.x0) / kx, y: region.y0 + (y - img.box.y0) / kx })
      const a = map(Math.min(...ps.map(q => q.x0)), Math.min(...ps.map(q => q.y0)))
      const b = map(Math.max(...ps.map(q => q.x1)), Math.max(...ps.map(q => q.y1)))
      const red = redOf(img, r)
      if (red > (opts.maxRed ?? 18)) continue
      cands.push({ x0: a.x, y0: a.y, x1: b.x, y1: b.y, count: r.count, valid: true, L: r.L / kx, extra: r.unexplained })
    }
    // 大小一致：有合格完整字就用它；沒有就用候選中 3 畫以上的中位數
    const S = S0 || median(cands.filter(c => c.count >= 3).map(sizeOf))
    const ok = c => !S || (c.count >= 3 ? sizeOf(c) >= 0.6 * S && sizeOf(c) <= 1.6 * S : c.L >= 0.5 * S && c.L <= 1.6 * S)
    const inside = (p, q) => { const cx = (p.x0 + p.x1) / 2, cy = (p.y0 + p.y1) / 2; return cx >= q.x0 && cx <= q.x1 && cy >= q.y0 && cy <= q.y1 }
    cands.sort((a, b) => b.count - a.count || a.extra - b.extra)
    const added = []
    for (const c of cands) {
      if (!ok(c)) continue
      if ([...kept, ...added].some(q => inside(c, q) || inside(q, c))) continue
      added.push(c)
    }
    let all = [...kept, ...added]
    // 救回的 1～2 畫要有鄰居佐證（有 3 畫以上的字時）
    if (all.some(c => c.count >= 3) && S) {
      const cen = f => ({ x: (f.x0 + f.x1) / 2, y: (f.y0 + f.y1) / 2 })
      all = all.filter(f => !added.includes(f) || f.count >= 3 || all.some(g => {
        if (g.count < 3) return false
        const a = cen(f), b = cen(g)
        return (Math.abs(a.x - b.x) <= 0.7 * S && Math.abs(a.y - b.y) <= 2.6 * S) || (Math.abs(a.y - b.y) <= 0.6 * S && Math.abs(a.x - b.x) <= 3.2 * S)
      }))
    }
    return { total: all.reduce((a, f) => a + f.count, 0), predicted: all }
  }
}
function redOf(img, r) {
  let sum = 0, n = 0
  for (const p of r.parts) if (p) for (let y = p.y0; y <= p.y1; y++) for (let x = p.x0; x <= p.x1; x++) {
    const i = y * img.width + x
    if (!r.mask.ink[i]) continue
    sum += img.data[4 * i] - (img.data[4 * i + 1] + img.data[4 * i + 2]) / 2; n++
  }
  return n ? sum / n : 0
}
METHODS.rescue = rescue()

import { scan } from './scan.mjs'
METHODS.scan = scan()
METHODS['scan-nt'] = scan({ noTouch: true, win: 1.5 })
METHODS['scan-nt14'] = scan({ noTouch: true, win: 1.4 })
METHODS['scan-nt16'] = scan({ noTouch: true, win: 1.6, maxExtra: 0.2 })
METHODS['scan15'] = scan({ win: 1.5 })
METHODS['scan-ms'] = scan({ multiScale: true })
METHODS['scan-tight'] = scan({ szLo: 0.75, szHi: 1.35 })
METHODS['scan-ms-tight'] = scan({ multiScale: true, szLo: 0.75, szHi: 1.35 })
METHODS['scan-a'] = scan({ szLo: 0.75, szHi: 1.25, maxExtra: 0.15 })
METHODS['scan-b'] = scan({ szLo: 0.7, szHi: 1.3, maxExtra: 0.15 })
METHODS['scan-c'] = scan({ szLo: 0.75, szHi: 1.25, maxExtra: 0.1 })
METHODS['lines-a'] = scan({ seeds: 'lines', szLo: 0.75, szHi: 1.25, maxExtra: 0.15 })
METHODS['lines-b'] = scan({ seeds: 'lines', stage2: true, szLo: 0.75, szHi: 1.25, maxExtra: 0.15 })
METHODS['lines-c'] = scan({ seeds: 'lines', stage2: 'both', szLo: 0.75, szHi: 1.25, maxExtra: 0.15 })
METHODS['dense'] = scan({ seeds: 'lines', stage2: true, dense: 0.33, szLo: 0.75, szHi: 1.25, maxExtra: 0.15 })
