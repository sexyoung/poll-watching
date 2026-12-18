// Compare the frozen distant classifier against the standard reader on
// exactly the same presentation windows. No reference labels are loaded.
import { measureLift } from '../../src/distant-row.ts'
import { readLift } from '../../src/distant-model.ts'

export function compareRows(width, height, zone) {
  const w = width >> 1,
    h = height >> 1
  const small = new Uint8Array(w * h * 4)
  let rows = []
  function observe(time, pixels, reading) {
    if (!reading.present || !reading.bounds) return
    const native = { ...reading }
    measureLift(pixels, width, height, zone, zone, native)
    // Reduce the input to match the distant reader's 6–30 px column
    // pitch while preserving the reference reader's paper geometry.
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = (y * width + x) * 8,
          q = p + width * 4
        const k = (y * w + x) * 4
        for (let i = 0; i < 3; i++) {
          small[k + i] = (pixels[p + i] + pixels[p + 4 + i] + pixels[q + i] + pixels[q + 4 + i] + 2) >> 2
        }
      }
    }
    const half = ({ x, y }) => ({ x: x / 2, y: y / 2 })
    const box = reading.bounds,
      det = reading.detection
    const scaled = {
      present: true,
      bounds: { ...half(box), w: box.w / 2, h: box.h / 2 },
      detection: det && { ...det, corners: det.corners.map(half) },
    }
    measureLift(small, w, h, zone, zone, scaled)
    rows.push({ time, native: native.distant, half: scaled.distant })
  }
  function finish(event) {
    const within = rows.filter((r) => r.time >= event.start && r.time <= event.end)
    rows = []
    const result = {}
    for (const mode of ['native', 'half']) {
      const matched = within.filter((r) => r[mode]).map((r) => ({ ...r[mode], time: r.time }))
      const lift = readLift(matched)
      result[mode] = { candidate: lift?.candidate ?? null, frames: matched.length, second: lift?.best.time }
    }
    return result
  }
  return {
    observe,
    finish,
    reset() {
      rows = []
    },
  }
}
