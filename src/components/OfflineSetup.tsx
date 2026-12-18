import { useEffect, useRef, useState } from 'react'
import { offlineController, prepareOffline } from '../offline'

type Status = 'idle' | 'working' | 'ready' | 'error'

export function OfflineSetup() {
  const [status, setStatus] = useState<Status>('idle')
  const [detail, setDetail] = useState('')
  const job = useRef<AbortController | null>(null)
  const supported = window.isSecureContext && 'serviceWorker' in navigator && 'caches' in window

  async function run(repair: boolean) {
    job.current?.abort()
    const check = new AbortController()
    job.current = check
    const timer = setTimeout(() => check.abort(Error('準備逾時，請檢查連線後重試')), 120_000)
    setStatus('working')
    setDetail('正在準備離線檔案')
    try {
      if (repair) void navigator.storage?.persist?.().catch(() => false)
      const version = await prepareOffline(repair, setDetail, check.signal)
      if (check.signal.aborted) return
      setDetail('版本 ' + version.slice(0, 8) + ' · 出發前請斷網重開並試拍')
      setStatus('ready')
    } catch (error) {
      if (job.current !== check) return
      setDetail(error instanceof DOMException ? '請檢查連線與儲存空間' :
        error instanceof Error ? error.message : '請連網後重試')
      setStatus('error')
    } finally {
      clearTimeout(timer)
      if (job.current === check) job.current = null
    }
  }

  useEffect(() => {
    if (supported && offlineController()) void run(false)
    return () => {
      job.current?.abort()
      job.current = null
    }
  }, [supported])

  if (!supported) return <p className="note">離線啟動需要 HTTPS 及支援離線儲存的瀏覽器。</p>
  const ready = status === 'ready'
  return (
    <section className="offline" data-status={status} aria-label="離線啟動">
      <div role="status">
        <b>{ready ? '可離線使用' : status === 'error' ? '離線尚未就緒' : '離線啟動'}</b>
        <span>{detail || '約 16.5 MB，含兩種辨識程式與模型'}</span>
      </div>
      {status !== 'working' && <button type="button" onClick={() => void run(true)}>
        {ready ? '重新檢查' : status === 'error' ? '重新準備' : '準備離線使用'}
      </button>}
    </section>
  )
}
