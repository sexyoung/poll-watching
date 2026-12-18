import { describeInvalid } from '../ballot-face'
import { useEffect, useMemo, useState, type RefObject } from 'react'
import { takeVideoFrame } from '../ballot-frame'
import { describeInk } from '../ballot-ink'
import { BallotSession } from '../ballot-session'
import { BallotSizeGuide, sizeHints, type BallotSize } from '../ballot-size'
import { MAX_CANDIDATES } from '../ballot'
import { BallotDisplay, outlineExpired, type BallotOverlay } from '../ballot-overlay'
import type { Quad } from '../sheet'
import type { ColumnReading } from '../ballot-columns'
import type { Frame } from '../capture'
import type { Role } from '../hooks/useRole'

const paperLabels = {
  yellow: '黃票', 'printed-yellow': '黃票', white: '白票', pink: '紅／粉紅票', other: '其他票色',
}

type WorkerReply =
  | { retryCanvas: true }
  | { outline: Quad }
  | (ColumnReading & { trackedOutline?: Quad; calibrated: boolean; unavailable: boolean; inkUnavailable: boolean; ringUnavailable: boolean })

export function BallotHud({
  overlay,
  role,
  hidden,
  frame,
}: {
  overlay: RefObject<BallotOverlay | null>
  role: Role
  hidden: boolean
  frame: () => Frame | null
}) {
  const [count, setCount] = useState(0)
  const [reviewText, setReviewText] = useState('')
  const [unavailable, setUnavailable] = useState(false)
  const [zone, setZone] = useState(1)
  const [sizeGuide] = useState(() => new BallotSizeGuide())
  const [size, setSize] = useState<BallotSize>()
  const session = useMemo(() => new BallotSession(count, true, count === 6, count === 6), [count])
  const waiting = '等待亮票，定位後會出現灰框'
  const [message, setMessage] = useState(waiting)
  const [calibrated, setCalibrated] = useState(false)
  const [, refresh] = useState(0)
  useEffect(() => {
    sizeGuide.reset()
    setSize(undefined)
    setUnavailable(false)
    setReviewText('')
    setMessage('正在準備辨識')
    setCalibrated(false)
    if (hidden || !count) {
      session.resetPaper()
      return
    }
    const display = new BallotDisplay()
    const worker = new Worker(new URL('../ballot-worker.ts', import.meta.url), { type: 'module' })
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    let timer: ReturnType<typeof setTimeout>
    let active = true
    let nativeFrames = true
    let captured = 0
    let lastVideoTime = -1
    let cancelFrame: (() => void) | undefined
    const schedule = () => {
      const source = frame()?.img
      if (source instanceof HTMLVideoElement && source.requestVideoFrameCallback) {
        const handle = source.requestVideoFrameCallback((_now, info) => sample(info.mediaTime))
        cancelFrame = () => source.cancelVideoFrameCallback(handle)
      } else {
        timer = setTimeout(() => sample(), 35)
      }
    }
    const sample = (mediaTime?: number) => {
      const video = frame()
      if (!video || !ctx) {
        display.reset()
        sizeGuide.reset()
        setSize(undefined)
        overlay.current = null
        setMessage(waiting)
        timer = setTimeout(schedule, 180)
        return
      }
      if (video.img instanceof HTMLVideoElement) {
        const time = mediaTime ?? video.img.currentTime
        if (time === lastVideoTime) {
          schedule()
          return
        }
        lastVideoTime = time
      }
      const scale = Math.min(1, 1920 / Math.max(video.w, video.h))
      const w = Math.round(video.w * scale),
        h = Math.round(video.h * scale)
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
      }
      captured = performance.now()
      const request = { count, zone, paper: session.paper, time: lastVideoTime,
        needOutline: !overlay.current || outlineExpired(overlay.current, captured) }
      if (nativeFrames && video.img instanceof HTMLVideoElement) {
        const image = takeVideoFrame(video.img, w, h)
        if (image) {
          try {
            worker.postMessage({ ...request, image }, [image])
            return
          } catch {
            image.close()
            nativeFrames = false
          }
        }
      }
      ctx.drawImage(video.img, 0, 0, w, h)
      const image = ctx.getImageData(0, 0, w, h)
      worker.postMessage({ ...request, image }, [image.data.buffer])
    }
    worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
      if (!active) return
      if ('retryCanvas' in data) {
        nativeFrames = false
        schedule()
        return
      }
      // This frame is still being analysed. Only the final response can
      // advance the session, show a number or request another camera frame.
      if ('outline' in data) {
        overlay.current = { corners: data.outline, status: { state: 'pending', label: '辨識中' }, width: canvas.width, height: canvas.height, captured }
        return
      }
      setUnavailable(data.unavailable)
      setCalibrated(data.calibrated)
      const previousPaper = session.paper
      const event = session.observe(lastVideoTime, data)
      const present = session.hasPaper(data) && session.tracking
      // A provisional long white outline can help with framing before the
      // full row is calibrated. It is never used to open a vote here.
      const provisional = count >= 10 && !data.present && data.detection
      const sheet = present || provisional ? data : undefined
      const measured = sizeGuide.update(lastVideoTime, sheet, count, canvas.width, canvas.height)
      if (data.ringUnavailable) setReviewText('遠距圈印模型無法使用，改用多尺度判號')
      else if (data.inkUnavailable) setReviewText('印記模型無法使用，請人工覆核')
      else if (event) {
        const result = event.candidate ? '已計 ' + event.candidate + ' 號' : '待確認'
        setReviewText(event.invalid ? '上一張初判無效票 · ' + describeInvalid(event.invalid) + '，請人工覆核'
          : '上一張' + result + (event.review ? ' · ' + describeInk(event.review) : ''))
      }
      if (event || previousPaper !== session.paper) refresh((n) => n + 1)
      const next = display.update(session, data, lastVideoTime, canvas.width, canvas.height, captured, data.trackedOutline)
      const hint = next && (sheet || data.held || data.trackedOutline || next.captured < captured) ? measured : undefined
      overlay.current = next && hint ? { ...next, size: hint } : next
      setSize(hint)
      const status = overlay.current?.status
      if (status) setMessage(status.state === 'valid' ? '暫判 ' + status.label + ' 號，放下後計票' : status.label)
      else if (present && data.distant !== null) setMessage('確認圈印中')
      else if (data.held && session.tracking) setMessage('持續追蹤同張選票')
      else setMessage(waiting)
      schedule()
    }
    worker.onerror = () => {
      overlay.current = null
      setSize(undefined)
      setMessage('辨識中斷，請重新開啟相機')
    }
    schedule()
    return () => {
      active = false
      overlay.current = null
      cancelFrame?.()
      clearTimeout(timer)
      worker.terminate()
      if (session.finish()) refresh((n) => n + 1)
    }
  }, [hidden, count, frame, role, zone, session, overlay, sizeGuide])
  const totals = (
    <div className="ballot-totals" aria-label="已辨識票數">
      {session.counts.map((total, i) => (
        <span key={i}>{i + 1} 號 {total} 票</span>
      ))}
      {session.invalid > 0 && <span>初判無效 {session.invalid} 張</span>}
      {session.unresolved > 0 && <span>待確認 {session.unresolved} 張</span>}
    </div>
  )
  return (
    <section className="hud ballot-hud" hidden={hidden}>
      {count > 0 && (
        <div className="ballot-size" aria-live="polite" aria-atomic="true">
          {size && sizeHints[size]}
        </div>
      )}
      <label>
        {role === 'solo' ? '單機亮票' : '亮票端'} · 候選人數（必填）
        <select required aria-label="本場候選人數" value={count || ''} onChange={(e) => {
          const next = Number(e.target.value)
          if (zone === 0.44 && next !== 6) setZone(1)
          setCount(next)
        }}>
          <option value="">選擇候選人數</option>
          {Array.from({ length: MAX_CANDIDATES }, (_, i) => i + 1).map((n) => (
            <option key={n} value={n}>
              {n} 位候選人
            </option>
          ))}
        </select>
      </label>
      <label>
        亮票位置（選填）
        <select aria-label="亮票位置" value={zone} onChange={(e) => setZone(Number(e.target.value))}>
          <option value={1}>全畫面</option>
          <option value={0.5}>票面中心在上半部</option>
          <option value={0.55}>票面中心在上方 55%</option>
          {count === 6 && <option value={0.44}>上方 44% 讀票，85% 追蹤移動</option>}
          <option value={0.25}>票面中心在上方四分之一</option>
        </select>
      </label>
      {count > 0 && (
        <div className="ballot-paper">
          {unavailable ? '定位模型無法使用，已切回原有定位 · ' : 'AI 自動辨識 · '}
          {session.paper ? (
            <>
              已鎖定{paperLabels[session.paper]}
              {calibrated && ' · 已校準欄距'}
              <button type="button" onClick={() => {
                session.resetPaper()
                sizeGuide.reset()
                overlay.current = null
                setSize(undefined)
                setCalibrated(false)
                refresh((n) => n + 1)
              }}>{calibrated ? '重新偵測票色與欄距' : '重新偵測票色'}</button>
            </>
          ) : '自動偵測票色'}
        </div>
      )}
      <output>{count ? message : '請先設定這張票的候選人數'}</output>
      {reviewText && <span role="status">{reviewText}</span>}
      {count > 9 ? (
        <details key={count}>
          <summary>已辨識 {session.counts.reduce((sum, n) => sum + n, 0)} 票 · 待確認 {session.unresolved} 張</summary>
          {totals}
        </details>
      ) : count > 0 && totals}
    </section>
  )
}
