import { sampleFace } from './ballot-face.ts'
import { createRingReader, sampleRings } from './ballot-rings.ts'
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import { createDetector, frameSeals, withDetection } from './ballot-detector.ts'
import { classifyStamps, classifyThreeYellow, classifyTwoYellow } from './stamp-model.ts'
import { LongPaperGuide } from './ballot-long'
import { readColumns, type PaperMode } from './ballot-columns'
import { BallotTracker, NearYellowTrack } from './ballot-tracker'
import { createInkReader } from './ballot-ink'
import { measureMultiScale } from './multiscale-model.ts'
import { ballotOutline } from './ballot-overlay'
import { BallotOutlineTrack } from './ballot-outline-track'
import { BallotFrameReader } from './ballot-frame'
import { BallotPresentation, printedSheet } from './ballot-presentation'

const reader = new BallotFrameReader()
const guide = new LongPaperGuide()
let previousPaper: PaperMode | undefined
const tracker = new BallotTracker()
const outlineTrack = new BallotOutlineTrack()
const presentation = new BallotPresentation()
const nearYellow = new NearYellowTrack()
let unavailable = false
let inkUnavailable = false
let ringUnavailable = false
let ringReader: Awaited<ReturnType<typeof createRingReader>> | undefined
let inkReader: Awaited<ReturnType<typeof createInkReader>> | undefined
const wasm = new URL(wasmUrl, self.location.href).href
async function loadModel(file: string) {
  const response = await fetch(import.meta.env.BASE_URL + 'models/' + file)
  if (!response.ok) throw new Error('Could not load ' + file)
  return new Uint8Array(await response.arrayBuffer())
}
const detector = createDetector(loadModel, wasm)
// A short-lived worker on the setup screen tests the actual ONNX/WASM
// loader without sending images or warming a live counting session.
if (self.name === 'offline-check') {
  void detector.prepare(6).then(() => self.postMessage(true), () => self.postMessage(false))
}
let warming = false

interface Request {
  image: ImageData | VideoFrame
  needOutline?: boolean
  count: number
  zone: number
  time: number
  paper?: PaperMode
}

// BallotHud waits for the response before transferring the next frame.
self.onmessage = async ({ data }: MessageEvent<Request>) => {
  const { image, count, time, paper } = data
  if (!warming) {
    warming = true
    // A failed warm-up is reported through the regular detection path.
    void detector.prepare(count).catch(() => {})
  }
  // Only the six-column yellow reader supports a wider tracking region.
  // Never force a paper colour based on the number of candidates alone.
  const six = count === 6 && (!paper || paper === 'yellow')
  const zone = six && data.zone === 0.44 && paper === 'yellow' ? 0.85 : data.zone
  let frame
  try {
    frame = image instanceof ImageData ? image : await reader.read(image)
  } catch {
    self.postMessage({ retryCanvas: true })
    return
  }
  const { data: pixels, width, height } = frame
  if (previousPaper && !paper) {
    guide.reset()
    outlineTrack.reset()
    presentation.reset()
  }
  if (!six || (previousPaper && !paper)) nearYellow.reset()
  previousPaper = paper
  let crops: Uint8Array[] | undefined
  let gridQuality: number | undefined
  const classify = (cells: Uint8Array[], quality: number, paperWidth = 0) => {
    crops = cells
    gridQuality = quality
    // Only well-aligned crops of an already locked compact yellow
    // paper use the specialist weights. All other layouts keep the shared CNN.
    if (count === 2 && paper === 'yellow' && quality === 0 && paperWidth >= 235) return classifyTwoYellow(cells)
    return count === 3 && paper === 'yellow' && quality === 0 ? classifyThreeYellow(cells) : classifyStamps(cells)
  }
  const seals = frameSeals(pixels, width, height, count, paper)
  let reading = readColumns(pixels, width, height, count, zone, paper, guide, classify, seals,
    box => printedSheet(pixels, width, height, count, box, 'yellow'))
  const close = six && nearYellow.select(time, pixels, width, height, reading, data.zone)
  if (close) reading = close
  else if (!unavailable) {
    try {
      reading = await withDetection(detector, reading, pixels, width, height, count, zone, paper, classify, seals,
        six ? data.zone : undefined, box => printedSheet(pixels, width, height, count, box, box.tint))
    } catch (error) {
      console.error(error)
      unavailable = true
    }
  }
  if (!presentation.accept(time, width, height, reading)) reading = { present: false }
  // Once the selected paper is known, the first outline needn't wait
  // for a second ONNX model to load or evaluate its stamp crops.
  const preview = (paper: typeof reading) => {
    if (!data.needOutline) return
    const outline = ballotOutline(paper, paper.present)
    if (outline) self.postMessage({ outline })
  }
  const result = tracker.update(time, pixels, width, height, reading)
  if (six && !unavailable && (!result.paper || result.paper === 'yellow')) {
    measureMultiScale(pixels, width, height, zone, data.zone, result, crops, gridQuality, !!close)
    if (!close && !ringUnavailable && result.bounds && result.bounds.y + result.bounds.h / 2 <= data.zone * height) {
      const cells = sampleRings(pixels, width, height, result)
      if (cells) {
        try {
          preview(result)
          ringReader ??= await createRingReader(await loadModel('ballot-rings.onnx'), wasm)
          result.rings = await ringReader.predict(cells)
          result.face = sampleFace(pixels, width, height, result)
        } catch (error) {
          console.error(error)
          ringUnavailable = true
        }
      }
    }
  }
  // Use the full-colour ring reader for small yellow ballots, otherwise
  // inspect the aligned stamp band. Never run both on the same crop.
  if (!result.rings && !inkUnavailable && crops && result.stampScores && result.present &&
      result.distant !== null && !result.detection?.small) {
    try {
      preview(result)
      inkReader ??= await createInkReader(await loadModel('ballot-ink.onnx'), wasm)
      result.ink = await inkReader.predict(crops)
    } catch (error) {
      console.error(error)
      inkUnavailable = true
    }
  }
  const trackedOutline = outlineTrack.update(pixels, width, height, time, ballotOutline(result, result.present))
  self.postMessage({ ...result, trackedOutline, calibrated: guide.calibrated, unavailable, inkUnavailable, ringUnavailable })
}
