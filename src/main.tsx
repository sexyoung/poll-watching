import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './style.css'

// 禁止雙指縮放：iOS Safari 會忽略 viewport 的 user-scalable=no，要另外攔截手勢事件
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(type, event => event.preventDefault(), { passive: false })
document.addEventListener('touchmove', event => { if (event.touches.length > 1) event.preventDefault() }, { passive: false })
// 桌機觸控板的雙指縮放（Ctrl＋滾輪）
document.addEventListener('wheel', event => { if (event.ctrlKey) event.preventDefault() }, { passive: false })

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
