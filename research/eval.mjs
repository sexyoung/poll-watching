// 用人工標註的真實畫面評測辨識準確率（樣本由 label.html 標註工具產生，存在 tests/eval/samples/）。
//
// 用法：node research/eval.mjs [--only 文字] [--all] [--no-save]
//   --only 文字  只評測 id 或來源含這段文字的樣本
//   --all       列出每個樣本（預設只列有錯的）
//   --no-save   不更新 tests/eval/last-run.json（下次就還是跟舊的那次比）
//
// 每次執行都會跟上一次的結果比較，列出變好、變差的樣本，調整辨識程式時用來確認沒有改壞別的地方。
// 註：這裡是「單張影格」的準確率；App 另外會跨影格融合（fuse.ts），實際顯示通常會再穩一點。
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readUpright } from '../src/upright.ts'
import { predictedGlyphs, score } from '../src/label/sample.ts'
import { decodePng } from './png.mjs'

const args = process.argv.slice(2)
const flag = name => args.includes(name)
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null
const dir = new URL('../tests/eval/samples/', import.meta.url).pathname
const lastRunPath = new URL('../tests/eval/last-run.json', import.meta.url).pathname

if (!existsSync(dir)) {
  console.log('還沒有評測樣本。先執行 pnpm dev，開 http://localhost:5173/label.html 標註。')
  process.exit(0)
}
const samples = readdirSync(dir).filter(f => f.endsWith('.json'))
  .map(f => JSON.parse(readFileSync(join(dir, f), 'utf8')))
  .filter(s => !only || s.id.includes(only) || s.source.includes(only))
  .sort((a, b) => a.id.localeCompare(b.id))
if (!samples.length) {
  console.log(only ? '沒有符合的樣本' : '還沒有評測樣本。先執行 pnpm dev，開 http://localhost:5173/label.html 標註。')
  process.exit(0)
}

const OUTCOMES = { ok: '正確', wrong: '畫數錯', uncertain: '只標待確認', missed: '漏抓', split: '被拆開' }
const tally = { ok: 0, wrong: 0, uncertain: 0, missed: 0, split: 0, extras: 0 }
const confusion = Array.from({ length: 6 }, () => new Array(7).fill(0)) // [真畫數][辨識畫數 0..5, 6=拆開]
const results = {}
let exact = 0, absError = 0, signedError = 0, truthSum = 0, ms = 0
const rows = []

for (const s of samples) {
  const main = decodePng(readFileSync(join(dir, `${s.id}.png`)))
  const detail = s.detail ? decodePng(readFileSync(join(dir, `${s.id}.detail.png`))) : undefined
  const t0 = performance.now()
  const { reading, skew } = readUpright(main.data, main.width, main.height, { maxIncomplete: 1, wholeFrame: s.roi === null }, detail)
  ms += performance.now() - t0
  const sc = score(s.glyphs, predictedGlyphs(reading, skew), reading.total)
  const err = sc.total - sc.truth
  if (!err) exact++
  absError += Math.abs(err); signedError += err; truthSum += sc.truth
  for (const r of sc.labels) {
    tally[r.outcome]++
    confusion[r.label.count][r.outcome === 'split' ? 6 : Math.min(5, r.predicted)]++
  }
  tally.extras += sc.extras.length
  const problems = [
    ...sc.labels.filter(r => r.outcome !== 'ok').map(r => r.outcome === 'wrong' ? `${r.label.count}→${r.predicted}` : `${OUTCOMES[r.outcome]}(${r.label.count})`),
    ...sc.extras.map(p => `多抓(${p.count})`),
  ]
  results[s.id] = { truth: sc.truth, total: sc.total }
  rows.push({ s, sc, err, problems })
}

const n = Object.values(tally).reduce((a, b) => a + b, 0) - tally.extras
const pct = v => `${(100 * v / Math.max(1, n)).toFixed(1)}%`
console.log(`\n樣本 ${samples.length} 個、正字 ${n} 個、${truthSum} 票（平均每張辨識 ${(ms / samples.length).toFixed(0)} ms）\n`)
console.log('── 每張總票數 ──')
console.log(`  完全正確      ${exact}/${samples.length}（${(100 * exact / samples.length).toFixed(1)}%）`)
console.log(`  誤差絕對值合計 ${absError} 票（佔 ${(100 * absError / Math.max(1, truthSum)).toFixed(1)}%）；淨誤差 ${signedError > 0 ? '+' : ''}${signedError}（負 = 少算）`)
console.log('\n── 每個字 ──')
for (const k of ['ok', 'wrong', 'missed', 'uncertain', 'split']) console.log(`  ${OUTCOMES[k].padEnd(6, '　')} ${String(tally[k]).padStart(4)}  ${pct(tally[k])}`)
console.log(`  多抓（不是字卻計票） ${tally.extras} 個`)
console.log('\n── 真實畫數 × 辨識畫數（0 = 沒計票）──')
console.log('  真\\辨    0    1    2    3    4    5  拆開')
for (let t = 1; t <= 5; t++) console.log(`   ${t}   ${confusion[t].map(v => String(v || '·').padStart(4)).join(' ')}`)

const listed = rows.filter(r => flag('--all') || r.err || r.problems.length).sort((a, b) => Math.abs(b.err) - Math.abs(a.err))
if (listed.length) {
  console.log(`\n── ${flag('--all') ? '全部樣本' : '有錯的樣本'}（依誤差排序）──`)
  for (const { s, sc, err, problems } of listed) {
    console.log(`  ${err ? (err > 0 ? '+' : '') + err : ' 0'}`.padEnd(6) + `${s.id}  真 ${sc.truth} / 辨 ${sc.total}  ${problems.join(' ')}${s.note ? `  〔${s.note}〕` : ''}`)
  }
}

if (existsSync(lastRunPath)) {
  const last = JSON.parse(readFileSync(lastRunPath, 'utf8'))
  const better = [], worse = []
  for (const [id, r] of Object.entries(results)) {
    const old = last[id]
    if (!old || old.truth !== r.truth) continue // 新樣本或標註改過，不比
    const before = Math.abs(old.total - old.truth), after = Math.abs(r.total - r.truth)
    if (after < before) better.push(`${id}（${old.total}→${r.total}，真 ${r.truth}）`)
    if (after > before) worse.push(`${id}（${old.total}→${r.total}，真 ${r.truth}）`)
  }
  console.log('\n── 跟上次比 ──')
  console.log(`  變好 ${better.length} 個${better.length ? '：\n    ' + better.join('\n    ') : ''}`)
  console.log(`  變差 ${worse.length} 個${worse.length ? '：\n    ' + worse.join('\n    ') : ''}`)
}
if (!flag('--no-save') && !only) writeFileSync(lastRunPath, JSON.stringify(results, null, 1) + '\n')
console.log()
