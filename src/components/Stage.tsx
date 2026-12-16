// 相機畫面與辨識標示。
// 每秒重畫 60 次，直接在 Canvas 上畫，不經過 React 重新渲染；需要的狀態從 scene（ref）讀最新值。
import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { CORNER_NAMES, orderCorners, type Rect } from '../geometry'
import { thumbOf, type Frame } from '../capture'
import { THUMB_WIDTH, estimateMotion, locateGlyph, OverlayAnchors } from '../track'
import type { FreeFrame } from '../recognizer'
import type { Point, SheetReading } from '../sheet'
import type { BallotOverlay } from './BallotHud'

export interface Scene {
  ballot: RefObject<BallotOverlay | null>
  mode: 'free' | 'sheet' | 'ballot'
  roi: Rect | null
  corners: Point[]
  free: FreeFrame | null
  sheet: SheetReading | null
}

export interface StageProps {
  visible: boolean
  scene: RefObject<Scene>
  frame: () => Frame | null
  onRoi: (rect: Rect | null) => void
  onCorners: (corners: Point[]) => void
  onTouch: () => void
}

export function Stage({ visible, scene, frame, onRoi, onCorners, onTouch }: StageProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  // 拖曳中的狀態只存在這裡，放開時才交給 App（避免每次移動都重新辨識）
  const draft = useRef<{ x: number; y: number; rect: Rect | null } | null>(null)
  const tapStart = useRef<{ x: number; y: number; time: number } | null>(null)
  const previousTap = useRef<{ x: number; y: number; time: number; type: string; roi: Rect } | null>(null)
  const drag = useRef<{ index: number; corners: Point[] } | null>(null)
  const latest = useRef({ frame, onRoi, onCorners, onTouch })
  latest.current = { frame, onRoi, onCorners, onTouch }

  /** 畫面以 object-fit: contain 顯示：回傳顯示比例與左上角位移（螢幕像素）。 */
  const fit = (w: number, h: number) => {
    const box = canvas.current!.getBoundingClientRect()
    const scale = Math.min(box.width / Math.max(1, w), box.height / Math.max(1, h))
    return { box, scale, dx: (box.width - w * scale) / 2, dy: (box.height - h * scale) / 2 }
  }

  useEffect(() => {
    const ctx = canvas.current!.getContext('2d')!
    const anchors = new OverlayAnchors()
    let raf = 0
    const render = () => {
      raf = requestAnimationFrame(render)
      const f = latest.current.frame()
      if (!f) {
        ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
        return
      }
      const { w, h } = f
      const el = canvas.current!
      if (el.width !== w || el.height !== h) { el.width = w; el.height = h }
      ctx.clearRect(0, 0, w, h)
      const px = 1 / Math.max(0.01, fit(w, h).scale) // 一個螢幕像素等於多少影像像素
      const s = scene.current
      if (s.mode === 'ballot') return drawBallot(ctx, px, s.ballot.current)
      if (s.mode === 'sheet') drawSheet(ctx, px, drag.current?.corners ?? s.corners, drag.current?.index ?? null, s.sheet)
      else drawFree(ctx, px, f, draft.current?.rect ?? s.roi, draft.current ? null : s.free, anchors)
    }
    raf = requestAnimationFrame(render)
    return () => cancelAnimationFrame(raf)
  }, [scene])

  const toSource = (event: ReactPointerEvent): Point | null => {
    const f = latest.current.frame()
    if (!f) return null
    const { box, scale, dx, dy } = fit(f.w, f.h)
    return {
      x: Math.min(f.w, Math.max(0, (event.clientX - box.left - dx) / scale)),
      y: Math.min(f.h, Math.max(0, (event.clientY - box.top - dy) / scale)),
    }
  }

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!event.isPrimary || event.button !== 0) {
      tapStart.current = previousTap.current = null
      return
    }
    const p = toSource(event)
    if (!p) return
    latest.current.onTouch()
    event.currentTarget.setPointerCapture(event.pointerId)
    const s = scene.current
    if (s.mode === 'ballot') return
    if (s.mode === 'sheet') {
      tapStart.current = previousTap.current = null
      // 點在角點附近：拖曳那個角；否則（還沒滿四個）新增一個角
      const reach = 28 / Math.max(0.01, fit(latest.current.frame()!.w, latest.current.frame()!.h).scale)
      let index = -1, bestD = reach
      s.corners.forEach((c, i) => { const d = Math.hypot(c.x - p.x, c.y - p.y); if (d < bestD) { index = i; bestD = d } })
      if (index >= 0) drag.current = { index, corners: [...s.corners] }
      else if (s.corners.length < 4) {
        const corners = [...s.corners, p]
        drag.current = { index: corners.length - 1, corners }
        latest.current.onCorners(corners)
      }
      return
    }
    tapStart.current = { x: event.clientX, y: event.clientY, time: event.timeStamp }
    draft.current = { ...p, rect: null }
  }
  const onPointerMove = (event: ReactPointerEvent) => {
    if (!event.isPrimary) return
    const start = tapStart.current
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) {
      tapStart.current = previousTap.current = null
    }
    if (drag.current) {
      const p = toSource(event)
      if (p) drag.current.corners[drag.current.index] = p
      return
    }
    const d = draft.current
    if (!d) return
    const p = toSource(event)
    if (p) d.rect = { x: Math.min(d.x, p.x), y: Math.min(d.y, p.y), w: Math.abs(p.x - d.x), h: Math.abs(p.y - d.y) }
  }
  const onPointerUp = (event: ReactPointerEvent) => {
    if (!event.isPrimary || event.button !== 0) return
    if (drag.current) {
      latest.current.onCorners(drag.current.corners)
      drag.current = null
      return
    }
    const rect = draft.current?.rect
    draft.current = null
    const start = tapStart.current
    tapStart.current = null
    if (!rect || rect.w < 24 || rect.h < 24) {
      const { mode, roi } = scene.current
      const last = previousTap.current
      previousTap.current = null
      if (mode !== 'free' || !roi || !start || event.timeStamp - start.time > 350 ||
          Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) return
      if (last?.roi === roi && last.type === event.pointerType && event.timeStamp - last.time <= 350 &&
          Math.hypot(event.clientX - last.x, event.clientY - last.y) <= 24) {
        latest.current.onRoi(null)
      } else {
        previousTap.current = { x: event.clientX, y: event.clientY, time: event.timeStamp, type: event.pointerType, roi }
      }
      return
    }
    previousTap.current = null
    latest.current.onRoi({ x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.w), h: Math.round(rect.h) })
  }

  return (
    <canvas id="stage" ref={canvas} className={visible ? 'on' : undefined} aria-label="相機畫面與辨識結果"
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
      onPointerCancel={() => { draft.current = null; drag.current = null; tapStart.current = previousTap.current = null }} />
  )
}

function drawBallot(ctx: CanvasRenderingContext2D, px: number, overlay: BallotOverlay | null) {
  // Never leave a frozen result on the next presentation if the camera stalls.
  if (!overlay || performance.now() - overlay.captured > 200) return
  const { bounds, candidate, width, height } = overlay
  const sx = ctx.canvas.width / width, sy = ctx.canvas.height / height
  if (Math.abs(sx / sy - 1) > 0.01) return
  ctx.save()
  ctx.lineJoin = 'round'
  const left = bounds.x * sx, top = bounds.y * sy
  const w = bounds.w * sx, h = bounds.h * sy
  ctx.beginPath()
  if (overlay.detection) {
    const [first, ...others] = overlay.detection.corners
    ctx.moveTo(first.x*sx, first.y*sy)
    for (const point of others) ctx.lineTo(point.x*sx, point.y*sy)
    ctx.closePath()
  } else ctx.rect(left, top, w, h)
  ctx.strokeStyle = 'rgba(0,20,18,.72)'
  ctx.lineWidth = (candidate ? 4 : 3) * px
  ctx.stroke()
  ctx.strokeStyle = candidate ? '#47ffac' : 'rgba(255,255,255,.9)'
  ctx.lineWidth = (candidate ? 2.5 : 1.5) * px
  ctx.stroke()
  if (candidate) {
    const x = left + w / 2
    const bottom = Math.min(top + h, ctx.canvas.height - 29 * px)
    const half = candidate >= 10 ? 17 : 11
    const margin = (half + 1) * px
    ctx.translate(Math.max(margin, Math.min(ctx.canvas.width - margin, x)), bottom + 15 * px)
    ctx.scale(px, px)
    ctx.fillStyle = '#47ffac'
    ctx.strokeStyle = '#09271f'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.roundRect(-half, -12, half * 2, 24, 5)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = '#09271f'
    ctx.font = 'bold 18px system-ui'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(String(candidate), 0, 0)
  }
  ctx.restore()
}

function drawFree(ctx: CanvasRenderingContext2D, px: number, f: Frame, rect: Rect | null, shown: FreeFrame | null, anchors: OverlayAnchors) {
  const { w, h } = f
  const now = performance.now()
  anchors.prune(now)
  const current = shown && thumbOf(f)
  if (rect) {
    // 範圍外變暗
    ctx.fillStyle = 'rgba(8, 18, 14, 0.5)'
    ctx.beginPath()
    ctx.rect(0, 0, w, h)
    ctx.rect(rect.x, rect.y, rect.w, rect.h)
    ctx.fill('evenodd')
    ctx.setLineDash([8 * px, 6 * px])
    ctx.strokeStyle = '#e0f6ba'
    ctx.lineWidth = 2 * px
    ctx.strokeRect(rect.x, rect.y, rect.w, rect.h)
    ctx.setLineDash([])
  }
  if (!shown || !current) return
  const { r: reading, rect: readingRect, scale: readingScale } = shown

  ctx.save()
  // 辨識結果是幾張之前的影格：依畫面移動把標示對到目前畫面
  const motion = estimateMotion(shown.thumb, current)
  const scale = w / THUMB_WIDTH
  ctx.translate(readingRect.x, readingRect.y)
  if (shown.skew) {
    const { angle, cx, cy, rx, ry } = shown.skew
    ctx.translate(cx / readingScale, cy / readingScale)
    ctx.rotate(angle)
    ctx.translate(-rx / readingScale, -ry / readingScale)
  }
  const map = (b: { x0: number; y0: number; x1: number; y1: number }) => ({
    x: b.x0 / readingScale,
    y: b.y0 / readingScale,
    w: (b.x1 - b.x0 + 1) / readingScale,
    h: (b.y1 - b.y0 + 1) / readingScale,
  })
  const source = ctx.getTransform()
  ctx.font = `700 ${Math.round(14 * px)}px Inter, system-ui, sans-serif`
  ctx.textBaseline = 'bottom'
  const labels = []
  for (const g of reading.glyphs) {
    if (!g.valid) continue
    const r = map(g)
    const center = source.transformPoint({ x: r.x + r.w / 2, y: r.y + r.h / 2 })
    const x = (center.x - w / 2) / scale, y = (center.y - h / 2) / scale
    const c = Math.cos(motion.angle), s = Math.sin(motion.angle)
    const dx = motion.dx + (c - 1) * x - s * y, dy = motion.dy + s * x + (c - 1) * y
    const shift = locateGlyph(shown.thumb.levels[0], current.levels[0], center.x / scale, center.y / scale,
      r.w / scale, r.h / scale, dx, dy)
    const anchor = anchors.position(g.trackId, now, center.x + dx * scale, center.y + dy * scale,
      shift && { x: center.x + shift.dx * scale, y: center.y + shift.dy * scale },
      Math.max(scale, Math.min(r.w, r.h) * 0.15), g.count === 5, { level: current.levels[0], scale, w: r.w, h: r.h, center })
    if (!anchor) continue
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, anchor.x, anchor.y)
    ctx.rotate(motion.angle)
    ctx.translate(-center.x, -center.y)
    ctx.transform(source.a, source.b, source.c, source.d, source.e, source.f)
    for (const stroke of g.strokes) {
      const box = map(stroke)
      ctx.fillStyle = stroke.orientation === 'h' ? 'rgba(40, 170, 90, 0.5)' : 'rgba(60, 140, 240, 0.5)'
      ctx.fillRect(box.x, box.y, box.w, box.h)
    }
    const pad = 3 * px
    const color = g.count === 5 ? '#2e9e5b' : '#f08a24'
    ctx.strokeStyle = color
    ctx.lineWidth = 1.5 * px
    ctx.strokeRect(r.x - pad, r.y - pad, r.w + 2 * pad, r.h + 2 * pad)
    labels.push({ text: String(g.count), color, x: r.x - pad, y: r.y - pad, transform: ctx.getTransform() })
    ctx.restore()
  }
  // 每個字有自己的追蹤位移與轉角；所有框線完成後，再依原位置畫標籤。
  for (const label of labels) {
    ctx.setTransform(label.transform)
    const tw = ctx.measureText(label.text).width + 8 * px
    ctx.fillStyle = label.color
    ctx.fillRect(label.x, label.y - 18 * px, tw, 18 * px)
    ctx.fillStyle = 'white'
    ctx.fillText(label.text, label.x + 4 * px, label.y - 2 * px)
  }
  ctx.restore()
}

function drawSheet(ctx: CanvasRenderingContext2D, px: number, corners: Point[], dragging: number | null, sheet: SheetReading | null) {
  // 已點的角與四邊形
  const pts = corners.length === 4 ? orderCorners(corners) : corners
  if (pts.length) {
    ctx.strokeStyle = '#e0f6ba'
    ctx.lineWidth = 2 * px
    ctx.setLineDash(pts.length < 4 ? [8 * px, 6 * px] : [])
    ctx.beginPath()
    pts.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))
    if (pts.length === 4) ctx.closePath()
    ctx.stroke()
    ctx.setLineDash([])
  }
  if (sheet) {
    ctx.font = `700 ${Math.round(10 * px)}px Inter, system-ui, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (const column of sheet.columns) for (const cell of column.cells) {
      const q = cell.quad, n = cell.count
      const fill = n === null ? 'rgba(130, 140, 140, 0.45)' : n > 5 ? 'rgba(240, 138, 36, 0.45)' : n === 5 ? 'rgba(46, 158, 91, 0.32)' : n > 0 ? 'rgba(240, 200, 40, 0.4)' : ''
      ctx.beginPath()
      q.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))
      ctx.closePath()
      if (fill) { ctx.fillStyle = fill; ctx.fill() }
      ctx.strokeStyle = 'rgba(224, 246, 186, 0.55)'
      ctx.lineWidth = 1 * px
      ctx.stroke()
      if (n) {
        const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4, cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4
        ctx.fillStyle = 'rgba(13, 23, 20, 0.75)'
        ctx.beginPath(); ctx.arc(cx, cy, 7 * px, 0, Math.PI * 2); ctx.fill()
        ctx.fillStyle = 'white'
        ctx.fillText(String(n), cx, cy + 0.5 * px)
      }
    }
    ctx.textAlign = 'start'
  }
  // 角點把手（可拖曳）
  ctx.font = `700 ${Math.round(12 * px)}px Inter, system-ui, sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  pts.forEach((p, i) => {
    ctx.fillStyle = dragging !== null && corners[dragging] === p ? '#ffffff' : '#e0f6ba'
    ctx.beginPath(); ctx.arc(p.x, p.y, 11 * px, 0, Math.PI * 2); ctx.fill()
    ctx.fillStyle = '#12261e'
    ctx.fillText(corners.length === 4 ? CORNER_NAMES[i] : String(i + 1), p.x, p.y + 0.5 * px)
  })
  ctx.textAlign = 'start'
}
