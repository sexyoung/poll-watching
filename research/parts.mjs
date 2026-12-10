// 「部件模型」：正字固定筆順 = 上橫 → 中豎 → 中短橫（右）→ 左短豎 → 底橫。
// 以上橫為基準，在它下方預期的位置找其餘部件；畫數 = 出現的最後一個部件的序號
// （寫到第 n 畫時前面 n−1 畫一定已經寫了，所以中間某畫太淡、斷掉也不會少算）。
//
// 輸入是一個字附近的小圖（RGBA）。筆畫用簡單的「列/行連續墨跡」找，容許少量傾斜。

/** 紅色當白色的亮度 → Otsu 二值化 → 墨跡遮罩 */
export function inkMask(img) {
  const { data, width, height } = img
  const n = width * height
  const lum = new Uint8Array(n)
  const hist = new Array(256).fill(0)
  for (let i = 0; i < n; i++) {
    const p = 4 * i
    lum[i] = Math.max((77 * data[p] + 150 * data[p + 1] + 29 * data[p + 2]) >> 8, data[p])
    hist[lum[i]]++
  }
  // Otsu
  let sum = 0
  for (let i = 0; i < 256; i++) sum += i * hist[i]
  let sumB = 0, wB = 0, best = 0, thr = 128
  for (let i = 0; i < 256; i++) {
    wB += hist[i]; if (!wB) continue
    const wF = n - wB; if (!wF) break
    sumB += i * hist[i]
    const mB = sumB / wB, mF = (sum - sumB) / wF, v = wB * wF * (mB - mF) ** 2
    if (v > best) { best = v; thr = i }
  }
  // 對比太低（整片紙）就沒有墨跡
  const sorted = Float32Array.from(lum).sort()
  const paper = sorted[Math.floor(0.9 * n)], darkest = sorted[Math.floor(0.01 * n)]
  const ink = new Uint8Array(n)
  if (paper - darkest < 35) return { ink, width, height, t: 1 }
  thr = Math.min(thr, paper - 0.35 * (paper - darkest))
  for (let i = 0; i < n; i++) ink[i] = lum[i] <= thr ? 1 : 0
  // 筆畫粗細：墨跡的直向連續長度中位數
  const runs = []
  for (let x = 0; x < width; x++) { let r = 0; for (let y = 0; y <= height; y++) { if (y < height && ink[y * width + x]) r++; else { if (r) runs.push(r); r = 0 } } }
  runs.sort((a, b) => a - b)
  return { ink, width, height, t: Math.max(1, runs[runs.length >> 1] ?? 1) }
}

const ANGLES = [-20, -10, 0, 10, 20]

/**
 * 找某方向的筆畫：像素若在某個角度（±20° 內）有夠長的連續墨跡通過它（容許 1 px 斷點），就屬於該方向；
 * 再用連通元件分成一筆一筆。回傳 { x0, y0, x1, y1, len（沿筆畫方向長度）, c（垂直方向中心）}。
 */
export function lines({ ink, width, height, t }, orientation, minLen) {
  minLen = Math.max(minLen, Math.round(2.2 * t))
  const H = orientation === 'h'
  const n = width * height
  const mask = new Uint8Array(n)
  const at = (x, y) => x >= 0 && y >= 0 && x < width && y < height && ink[y * width + x] === 1
  for (const deg of ANGLES) {
    const a = deg * Math.PI / 180
    const dx = H ? Math.cos(a) : Math.sin(a), dy = H ? Math.sin(a) : Math.cos(a)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = y * width + x
      if (!ink[i] || mask[i]) continue
      let len = 1
      for (const sgn of [1, -1]) {
        let miss = 0
        for (let k = 1; k < 4 * minLen; k++) {
          if (at(Math.round(x + sgn * k * dx), Math.round(y + sgn * k * dy))) { len++; miss = 0 }
          else if (++miss > 1) break
        }
        if (len >= minLen) break
      }
      if (len >= minLen) mask[i] = 1
    }
  }
  // 連通元件
  const seen = new Uint8Array(n), out = []
  for (let i = 0; i < n; i++) {
    if (!mask[i] || seen[i]) continue
    const stack = [i]; seen[i] = 1
    let x0 = width, y0 = height, x1 = 0, y1 = 0, sum = 0, cnt = 0
    while (stack.length) {
      const j = stack.pop(), x = j % width, y = (j / width) | 0
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
      sum += H ? y : x; cnt++
      for (let yy = y - 1; yy <= y + 1; yy++) for (let xx = x - 1; xx <= x + 1; xx++) {
        if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue
        const k = yy * width + xx
        if (mask[k] && !seen[k]) { seen[k] = 1; stack.push(k) }
      }
    }
    const len = H ? x1 - x0 + 1 : y1 - y0 + 1
    const thick = cnt / len
    if (len < minLen || thick > 2.5 * t + 1) continue
    out.push({ x0, y0, x1, y1, len, c: sum / cnt })
  }
  return joinCollinear(out, H, t, minLen)
}

/** 同一條線上斷成幾段的筆畫（細筆、低解析度時常見）接回一筆 */
function joinCollinear(strokes, H, t, minLen) {
  const a0 = s => H ? s.x0 : s.y0, a1 = s => H ? s.x1 : s.y1
  const list = strokes.slice().sort((p, q) => a0(p) - a0(q))
  let merged = true
  while (merged) {
    merged = false
    for (let i = 0; i < list.length && !merged; i++) for (let j = 0; j < list.length && !merged; j++) {
      if (i === j) continue
      const p = list[i], q = list[j]
      const gap = a0(q) - a1(p)
      if (gap < -1 || gap > Math.max(3, 0.6 * minLen) || Math.abs(p.c - q.c) > 1.5 * t + 1) continue
      const u = { x0: Math.min(p.x0, q.x0), y0: Math.min(p.y0, q.y0), x1: Math.max(p.x1, q.x1), y1: Math.max(p.y1, q.y1) }
      u.len = H ? u.x1 - u.x0 + 1 : u.y1 - u.y0 + 1
      u.c = (p.c * p.len + q.c * q.len) / (p.len + q.len)
      list.splice(Math.max(i, j), 1); list.splice(Math.min(i, j), 1, u)
      merged = true
    }
  }
  return list
}

/**
 * 判斷一個字幾畫。box（可選）= 預期的字框（在 img 座標），用來決定「上橫」的大小下限。
 * 回傳 { count, parts }，count 0 = 沒有像正字的東西。
 */
export function countParts(img, box) {
  const m = inkMask(img)
  const { t } = m
  const scale = box ? Math.max(box.x1 - box.x0, box.y1 - box.y0) : Math.max(img.width, img.height) * 0.7
  const minLen = Math.max(3, Math.round(0.12 * scale))
  const hs = lines(m, 'h', minLen), vs = lines(m, 'v', minLen)
  if (!hs.length && !vs.length) return { count: 0 }
  // 比字大很多的直線是格線（裁切範圍內橫跨整格），不算筆畫
  const maxLen = 1.25 * scale
  const H = hs.filter(h => h.len <= maxLen), V = vs.filter(v => v.len <= maxLen)
  // 每條夠長的橫畫都試著當「上橫」，取最多部件的解釋；一樣多時取最上面的
  let best = { count: 0 }
  for (const top of H.filter(h => h.len >= 0.3 * scale).sort((a, b) => a.c - b.c)) {
    const r = fromTop(top, H, V, t)
    if (r.count > best.count) best = r
  }
  if (best.count) best.unexplained = unexplained(m, best.parts.filter(Boolean), t)
  return { ...best, t, mask: m }
}

/** 部件外接框內，離任何部件都超過 t 的墨跡比例（印刷字、別的筆畫會讓它變高） */
function unexplained({ ink, width }, parts, t) {
  const x0 = Math.min(...parts.map(p => p.x0)), y0 = Math.min(...parts.map(p => p.y0))
  const x1 = Math.max(...parts.map(p => p.x1)), y1 = Math.max(...parts.map(p => p.y1))
  const pad = Math.max(2, Math.round(1.2 * t))
  let all = 0, extra = 0
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (!ink[y * width + x]) continue
    all++
    if (!parts.some(p => x >= p.x0 - pad && x <= p.x1 + pad && y >= p.y0 - pad && y <= p.y1 + pad)) extra++
  }
  return all ? extra / all : 0
}

export let BOTTOM = 'top'
export const setBottom = v => { BOTTOM = v }

export function fromTop(top, hs, vs, t) {
  const L = top.len, cxTop = (top.x0 + top.x1) / 2
  const pad = Math.max(2 * t, 0.12 * L)
  const cx = s => (s.x0 + s.x1) / 2
  // 中豎：x 在上橫中段、上端靠近上橫、往下延伸
  const stem = vs.filter(v => cx(v) >= top.x0 + 0.2 * L && cx(v) <= top.x1 - 0.1 * L &&
    v.y0 <= top.c + 0.45 * L && v.y1 >= top.c + 0.3 * L && v.len >= 0.3 * L && v.len <= 2.3 * L)
    .sort((a, b) => b.len - a.len)[0]
  const sx = stem ? cx(stem) : cxTop
  const stemBottom = stem ? stem.y1 : top.c + 0.9 * L
  // 中短橫：中豎右側、上橫下方、中豎底部上方
  const mid = hs.filter(h => h !== top && h.x0 >= sx - pad && h.x1 > sx + 0.12 * L && h.x1 <= top.x1 + 0.5 * L &&
    h.len <= 0.9 * L && h.c >= top.c + 0.2 * L && h.c <= stemBottom - 0.1 * L)
    .sort((a, b) => a.c - b.c)[0]
  // 左短豎：中豎左邊、上橫範圍內（略放寬）、在上橫下方
  const left = vs.filter(v => v !== stem && cx(v) <= sx - Math.max(t, 0.12 * L) && cx(v) >= top.x0 - 0.3 * L &&
    v.y0 >= top.c + Math.max(t, 0.15 * L) && v.y1 <= stemBottom + 0.4 * L && v.len >= 0.15 * L && v.len <= 1.4 * L)
    .sort((a, b) => b.len - a.len)[0]
  // 底橫：在中豎下端附近、夠長、跨過中豎（左短豎有的話也要跨過）
  const bottom = stem && hs.filter(h => h !== top && h !== mid && h.c >= top.c + 0.5 * L && h.c <= stemBottom + 0.35 * L &&
    h.len >= 0.6 * L && h.x0 <= sx + pad && h.x1 >= sx - pad && (!left || h.x0 <= cx(left) + pad))
    .sort(BOTTOM === 'top' ? (a, b) => a.c - b.c : (a, b) => b.len - a.len)[0]
  const parts = [top, stem, mid, left, bottom]
  let count = 0
  parts.forEach((p, i) => { if (p) count = i + 1 })
  return { count, parts, L }
}
