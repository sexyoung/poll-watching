// 合成「手寫正字」測試影像：筆畫抖動、傾斜、粗細不一、光線不均、雜訊、斷筆、表格線。
export function rng(seed) {
  let s = seed >>> 0 || 1
  return () => {
    s ^= s << 13; s >>>= 0
    s ^= s >>> 17
    s ^= s << 5; s >>>= 0
    return s / 4294967296
  }
}

// 正字筆順，座標為字框內 0..1
export const STROKES = [
  [0.1, 0.06, 0.9, 0.06],   // 1 上橫
  [0.5, 0.06, 0.5, 0.94],   // 2 中豎
  [0.5, 0.5, 0.84, 0.5],    // 3 中短橫
  [0.18, 0.5, 0.18, 0.94],  // 4 左短豎
  [0.0, 0.94, 1.0, 0.94],   // 5 底橫
]

export class Sheet {
  constructor(width, height, { seed = 1, paper = 225, gradient = 0, noise = 6 } = {}) {
    this.width = width
    this.height = height
    this.random = rng(seed)
    this.data = new Uint8ClampedArray(width * height * 4)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      // 左亮右暗的光線梯度，加上感光雜訊
      const v = paper - gradient * x / width + (this.random() - 0.5) * 2 * noise
      const p = 4 * (y * width + x)
      this.data[p] = this.data[p + 1] = this.data[p + 2] = v
      this.data[p + 3] = 255
    }
  }
  // ink 可以是灰階數字，或 [r, g, b]（例如紅色印刷）
  dot(cx, cy, r, ink) {
    const [ir, ig, ib] = Array.isArray(ink) ? ink : [ink, ink, ink]
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
      if (x < 0 || y < 0 || x >= this.width || y >= this.height) continue
      if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) continue
      const p = 4 * (y * this.width + x)
      this.data[p] = Math.min(this.data[p], ir)
      this.data[p + 1] = Math.min(this.data[p + 1], ig)
      this.data[p + 2] = Math.min(this.data[p + 2], ib)
    }
  }
  // 手寫感的線：沿線正弦抖動 + 粗細變化，可選擇中間斷開
  line(ax, ay, bx, by, { r = 2, wobble = 0, ink = 50, gapAt = -1, gapLen = 0 } = {}) {
    const len = Math.hypot(bx - ax, by - ay)
    const nx = -(by - ay) / len, ny = (bx - ax) / len
    const phase = this.random() * 6, freq = 1 + this.random() * 2
    const steps = Math.ceil(len * 2)
    for (let i = 0; i <= steps; i++) {
      const u = i / steps
      if (gapAt >= 0 && Math.abs(u - gapAt) * len < gapLen / 2) continue
      const off = wobble * Math.sin(phase + u * freq * Math.PI)
      this.dot(ax + (bx - ax) * u + nx * off, ay + (by - ay) * u + ny * off, r * (0.85 + 0.3 * Math.sin(u * 7 + phase)), ink)
    }
  }
  // 在 (x, y) 寫一個 size 大小、count 畫的正字
  tally(x, y, size, count, { r = 2, tilt = 0, jitter = 0.03, wobble = 0, gap = null } = {}) {
    const rad = tilt * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad)
    const map = (u, v) => {
      const dx = (u - 0.5) * size, dy = (v - 0.5) * size
      return [x + size / 2 + dx * c - dy * s, y + size / 2 + dx * s + dy * c]
    }
    const j = () => (this.random() - 0.5) * 2 * jitter
    STROKES.slice(0, count).forEach(([u0, v0, u1, v1], index) => {
      const [ax, ay] = map(u0 + j(), v0 + j())
      const [bx, by] = map(u1 + j(), v1 + j())
      const broken = gap && gap.stroke === index
      this.line(ax, ay, bx, by, { r, wobble, gapAt: broken ? gap.at : -1, gapLen: broken ? gap.len : 0 })
    })
  }
}
