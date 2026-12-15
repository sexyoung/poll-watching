import { readColumns, type PaperMode } from './ballot-columns'
import { BallotTracker } from './ballot-tracker'

const tracker = new BallotTracker()

self.onmessage = ({ data }: MessageEvent<{ image: ImageData; count: number; zone: number; time: number; paper?: PaperMode }>) => {
  const { image, count, zone, time, paper } = data
  const { data: pixels, width, height } = image
  const reading = readColumns(pixels, width, height, count, zone, paper)
  self.postMessage(tracker.update(time, pixels, width, height, reading))
}
