import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Stage, type Scene } from './components/Stage'
import { Menu } from './components/Menu'
import { Hud } from './components/Hud'
import { SheetPanel } from './components/SheetPanel'
import { HelpPanel } from './components/HelpPanel'
import { CameraIcon } from './components/Icons'
import { useSheetSettings } from './hooks/useSheetSettings'
import { Recognizer, type FreeView, type SheetView } from './recognizer'
import { captureFree, captureSheet, type Frame } from './capture'
import type { Rect } from './geometry'
import type { Point } from './sheet'

type Source = { kind: 'camera' } | { kind: 'photo'; bitmap: ImageBitmap }
type Mode = 'free' | 'sheet'
type Tone = 'info' | 'warn' | 'bad'
interface Message { text: string; tone: Tone; ms?: number }

export function App() {
  const [source, setSource] = useState<Source | null>(null)
  const [frozen, setFrozen] = useState(false)
  const [mode, setMode] = useState<Mode>('free')
  const [showOverlay, setShowOverlay] = useState(true)
  const [roi, setRoi] = useState<Rect | null>(null)
  const [corners, setCorners] = useState<Point[]>([]) // 影像座標，依點選順序
  const [menuOpen, setMenuOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [folded, setFolded] = useState(false)
  const [cameraBusy, setCameraBusy] = useState(false)
  const [freeView, setFreeView] = useState<FreeView | null>(null)
  const [sheetView, setSheetView] = useState<SheetView | null>(null)
  const [message, setMessage] = useState<Message | null>(null)
  const { settings, setColumns, stepSheetNo, sheetNoOf, columnName } = useSheetSettings()

  const live = source?.kind === 'camera' && !frozen
  const video = useRef<HTMLVideoElement>(null)
  const stream = useRef<MediaStream | null>(null)
  const still = useRef<HTMLCanvasElement | null>(null) // 暫停畫面時保留當下影格
  const recognizer = useRef<Recognizer | null>(null)

  // 辨識與畫面繪製在 React 之外持續進行，從這兩個 ref 讀最新狀態
  const state = useRef({ source, frozen, mode, roi, corners, columns: settings.columns, live })
  state.current = { source, frozen, mode, roi, corners, columns: settings.columns, live }
  const scene = useRef<Scene>(null!)
  scene.current = { mode, live, roi, corners, showOverlay, free: freeView?.frame ?? null, sheet: sheetView?.sheet ?? null }

  /** 目前要顯示／辨識的影像 */
  const frame = useCallback((): Frame | null => {
    const { source, frozen } = state.current
    if (!source) return null
    if (frozen) return still.current ? { img: still.current, w: still.current.width, h: still.current.height } : null
    if (source.kind === 'photo') return { img: source.bitmap, w: source.bitmap.width, h: source.bitmap.height }
    const v = video.current
    return v && v.readyState >= 2 && v.videoWidth ? { img: v, w: v.videoWidth, h: v.videoHeight } : null
  }, [])

  useEffect(() => {
    const rec = new Recognizer()
    rec.onFree = setFreeView
    rec.onSheet = setSheetView
    rec.onError = text => setMessage({ text, tone: 'bad' })
    rec.capture = () => {
      const f = frame()
      if (!f) return null
      const s = state.current
      return s.mode === 'sheet' ? captureSheet(f, s.corners, s.columns, s.live) : captureFree(f, s.roi, s.live)
    }
    recognizer.current = rec
    return () => { rec.dispose(); recognizer.current = null }
  }, [frame])

  // 畫面來源、模式、範圍、角點、欄數改變：重新開始辨識（即時相機連續辨識；照片、暫停畫面辨識一次）
  useEffect(() => {
    const rec = recognizer.current
    if (!rec) return
    rec.restart()
    setFreeView(null)
    setSheetView(null)
    if (!source) { rec.stop(); return }
    if (live) rec.start()
    else { rec.stop(); rec.request() }
  }, [source, live, mode, roi, corners, settings.columns])

  // 換掉照片後才釋放舊照片（畫面已經不再使用它）
  useEffect(() => () => { if (source?.kind === 'photo') source.bitmap.close() }, [source])

  // 提示訊息：有時效的（例如點卡片看原因）時間到自動消失
  useEffect(() => {
    if (!message?.ms) return
    const timer = setTimeout(() => setMessage(null), message.ms)
    return () => clearTimeout(timer)
  }, [message])

  const changeSource = (next: Source | null) => {
    setSource(next)
    setFrozen(false)
    setRoi(null)
    setCorners([])
    setMessage(null)
  }

  const stopCamera = useCallback(() => {
    stream.current?.getTracks().forEach(track => track.stop())
    stream.current = null
    if (video.current) video.current.srcObject = null
  }, [])
  useEffect(() => {
    window.addEventListener('pagehide', stopCamera)
    return () => window.removeEventListener('pagehide', stopCamera)
  }, [stopCamera])

  const toggleCamera = async () => {
    if (stream.current) {
      stopCamera()
      changeSource(null)
      return
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      changeSource(null)
      setMessage({ text: '這個瀏覽器無法使用相機。手機請用 HTTPS 網址開啟；電腦可用 localhost。', tone: 'bad' })
      return
    }
    setCameraBusy(true)
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } },
      })
      stream.current = s
      video.current!.srcObject = s
      await video.current!.play()
      changeSource({ kind: 'camera' })
      s.getVideoTracks()[0].addEventListener('ended', () => {
        stopCamera()
        changeSource(null)
        setMessage({ text: '相機連線中斷，請重新開啟。', tone: 'bad' })
      }, { once: true })
    } catch (error) {
      stopCamera()
      changeSource(null)
      setMessage({
        text: error instanceof DOMException && error.name === 'NotAllowedError'
          ? '相機權限未開啟。請在瀏覽器的網站設定允許相機，再試一次。'
          : '無法啟動相機。請確認裝置有可用相機，並關閉其他正在使用相機的程式。',
        tone: 'bad',
      })
    } finally {
      setCameraBusy(false)
    }
  }

  const openPhoto = async (file: File) => {
    try {
      const bitmap = await createImageBitmap(file)
      stopCamera()
      changeSource({ kind: 'photo', bitmap })
    } catch {
      setMessage({ text: '無法讀取這張照片，請換一張 JPG 或 PNG。', tone: 'bad' })
    }
  }

  const toggleFreeze = () => {
    if (source?.kind !== 'camera') return
    if (!frozen) {
      const v = video.current!
      const c = still.current ?? (still.current = document.createElement('canvas'))
      c.width = v.videoWidth
      c.height = v.videoHeight
      c.getContext('2d')!.drawImage(v, 0, 0)
    }
    setFrozen(!frozen)
  }

  const reset = () => (mode === 'sheet' ? setCorners([]) : setRoi(null))

  const toggleMode = () => {
    setMode(m => (m === 'sheet' ? 'free' : 'sheet'))
    setMessage(null)
  }

  // 點卡片：顯示該欄要確認的原因，6 秒後消失
  const cardInfo = (column: number) => {
    const c = sheetView?.sheet.columns[column]
    if (!c) return
    setMessage(c.warnings.length
      ? { text: `${columnName(column)}：${c.warnings.join('；')}`, tone: 'warn', ms: 6000 }
      : { text: `${columnName(column)}：本張 ${c.votes} 票，每格都符合依序填寫。`, tone: 'info', ms: 6000 })
  }

  // 記票紙模式下，畫面只用卡片上方的空間，避免卡片蓋住要點的角
  const app = useRef<HTMLElement>(null)
  const panel = useRef<HTMLElement>(null)
  const sheetVisible = mode === 'sheet' && !!source
  useLayoutEffect(() => {
    if (!sheetVisible) return
    const layout = () => {
      if (!app.current || !panel.current) return
      const gap = app.current.getBoundingClientRect().bottom - panel.current.getBoundingClientRect().top + 6
      app.current.style.setProperty('--stage-b', `${Math.max(0, gap)}px`)
    }
    layout()
    const observer = new ResizeObserver(layout)
    observer.observe(panel.current!)
    window.addEventListener('resize', layout)
    return () => { observer.disconnect(); window.removeEventListener('resize', layout) }
  }, [sheetVisible])

  // 畫面上只留必要的提示，讓使用者看到完整畫面
  const toast: Message | null = message ?? (mode === 'free' && freeView?.frame.r.tooDark ? { text: '畫面太暗', tone: 'bad' } : null)

  return (
    <main id="app" ref={app} className={sheetVisible ? 'sheet-mode' : undefined}>
      <Stage visible={!!source} scene={scene} frame={frame}
        onRoi={setRoi} onCorners={setCorners} onTouch={() => setHelpOpen(false)} />
      <video id="video" ref={video} autoPlay muted playsInline />

      {/* 尚未開啟相機時：跟相機畫面同一個版面，只是沒有影像 */}
      <section id="empty" hidden={!!source}>
        <button id="startBig" className="shutter" type="button" aria-label="開啟相機" disabled={cameraBusy} onClick={toggleCamera}>
          <CameraIcon />
        </button>
        <p>開啟相機</p>
      </section>

      <p id="toast" role="status" hidden={!toast} data-tone={toast?.tone}>{toast?.text}</p>

      <Menu open={menuOpen} onOpenChange={setMenuOpen}
        sheetMode={mode === 'sheet'} cameraOn={source?.kind === 'camera'} cameraBusy={cameraBusy}
        frozen={frozen} canFreeze={source?.kind === 'camera'}
        canReset={mode === 'sheet' ? corners.length > 0 : !!roi} showOverlay={showOverlay}
        onToggleMode={toggleMode} onToggleCamera={toggleCamera} onPhoto={openPhoto} onToggleFreeze={toggleFreeze}
        onReset={reset} onToggleOverlay={() => setShowOverlay(v => !v)} onHelp={() => setHelpOpen(v => !v)} />

      <Hud view={mode === 'free' && source ? freeView : null} />

      <SheetPanel ref={panel} hidden={!sheetVisible} folded={folded} onFold={() => setFolded(f => !f)}
        columns={settings.columns} onColumns={setColumns} sheetNoOf={sheetNoOf} onStepSheetNo={stepSheetNo}
        columnName={columnName} cornerCount={corners.length} view={sheetView} onCardInfo={cardInfo} />

      <HelpPanel open={helpOpen} onClose={() => setHelpOpen(false)} />
    </main>
  )
}
