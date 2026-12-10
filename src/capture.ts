// 從畫面來源擷取要辨識的影格（主執行緒做：要用 Canvas 讀像素），再交給背景執行緒辨識。
import { THUMB_WIDTH, pyramid, type Pyramid } from './track'
import { orderCorners, type Rect } from './geometry'
import type { Point, Quad } from './sheet'
import type { Job } from './worker'

// 辨識時把框選範圍縮到最長邊不超過這個像素數，兼顧速度與細節。
// 實測：原子筆在手機畫面中常只有 2～3 px 粗，720 時跟 1 px 的筆記本格線很難分開，所以用 960。
export const MAX_SIDE = 960
// 記票紙模式：每格要夠大才看得清楚，所以取樣解析度比自由模式高。
export const SHEET_MAX_SIDE = 2560

export interface Frame { img: CanvasImageSource; w: number; h: number }

export interface FreeMeta { rect: Rect; scale: number; thumb: Pyramid; frameW: number }
export interface SheetMeta { x0: number; y0: number; scale: number }
type Without<T> = T extends unknown ? Omit<T, 'id'> : never
export type Capture =
  | { job: Without<Extract<Job, { kind: 'free' }>>; free: FreeMeta }
  | { job: Without<Extract<Job, { kind: 'sheet' }>>; sheet: SheetMeta }

const work = document.createElement('canvas')
const workCtx = work.getContext('2d', { willReadFrequently: true })!

function grab(img: CanvasImageSource, x: number, y: number, w: number, h: number, scale: number) {
  work.width = Math.max(16, Math.round(w * scale))
  work.height = Math.max(16, Math.round(h * scale))
  workCtx.imageSmoothingQuality = 'high'
  workCtx.drawImage(img, x, y, w, h, 0, 0, work.width, work.height)
  return { data: workCtx.getImageData(0, 0, work.width, work.height).data, width: work.width, height: work.height }
}

// 追蹤用縮圖（見 track.ts）
const thumbCanvas = document.createElement('canvas')
const thumbCtx = thumbCanvas.getContext('2d', { willReadFrequently: true })!
export function thumbOf({ img, w, h }: Frame): Pyramid {
  const tw = THUMB_WIDTH, th = Math.max(8, Math.round(h * THUMB_WIDTH / w))
  if (thumbCanvas.width !== tw || thumbCanvas.height !== th) { thumbCanvas.width = tw; thumbCanvas.height = th }
  thumbCtx.imageSmoothingQuality = 'high'
  thumbCtx.drawImage(img, 0, 0, w, h, 0, 0, tw, th)
  return pyramid(thumbCtx.getImageData(0, 0, tw, th).data, tw, th)
}

/** 自由計數：框選範圍（沒有框選就是整個畫面） */
export function captureFree(frame: Frame, roi: Rect | null): Capture {
  const rect = roi ?? { x: 0, y: 0, w: frame.w, h: frame.h }
  const scale = Math.min(1, MAX_SIDE / Math.max(rect.w, rect.h))
  const detailScale = Math.min(1, 1920 / Math.max(rect.w, rect.h))
  const detail = detailScale > 1.15 * scale ? grab(frame.img, rect.x, rect.y, rect.w, rect.h, detailScale) : undefined
  const job = { kind: 'free' as const, wholeFrame: !roi, detail, ...grab(frame.img, rect.x, rect.y, rect.w, rect.h, scale) }
  return { job, free: { rect, scale, thumb: thumbOf(frame), frameW: frame.w } }
}

/** 記票紙：只取四邊形外框（留一點邊）來辨識；還沒點滿四個角時回傳 null */
export function captureSheet(frame: Frame, corners: Point[], columns: number): Capture | null {
  if (corners.length < 4) return null
  const quad = orderCorners(corners)
  const xs = quad.map(p => p.x), ys = quad.map(p => p.y)
  const pad = 0.04 * Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))
  const x0 = Math.max(0, Math.floor(Math.min(...xs) - pad)), y0 = Math.max(0, Math.floor(Math.min(...ys) - pad))
  const x1 = Math.min(frame.w, Math.ceil(Math.max(...xs) + pad)), y1 = Math.min(frame.h, Math.ceil(Math.max(...ys) + pad))
  const scale = Math.min(1, SHEET_MAX_SIDE / Math.max(x1 - x0, y1 - y0))
  const local = quad.map(p => ({ x: (p.x - x0) * scale, y: (p.y - y0) * scale })) as Quad
  const job = { kind: 'sheet' as const, ...grab(frame.img, x0, y0, x1 - x0, y1 - y0, scale), quad: local, columns }
  return { job, sheet: { x0, y0, scale } }
}
