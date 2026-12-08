// 右下角主選單：平常只顯示一顆按鈕，點開才從下往上彈出功能；每個圖示左邊有文字說明（CSS 用 aria-label 顯示）。
import { useEffect, useRef, type ReactNode } from 'react'
import { CameraIcon, CameraOffIcon, CloseIcon, EyeIcon, EyeOffIcon, FrameIcon, GridIcon, HelpIcon, MenuIcon, PauseIcon, PhotoIcon, PlayIcon } from './Icons'

export interface MenuProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  sheetMode: boolean
  cameraOn: boolean
  cameraBusy: boolean
  frozen: boolean
  canFreeze: boolean
  canReset: boolean
  showOverlay: boolean
  onToggleMode: () => void
  onToggleCamera: () => void
  onPhoto: (file: File) => void
  onToggleFreeze: () => void
  onReset: () => void
  onToggleOverlay: () => void
  onHelp: () => void
}

function Item({ id, label, onClick, disabled, className, pressed, children }: {
  id: string; label: string; onClick: () => void; disabled?: boolean; className?: string; pressed?: boolean; children: ReactNode
}) {
  return (
    <button id={id} className={`icon${className ? ' ' + className : ''}`} type="button" aria-label={label} title={label}
      aria-pressed={pressed} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  )
}

export function Menu(p: MenuProps) {
  const nav = useRef<HTMLElement>(null)
  const close = () => p.onOpenChange(false)
  const pick = (action: () => void) => () => { action(); close() } // 選了功能就收起選單，把畫面還給相機

  // 選單開著時點其他任何地方：只關閉選單，這一下不觸發底下的東西（不會誤點出角點、誤按卡片）
  const latest = useRef(p)
  latest.current = p
  useEffect(() => {
    let swallow = false
    const down = (event: PointerEvent) => {
      swallow = false
      if (!latest.current.open || nav.current?.contains(event.target as Node)) return
      swallow = true
      event.stopPropagation()
      latest.current.onOpenChange(false)
    }
    const click = (event: MouseEvent) => {
      if (!swallow) return
      swallow = false
      event.stopPropagation()
      event.preventDefault()
    }
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('click', click, true)
    return () => {
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('click', click, true)
    }
  }, [])

  const resetLabel = p.sheetMode ? '重新點四個角' : '重設範圍（整個畫面）'
  return (
    <nav ref={nav} className={`tools${p.open ? ' open' : ''}`} aria-label="功能">
      <div id="menuItems" className="menu-items" inert={!p.open}>
        <Item id="mode" label={p.sheetMode ? '切換到自由計數模式' : '切換到記票紙模式'} className={p.sheetMode ? 'active' : undefined}
          pressed={p.sheetMode} onClick={pick(p.onToggleMode)}><GridIcon /></Item>
        <Item id="start" label={p.cameraOn ? '關閉相機' : '開啟相機'} className={p.cameraOn ? 'is-on' : undefined}
          disabled={p.cameraBusy} onClick={pick(p.onToggleCamera)}>
          <CameraIcon className="when-off" /><CameraOffIcon className="when-on" />
        </Item>
        <label className="icon" htmlFor="photo" aria-label="上傳照片" title="上傳照片">
          <PhotoIcon />
          <input id="photo" type="file" accept="image/*" onChange={event => {
            const file = event.target.files?.[0]
            event.target.value = ''
            close()
            if (file) p.onPhoto(file)
          }} />
        </label>
        <Item id="freeze" label={p.frozen ? '繼續即時辨識' : '暫停畫面'} className={p.frozen ? 'is-on' : undefined}
          disabled={!p.canFreeze} onClick={pick(p.onToggleFreeze)}>
          <PauseIcon className="when-off" /><PlayIcon className="when-on" />
        </Item>
        <Item id="reset" label={resetLabel} disabled={!p.canReset} onClick={pick(p.onReset)}><FrameIcon /></Item>
        <Item id="overlay" label={p.showOverlay ? '隱藏筆畫標示' : '顯示筆畫標示'} className={p.showOverlay ? undefined : 'is-off'}
          pressed={p.showOverlay} onClick={pick(p.onToggleOverlay)}>
          <EyeIcon className="when-on" /><EyeOffIcon className="when-off" />
        </Item>
        <Item id="help" label="說明" onClick={pick(p.onHelp)}><HelpIcon /></Item>
      </div>
      <button id="menu" className={`icon${p.open ? ' is-on' : ''}`} type="button" title="選單"
        aria-label={p.open ? '關閉選單' : '開啟選單'} aria-expanded={p.open} onClick={() => p.onOpenChange(!p.open)}>
        <MenuIcon className="when-off" /><CloseIcon className="when-on" />
      </button>
    </nav>
  )
}
