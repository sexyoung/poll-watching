// 壓力測試：隨機產生 N 張記票紙影像，統計辨識正確率與耗時。
// 用法：node tests/stress.mjs [張數]
import { readTallies } from '../src/vision.ts'
import { Sheet, rng } from './synth.mjs'

const N = Number(process.argv[2] ?? 200)
const only = process.argv[3] ? Number(process.argv[3]) : 0 // 指定單一 seed 時印出詳細差異
const offset = Number(process.env.SEED_OFFSET ?? 0) // 換一批影像（驗證不是只對某批調參）
const byPaper = {}, countPaper = {}
let exact = 0, offBy = 0, flaggedWhenWrong = 0, wrong = 0, ms = 0
const failures = []
for (let seed = only || offset + 1; seed <= (only || offset + N); seed++) {
  const random = rng(seed * 7919)
  const W = 720, H = 405
  const sheet = new Sheet(W, H, { seed, gradient: random() * 90, noise: 4 + random() * 8, paper: 200 + random() * 40 })
  const size = 45 + random() * 50
  const pen = Math.max(1.2, size * (0.02 + random() * 0.035))
  // 紙張種類：白紙、記票紙表格線、筆記本橫線、方格紙
  const paperKind = ['plain', 'table', 'notebook', 'grid'][Math.floor(random() * 4)]
  const ruled = paperKind === 'table'
  if (paperKind === 'notebook' || paperKind === 'grid') {
    const spacing = size * (0.4 + random() * 0.7), lineInk = 140 + random() * 70, lineR = 0.6 + random() * 0.6
    for (let y = 5 + random() * spacing; y < H; y += spacing) sheet.line(0, y, W - 1, y + (random() - 0.5) * 6, { r: lineR, ink: lineInk })
    if (paperKind === 'grid') for (let x = 5 + random() * spacing; x < W; x += spacing) sheet.line(x, 0, x + (random() - 0.5) * 6, H - 1, { r: lineR, ink: lineInk })
  }
  const cols = Math.floor((W - 40) / (size * 1.4)), rows = Math.floor((H - 30) / (size * 1.5))
  let expected = 0
  const truth = []
  for (let r = 0; r < rows; r++) {
    if (ruled) sheet.line(5, 12 + r * size * 1.5, W - 5, 12 + r * size * 1.5, { r: 0.8 + random(), ink: 80 + random() * 60 })
    for (let c = 0; c < cols; c++) {
      if (random() < 0.15) continue
      const n = random() < 0.6 ? 5 : 1 + Math.floor(random() * 5)
      expected += n
      truth.push({ x: 20 + c * size * 1.4, y: 25 + r * size * 1.5, n })
      sheet.tally(20 + c * size * 1.4, 25 + r * size * 1.5, size, n, {
        r: pen, tilt: (random() - 0.5) * 14, wobble: size * random() * 0.03, jitter: 0.02 + random() * 0.03,
        gap: random() < 0.1 ? { stroke: Math.floor(random() * n), at: 0.3 + random() * 0.4, len: pen * 1.5 } : null,
      })
    }
  }
  countPaper[paperKind] = (countPaper[paperKind] ?? 0) + 1
  const t0 = performance.now()
  const result = readTallies(sheet.data, W, H)
  ms += performance.now() - t0
  if (only) {
    console.log('paper', paperKind, 'size', size.toFixed(0), 'pen', pen.toFixed(1), 't', result.strokeWidth.toFixed(1), 'expected', expected, 'got', result.total)
    console.log('ruled', result.ruledLines.map(b => `[${b.x0},${b.y0}-${b.x1},${b.y1}]`).join(' '))
    const used = new Set()
    for (const t of truth) {
      const inside = result.strokes.filter(k => { const cx = (k.x0 + k.x1) / 2, cy = (k.y0 + k.y1) / 2; return cx >= t.x - size * 0.15 && cx <= t.x + size * 1.15 && cy >= t.y - size * 0.15 && cy <= t.y + size * 1.15 })
      inside.forEach(k => used.add(k))
      if (inside.length !== t.n) console.log('  字', JSON.stringify(t), '偵測到', inside.length, inside.map(k => `${k.orientation}[${k.x0},${k.y0}-${k.x1},${k.y1}]`).join(' '))
    }
    for (const k of result.strokes) if (!used.has(k)) console.log('  多出', `${k.orientation}[${k.x0},${k.y0}-${k.x1},${k.y1}]`)
  }
  if (result.total === expected) exact++
  else {
    wrong++
    offBy += Math.abs(result.total - expected)
    if (result.uncertain > 0) flaggedWhenWrong++
    failures.push({ seed, paper: paperKind, expected, got: result.total, uncertain: result.uncertain, size: +size.toFixed(0), pen: +pen.toFixed(1) })
    byPaper[paperKind] = (byPaper[paperKind] ?? 0) + 1
  }
}
console.log(`影像 ${N} 張，總數完全正確 ${exact}（${(100 * exact / N).toFixed(1)}%）`)
console.log(`錯誤 ${wrong} 張，其中 ${flaggedWhenWrong} 張有標示「待確認」；平均誤差 ${(offBy / Math.max(1, wrong)).toFixed(2)} 票`)
console.log('各紙張錯誤數', Object.keys(countPaper).map(k => `${k} ${byPaper[k] ?? 0}/${countPaper[k]}`).join('、'))
console.log(`平均辨識時間 ${(ms / N).toFixed(1)} ms / 張（720×405）`)
for (const f of failures.sort((a, b) => Math.abs(b.got - b.expected) - Math.abs(a.got - a.expected)).slice(0, 12)) console.log('  ', JSON.stringify(f))
