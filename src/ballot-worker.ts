import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import { createDetector, frameSeals, withDetection } from './ballot-detector.ts'
import { classifyStamps } from './stamp-model.ts'
import { LongPaperGuide } from './ballot-long'
import { readColumns, type PaperMode } from './ballot-columns'
import { BallotTracker } from './ballot-tracker'
import { BallotFrameReader } from './ballot-frame'

const reader = new BallotFrameReader()
const guide = new LongPaperGuide()
let previousPaper: PaperMode | undefined
const tracker = new BallotTracker()
let unavailable = false
const detector = createDetector(async (file) => {
  const response = await fetch(import.meta.env.BASE_URL + 'models/' + file)
  if (!response.ok) throw new Error('Could not load ' + file)
  return new Uint8Array(await response.arrayBuffer())
}, new URL(wasmUrl, self.location.href).href)

interface Request {
  image: ImageData | VideoFrame
  ai: boolean
  locate?: boolean
  count: number
  zone: number
  time: number
  paper?: PaperMode
}

// BallotHud waits for the response before transferring the next frame.
self.onmessage = async ({ data }: MessageEvent<Request>) => {
  const { image, count, zone, time, paper, ai, locate } = data
  let frame
  try {
    frame = image instanceof ImageData ? image : await reader.read(image)
  } catch {
    self.postMessage({ retryCanvas: true })
    return
  }
  const { data: pixels, width, height } = frame
  if (previousPaper && !paper) guide.reset()
  previousPaper = paper
  const classify = ai || locate ? classifyStamps : undefined
  const seals = frameSeals(pixels, width, height, count, paper)
  let reading = readColumns(pixels, width, height, count, zone, paper, guide, classify, seals)
  if (locate && !unavailable) {
    try {
      reading = await withDetection(detector, reading, pixels, width, height, count, zone, paper, classify, seals)
    } catch (error) {
      console.error(error)
      unavailable = true
    }
  }
  const result = tracker.update(time, pixels, width, height, reading)
  self.postMessage({ ...result, calibrated: guide.calibrated, unavailable })
}
