// 參考字比對的評估：
//   dev：留一來源交叉驗證（用其他帳號的參考，測這個帳號）→ 用來選 k、門檻
//   val：用全部 dev 的參考，測 val（val 不參與任何調整）
// 用法：node research/verify-bench.mjs [dev|val] [k] [門檻...]
import { loadSamples, evaluate } from './bench.mjs'
import { scan } from './scan.mjs'
import { collect, knn, features, sourceOf } from './verify.mjs'

const split = process.argv[2] ?? 'dev', k = +(process.argv[3] ?? 7)
const ths = process.argv.slice(4).map(Number)
export const BASE = process.env.BASE ? JSON.parse(process.env.BASE) : { seeds: 'lines', stage2: 'both', szLo: 0.75, szHi: 1.25, maxExtra: 0.15 }
const dev = loadSamples('dev')
const refsAll = collect(dev, scan({ ...BASE, context: false }))
console.log('參考', refsAll.length, '正', refsAll.filter(r => r.y).length, '負', refsAll.filter(r => !r.y).length, '來源', [...new Set(refsAll.map(r => r.source))].join(' '))
const line = (name, t, n, ns) => console.log(name.padEnd(12), `全對 ${t.exact}/${ns}  誤差 ${t.abs}(${t.net})/${t.truth} = ${(100 * t.abs / t.truth).toFixed(1)}%  字對 ${(100 * t.ok / n).toFixed(0)}%  錯${t.wrong} 漏${t.missed} 拆${t.split} 多${t.extras}`)
const samples = split === 'val' ? loadSamples('val') : dev
const n = samples.reduce((a, x) => a + x.s.glyphs.filter(g => g.count > 0).length, 0)
for (const th of ths.length ? ths : [0.5]) {
  const scorers = new Map()
  const per = (s, main, detail) => {
    const src = sourceOf({ s })
    if (!scorers.has(src)) scorers.set(src, knn(split === 'val' ? refsAll : refsAll.filter(r => r.source !== src), k))
    const score = scorers.get(src)
    return scan({ ...BASE, verify: (smp, h, f) => score(f ?? features(smp, h)), feat: features, selfSim: +(process.env.SELF ?? 0) || undefined, vth: th })(s, main, detail)
  }
  const { t, perSample } = evaluate(per, samples)
  line(`k${k} th${th}`, t, n, samples.length)
  if (process.env.DETAIL) for (const p of perSample) console.log(`    ${String(p.total - p.truth).padStart(4)}  ${p.id}  ${p.sc.labels.filter(r => r.outcome !== 'ok').map(r => `${r.label.count}→${r.outcome === 'wrong' ? r.predicted : r.outcome}`).join(' ')}${p.sc.extras.length ? `  多抓 ${p.sc.extras.map(e => e.count).join(',')}` : ''}`)
}
