// 掃描法：App 的候選（含待確認）只當「這附近有字」的提示。
// 在候選附近用約一個字大小的視窗滑動掃描，每個視窗用部件模型數畫數，
// 再用貪婪 NMS 挑出互不重疊的字。解決 App 把上下兩個字黏成一個候選框的問題。
import { readUpright } from '../src/upright.ts'
import { predictedGlyphs } from '../src/label/sample.ts'
import { countParts, lines } from './parts.mjs'
import { binarize } from '../src/vision.ts'
import { crop } from './classify.mjs'

const median = a => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0 }
const cen = f => ({ x: (f.x0 + f.x1) / 2, y: (f.y0 + f.y1) / 2 })
const inside = (p, q) => { const c = cen(p); return c.x >= q.x0 && c.x <= q.x1 && c.y >= q.y0 && c.y <= q.y1 }
const area = b => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0)
const inter = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0))

/** 一個視窗：回傳 main 座標的字框與部件分析 */
export function probe(main, detail, region, opts = {}) {
  const img = crop({ main, detail }, region, 0)
  if (img.width < 6 || img.height < 6) return null
  const r = countParts(img, img.box)
  if (!r.count) return null
  const k = (detail ?? main).width / main.width
  const ps = r.parts.filter(Boolean)
  const mx = x => region.x0 + (x - img.box.x0) / k, my = y => region.y0 + (y - img.box.y0) / k
  let y0 = Math.min(...ps.map(q => q.y0)), y1 = Math.max(...ps.map(q => q.y1)) + 1
  // 上下相連的字：上一個字的底橫跟這個字的上橫黏成一條很粗的橫線 → 用筆畫粗細修正字框
  const [top, , , , bottom] = r.parts, tt = r.t || 1
  if (opts.trim === true) {
    if (top && top.y1 - top.y0 + 1 > 2.5 * tt && top.y0 === y0) y0 = Math.max(y0, top.y1 - Math.ceil(1.5 * tt) - Math.round(0.08 * (top.x1 - top.x0)))
    if (bottom && bottom.y1 - bottom.y0 + 1 > 2.5 * tt && bottom.y1 + 1 === y1) y1 = Math.min(y1, bottom.y0 + Math.ceil(1.5 * tt) + Math.round(0.08 * (bottom.x1 - bottom.x0)))
  }
  const box = { x0: mx(Math.min(...ps.map(q => q.x0))), y0: my(y0), x1: mx(Math.max(...ps.map(q => q.x1)) + 1), y1: my(y1) }
  return { ...box, count: r.count, extra: r.unexplained, L: r.L / k, red: redness(img, r), touches: touchesEdge(r, img), clipped: clipped(r, img) }
}

/** 部件碰到視窗邊緣 → 字可能被切掉了（下一個視窗會看得更完整） */
function touchesEdge(r, img) {
  return r.parts.some(p => p && (p.x0 <= 0 || p.y0 <= 0 || p.x1 >= img.width - 1 || p.y1 >= img.height - 1))
}
/** 筆畫順著自己的方向穿出視窗（橫畫碰左右邊、豎畫碰上下邊）→ 是被視窗截斷的長線（格線、底線），不是筆畫 */
function clipped(r, img) {
  return r.parts.some((p, i) => {
    if (!p) return false
    const horiz = i === 0 || i === 2 || i === 4
    return horiz ? (p.x0 <= 1 || p.x1 >= img.width - 2) : (p.y0 <= 1 || p.y1 >= img.height - 2)
  })
}

function redness(img, r) {
  let sum = 0, n = 0
  for (const p of r.parts) if (p) for (let y = p.y0; y <= p.y1; y++) for (let x = p.x0; x <= p.x1; x++) {
    const i = y * img.width + x
    if (!r.mask.ink[i]) continue
    sum += img.data[4 * i] - (img.data[4 * i + 1] + img.data[4 * i + 2]) / 2; n++
  }
  return n ? sum / n : 0
}

/** 大小的眾數：對數刻度上找最多值落在 ±15% 內的中心 */
export let MODE_POW = 2
export const setModePow = p => { MODE_POW = p }
function modeSize(v) {
  let best = v[0], bn = 0
  for (const c of v) {
    // 權重 = 數量 × 大小²：手寫正字通常是畫面上「最大的重複結構」，格內印刷的小數字雖然多但很小
    const n = v.filter(x => x >= c / 1.15 && x <= c * 1.15).length
    const w = n >= 2 ? n * Math.pow(c, MODE_POW) : 0
    if (w > bn) { bn = w; best = c }
  }
  return median(v.filter(x => x >= best / 1.15 && x <= best * 1.15))
}

function nms(hyps) {
  hyps = hyps.slice().sort((a, b) => b.count - a.count || (a.touches - b.touches) || a.extra - b.extra)
  const chosen = []
  for (const h of hyps) {
    if (chosen.some(c => inside(h, c) || inside(c, h) || inter(h, c) > 0.3 * Math.min(area(h), area(c)))) continue
    chosen.push(h)
  }
  return chosen
}

export function scan(opts = {}) {
  const win = opts.win ?? 1.3, step = opts.step ?? 0.25, maxExtra = opts.maxExtra ?? 0.35, maxRed = opts.maxRed ?? 18
  return (s, main, detail) => {
    const { reading, skew } = readUpright(main.data, main.width, main.height, { maxIncomplete: Infinity, wholeFrame: s.roi === null }, detail)
    const preds = predictedGlyphs(reading, skew).filter(p => p.x1 - p.x0 >= 3 || p.y1 - p.y0 >= 3)
    const sizeOf = p => Math.max(p.x1 - p.x0, p.y1 - p.y0)
    const full = preds.filter(p => p.valid && p.count === 5)
    let S = median((full.length >= 2 ? full : preds).map(sizeOf))
    if (!S) return { total: 0, predicted: [] }

    const run = S => {
      const W = win * S, st = Math.max(1, step * S)
      const seen = new Set(), hyps = []
      for (const p of preds) {
        // 候選框外擴，覆蓋它附近所有可能的字位置
        const gx0 = Math.floor((p.x0 - 0.4 * S) / st), gx1 = Math.ceil((p.x1 + 0.4 * S - W) / st)
        const gy0 = Math.floor((p.y0 - 0.4 * S) / st), gy1 = Math.ceil((p.y1 + 0.4 * S - W) / st)
        for (let gy = gy0; gy <= Math.max(gy0, gy1); gy++) for (let gx = gx0; gx <= Math.max(gx0, gx1); gx++) {
          const key = gx + ',' + gy
          if (seen.has(key)) continue
          seen.add(key)
          const region = { x0: gx * st, y0: gy * st, x1: gx * st + W, y1: gy * st + W }
          if (region.x1 <= 0 || region.y1 <= 0 || region.x0 >= main.width || region.y0 >= main.height) continue
          const h = probe(main, detail, region)
          if (!h) continue
          if (h.extra > maxExtra || h.red > maxRed) continue
          if (opts.noTouch && h.touches) continue
          if (opts.noClip !== false && h.clipped && h.count <= (opts.clipMax ?? 2)) continue
          const sz = sizeOf(h), lo = opts.szLo ?? 0.6, hi = opts.szHi ?? 1.6
          const bw = h.x1 - h.x0, bh = h.y1 - h.y0
          if (h.count >= 3 ? (sz < lo * S || sz > hi * S || bh < (opts.minH ?? 0.6) * S || bw < 0.5 * S || bh > 1.8 * bw || bw > 1.8 * bh)
            : (h.L < 0.5 * S || h.L > 1.5 * S || (h.count === 2 && bh < 0.5 * S))) continue
          hyps.push(h)
        }
      }
      return hyps
    }
    let hyps
    if (opts.seeds === 'lines') {
      // 不靠 App 的候選：整張圖找橫線，每條都當「上橫」放一個視窗（視窗大小跟著這條線的長度）
      const bin = binarize(new Uint8ClampedArray(main.data), main.width, main.height, true)
      const ink = opts.seedInk === 'ink' ? bin.ink : bin.loose
      const t = 2
      const H = lines({ ink, width: main.width, height: main.height, t }, 'h', opts.minTop ?? 5)
      const raw = []
      for (const h of H) {
        if (h.len > main.width / 4) continue
        for (const f of [1.3, 1.6]) {
          const W = f * h.len, cx = (h.x0 + h.x1) / 2
          const region = { x0: cx - W / 2, y0: h.c - 0.18 * W, x1: cx + W / 2, y1: h.c + 0.82 * W }
          const r = probe(main, detail, region)
          if (r && r.extra <= maxExtra && r.red <= maxRed && !(r.clipped && r.count <= 2)) raw.push(r)
        }
      }
      const fives = raw.filter(h => h.count === 5 && h.extra <= 0.1 && !h.touches).map(sizeOf)
      S = fives.length >= 2 ? modeSize(fives) : S
      const raw1 = raw.slice()
      const stage = S => {
        const raw = raw1.slice()
        if (opts.stage2) {
          // 第二階段：知道字的大小後，每條橫線周圍用 S 大小的視窗再掃一次；App 的候選附近也掃
          const W = win * S
          for (const h of H) {
            if (h.len < 0.25 * S || h.len > 1.6 * S) continue
            const cx = (h.x0 + h.x1) / 2
            for (const dx of [-0.2, 0, 0.2]) for (const dy of [0.1, 0.25]) {
              const region = { x0: cx + dx * S - W / 2, y0: h.c - dy * W, x1: cx + dx * S + W / 2, y1: h.c + (1 - dy) * W }
              const r = probe(main, detail, region)
              if (r && r.extra <= maxExtra && r.red <= maxRed && !(r.clipped && r.count <= 2)) raw.push(r)
            }
          }
          if (opts.stage2 === 'both' || opts.dense) raw.push(...run(S))
          if (opts.dense) {
            // 整張圖密集掃描（只掃有墨跡的地方）：淡色、對比低的字在整張圖的二值化裡可能完全找不到橫線
            const st = Math.max(2, opts.dense * S)
            const iw = main.width + 1, ii = new Uint32Array(iw * (main.height + 1))
            const lum = i => Math.max((77 * main.data[4 * i] + 150 * main.data[4 * i + 1] + 29 * main.data[4 * i + 2]) >> 8, main.data[4 * i])
            for (let y = 0; y < main.height; y++) { let row = 0; for (let x = 0; x < main.width; x++) {
              const i = y * main.width + x
              // 有沒有「字」：亮度梯度夠大（淡色字在二值化裡可能不見，但邊緣還在）
              const g = x + 1 < main.width && y + 1 < main.height ? Math.abs(lum(i) - lum(i + 1)) + Math.abs(lum(i) - lum(i + main.width)) : 0
              row += g >= (opts.gradTh ?? 12) ? 1 : 0; ii[(y + 1) * iw + x + 1] = ii[y * iw + x + 1] + row } }
            const sum = (x0, y0, x1, y1) => { x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0)); x1 = Math.min(main.width, Math.ceil(x1)); y1 = Math.min(main.height, Math.ceil(y1)); return x1 > x0 && y1 > y0 ? ii[y1 * iw + x1] - ii[y0 * iw + x1] - ii[y1 * iw + x0] + ii[y0 * iw + x0] : 0 }
            for (let y = -0.2 * W; y < main.height - 0.5 * W; y += st) for (let x = -0.2 * W; x < main.width - 0.5 * W; x += st) {
              const region = { x0: x, y0: y, x1: x + W, y1: y + W }
              if (sum(x + 0.15 * W, y + 0.15 * W, x + 0.85 * W, y + 0.85 * W) < 2 * S && !opts.denseAll) continue
              const r = probe(main, detail, region)
              if (r && r.extra <= maxExtra && r.red <= maxRed && !(r.clipped && r.count <= 2)) raw.push(r)
            }
          }
        }
        hyps = raw.filter(h => {
          const sz = sizeOf(h), bw = h.x1 - h.x0, bh = h.y1 - h.y0, lo = opts.szLo ?? 0.6, hi = opts.szHi ?? 1.6
          return h.count >= 3 ? !(sz < lo * S || sz > hi * S || bh < (opts.minH ?? 0.6) * S || bw < 0.5 * S || bh > 1.8 * bw || bw > 1.8 * bh)
            : !(h.L < 0.5 * S || h.L > 1.5 * S || (h.count === 2 && bh < 0.5 * S))
        })
        return hyps
      }
      hyps = stage(S)
      // 用挑出來的完整正字重新量字的大小（初估可能被大的假字拉偏），差太多就重做
      for (let it = 0; it < (opts.refineIters ?? 2); it++) {
        const S2 = median(nms(hyps).filter(h => h.count === 5 && !h.touches).map(sizeOf))
        if (!S2 || Math.abs(S2 - S) <= 0.08 * S) break
        S = S2; hyps = stage(S)
      }
    } else if (opts.multiScale && (full.length < (opts.minFull ?? 3))) {
      // App 沒有足夠的合格完整字可以量大小：試好幾種字的大小，取「找到最多大小一致的完整正字」的那個
      let best = -1
      for (let sv = 10; sv <= Math.min(main.width, main.height) / 3; sv *= 1.2) {
        const hs = run(sv)
        const good = nms(hs).filter(h => h.count === 5 && h.extra <= 0.1).length
        if (good > best) { best = good; S = sv; hyps = hs }
      }
    } else hyps = run(S)
    // 用掃到的完整字重新估計字的大小，再掃一次
    const S2 = median(hyps.filter(h => h.count === 5 && !h.touches).map(sizeOf))
    if (opts.seeds !== 'lines' && opts.refine !== false && S2 && Math.abs(S2 - S) > 0.15 * S) { S = S2; hyps = run(S) }

    // 同一個字會被好幾個視窗找到：投票數 = 找到它的視窗數，畫數取最多人同意的
    // 參考字比對：不像手寫正字的候選先拿掉（在 NMS 之前，免得假字壓掉真字）
    if (opts.verify) {
      const smp = { main, detail }
      if (opts.selfSim) {
        // 同一張紙上的正字彼此很像（印刷字每個都不同）：跟本圖其他完整字的相似度也當證據
        const fs = hyps.map(h => opts.feat(smp, h))
        const five = hyps.map((h, i) => i).filter(i => hyps[i].count === 5)
        hyps = hyps.filter((h, i) => {
          const sims = five.filter(j => j !== i && !(inside(hyps[j], h) || inside(h, hyps[j]))).map(j => { let d = 0; for (let k = 0; k < fs[i].length; k++) d += fs[i][k] * fs[j][k]; return d }).sort((a, b) => b - a).slice(0, 3)
          const ss = sims.length ? sims.reduce((a, b) => a + b, 0) / sims.length : 0
          return opts.verify(smp, h, fs[i]) + opts.selfSim * (ss - 0.5) >= (opts.vth ?? 0.5)
        })
      } else hyps = hyps.filter(h => opts.verify(smp, h) >= (opts.vth ?? 0.5))
    }
    const chosen = nms(hyps)
    let final = chosen
    if (opts.context !== false && chosen.some(c => c.count >= 3)) {
      final = chosen.filter(f => f.count >= 3 || chosen.some(g => {
        if (g.count < 3) return false
        const a = cen(f), b = cen(g)
        return (Math.abs(a.x - b.x) <= 0.7 * S && Math.abs(a.y - b.y) <= 2.6 * S) || (Math.abs(a.y - b.y) <= 0.6 * S && Math.abs(a.x - b.x) <= 3.2 * S)
      }))
    }
    final = final.map(f => ({ ...f, valid: true }))
    return { total: final.reduce((a, f) => a + f.count, 0), predicted: final, S, candidates: chosen }
  }
}
