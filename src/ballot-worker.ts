import { readColumns } from './ballot-columns'

self.onmessage = ({ data }: MessageEvent<{ image: ImageData; count: number; zone: number }>) => {
  const { image, count, zone } = data
  self.postMessage(readColumns(image.data, image.width, image.height, count, zone))
}
