import assert from 'node:assert/strict'
import test from 'node:test'
import { GlyphFusion } from '../src/fuse.ts'
import { rng } from './synth.mjs'

// 假的辨識結果：每個字是 5 畫（或指定畫數）的方框，位置在原影像座標 (x, y) 加上晃動
function frame(glyphs, { dx = 0, dy = 0 } = {}) {
  const gs = glyphs.map(({ x, y, count = 5, size = 40 }) => {
    const x0 = x + dx, y0 = y + dy
    const strokes = Array.from({ length: count }, (_, i) => ({ orientation: i % 2 ? 'v' : 'h', x0, y0: y0 + i * 8, x1: x0 + size, y1: y0 + i * 8 + 2, length: size, pixels: size * 2, darkness: size }))
    return { x0, y0, x1: x0 + size, y1: y0 + size, strokes, count, valid: true }
  })
  const r = { total: gs.reduce((s, g) => s + g.count, 0), strokes: gs.flatMap(g => g.strokes), glyphs: gs, uncertain: 0, complete: gs.filter(g => g.count === 5).length, strokeWidth: 2, ruledLines: [], occluded: false, tooDark: false }
  return { r, skew: null, rect: { x: 0, y: 0, w: 720, h: 960 }, scale: 1, thumb: null, frameW: 720 }
}
const still = { dx: 0, dy: 0, angle: 0, cx: 0, cy: 0 }

// 18 個正字（跟實際錄影一樣的排列）
const GRID = []
for (let row = 0; row < 3; row++) for (let col = 0; col < 2; col++) GRID.push({ x: 150 + col * 90, y: 60 + row * 90 })
for (let row = 0; row < 3; row++) for (let col = 0; col < 4; col++) GRID.push({ x: 110 + col * 70, y: 500 + row * 70 })

test('每張影格隨機漏字時，融合後總數不跳動', () => {
  const random = rng(7)
  const fusion = new GlyphFusion()
  let rawRight = 0, fusedRight = 0, fusedChanges = 0, previous = null
  let ox = 0, oy = 0
  for (let i = 0; i < 100; i++) {
    // 手晃：每張移動幾個像素（已知位移）
    const mx = (random() - 0.5) * 12, my = (random() - 0.5) * 12
    ox += mx; oy += my
    const kept = GRID.filter(() => random() > 0.15)
    const f = frame(kept, { dx: ox, dy: oy })
    const fused = fusion.push(i * 100, f, i ? { ...still, dx: mx, dy: my } : null)
    if (f.r.total === 90) rawRight++
    if (i < 2) continue
    if (fused.total === 90) fusedRight++
    if (previous !== null && fused.total !== previous) fusedChanges++
    previous = fused.total
  }
  assert.ok(rawRight < 10, `原始讀數正確 ${rawRight} 次`)
  assert.ok(fusedRight >= 95, `融合後正確 ${fusedRight}/98 次`)
  assert.ok(fusedChanges <= 2, `融合後跳動 ${fusedChanges} 次`)
})

test('字的位置跟著最新影格（框不會停在舊位置）', () => {
  const fusion = new GlyphFusion()
  fusion.push(0, frame([{ x: 100, y: 100 }]), null)
  const r = fusion.push(100, frame([{ x: 110, y: 104 }]), { ...still, dx: 10, dy: 4 })
  assert.equal(r.glyphs.length, 1)
  assert.equal(r.glyphs[0].x0, 110)
  assert.equal(r.glyphs[0].y0, 104)
})

test('偶發一次的誤判不會冒出來；持續出現的新字很快會顯示', () => {
  const fusion = new GlyphFusion()
  fusion.push(0, frame([{ x: 100, y: 100 }]), still)
  // 只出現一張的假字
  let r = fusion.push(100, frame([{ x: 100, y: 100 }, { x: 400, y: 400, count: 1 }]), still)
  assert.equal(r.total, 5)
  r = fusion.push(200, frame([{ x: 100, y: 100 }]), still)
  assert.equal(r.total, 5)
  // 新寫的字：連續兩張都看到就顯示
  fusion.push(300, frame([{ x: 100, y: 100 }, { x: 250, y: 100, count: 1 }]), still)
  r = fusion.push(400, frame([{ x: 100, y: 100 }, { x: 250, y: 100, count: 1 }]), still)
  assert.equal(r.total, 6)
})

test('字的畫數改變（多寫一畫）時，很快跟上；字移出畫面後消失', () => {
  const fusion = new GlyphFusion()
  let t = 0, r
  for (let i = 0; i < 5; i++) r = fusion.push(t += 100, frame([{ x: 100, y: 100, count: 3 }]), still)
  assert.equal(r.total, 3)
  for (let i = 0; i < 6; i++) r = fusion.push(t += 100, frame([{ x: 100, y: 100, count: 4 }]), still)
  assert.equal(r.total, 4)
  for (let i = 0; i < 20; i++) r = fusion.push(t += 100, frame([]), still)
  assert.equal(r.total, 0)
})

test('第一張影格（例如剛開相機）直接顯示，不必等', () => {
  const fusion = new GlyphFusion()
  const r = fusion.push(0, frame(GRID), null)
  assert.equal(r.total, 90)
})

test('重複看清五畫後，短暫漏畫仍保留五票，持續變化則更新', () => {
  const fusion = new GlyphFusion()
  const push = (time, count) => fusion.push(time, frame([{ x: 100, y: 100, count }]), still)
  push(0, 5)
  const id = push(100, 5).glyphs[0].trackId
  for (const t of [200, 300, 400]) {
    const r = push(t, 3)
    assert.equal(r.total, 5)
    assert.equal(r.glyphs[0].trackId, id)
  }
  push(1500, 3)
  assert.equal(push(1700, 3).total, 3)
})

test('空白之後首次看清第一橫就顯示一票', () => {
  const fusion = new GlyphFusion()
  assert.equal(fusion.push(0, frame([]), still).total, 0)
  const first = frame([{ x: 100, y: 100, count: 1 }])
  first.r.glyphs[0].clearFirstStroke = true
  assert.equal(fusion.push(100, first, still).total, 1)
})

test('筆在移動時，同一條留在紙面的第一橫仍算一票', () => {
  const fusion = new GlyphFusion()
  fusion.push(0, frame([]), still)
  const f = frame([{ x: 100, y: 100, count: 1 }])
  f.r.glyphs[0].clearFirstStroke = true
  for (const time of [100, 200, 300]) {
    assert.equal(fusion.push(time, f, { ...still, dx: 48 }).total, 1)
  }
})

test('掃描連續漏掉已確認的字，只要紙上筆跡仍相符就保留；換空白紙後消失', async () => {
  const { pyramid } = await import('../src/track.ts')
  const { Sheet } = await import('./synth.mjs')
  const page = new Sheet(160, 160)
  const blank = pyramid(page.data, 160, 160)
  page.tally(40, 40, 40, 5, { r: 2 })
  const paper = pyramid(page.data, 160, 160)
  const fusion = new GlyphFusion()
  const scan = (time, seen, thumb) => fusion.push(time, { ...frame(seen), thumb, frameW: 160 }, still)
  const glyph = [{ x: 40, y: 40 }]
  const id = scan(0, glyph, paper).glyphs[0].trackId
  scan(100, glyph, paper)
  for (let t = 200; t <= 3000; t += 100) {
    const r = scan(t, [], paper)
    assert.equal(r.total, 5)
    assert.equal(r.glyphs[0].trackId, id)
  }
  let result
  for (let t = 3100; t <= 5000; t += 100) result = scan(t, [], blank)
  assert.equal(result.total, 0)
})
