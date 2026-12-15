import { readColumns, type PaperMode } from './ballot-columns'

self.onmessage = ({ data }: MessageEvent<{ image: ImageData; count: number; zone: number; paper?: PaperMode }>) => {
  const { image, count, zone, paper } = data
  self.postMessage(readColumns(image.data, image.width, image.height, count, zone, paper))
}
