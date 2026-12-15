import { LongPaperGuide } from './ballot-long'
import { readColumns, type PaperMode } from './ballot-columns'
import { BallotTracker } from './ballot-tracker'

const guide = new LongPaperGuide()
let previousPaper: PaperMode | undefined
const tracker = new BallotTracker()

self.onmessage = ({ data }: MessageEvent<{ image: ImageData; count: number; zone: number; time: number; paper?: PaperMode }>) => {
  const { image, count, zone, time, paper } = data
  const { data: pixels, width, height } = image
  if (previousPaper && !paper) guide.reset()
  previousPaper = paper
  const reading = readColumns(pixels, width, height, count, zone, paper, guide)
  const result = tracker.update(time, pixels, width, height, reading)
  self.postMessage({ ...result, calibrated: guide.calibrated })
}
