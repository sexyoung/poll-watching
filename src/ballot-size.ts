import type { ColumnReading } from './ballot-columns'

export type BallotSize = 'small' | 'fit' | 'edge'

export const sizeHints = {
  small: '票面偏小，請靠近或使用光學變焦',
  fit: '票面大小合適',
  edge: '票面靠近邊緣，請讓整張票入鏡',
}

// Analysis pixels per candidate, independent of the size of the phone screen.
// On a six-column ballot these correspond to roughly 160 and 178 px overall.
// These are framing suggestions only, never thresholds for accepting a vote.
const SMALL = 17
const RECOVERED = 19

function measure(reading: ColumnReading, count: number, width: number, height: number) {
  const box = reading.raisedBox ?? reading.bounds
  if (!box || !(box.w > 0 && box.h > 0) || reading.distant === null) return
  const { x, y, w, h } = box
  const row = reading.row
  let pitch = reading.longPaper?.pitch ?? reading.multiScale?.pitch ?? reading.distant?.pitch
  if (pitch === undefined && row?.length === count && count > 1) {
    pitch = (row[count - 1].x - row[0].x) / (count - 1)
  }
  if (pitch === undefined) {
    // Same allowance for the seal and margins as the detector. A narrow
    // fragment or a held tracking patch cannot estimate a full sheet.
    if (!reading.detection && !reading.stampScores && !reading.match) return
    pitch = w / (count + 3.35)
    if (h < pitch * 2.5 || h > pitch * 8) return
  }
  if (!Number.isFinite(pitch) || pitch <= 0) return
  // A clipped sheet can look small. Never suggest zooming further into it.
  if (x <= 2 || y <= 2 || x + w >= width - 2 || y + h >= height - 2) return 'edge'
  // An outline alone may warn about framing before long-row calibration,
  // but cannot confirm that the columns are large enough.
  if (!reading.present && pitch >= SMALL) return
  return pitch
}

export class BallotSizeGuide {
  private current?: BallotSize
  private pending?: BallotSize
  private hits = 0
  private since = 0
  private last = -Infinity

  reset() {
    this.current = this.pending = undefined
    this.hits = 0
    this.last = -Infinity
  }

  // Use the worker's final measurements only. Short gaps are normal during
  // a lift, but isolated detections must not accumulate across presentations.
  update(time: number, reading: ColumnReading | undefined, count: number, width: number, height: number) {
    // Size usually survives a hand-off. Edge contact ends as soon as
    // the camera is recentered, so expire that warning more quickly.
    const expiry = this.current === 'edge' ? 0.8 : 2.5
    if (time < this.last || time - this.last > expiry) this.reset()
    const value = reading && measure(reading, count, width, height)
    if (value === undefined || time === this.last) return this.current
    const threshold = this.current === 'small' ? RECOVERED : SMALL
    const next = value === 'edge' ? 'edge' : value < threshold ? 'small' : 'fit'
    // As a ballot enters or leaves the frame it briefly looks cropped or
    // foreshortened. Require elapsed time as well as distinct camera frames.
    if (next !== this.pending || time - this.last > 0.35) {
      this.since = time
      this.hits = 0
    }
    this.hits++
    this.pending = next
    this.last = time
    const dwell = this.current || next === 'edge' ? 0.45 : 0.22
    if (this.hits >= 3 && time - this.since >= dwell) this.current = next
    return this.current
  }
}
