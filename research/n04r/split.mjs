// 小票候選區的改良版：與 src/ballot-proposals.ts 的 smallYellowProposals 相同，
// 但形狀不合格的色塊會先腐蝕切斷細長的相連背景（例如黑板上緣的黃色飾條），
// 再對拆出的子區塊重新檢查。只供研究，未改動 src/。
import { components } from '../../src/vision.ts'

// 與 src/ballot-proposals.ts 的 printedYellow 相同（該函式未匯出，這裡照抄）。
export function printedYellow(data, width, box) {
  const { x, y, w, h } = box
  let red = 0, bands = 0
  const step = Math.max(1, Math.floor(w / 80))
  const delta = Math.max(2, Math.round(w / 34)) * 4
  const clipped = x <= step || x + w >= width - step
  for (let v = Math.floor(h * .16); v < h * .8; v += step) {
    for (let u = Math.ceil(w * .05); u < w * .94; u += step) {
      const k = ((y + v) * width + x + u) * 4, g = data[k + 1]
      if (u < w * .34) {
        if (data[k] - g > 38 && g > 50 && g - data[k + 2] > 8) red++
      } else if (Math.min(data[k - delta + 1], data[k + delta + 1]) - g > 12) {
        bands |= 1 << Math.floor((u / w - .34) / .2)
      }
    }
    if (bands === 0b111 || (red >= 4 && (!clipped || bands !== 0))) return true
  }
  return false
}

const shapeOk = (bw, bh, pixels) =>
  !(bw < 28 || bw > 112 || bh < 13 || bh > 86 || bw < bh || bw > bh * 3.1 || pixels < Math.max(190, bw * bh * .34))

// 十字結構元素腐蝕 r 次。
function erode(mask, w, h, r) {
  let src = mask
  for (let n = 0; n < r; n++) {
    const dst = new Uint8Array(w * h)
    for (let y = 1; y < h - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        const k = y * w + x
        if (src[k] && src[k - 1] && src[k + 1] && src[k - w] && src[k + w]) dst[k] = 1
      }
    src = dst
  }
  return src
}

export function smallYellowProposalsSplit(data, width, height, zone, { radius = 2, stats } = {}) {
  const w = width >> 1
  const h = Math.min(height >> 1, Math.ceil((zone * height + 86) / 2))
  const mask = new Uint8Array(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * width + x) * 8
      const r = data[i], g = data[i + 1], b = data[i + 2]
      if (r > 134 && g > 125 && g - b > 22 && r - b > 24 && Math.abs(r - g) < 32) mask[y * w + x] = 1
    }
  const boxes = []
  const accept = (c, split) => {
    if (c.y0 + c.y1 + 1 > height * zone) return
    const box = { tint: 'yellow', x: c.x0 * 2, y: c.y0 * 2, w: (c.x1 - c.x0 + 1) * 2, h: (c.y1 - c.y0 + 1) * 2 }
    if (printedYellow(data, width, box)) {
      if (split) box.split = true
      boxes.push(box)
    }
  }
  const comps = components(mask, w, h)
  const rejected = []
  for (const c of comps) {
    const bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1
    if (shapeOk(bw, bh, c.pixels)) accept(c, false)
    // 只拆「大到可能含一張票」的區塊，略過小碎片。
    else if (bw >= 28 && bh >= 13 && c.pixels >= 190) rejected.push(c)
  }
  if (rejected.length && radius > 0) {
    // 只在被排除的區塊範圍內腐蝕，避免影響已通過的票。
    const sub = new Uint8Array(w * h)
    for (const c of rejected)
      for (let y = c.y0; y <= c.y1; y++)
        for (let x = c.x0; x <= c.x1; x++) sub[y * w + x] = mask[y * w + x]
    const eroded = erode(sub, w, h, radius)
    for (const c of components(eroded, w, h)) {
      // 腐蝕後的外框往外補回 radius，接近原本的紙邊。
      const g = {
        x0: Math.max(0, c.x0 - radius), y0: Math.max(0, c.y0 - radius),
        x1: Math.min(w - 1, c.x1 + radius), y1: Math.min(h - 1, c.y1 + radius),
      }
      const bw = g.x1 - g.x0 + 1, bh = g.y1 - g.y0 + 1
      // 重新以原遮罩計算外框內的像素，填滿率與原規則一致。
      let pixels = 0
      for (let y = g.y0; y <= g.y1; y++) for (let x = g.x0; x <= g.x1; x++) pixels += mask[y * w + x]
      if (shapeOk(bw, bh, pixels)) accept({ ...g, pixels }, true)
    }
  }
  if (stats) { stats.rejected = rejected.length; stats.split = boxes.filter((b) => b.split).length }
  return boxes.sort((a, b) => b.w * b.h - a.w * a.h).slice(0, 4)
}
