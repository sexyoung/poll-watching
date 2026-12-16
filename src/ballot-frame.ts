// Only use the native frame when no resizing, cropping or orientation change
// is needed. Canvas handles rotated phone video and unsupported formats.
export function takeVideoFrame(video: HTMLVideoElement, width: number, height: number) {
  if (typeof VideoFrame === 'undefined' || video.videoWidth !== width || video.videoHeight !== height) return
  try {
    const frame = new VideoFrame(video)
    if (
      frame.visibleRect?.width === width &&
      frame.visibleRect.height === height &&
      !('rotation' in frame && frame.rotation) &&
      !('flip' in frame && frame.flip) &&
      frame.format &&
      !frame.format.startsWith('BGR')
    )
      return frame
    frame.close()
  } catch {
    // Some camera streams allow drawImage but cannot supply a VideoFrame.
  }
}

// The worker owns one outstanding frame at a time. Only measurements, never
// these reusable pixel buffers, are retained by the tracker.
export class BallotFrameReader {
  private rgba = new Uint8ClampedArray(0)
  private planes = new Uint8Array(0)

  async read(frame: VideoFrame) {
    let analysisFrame = frame
    try {
      const { width, height } = frame.visibleRect!
      const { transfer, fullRange } = frame.colorSpace
      // The classifier was trained on decoded signal levels. For HDR YUV,
      // keep those levels instead of applying the display's tone curve.
      // Only the analysis copy uses the training colour space.
      if (
        transfer &&
        ['hlg', 'pq'].includes(transfer) &&
        frame.format &&
        ['I420', 'I420P10', 'NV12'].includes(frame.format)
      ) {
        const bytes = frame.allocationSize()
        if (this.planes.length !== bytes) this.planes = new Uint8Array(bytes)
        const layout = await frame.copyTo(this.planes)
        analysisFrame = new VideoFrame(this.planes, {
          format: frame.format,
          codedWidth: width,
          codedHeight: height,
          layout,
          timestamp: frame.timestamp,
          colorSpace: { matrix: 'bt709', primaries: 'bt709', transfer: 'bt709', fullRange: !!fullRange },
        })
      }
      const size = width * height * 4
      if (this.rgba.length !== size) this.rgba = new Uint8ClampedArray(size)
      const layout = await analysisFrame.copyTo(this.rgba, { format: 'RGBA' })
      if (layout.length !== 1 || layout[0].offset !== 0 || layout[0].stride !== width * 4)
        throw new Error('Unsupported video pixel layout')
      return { data: this.rgba, width, height }
    } finally {
      if (analysisFrame !== frame) analysisFrame.close()
      frame.close()
    }
  }
}
