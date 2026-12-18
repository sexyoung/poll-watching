import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Stage, type Scene } from './components/Stage'
import { Menu } from './components/Menu'
import { Hud } from './components/Hud'
import { SheetPanel } from './components/SheetPanel'
import { HelpPanel } from './components/HelpPanel'
import { RolePanel } from './components/RolePanel'
import { BallotHud } from './components/BallotHud'
import type { BallotOverlay } from './ballot-overlay'
import { CameraIcon } from './components/Icons'
import { useSheetSettings } from './hooks/useSheetSettings'
import { ROLE_NAMES, useRole, type Role } from './hooks/useRole'
import { Recognizer, type FreeView, type SheetView } from './recognizer'
import { captureFree, captureSheet, type Frame } from './capture'
import type { Rect } from './geometry'
import type { Point } from './sheet'

type Source = { kind: 'camera' }
type Mode = 'free' | 'sheet'
type Tone = 'info' | 'warn' | 'bad'
interface Message { text: string; tone: Tone; ms?: number }

export function App() {
  const [source, setSource] = useState<Source | null>(null)
  const [mode, setMode] = useState<Mode>('free')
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
  const { role, setRole } = useRole()
  const [roleOpen, setRoleOpen] = useState(true) // 每次進到畫面先確認使用模式（預選上次的模式）
  const [roleCancelable, setRoleCancelable] = useState(false) // 剛進畫面時只能確認，之後從選單打開才能取消
  // 計數端才辨識正字；單機模式與亮票端拍的是選票
  const counting = role === 'tally'

  const video = useRef<HTMLVideoElement>(null)
  const stream = useRef<MediaStream | null>(null)
  const cameraSession = useRef(0)
  const opening = useRef(false)
  const videoSize = useRef<{ w: number; h: number } | null>(null)
  const recognizer = useRef<Recognizer | null>(null)

  // 辨識與畫面繪製在 React 之外持續進行，從這兩個 ref 讀最新狀態
  const state = useRef({ source, mode, roi, corners, columns: settings.columns })
  state.current = { source, mode, roi, corners, columns: settings.columns }
  const ballot = useRef<BallotOverlay | null>(null)
  const scene = useRef<Scene>(null!)
  scene.current = { ballot, mode: counting ? mode : 'ballot', roi, corners, free: freeView?.frame ?? null, sheet: sheetView?.sheet ?? null }

  /** 目前要顯示／辨識的影像 */
  const frame = useCallback((): Frame | null => {
    if (!state.current.source) return null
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
      return s.mode === 'sheet' ? captureSheet(f, s.corners, s.columns) : captureFree(f, s.roi)
    }
    recognizer.current = rec
    return () => { rec.dispose(); recognizer.current = null }
  }, [frame])

  // 畫面來源、模式、範圍、角點、欄數改變：重新開始辨識
  useEffect(() => {
    const rec = recognizer.current
    if (!rec) return
    rec.restart()
    setFreeView(null)
    setSheetView(null)
    if (!source || !counting) { rec.stop(); return }
    rec.start()
  }, [source, counting, mode, roi, corners, settings.columns])

  // 提示訊息：有時效的（例如點卡片看原因）時間到自動消失
  useEffect(() => {
    if (!message?.ms) return
    const timer = setTimeout(() => setMessage(null), message.ms)
    return () => clearTimeout(timer)
  }, [message])

  const changeSource = useCallback((next: Source | null) => {
    recognizer.current?.stop()
    recognizer.current?.restart()
    setFreeView(null)
    setSheetView(null)
    setSource(next)
    setRoi(null)
    setCorners([])
    setMessage(null)
  }, [])

  const stopCamera = useCallback(() => {
    cameraSession.current++
    opening.current = false
    videoSize.current = null
    setCameraBusy(false)
    stream.current?.getTracks().forEach(track => track.stop())
    stream.current = null
    if (video.current) video.current.srcObject = null
  }, [])
  const interruptCamera = useCallback(() => {
    if (!stream.current && !opening.current) return
    stopCamera()
    changeSource(null)
    setMessage({ text: '相機已中斷，點「開啟相機」重新掃描。', tone: 'warn' })
  }, [stopCamera, changeSource])

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden && stream.current) interruptCamera()
    }
    window.addEventListener('pagehide', interruptCamera)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', interruptCamera)
      document.removeEventListener('visibilitychange', onVisibility)
      stopCamera()
    }
  }, [interruptCamera, stopCamera])

  const syncVideoSize = useCallback(() => {
    const v = video.current
    if (!stream.current || !v?.videoWidth || !v.videoHeight) return
    const prev = videoSize.current
    const w = v.videoWidth, h = v.videoHeight
    videoSize.current = { w, h }
    if (!prev || (prev.w === w && prev.h === h)) return
    recognizer.current?.restart()
    setFreeView(null)
    setSheetView(null)
    const sx = w / prev.w, sy = h / prev.h
    if (Math.abs(sx / sy - 1) < 0.01) {
      setRoi(r => r && ({ x: r.x*sx, y: r.y*sy, w: r.w*sx, h: r.h*sy }))
      setCorners(points => points.map(p => ({ x: p.x*sx, y: p.y*sy })))
    } else {
      if (state.current.roi || state.current.corners.length) {
        setMessage({ text: state.current.mode === 'sheet' ? '相機畫面比例已改變，請重新點選四角。' : '相機畫面比例已改變，已恢復全畫面掃描，可重新框選。', tone: 'warn', ms: 5000 })
      }
      setRoi(null)
      setCorners([])
    }
  }, [])
  useLayoutEffect(() => { if (source) syncVideoSize() }, [source, syncVideoSize])

  const pickRole = (next: Role) => {
    setRole(next)
    setRoleOpen(false)
    setMessage(null)
  }
  const openRole = () => { setHelpOpen(false); setRoleCancelable(true); setRoleOpen(true) }

  const toggleCamera = async () => {
    if (!role) { openRole(); return }
    if (opening.current) return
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
    const session = ++cameraSession.current
    opening.current = true
    setCameraBusy(true)
    try {
      // Match the ballot reader's 1920px limit so the camera can supply
      // frames directly. The tally sheet reader uses its higher resolution.
      const [width, height] = counting ? [2560, 1440] : [1920, 1080]
      const s = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: width }, height: { ideal: height } },
      })
      if (session !== cameraSession.current) {
        s.getTracks().forEach(track => track.stop())
        return
      }
      stream.current = s
      const track = s.getVideoTracks()[0]
      const interrupted = () => { if (stream.current === s) interruptCamera() }
      track.addEventListener('ended', interrupted, { once: true })
      if (document.hidden) { interrupted(); return }
      video.current!.srcObject = s
      await video.current!.play()
      if (session !== cameraSession.current) return
      track.addEventListener('mute', interrupted, { once: true })
      if (track.readyState === 'ended' || track.muted || document.hidden) { interrupted(); return }
      changeSource({ kind: 'camera' })
    } catch (error) {
      if (session !== cameraSession.current) return
      stopCamera()
      changeSource(null)
      setMessage({
        text: error instanceof DOMException && error.name === 'NotAllowedError'
          ? '相機權限未開啟。請在瀏覽器的網站設定允許相機，再試一次。'
          : '無法啟動相機。請確認裝置有可用相機，並關閉其他正在使用相機的程式。',
        tone: 'bad',
      })
    } finally {
      if (session === cameraSession.current) { opening.current = false; setCameraBusy(false) }
    }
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
  const sheetVisible = counting && mode === 'sheet' && !!source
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
  const toast: Message | null = message ?? (counting && mode === 'free' && freeView?.frame.r.tooDark ? { text: '畫面太暗', tone: 'bad' } : null)

  return (
    <main id="app" ref={app} className={sheetVisible ? (folded ? 'sheet-mode sheet-folded' : 'sheet-mode') : undefined}>
      <video id="video" className={source ? 'on' : undefined} ref={video} onResize={syncVideoSize} autoPlay muted playsInline />
      <Stage visible={!!source} scene={scene} frame={frame}
        onRoi={setRoi} onCorners={setCorners} onTouch={() => { setHelpOpen(false); if (roleCancelable) setRoleOpen(false) }} />

      {/* 尚未開啟相機時：跟相機畫面同一個版面，只是沒有影像 */}
      <section id="empty" hidden={!!source} className={roleOpen ? 'covered' : undefined}>
        <button id="startBig" className="shutter" type="button" aria-label="開啟相機" disabled={cameraBusy} onClick={toggleCamera}>
          <CameraIcon />
        </button>
        <p>開啟相機</p>
        <button id="roleBadge" className="pill" type="button" onClick={openRole}>{role ? `${ROLE_NAMES[role]}・切換` : '選擇使用模式'}</button>
      </section>

      <p id="toast" role="status" hidden={!toast} data-tone={toast?.tone}>{toast?.text}</p>

      <Menu open={menuOpen} onOpenChange={setMenuOpen}
        counting={counting} roleLabel={role ? ROLE_NAMES[role] : '未選擇'} onRole={openRole}
        sheetMode={mode === 'sheet'} cameraOn={source?.kind === 'camera'} cameraBusy={cameraBusy}
        canReset={mode === 'sheet' ? corners.length > 0 : !!roi}
        onToggleMode={toggleMode} onToggleCamera={toggleCamera}
        onReset={reset} onHelp={() => { setRoleOpen(false); setHelpOpen(v => !v) }} />

      <Hud view={counting && mode === 'free' && source ? freeView : null} />
      {role && <BallotHud overlay={ballot} frame={frame} role={role} hidden={!source || counting} />}

      <SheetPanel ref={panel} hidden={!sheetVisible} folded={folded} onFold={() => setFolded(f => !f)}
        columns={settings.columns} onColumns={setColumns} sheetNoOf={sheetNoOf} onStepSheetNo={stepSheetNo}
        columnName={columnName} cornerCount={corners.length} view={sheetView} onCardInfo={cardInfo} />

      <HelpPanel open={helpOpen} onClose={() => setHelpOpen(false)} />
      <RolePanel open={roleOpen} cameraOn={!!source} role={role} onPick={pickRole} onCancel={roleCancelable ? () => setRoleOpen(false) : undefined} />
    </main>
  )
}
