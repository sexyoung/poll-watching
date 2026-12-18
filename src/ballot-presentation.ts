import type { ColumnReading, PaperMode } from './ballot-columns'
import type { Rect } from './geometry'

type Pixels = Uint8Array | Uint8ClampedArray

// A sheet seen in a hand-off can have an intact seal and a readable row.
// Look for more paper underneath, in two separate strips so a narrow
// strip of yellow tape or a sleeve alone does not indicate a pile.
function overPile(data: Pixels, width: number, height: number, box: Rect) {
  function coverage(from: number, to: number) {
    let hits = 0, visible = 0
    for (let j = 0; j < 8; j++) {
      const y = Math.floor(box.y + box.h * (from + (j + .5) * (to - from) / 8))
      if (y < 0) continue
      if (y >= height) break
      for (let i = 0; i < 16; i++) {
        const x = Math.floor(box.x + box.w * ((i + .5) / 10 - .3))
        if (x < 0 || x >= width) continue
        const k = 4 * (y * width + x), g = data[k + 1]
        visible++
        if (g > 128 && g - data[k + 2] > 31 && Math.abs(data[k] - g) < 28) hits++
      }
    }
    return visible >= 16 ? hits / visible : 0
  }
  const below = coverage(1.04, 1.85)
  if (below > .09 && coverage(1.85, 3.4) > .1) return true
  return below > .04 && coverage(-.6, -.05) > .2
}

// Check the face before running the stamp readers. Sample relative to the
// expected column width, not a particular camera resolution or paper size.
// Leave the stamp band out: an unmarked sheet must pass the same checks.
export function printedSheet(data: Pixels, width: number, height: number, count: number, box: Rect, tint: PaperMode) {
  const { x, y, w, h } = box
  const pitch = w / (count + 3.35)
  if (!(w > 0 && h > 0) || h < 2.85 * pitch || h > 9 * pitch) return false
  const yellow = tint === 'yellow' || tint === 'printed-yellow'
  const pink = tint === 'pink'
  // On a short sheet one hand can occupy half the portrait area. Keep
  // the compact CNN and its own seal/colour checks for those layouts.
  if (count <= 3) return true
  const offset = Math.max(1, Math.round(.26 * pitch))
  const bands = Math.min(count, 8)
  let seal = 0, samples = 0, paper = 0, red = 0, strokes = 0, printed = 0
  // Keep the sample count bounded even for long ballots. The left end
  // often has fingers across it, so a hidden seal alone isn't a veto.
  for (let j = 0; j < 12; j++) {
    const py = Math.floor(y + h * (.22 + .045 * j))
    if (py < 0 || py >= height) continue
    for (let i = 0; i < 12; i++) {
      const px = Math.floor(x + pitch * (.25 + i * .22))
      if (px < 0 || px >= width) continue
      const k = 4 * (py * width + px)
      if (data[k] > 95 && data[k] - data[k + 1] > 43 && data[k] - data[k + 2] > 47) seal++
    }
    for (let i = 0; i < bands * 5; i++) {
      // Take five samples within each selected column. A uniform stride
      // across a long row can land between every other pair of portraits.
      const band = Math.floor(i / 5)
      const column = Math.floor((band + .5) * count / bands)
      const px = Math.floor(x + pitch * (3 + column + (i % 5 + .5) / 5))
      if (px < offset || px >= width - offset) continue
      const k = 4 * (py * width + px)
      const r = data[k], g = data[k + 1], b = data[k + 2]
      samples++
      if (yellow ? g > 100 && g - b > 20 && r - g < 40 && g - r < 28
        : pink ? r > 145 && r - g > 15 && b - g > -8 && b > 100
        : g > 125 && Math.abs(r - g) < 37 && Math.abs(b - g) < 40) paper++
      if (r - g > 43 && r - b > 47) red++
      if (Math.min(data[k - 4 * offset + 1], data[k + 4 * offset + 1]) - g > 12) {
        strokes++
        printed |= 1 << band
      }
    }
  }
  // Overlapping sheets have red seals and shadows scattered through the
  // portrait row. A yellow shirt can fill the box but has no repeated print.
  if (!samples || paper < samples * (yellow ? .79 : .66) || (!pink && red > samples * .065)) return false
  let hits = 0
  for (; printed; printed &= printed - 1) hits++
  const sealed = !pink && seal >= 5 && (strokes >= 3 || seal >= 18)
  const row = hits >= bands * .6 && strokes >= samples * .035
  if (!sealed && !row) return false
  if (yellow && (overPile(data, width, height, box) || (y <= 2 && !sealed))) return false
  return true
}

interface Pose {
  time: number
  box: Rect
  raised: boolean
  origin: number
}

// Only a verified face can enter this track. It carries no number or vote.
// A low, stationary sheet may be a real ballot waiting on the table. Require
// upward travel there, but accept a clearly displayed sheet on camera start.
export class BallotPresentation {
  private last?: Pose
  private width = 0
  private height = 0

  reset() { this.last = undefined }

  accept(time: number, width: number, height: number, reading: ColumnReading) {
    const box = reading.bounds
    if (!box) return true
    const last = this.last
    const cy = box.y + box.h * .5
    const related = last && width === this.width && height === this.height &&
      time > last.time && time - last.time <= .2 &&
      Math.abs(box.w - last.box.w) < last.box.w * .4 &&
      Math.abs(box.x + box.w / 2 - last.box.x - last.box.w / 2) < last.box.w * .55 &&
      Math.abs(cy - last.box.y - last.box.h / 2) < last.box.h
    const origin = related ? Math.max(last.origin, cy) : cy
    const rising = origin - cy > .25 * box.h
    // Even a continuously tracked sheet must leave the display area
    // once lowered. Its place on the table is not a new presentation.
    const raised = cy <= height * .62 || (cy < height * .8 && (rising || !!(related && last.raised)))
    this.width = width
    this.height = height
    this.last = { time, box, raised, origin }
    return raised
  }
}
