import assert from 'node:assert/strict'
import test from 'node:test'
import { pyramid, estimateShift, estimateMotion, locateGlyph, OverlayAnchors, THUMB_WIDTH } from '../src/track.ts'
import { Sheet } from './synth.mjs'

// 縮圖：寫了幾個正字的紙（追蹤靠的就是字和線的紋理）
function frame(dx, dy, { brightness = 0 } = {}) {
  const W = THUMB_WIDTH, H = 284
  const big = new Sheet(W + 80, H + 80, { seed: 3, gradient: 30, noise: 3 })
  for (let y = 20; y < H + 80; y += 22) big.line(0, y, W + 79, y + 2, { r: 0.6, ink: 170 })
  big.tally(50, 60, 40, 5, { r: 1.6 }); big.tally(110, 150, 40, 3, { r: 1.6 }); big.tally(60, 240, 40, 5, { r: 1.6 })
  // 從大圖切出一塊：內容往 (dx, dy) 移動
  const out = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sx = Math.round(x - dx) + 40, sy = Math.round(y - dy) + 40
    for (let c = 0; c < 3; c++) out[4 * (y * W + x) + c] = Math.min(255, big.data[4 * (sy * (W + 80) + sx) + c] + brightness)
    out[4 * (y * W + x) + 3] = 255
  }
  return pyramid(out, W, H)
}

test('估計平移（手晃動）', () => {
  const base = frame(0, 0)
  for (const [dx, dy] of [[0, 0], [3, -2], [-12, 7], [20, 15], [-25, -18], [1, 1]]) {
    const s = estimateShift(base, frame(dx, dy))
    assert.ok(Math.abs(s.dx - dx) <= 1 && Math.abs(s.dy - dy) <= 1, `實際 (${dx}, ${dy})，估計 (${s.dx.toFixed(2)}, ${s.dy.toFixed(2)})`)
  }
})

test('亮度改變（自動曝光）不影響', () => {
  const s = estimateShift(frame(0, 0), frame(6, -4, { brightness: 25 }))
  assert.ok(Math.abs(s.dx - 6) <= 1 && Math.abs(s.dy + 4) <= 1, `估計 (${s.dx}, ${s.dy})`)
})

test('速度：每次比對要夠快，才能每一幀都做', () => {
  const a = frame(0, 0), b = frame(9, -6)
  const t0 = performance.now()
  for (let i = 0; i < 50; i++) estimateShift(a, b)
  const ms = (performance.now() - t0) / 50
  assert.ok(ms < 4, `平均 ${ms.toFixed(2)} ms`)
})

test('紙面同時平移和旋轉時，追蹤能找回兩種方向的角度', () => {
  const base = frame(0, 0)
  const { w,h,px } = base.levels[0]
  for (const degrees of [-5, 5]) {
    const angle = degrees * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle)
    const rgba = new Uint8ClampedArray(w*h*4)
    for (let y=0; y<h; y++) for (let x=0; x<w; x++) {
      const u=x-w/2-4, v=y-h/2+3
      const sx=Math.round(c*u+s*v+w/2), sy=Math.round(-s*u+c*v+h/2)
      const gray = 200 + (sx>=0 && sx<w && sy>=0 && sy<h ? px[sy*w+sx] : 0)
      rgba.fill(gray, (y*w+x)*4, (y*w+x)*4+3)
    }
    const motion = estimateMotion(base, pyramid(rgba,w,h))
    assert.ok(Math.abs(motion.angle-angle) < Math.PI/180)
    assert.ok(Math.abs(motion.dx-4) < 1 && Math.abs(motion.dy+3) < 1)
  }
})

test('紙面靜止、手在下半部移動時，字框留在紙上', () => {
  function withHand(left) {
    const { w, h, px } = frame(0, 0).levels[0]
    const data = new Uint8ClampedArray(w * h * 4)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const hand = ((x - left) / 66) ** 2 + ((y - 214) / 74) ** 2 < 1
      const i = y * w + x
      data.fill(hand ? 92 : 209 + px[i], 4 * i, 4 * i + 3)
    }
    return pyramid(data, w, h)
  }
  const m = estimateMotion(withHand(102), withHand(73))
  assert.ok(Math.hypot(m.dx, m.dy) < 1 && Math.abs(m.angle) < Math.PI / 180, JSON.stringify(m))
})


test('逐字核對會忽略錯誤的整頁位移，遮住筆跡時停止畫框', () => {
  const base = frame(0, 0).levels[0]
  const locate = (target, dx, dy) => locateGlyph(base, target, 30, 40, 40, 40, dx, dy)
  assert.deepEqual(locate(base, 25, 18), { dx: 0, dy: 0 })
  assert.deepEqual(locate(frame(9, -6).levels[0], 10, -5), { dx: 9, dy: -6 })
  const covered = { ...base, px: new Float32Array(base.px.length) }
  assert.equal(locate(covered, 0, 0), null)
})

test('已核對的框可跨過短暫失配，移動、換字或逾時則隱藏', () => {
  const anchors = new OverlayAnchors()
  const match = { x: 30, y: 40 }
  anchors.position(1, 0, 29, 40, match, 3)
  assert.equal(anchors.position(1, 150, 31, 40, null, 3)?.x, 30)
  assert.equal(anchors.position(1, 160, 40, 40, null, 3), null)
  assert.equal(anchors.position(2, 170, 30, 40, null, 3), null)
  anchors.prune(251)
  assert.equal(anchors.position(1, 251, 30, 40, null, 3), null)
})

test('仍在追蹤的完整字每幀都有框，失配時沿用最後位置，新掃描也可直接起框', () => {
  const anchors = new OverlayAnchors()
  anchors.position(7, 0, 80, 60, { x: 80, y: 60 }, 4, true)
  anchors.prune(600)
  assert.equal(anchors.position(7, 600, 81, 60, null, 4, true)?.x, 80)
  assert.equal(anchors.position(7, 610, 95, 60, null, 4, true)?.x, 80)
  anchors.prune(901)
  assert.deepEqual(anchors.position(7, 901, 90, 60, null, 4, true), { x: 90, y: 60 })
})
