// 研究用：多種辨識方法在評測集（tests/eval/samples）上的比較表。不修改 src/，只 import。
//
// 用法：node research/bench.mjs [方法名稱 ...] [--detail 方法名稱]
// 每個方法是 (sample, main, detail) => { total, predicted: Predicted[] }（框在樣本影像座標）。
import { readdirSync, readFileSync } from 'node:fs'
import { score } from '../src/label/sample.ts'
import { decodePng } from './png.mjs'
import { METHODS } from './methods.mjs'

const dir = new URL('../tests/eval/samples/', import.meta.url).pathname
export function loadSamples(split = null) {
  return readdirSync(dir).filter(f => f.endsWith('.json')).sort().map(f => JSON.parse(readFileSync(dir + f, 'utf8')))
    .filter(s => !split || (s.split ?? 'dev') === split).map(s => {
    return {
      s,
      main: decodePng(readFileSync(`${dir}${s.id}.png`)),
      detail: s.detail ? decodePng(readFileSync(`${dir}${s.id}.detail.png`)) : undefined,
    }
  })
}
const copy = p => p && { ...p, data: new Uint8ClampedArray(p.data) }

export function evaluate(method, samples) {
  const t = { ok: 0, wrong: 0, uncertain: 0, missed: 0, split: 0, extras: 0, exact: 0, abs: 0, net: 0, truth: 0, ms: 0 }
  const perSample = []
  for (const { s, main, detail } of samples) {
    const t0 = performance.now()
    const out = method(s, copy(main), copy(detail))
    t.ms += performance.now() - t0
    // 畫數 0 的標註 = 忽略區（被遮住、被畫面切掉，看不出畫數）：區內的辨識結果不算對也不算錯
    const ignore = s.glyphs.filter(g => g.count === 0)
    const inIgnore = p => { const cx = (p.x0 + p.x1) / 2, cy = (p.y0 + p.y1) / 2; return ignore.some(g => cx >= g.x0 && cx <= g.x1 && cy >= g.y0 && cy <= g.y1) }
    const dropped = out.predicted.filter(p => p.valid && inIgnore(p)).reduce((a, p) => a + p.count, 0)
    const predicted = out.predicted.filter(p => !inIgnore(p)), total = out.total - dropped
    const sc = score(s.glyphs.filter(g => g.count > 0), predicted, total)
    for (const r of sc.labels) t[r.outcome]++
    t.extras += sc.extras.length
    const err = total - sc.truth
    if (!err) t.exact++
    t.abs += Math.abs(err); t.net += err; t.truth += sc.truth
    perSample.push({ id: s.id, truth: sc.truth, total, sc })
  }
  return { t, perSample }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2)
  const detailAt = args.indexOf('--detail')
  const detailName = detailAt >= 0 ? args.splice(detailAt, 2)[1] : null
  const splitAt = args.indexOf('--split')
  const split = splitAt >= 0 ? args.splice(splitAt, 2)[1] : null
  const names = args.length ? args : Object.keys(METHODS)
  const samples = loadSamples(split)
  const n = samples.reduce((a, x) => a + x.s.glyphs.filter(g => g.count > 0).length, 0)
  console.log(`${split ?? '全部'}：樣本 ${samples.length}、字 ${n}、票 ${samples.reduce((a, x) => a + x.s.glyphs.reduce((b, g) => b + g.count, 0), 0)}\n`)
  console.log('方法'.padEnd(28) + '全對張數  誤差票(淨)     字:對   畫數錯 漏抓 待確認 拆開 多抓   ms/張')
  for (const name of names) {
    const { t, perSample } = evaluate(METHODS[name], samples)
    const pct = v => `${(100 * v / n).toFixed(0)}%`.padStart(4)
    console.log(name.padEnd(28) + `${t.exact}/${samples.length}`.padEnd(10) + `${t.abs}(${t.net > 0 ? '+' : ''}${t.net})`.padEnd(14) +
      `${pct(t.ok)}  ${String(t.wrong).padStart(5)} ${String(t.missed).padStart(4)} ${String(t.uncertain).padStart(6)} ${String(t.split).padStart(4)} ${String(t.extras).padStart(4)}   ${(t.ms / samples.length).toFixed(0).padStart(5)}`)
    if (name === detailName) {
      for (const p of perSample) {
        const bad = p.sc.labels.filter(r => r.outcome !== 'ok').map(r => `${r.label.count}→${r.outcome === 'ok' || r.outcome === 'wrong' ? r.predicted : r.outcome}`)
        console.log(`    ${String(p.total - p.truth).padStart(4)}  ${p.id}  ${bad.join(' ')}${p.sc.extras.length ? `  多抓 ${p.sc.extras.map(e => e.count).join(',')}` : ''}`)
      }
    }
  }
}
