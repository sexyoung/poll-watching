import { BallotSession } from '../../../src/ballot-session.ts'
import { takeVideoFrame } from '../../../src/ballot-frame.ts'

// Like BallotHud, submit one frame at a time and ask for the next callback
// only after the worker replied. No seeks, pre-decoding or inference queue.
export async function play({ file, start, zone, workerFile, trace }) {
  const worker = new Worker(workerFile, { type: 'module' })
  const session = new BallotSession(6, true, true, true)
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.src = '/' + file + '.mp4'
  document.body.appendChild(video)
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  const rows = [], events = []
  const wait = (time, image) => new Promise((resolve, reject) => {
    worker.onerror = e => reject(new Error(e.message))
    worker.onmessage = e => resolve(e.data)
    worker.postMessage({ image, count: 6, zone, ai: false, locate: true, raisedZone: zone,
      multiScale: true, fast: true, review: false, paper: 'yellow', time },
      [image instanceof ImageData ? image.data.buffer : image])
  })
  try {
    return await new Promise((resolve, reject) => {
      let native = true, pending = false, last = -1, t0
      const timeout = setTimeout(() => reject(new Error('playback timeout')), 180000)
      video.onerror = () => reject(new Error(video.error?.message))
      function finish() {
        if (pending) return
        clearTimeout(timeout)
        const event = session.finish()
        if (event) events.push({ ...event, closed: null })
        const { droppedVideoFrames, totalVideoFrames } = video.getVideoPlaybackQuality()
        resolve({ file, start, width: video.videoWidth, height: video.videoHeight, zone,
          duration: video.duration, wall: (performance.now()-t0)/1000, native,
          droppedVideoFrames, totalVideoFrames, rows, events })
      }
      video.onended = finish
      function schedule() {
        if (video.ended) return finish()
        video.requestVideoFrameCallback((now, info) => sample(now, info).catch(reject))
      }
      async function sample(now, info) {
        if (last === info.mediaTime) return schedule()
        pending = true
        last = info.mediaTime
        const time = start + last
        const t = performance.now()
        const w = video.videoWidth, h = video.videoHeight
        let image = native && takeVideoFrame(video, w, h)
        if (!image) {
          native = false
          if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
          ctx.drawImage(video, 0, 0)
          image = ctx.getImageData(0, 0, w, h)
        }
        const r = await wait(time, image)
        if (r.retryCanvas) {
          native = false
          pending = false
          return schedule()
        }
        if (r.unavailable || r.ringUnavailable) throw Error('Worker model loading failed')
        const e = session.observe(time, r)
        const visible = session.hasPaper(r) && r.distant !== null && !!r.bounds
        const preview = visible ? session.previewCandidate() : null
        const end = performance.now()
        if (e) events.push({ ...e, closed: time + (end - t)/1000 })
        // Optional worker result trace permits paired comparisons on identical inputs.
        const reading = trace && (r.present || r.held || r.confirmation) ? r : undefined
        rows.push({ reading, time, elapsed: end-t, preview, visible, ring: !!r.rings,
          lift: session.presentationStart, presented: info.presentedFrames, lag: t-now })
        pending = false
        schedule()
      }
      t0 = performance.now()
      schedule()
      video.play().catch(reject)
    })
  } finally {
    worker.terminate()
    video.remove()
  }
}
