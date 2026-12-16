import { useEffect, useMemo, useState, type RefObject } from 'react'
import { takeVideoFrame } from '../ballot-frame'
import { BallotSession } from '../ballot-session'
import { MAX_CANDIDATES } from '../ballot'
import type { ColumnReading } from '../ballot-columns'
import type { Frame } from '../capture'
import type { Role } from '../hooks/useRole'

const paperLabels = {
  yellow: '黃票', 'printed-yellow': '黃票', white: '白票', pink: '紅／粉紅票', other: '其他票色',
}

export interface BallotOverlay {
  bounds: NonNullable<ColumnReading['bounds']>
  detection?: ColumnReading['detection']
  candidate: number | null
  width: number
  height: number
  captured: number
}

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
  const [ai, setAi] = useState(false)
  const [locate, setLocate] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [zone, setZone] = useState(1)
  const session = useMemo(() => new BallotSession(count, locate), [count, locate])
  const waiting = '等待亮票'
  const [message, setMessage] = useState(waiting)
  const [calibrated, setCalibrated] = useState(false)
  const [, refresh] = useState(0)
  useEffect(() => {
    setUnavailable(false)
    setMessage(locate ? '正在載入定位模型' : waiting)
    setCalibrated(false)
    if (hidden || !count) {
      session.resetPaper()
      return
    }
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
      const request = { count, zone, ai, locate, paper: session.paper, time: lastVideoTime }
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
    worker.onmessage = ({ data }: MessageEvent<(ColumnReading & { calibrated: boolean; unavailable: boolean }) | { retryCanvas: true }>) => {
      if (!active) return
      if ('retryCanvas' in data) {
        nativeFrames = false
        schedule()
        return
      }
      setUnavailable(data.unavailable)
      setCalibrated(data.calibrated)
      const previousPaper = session.paper
      const event = session.observe(lastVideoTime, data)
      if (event || previousPaper !== session.paper) refresh((n) => n + 1)
      // A previous consensus alone cannot locate a mark on a blurred frame.
      const present = session.hasPaper(data)
      const number = present && data.bounds ? session.previewCandidate() : null
      overlay.current = data.bounds && (present || data.detection)
        ? {
            bounds: data.bounds,
            // Once the long row fits, its bounds include both outermost columns.
            detection: data.longPaper ? undefined : data.detection,
            candidate: number,
            width: canvas.width,
            height: canvas.height,
            captured,
          }
        : null
      if (present) setMessage(number ? '暫判 ' + number + ' 號，放下後計票' : '正在確認圈印')
      else if (data.held && session.tracking) setMessage('持續追蹤同張選票')
      else setMessage(data.detection ? '確認白票欄位中' : waiting)
      schedule()
    }
    worker.onerror = () => {
      overlay.current = null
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
  }, [hidden, count, ai, locate, frame, role, zone, session, overlay])
  const totals = (
    <div className="ballot-totals" aria-label="已辨識票數">
      {session.counts.map((total, i) => (
        <span key={i}>{i + 1} 號 {total} 票</span>
      ))}
      {session.unresolved > 0 && <span>待確認 {session.unresolved} 張</span>}
    </div>
  )
  return (
    <section className="hud ballot-hud" hidden={hidden}>
      <label>
        {role === 'solo' ? '單機亮票' : '亮票端'} · 單排選票
        <select aria-label="本場候選人數" value={count} onChange={(e) => setCount(Number(e.target.value))}>
          <option value={0}>選擇候選人數</option>
          {Array.from({ length: MAX_CANDIDATES }, (_, i) => i + 1).map((n) => (
            <option key={n} value={n}>
              {n} 位候選人
            </option>
          ))}
        </select>
      </label>
      {!count && (
        <label>
          <input type="checkbox" checked={ai || locate} disabled={locate} onChange={(e) => setAi(e.target.checked)} />
          AI 輔助圈印（實驗，已測試 6 人黃票與 14 人白票）
        </label>
      )}
      {!count && (
        <label>
          <input type="checkbox" checked={locate} onChange={(e) => setLocate(e.target.checked)} />
          AI 票面定位（實驗，含圈印辨識）
        </label>
      )}
      {count > 0 && (
        <label>
          亮票位置
          <select value={zone} onChange={(e) => setZone(Number(e.target.value))}>
            <option value={1}>全畫面</option>
            <option value={0.5}>票面中心在上半部</option>
            <option value={0.25}>票面中心在上方四分之一</option>
          </select>
        </label>
      )}
      {count > 0 && (
        <div className="ballot-paper">
          {locate && (unavailable ? '定位模型無法使用，已切回原有定位 · ' : 'AI 定位 · ')}
          {ai && !locate && count >= 4 && (!session.paper || session.paper === 'yellow' || (session.paper === 'white' && count >= 10)) && 'AI 輔助 · '}
          {session.paper ? (
            <>
              已鎖定{paperLabels[session.paper]}
              {calibrated && ' · 已校準欄距'}
              <button type="button" onClick={() => {
                session.resetPaper()
                setCalibrated(false)
                refresh((n) => n + 1)
              }}>{calibrated ? '重新偵測票色與欄距' : '重新偵測票色'}</button>
            </>
          ) : '自動偵測票色'}
        </div>
      )}
      <output>{count ? message : '請先設定這張票的候選人數'}</output>
      {count > 9 ? (
        <details key={count}>
          <summary>已辨識 {session.counts.reduce((sum, n) => sum + n, 0)} 票 · 待確認 {session.unresolved} 張</summary>
          {totals}
        </details>
      ) : count > 0 && totals}
    </section>
  )
}
