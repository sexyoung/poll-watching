// 評測標註工具（只在開發伺服器使用：http://localhost:5173/label.html）
// 從影片/照片擷取一張畫面，用跟 App 完全相同的方式裁切、縮放、辨識，
// 再由人工確認每個正字的實際畫數，存成 tests/eval/samples/ 裡的樣本，給 research/eval.mjs 計算準確率。
import { captureFree } from '../capture.ts'
import { readUpright } from '../upright.ts'
import type { Rect } from '../geometry.ts'
import type { DetailFrame } from '../distant.ts'
import { predictedGlyphs, score, type LabelBox, type Predicted, type Sample, type Score } from './sample.ts'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const sourceSelect = $<HTMLSelectElement>('source')
const status = $<HTMLSpanElement>('status')
const viewer = $<HTMLCanvasElement>('viewer')
const editor = $<HTMLCanvasElement>('editor')
const seek = $<HTMLInputElement>('seek')
const note = $<HTMLInputElement>('note')
const vctx = viewer.getContext('2d')!
const ectx = editor.getContext('2d')!

const video = document.createElement('video')
video.muted = true
video.playsInline = true
video.preload = 'auto'
const image = new Image()

let kind: 'video' | 'image' | null = null
let sourcePath = ''
let roi: Rect | null = null
let viewScale = 1

interface Pixels { data: Uint8ClampedArray; width: number; height: number }
interface Draft {
  id: string | null // 已存樣本重新開啟時才有
  meta: Omit<Sample, 'id' | 'glyphs' | 'note' | 'createdAt' | 'image' | 'detail'>
  main: Pixels
  detail?: DetailFrame
  canvas: HTMLCanvasElement
  labels: LabelBox[]
  predicted: Predicted[]
  total: number
  selected: number
}
let draft: Draft | null = null
let zoom = 0 // 0 = 符合寬度
let editScale = 1
let lastCount = 5

const setStatus = (text: string) => { status.textContent = text }
const api = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const res = await fetch('/__eval' + path, init)
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`)
  return res.json()
}
const mediaUrl = (path: string) => '/' + path.split('/').map(encodeURIComponent).join('/')

// ── 來源 ────────────────────────────────────────────────
async function loadSources() {
  const list = await api<{ path: string; size: number }[]>('/sources')
  sourceSelect.innerHTML = '<option value="">選擇影片或照片…</option>' + list.map(s =>
    `<option value="${s.path.replace(/"/g, '&quot;')}">${s.path} (${(s.size / 1e6).toFixed(1)} MB)</option>`).join('')
  const last = localStorage.getItem('label.source')
  if (last && list.some(s => s.path === last)) { sourceSelect.value = last; openSource(last) }
}

function openSource(path: string) {
  sourcePath = path
  roi = null
  localStorage.setItem('label.source', path)
  video.pause()
  if (/\.(jpe?g|png)$/i.test(path)) {
    kind = 'image'
    image.onload = () => { fitViewer(image.naturalWidth, image.naturalHeight); drawViewer() }
    image.onerror = () => setStatus('無法開啟這張照片')
    image.src = mediaUrl(path)
  } else {
    kind = 'video'
    video.onloadedmetadata = () => {
      seek.max = String(video.duration)
      fitViewer(video.videoWidth, video.videoHeight)
      const t = Number(localStorage.getItem('label.time:' + path) ?? 0)
      video.currentTime = Math.min(t, video.duration)
    }
    video.onerror = () => setStatus('瀏覽器無法播放這個影片（.MOV 的 HEVC 編碼在 Chrome 常常不支援）')
    video.src = mediaUrl(path)
  }
  setStatus('')
}

function frameSize() {
  return kind === 'video' ? { w: video.videoWidth, h: video.videoHeight } : { w: image.naturalWidth, h: image.naturalHeight }
}

function fitViewer(w: number, h: number) {
  const box = viewer.parentElement!.clientWidth
  viewScale = Math.min(1, box / w, (innerHeight * 0.65) / h)
  viewer.width = Math.round(w * viewScale)
  viewer.height = Math.round(h * viewScale)
}

function drawViewer() {
  if (!kind) return
  const el = kind === 'video' ? video : image
  vctx.drawImage(el, 0, 0, viewer.width, viewer.height)
  if (roi) {
    vctx.fillStyle = 'rgba(0,0,0,0.45)'
    const r = { x: roi.x * viewScale, y: roi.y * viewScale, w: roi.w * viewScale, h: roi.h * viewScale }
    vctx.fillRect(0, 0, viewer.width, r.y)
    vctx.fillRect(0, r.y + r.h, viewer.width, viewer.height - r.y - r.h)
    vctx.fillRect(0, r.y, r.x, r.h)
    vctx.fillRect(r.x + r.w, r.y, viewer.width - r.x - r.w, r.h)
    vctx.strokeStyle = '#ffd400'
    vctx.lineWidth = 2
    vctx.strokeRect(r.x, r.y, r.w, r.h)
  }
  if (kind === 'video') {
    $('time').textContent = `${video.currentTime.toFixed(2)} / ${video.duration.toFixed(1)} s`
    seek.value = String(video.currentTime)
  }
}

video.addEventListener('seeked', () => { drawViewer(); localStorage.setItem('label.time:' + sourcePath, String(video.currentTime)) })
video.addEventListener('loadeddata', drawViewer)
function playLoop() { drawViewer(); if (!video.paused) requestAnimationFrame(playLoop) }
video.addEventListener('play', () => { $('play').textContent = '⏸'; playLoop() })
video.addEventListener('pause', () => { $('play').textContent = '▶'; drawViewer() })
$('play').onclick = () => { if (kind === 'video') video.paused ? video.play() : video.pause() }
document.querySelectorAll<HTMLButtonElement>('[data-step]').forEach(b => {
  b.onclick = () => {
    if (kind !== 'video') return
    video.pause()
    video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + Number(b.dataset.step)))
  }
})
seek.oninput = () => { if (kind === 'video') { video.pause(); video.currentTime = Number(seek.value) } }
sourceSelect.onchange = () => { if (sourceSelect.value) openSource(sourceSelect.value) }
$('clearRoi').onclick = () => { roi = null; drawViewer() }

// 在畫面上拖曳框選
{
  let start: { x: number; y: number } | null = null
  const at = (e: PointerEvent) => {
    const r = viewer.getBoundingClientRect()
    const { w, h } = frameSize()
    return {
      x: Math.max(0, Math.min(w, (e.clientX - r.left) / viewScale)),
      y: Math.max(0, Math.min(h, (e.clientY - r.top) / viewScale)),
    }
  }
  viewer.onpointerdown = e => { if (!kind) return; viewer.setPointerCapture(e.pointerId); start = at(e) }
  viewer.onpointermove = e => {
    if (!start) return
    const p = at(e)
    roi = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) }
    drawViewer()
  }
  viewer.onpointerup = () => {
    start = null
    if (roi && (roi.w < 16 || roi.h < 16)) roi = null
    if (roi) roi = { x: Math.round(roi.x), y: Math.round(roi.y), w: Math.round(roi.w), h: Math.round(roi.h) }
    drawViewer()
  }
}

// ── 擷取與辨識 ──────────────────────────────────────────
function recognize(main: Pixels, wholeFrame: boolean, detail?: DetailFrame) {
  const copy = (p: Pixels) => ({ ...p, data: new Uint8ClampedArray(p.data) })
  const t0 = performance.now()
  const { reading, skew } = readUpright(copy(main).data, main.width, main.height, { maxIncomplete: 1, wholeFrame }, detail && copy(detail))
  setStatus(`辨識 ${(performance.now() - t0).toFixed(0)} ms`)
  return { predicted: predictedGlyphs(reading, skew), total: reading.total }
}

function toCanvas(p: Pixels) {
  const c = document.createElement('canvas')
  c.width = p.width
  c.height = p.height
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(p.data), p.width, p.height), 0, 0)
  return c
}

$('capture').onclick = () => {
  if (!kind) return setStatus('先選擇影片或照片')
  const { w, h } = frameSize()
  const cap = captureFree({ img: kind === 'video' ? video : image, w, h }, roi)
  if (!('free' in cap)) return
  const job = cap.job as Extract<typeof cap.job, { kind: 'free' }>
  const main = { data: job.data, width: job.width, height: job.height }
  const { predicted, total } = recognize(main, job.wholeFrame, job.detail)
  draft = {
    id: null,
    meta: { source: sourcePath, time: kind === 'video' ? Number(video.currentTime.toFixed(3)) : null, frame: { w, h }, roi },
    main, detail: job.detail, canvas: toCanvas(main),
    labels: predicted.filter(p => p.valid).map(({ x0, y0, x1, y1, count }) => ({ x0, y0, x1, y1, count })),
    predicted, total, selected: -1,
  }
  note.value = ''
  $('editing').textContent = '新樣本（框是目前辨識結果，請逐一確認）'
  drawEditor()
}

// ── 標註編輯 ────────────────────────────────────────────
const COLORS: Record<string, string> = { ok: '#3ddc84', wrong: '#ffa53d', missed: '#ff4d4d', uncertain: '#c77dff', split: '#4dc3ff' }

function currentScore(): Score | null {
  return draft && score(draft.labels, draft.predicted, draft.total)
}

function drawEditor() {
  if (!draft) {
    editor.width = editor.height = 1
    for (const id of ['truth', 'total']) $(id).textContent = '–'
    $('diff').textContent = ''
    return
  }
  const { main } = draft
  const fit = Math.max(0.25, (editor.parentElement!.clientWidth - 2) / main.width)
  editScale = zoom || fit
  editor.width = Math.round(main.width * editScale)
  editor.height = Math.round(main.height * editScale)
  ectx.imageSmoothingEnabled = editScale < 1
  ectx.drawImage(draft.canvas, 0, 0, editor.width, editor.height)
  const s = editScale
  const rect = (b: { x0: number; y0: number; x1: number; y1: number }) => [b.x0 * s, b.y0 * s, (b.x1 - b.x0) * s, (b.y1 - b.y0) * s] as const
  ectx.font = 'bold 13px system-ui'
  ectx.lineWidth = 1.5
  // 辨識的待確認框（灰色虛線）
  ectx.setLineDash([4, 3])
  ectx.strokeStyle = '#888'
  for (const p of draft.predicted) if (!p.valid) ectx.strokeRect(...rect(p))
  const sc = currentScore()!
  // 多抓（紅色虛線）
  ectx.strokeStyle = '#ff4d4d'
  for (const p of sc.extras) {
    ectx.strokeRect(...rect(p))
    ectx.fillStyle = '#ff4d4d'
    ectx.fillText(`多${p.count}`, p.x0 * s + 2, p.y1 * s - 3)
  }
  ectx.setLineDash([])
  sc.labels.forEach((r, i) => {
    const color = COLORS[r.outcome]
    ectx.strokeStyle = color
    ectx.lineWidth = i === draft!.selected ? 4 : 2
    ectx.strokeRect(...rect(r.label))
    const text = r.outcome === 'ok' ? `${r.label.count}` : `${r.label.count}（辨${r.predicted}）`
    const tw = ectx.measureText(text).width
    ectx.fillStyle = 'rgba(0,0,0,0.7)'
    ectx.fillRect(r.label.x0 * s, r.label.y0 * s - 16, tw + 6, 16)
    ectx.fillStyle = color
    ectx.fillText(text, r.label.x0 * s + 3, r.label.y0 * s - 3)
  })
  $('truth').textContent = String(sc.truth)
  $('total').textContent = String(sc.total)
  const d = sc.total - sc.truth
  $('diff').innerHTML = d === 0 ? '<span class="good">一致</span>' : `<span class="bad">差 ${d > 0 ? '+' : ''}${d}</span>`
}

document.querySelectorAll<HTMLButtonElement>('[data-zoom]').forEach(b => { b.onclick = () => { zoom = Number(b.dataset.zoom); drawEditor() } })
addEventListener('resize', () => drawEditor())

{
  let start: { x: number; y: number } | null = null
  let box: LabelBox | null = null
  const at = (e: PointerEvent) => {
    const r = editor.getBoundingClientRect()
    return { x: (e.clientX - r.left) / editScale, y: (e.clientY - r.top) / editScale }
  }
  const inside = (b: LabelBox | Predicted, p: { x: number; y: number }) => p.x >= b.x0 && p.x <= b.x1 && p.y >= b.y0 && p.y <= b.y1
  const area = (b: LabelBox) => (b.x1 - b.x0) * (b.y1 - b.y0)
  editor.onpointerdown = e => {
    if (!draft) return
    const p = at(e)
    // 點到既有標註：選取（重疊時選最小的）
    let hit = -1
    draft.labels.forEach((l, i) => { if (inside(l, p) && (hit < 0 || area(l) < area(draft!.labels[hit]))) hit = i })
    if (hit >= 0) { draft.selected = hit; drawEditor(); return }
    editor.setPointerCapture(e.pointerId)
    start = p
    box = null
  }
  editor.onpointermove = e => {
    if (!draft || !start) return
    const p = at(e)
    box = { x0: Math.min(start.x, p.x), y0: Math.min(start.y, p.y), x1: Math.max(start.x, p.x), y1: Math.max(start.y, p.y), count: lastCount }
    drawEditor()
    ectx.strokeStyle = '#fff'
    ectx.setLineDash([3, 3])
    ectx.strokeRect(box.x0 * editScale, box.y0 * editScale, (box.x1 - box.x0) * editScale, (box.y1 - box.y0) * editScale)
    ectx.setLineDash([])
  }
  editor.onpointerup = e => {
    if (!draft || !start) return
    const p = at(e)
    if (box && (box.x1 - box.x0) * editScale > 6 && (box.y1 - box.y0) * editScale > 6) {
      const round = (v: number) => Math.round(v * 10) / 10
      draft.labels.push({ x0: round(box.x0), y0: round(box.y0), x1: round(box.x1), y1: round(box.y1), count: box.count })
      draft.selected = draft.labels.length - 1
    } else {
      // 單擊：點到辨識的待確認框 → 加為標註；否則取消選取
      const q = draft.predicted.find(pr => !pr.valid && inside(pr, p))
      if (q) {
        draft.labels.push({ x0: q.x0, y0: q.y0, x1: q.x1, y1: q.y1, count: Math.min(5, Math.max(1, q.count)) })
        draft.selected = draft.labels.length - 1
      } else draft.selected = -1
    }
    start = null
    box = null
    drawEditor()
  }
}

addEventListener('keydown', e => {
  if (!draft || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return
  const sel = draft.selected
  if (/^[1-5]$/.test(e.key)) {
    lastCount = Number(e.key)
    if (sel >= 0) draft.labels[sel].count = lastCount
  } else if ((e.key === 'Delete' || e.key === 'Backspace' || e.key === '0') && sel >= 0) {
    draft.labels.splice(sel, 1)
    draft.selected = -1
  } else if (e.key === 'Escape') draft.selected = -1
  else return
  e.preventDefault()
  drawEditor()
})

// ── 儲存與已存樣本 ──────────────────────────────────────
const pngBase64 = (p: Pixels | DetailFrame) => toCanvas(p).toDataURL('image/png').split(',')[1]

function newId(meta: Draft['meta']) {
  const base = meta.source.split('/').pop()!.replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_').slice(0, 60)
  const when = meta.time === null ? 'img' : `${meta.time.toFixed(2)}s`
  return `${base}@${when}-${Math.random().toString(36).slice(2, 6)}`
}

$('save').onclick = async () => {
  if (!draft) return
  if (!draft.labels.length && !confirm('沒有任何標註（代表畫面中應為 0 票），確定要存？')) return
  const id = draft.id ?? newId(draft.meta)
  const sample: Sample = {
    id, ...draft.meta,
    image: { width: draft.main.width, height: draft.main.height },
    detail: !!draft.detail,
    glyphs: draft.labels,
    note: note.value.trim(),
    createdAt: new Date().toISOString(),
  }
  try {
    // 重新開啟的樣本影像沒變，只更新標註
    await api('/samples', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sample, png: draft.id ? null : pngBase64(draft.main), detailPng: draft.id || !draft.detail ? null : pngBase64(draft.detail) }),
    })
    setStatus(`已儲存 ${id}`)
    draft = null
    $('editing').textContent = ''
    drawEditor()
    loadSamples()
  } catch (e) { setStatus(`儲存失敗：${e}`) }
}
$('discard').onclick = () => { draft = null; $('editing').textContent = ''; drawEditor() }

async function loadPixels(url: string): Promise<Pixels> {
  const img = new Image()
  img.src = url + '?t=' + Date.now()
  await img.decode()
  const c = document.createElement('canvas')
  c.width = img.naturalWidth
  c.height = img.naturalHeight
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(img, 0, 0)
  return { data: ctx.getImageData(0, 0, c.width, c.height).data, width: c.width, height: c.height }
}

async function openSample(s: Sample) {
  const base = `/__eval/image/${encodeURIComponent(s.id)}`
  const main = await loadPixels(base + '.png')
  const detail = s.detail ? await loadPixels(base + '.detail.png') : undefined
  const { predicted, total } = recognize(main, s.roi === null, detail)
  draft = {
    id: s.id, meta: { source: s.source, time: s.time, frame: s.frame, roi: s.roi },
    main, detail, canvas: toCanvas(main), labels: s.glyphs.map(g => ({ ...g })), predicted, total, selected: -1,
  }
  note.value = s.note
  $('editing').textContent = `修改 ${s.id}`
  drawEditor()
  scrollTo({ top: 0, behavior: 'smooth' })
}

async function loadSamples() {
  const list = await api<Sample[]>('/samples')
  $('sampleCount').textContent = `${list.length} 個樣本、${list.reduce((n, s) => n + s.glyphs.length, 0)} 個字`
  const tbody = $('sampleRows')
  tbody.innerHTML = ''
  for (const s of list) {
    const tr = document.createElement('tr')
    const cells = [s.id, `${s.source}${s.time === null ? '' : ` @${s.time.toFixed(2)}s`}`, String(s.glyphs.length),
      String(s.glyphs.reduce((n, g) => n + g.count, 0)), s.note]
    for (const text of cells) { const td = document.createElement('td'); td.textContent = text; tr.append(td) }
    const td = document.createElement('td')
    const del = document.createElement('button')
    del.textContent = '刪除'
    del.onclick = async e => {
      e.stopPropagation()
      if (!confirm(`刪除樣本 ${s.id}？`)) return
      await api('/samples/' + encodeURIComponent(s.id), { method: 'DELETE' })
      loadSamples()
    }
    td.append(del)
    tr.append(td)
    tr.onclick = () => openSample(s).catch(err => setStatus(`開啟失敗：${err}`))
    tbody.append(tr)
  }
}

loadSources().catch(e => setStatus(`讀取來源失敗：${e}`))
loadSamples().catch(e => setStatus(`讀取樣本失敗：${e}`))
drawEditor()
