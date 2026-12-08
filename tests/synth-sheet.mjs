// 合成「中選會記票紙」影像：紅色格線、格內紅色印刷數字（5～100）、依序填寫的手寫正字，
// 可用四個角模擬斜拍的透視變形。
import { Sheet, STROKES, rng } from './synth.mjs'
import { quadMapper } from '../src/sheet.ts'

const RED = [205, 60, 70]
// 七段顯示器式的小數字（印刷數字用）
const SEGMENTS = { 0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg' }
const SEG = { a: [0, 0, 1, 0], b: [1, 0, 1, 0.5], c: [1, 0.5, 1, 1], d: [0, 1, 1, 1], e: [0, 0.5, 0, 1], f: [0, 0, 0, 0.5], g: [0, 0.5, 1, 0.5] }

/**
 * @param {object} o
 * @param {number[]} o.votes 每欄本張的票數（0～100）
 * @param {Array<{x:number,y:number}>} o.quad 記票格區域四個角（左上、右上、右下、左下）
 */
export function makeTallySheet({ width = 1280, height = 960, votes, quad, seed = 1, pen = 2.2, gridR = 1.1, digitR = 0.9, gradient = 30, noise = 5, wobble = 1 }) {
  const random = rng(seed)
  const sheet = new Sheet(width, height, { seed, gradient, noise, paper: 232 })
  const map = quadMapper(quad)
  const K = votes.length * 2
  const line = (u0, v0, u1, v1, opts) => { const a = map(u0, v0), b = map(u1, v1); sheet.line(a.x, a.y, b.x, b.y, opts) }
  // 格線：候選人之間的分隔線較粗
  for (let k = 0; k <= K; k++) line(k / K, 0, k / K, 1, { r: k % 2 === 0 ? gridR * 1.6 : gridR, ink: RED })
  for (let r = 0; r <= 10; r++) line(0, r / 10, 1, r / 10, { r: gridR, ink: RED })
  // 格內印刷數字：每格下方置中
  for (let k = 0; k < K; k++) for (let r = 0; r < 10; r++) {
    const printed = String(((k % 2) * 10 + r + 1) * 5)
    // 單位座標：一格寬 1/K、高 1/10；數字高為格高的 18%，寬為格寬的 12%
    const cu = (k + 0.5) / K, cv = (r + 0.88) / 10
    const dh = 0.18 / 10, dw = 0.12 / K, gap = 0.05 / K
    const total = printed.length * dw + (printed.length - 1) * gap
    printed.split('').forEach((ch, i) => {
      const left = cu - total / 2 + i * (dw + gap)
      for (const seg of SEGMENTS[ch]) {
        const [a, b, c, d] = SEG[seg]
        line(left + a * dw, cv - dh / 2 + b * dh, left + c * dw, cv - dh / 2 + d * dh, { r: digitR, ink: RED })
      }
    })
  }
  // 手寫正字：每欄依序填格（左小欄由上而下，再右小欄）
  votes.forEach((n, column) => {
    for (let cell = 0; cell < 20 && n > 0; cell++) {
      const strokes = Math.min(5, n)
      n -= strokes
      const sub = Math.floor(cell / 10), row = cell % 10
      const k = column * 2 + sub
      const size = 0.72, tilt = (random() - 0.5) * 0.1
      const j = () => (random() - 0.5) * 0.06
      STROKES.slice(0, strokes).forEach(([a, b, c, d]) => {
        const cu = (x, y) => (k + 0.5 + (x - 0.5) * size + (y - 0.5) * tilt) / K
        const cv = (x, y) => (row + 0.47 + (y - 0.5) * size - (x - 0.5) * tilt) / 10
        const ax = a + j(), ay = b + j(), bx = c + j(), by = d + j()
        line(cu(ax, ay), cv(ax, ay), cu(bx, by), cv(bx, by), { r: pen, ink: 45, wobble })
      })
    }
  })
  return sheet
}
