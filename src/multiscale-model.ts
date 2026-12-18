import type { ColumnReading } from './ballot-columns'
import { distantScores } from './distant-model.ts'
import { measureLift } from './distant-row.ts'
import weights from './multiscale-model.json' with { type: 'json' }
import { sampleMultiScale } from './multiscale-row.ts'

export function multiScaleScores(cells: Uint8Array) {
  return distantScores(cells, weights)
}

export function measureMultiScale(
  pixels: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  zone: number,
  raisedZone: number,
  reading: ColumnReading,
  crops?: Uint8Array[],
  quality?: number,
  localOnly = false,
) {
  // When the motion area extends onto the table, both classifiers must
  // use the same verified raised paper. Otherwise keep the normal reader.
  const row =
    raisedZone < zone && !localOnly
      ? measureLift(pixels, width, height, zone, raisedZone, reading)
      : sampleMultiScale(pixels, width, height, zone, raisedZone, reading, crops, quality, localOnly)
  if (!row) return
  reading.multiScale = { pitch: row.pitch, quality: row.quality, scores: multiScaleScores(row.cells) }
  reading.raisedBox = row.box
  return row
}
