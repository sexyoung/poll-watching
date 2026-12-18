import type { ColumnReading } from './ballot-columns'
import { sampleRow } from './distant-row.ts'
import { CELL_SIZE } from './stamp-cells.ts'

// Both the printed rules and the portraits describe the same six cells.
// Normalize the existing high-resolution crops instead of resizing the camera frame.
export function normalizeStrip(crops: Uint8Array[]) {
  if (crops.length !== 6 || crops.some((c) => c.length !== CELL_SIZE ** 2)) return
  const cells = new Uint8Array(6 * 144)
  let visible = 0
  for (const [j, crop] of crops.entries()) {
    if (!crop.some((v) => v > 0)) continue
    visible++
    for (let i = 0; i < 144; i++) {
      const x = (((i % 12) + 0.5) * CELL_SIZE) / 12 - 0.5
      const y = ((((i / 12) | 0) + 0.5) * CELL_SIZE) / 12 - 0.5
      const a = x % 1,
        b = y % 1,
        k = (y | 0) * CELL_SIZE + (x | 0),
        m = k + CELL_SIZE
      cells[j * 144 + i] = Math.round(
        (crop[k] * (1 - a) + crop[k + 1] * a) * (1 - b) + (crop[m] * (1 - a) + crop[m + 1] * a) * b,
      )
    }
  }
  return visible >= 3 ? { cells, visible } : undefined
}

export function sampleMultiScale(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  zone: number,
  raisedZone: number,
  reading: ColumnReading,
  crops?: Uint8Array[],
  gridQuality = 0,
  localOnly = false,
) {
  const box = reading.bounds
  if (!reading.present || !box || (reading.paper && reading.paper !== 'yellow')) return
  const pitch = box.w / 9.35
  if (pitch >= 15 && crops && reading.stampScores && box.y + box.h / 2 <= raisedZone * height) {
    const strip = normalizeStrip(crops)
    if (strip) return { cells: strip.cells, pitch, quality: 80 + 4 * strip.visible + gridQuality, box }
  }
  // Never search the rest of the scene to fill in a missing stamp strip
  // while the close sheet and its seal are still in view.
  if (localOnly) return
  const row = sampleRow(pixels, width, height, zone, reading, true)
  if (!row || row.box.y + row.box.h / 2 > raisedZone * height) return
  return row
}
