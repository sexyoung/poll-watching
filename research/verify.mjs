// 參考字比對（驗證器）：掃描法找到的每個「像正字」的候選，跟一批參考圖比對，
// 參考圖 = dev 樣本上掃描法找到、且已知是真正字（含寫到一半）或不是（印刷字、格線、表頭）的小圖。
// 用 k 個最像的參考投票決定要不要留。特徵 = 候選字（含一點周圍）的墨跡深淺縮成 16×16。
import { crop, inkPatch } from './classify.mjs'
import { inkMask } from './parts.mjs'

const N = 16
/** Zhang-Suen 細化：把筆畫變成 1 px 的骨架，筆畫粗細（麥克筆 vs 原子筆）就不影響比對 */
function thin(ink, w, h) {
  const a = Uint8Array.from(ink)
  let changed = true
  const P = (x, y) => (x < 0 || y < 0 || x >= w || y >= h) ? 0 : a[y * w + x]
  while (changed) {
    changed = false
    for (const pass of [0, 1]) {
      const del = []
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (!a[y * w + x]) continue
        const n = [P(x, y - 1), P(x + 1, y - 1), P(x + 1, y), P(x + 1, y + 1), P(x, y + 1), P(x - 1, y + 1), P(x - 1, y), P(x - 1, y - 1)]
        const B = n.reduce((s, v) => s + v, 0)
        if (B < 2 || B > 6) continue
        let A = 0
        for (let i = 0; i < 8; i++) if (!n[i] && n[(i + 1) % 8]) A++
        if (A !== 1) continue
        if (pass === 0 ? (n[0] * n[2] * n[4] || n[2] * n[4] * n[6]) : (n[0] * n[2] * n[6] || n[0] * n[4] * n[6])) continue
        del.push(y * w + x)
      }
      for (const i of del) a[i] = 0
      if (del.length) changed = true
    }
  }
  return a
}
function skelPatch(img, n) {
  const m = inkMask(img)
  const sk = thin(m.ink, img.width, img.height)
  const out = new Float32Array(n * n)
  const s = Math.max(img.width, img.height) / n
  const ox = (n * s - img.width) / 2, oy = (n * s - img.height) / 2
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    if (!sk[y * img.width + x]) continue
    const gx = Math.min(n - 1, Math.floor((x + ox) / s)), gy = Math.min(n - 1, Math.floor((y + oy) / s))
    out[gy * n + gx] += 1
  }
  // 模糊一下，容許小位移
  const b = new Float32Array(n * n)
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let v = 0
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < n && yy < n) v += out[yy * n + xx] * (dx || dy ? 0.5 : 1) }
    b[y * n + x] = v
  }
  return b
}
export let FEAT = process.env.FEAT ?? 'ink'
export function features(smp, h) {
  if (FEAT === 'skel' || FEAT === 'both') {
    const a = skelPatch(crop(smp, h, 0.08), 12), b = skelPatch(crop(smp, h, 0.45), 16)
    const parts = [a, b]
    if (FEAT === 'both') parts.push(inkPatch(crop(smp, h, 0.08), 16))
    const f = new Float32Array(parts.reduce((s, x) => s + x.length, 0))
    let o = 0
    for (const x of parts) { let m = 0, q = 0; for (const v of x) m += v; m /= x.length; for (const v of x) q += (v - m) ** 2; q = Math.sqrt(q) || 1; for (let i = 0; i < x.length; i++) f[o + i] = (x[i] - m) / q / Math.sqrt(parts.length); o += x.length }
    return f
  }
  return featuresInk(smp, h)
}
function featuresInk(smp, h) {
  const a = inkPatch(crop(smp, h, 0.08), N)
  const b = inkPatch(crop(smp, h, 0.45), N) // 周圍：印刷字旁邊通常還有別的字
  const f = new Float32Array(2 * N * N)
  f.set(a, 0); f.set(b, N * N)
  // 正規化（扣平均、除長度），比的是形狀而不是深淺
  let m = 0
  for (const v of f) m += v
  m /= f.length
  let s = 0
  for (let i = 0; i < f.length; i++) { f[i] -= m; s += f[i] * f[i] }
  s = Math.sqrt(s) || 1
  for (let i = 0; i < f.length; i++) f[i] /= s
  return f
}

/** 參考集：[{ f, y(1=真字 0=不是), count, source }] → 打分函式 */
export function knn(refs, k = 7) {
  return f => {
    const best = []
    for (const r of refs) {
      let d = 0
      for (let i = 0; i < f.length; i++) d += f[i] * r.f[i]
      if (best.length < k) { best.push([d, r.y]); best.sort((a, b) => b[0] - a[0]) }
      else if (d > best[k - 1][0]) { best[k - 1] = [d, r.y]; best.sort((a, b) => b[0] - a[0]) }
    }
    return best.reduce((a, b) => a + b[1], 0) / Math.max(1, best.length)
  }
}

/** 從某些樣本收集參考：跑掃描法（不驗證），對照標註決定真假 */
/** 來源 = 帳號（同一帳號的不同影片/照片常是同一張紙） */
export const sourceOf = smp => smp.s.id.split('@')[0].replace(/-[A-Za-z0-9_-]{11}-\d+$/, '')

export function collect(samples, method) {
  const refs = []
  for (const smp of samples) {
    const copy = im => im && ({ ...im, data: new Uint8ClampedArray(im.data) })
    const r = method(smp.s, copy(smp.main), copy(smp.detail))
    const ign = smp.s.glyphs.filter(g => g.count === 0)
    for (const h of r.candidates ?? r.predicted) {
      const cx = (h.x0 + h.x1) / 2, cy = (h.y0 + h.y1) / 2
      const hit = g => { const mx = 0.15 * (g.x1 - g.x0), my = 0.15 * (g.y1 - g.y0); return cx >= g.x0 - mx && cx <= g.x1 + mx && cy >= g.y0 - my && cy <= g.y1 + my }
      if (ign.some(hit)) continue
      const lab = smp.s.glyphs.find(g => g.count > 0 && hit(g))
      refs.push({ f: features(smp, h), y: lab ? 1 : 0, count: h.count, source: sourceOf(smp) })
    }
    // 標註本身也是正例（掃描法漏掉的字也要當參考）
    for (const g of smp.s.glyphs.filter(g => g.count > 0)) refs.push({ f: features(smp, g), y: 1, count: g.count, source: sourceOf(smp) })
  }
  return refs
}
