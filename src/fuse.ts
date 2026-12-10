// 逐字跨影格融合
//
// 每張影格都可能隨機漏掉幾個字（手晃、陰影、對焦），而且每張漏的不一樣。
// 只對「總數」投票時，選中的那張漏了哪個字，那個字的框就會消失，畫面一閃一閃。
// 這裡改成每個字各自記錄：用手機晃動的位移把舊影格的字對到新影格，同一位置的字累積出現紀錄；
// 最近一段時間內出現超過一半就顯示，畫數取最常出現的值。總數是這些字加起來。
import type { Box, Glyph, Stroke, TallyReading } from './vision.ts'
import type { Skew } from './upright.ts'
import { THUMB_WIDTH, estimateMotion, locateCompleteGlyph, type Level, type Pyramid } from './track.ts'

/** 一張辨識結果與它在原影像中的位置（跟 recognizer 的 FreeFrame 相同欄位） */
export interface FusionFrame {
  r: TallyReading
  skew: Skew | null
  /** 辨識範圍在原影像中的位置 */
  rect: { x: number; y: number; w: number; h: number }
  /** 辨識影像 / 原影像 */
  scale: number
  /** 整個原影像的縮圖（追蹤晃動用）；沒有就假設沒移動 */
  thumb: Pyramid | null
  /** 原影像寬度（縮圖座標換算用） */
  frameW: number
}

/** 原影像座標中的平移 + 繞中心旋轉 */
export interface Motion { dx: number; dy: number; angle: number; cx: number; cy: number }

interface Shape { boxes: { orientation: Stroke['orientation'] | null; box: Box; stroke?: Stroke }[]; w: number; h: number }
interface Track {
  id: number
  clearFirstStroke?: boolean
  observedX: number
  observedY: number
  reference?: { level: Level; x: number; y: number; verifiedAt: number }
  /** 字的中心，原影像座標（隨晃動更新到最新影格） */
  x: number
  y: number
  /** 最近一次看到時的樣子：字框與筆畫相對於中心的位置（原影像像素） */
  shape: Shape
  samples: { t: number; count: number }[]
  born: number
}

export const FUSE_WINDOW_MS = 1500
/** 出現比例超過這個才顯示 */
const PRESENCE = 0.5

export class GlyphFusion {
  private nextId = 0
  private tracks: Track[] = []
  private last: FusionFrame | null = null
  readonly windowMs: number

  constructor(windowMs = FUSE_WINDOW_MS) { this.windowMs = windowMs }

  /** 這次辨識開始的時間（第一張影格） */
  private start = -1

  clear() { this.tracks = []; this.last = null; this.start = -1 }

  /**
   * 加入一張新的辨識結果，回傳融合後的結果（座標與這張相同，可以直接畫）。
   * motion 省略時用兩張的縮圖估計晃動。
   */
  push(t: number, frame: FusionFrame, motion: Motion | null = this.motionFrom(frame)): TallyReading {
    if (motion) for (const track of this.tracks) {
      const c = Math.cos(motion.angle), s = Math.sin(motion.angle)
      const x = track.x - motion.cx, y = track.y - motion.cy
      track.x = motion.cx + motion.dx + c * x - s * y
      track.y = motion.cy + motion.dy + s * x + c * y
    }
    this.last = frame
    if (this.start < 0) this.start = t

    // 這張影格裡的字（只看形狀合格的；不合格的本來就不計票、不顯示）
    const seen = frame.r.glyphs.filter(g => g.valid).map(g => observe(g, frame))
    // 由近到遠配對：距離小於字的一半大小
    const pairs: { track: Track; obs: (typeof seen)[number]; d: number }[] = []
    for (const track of this.tracks) for (const obs of seen) {
      const moved = Math.hypot(track.x - obs.x, track.y - obs.y)
      // 手和筆可能帶偏全畫面位移；也用最近實際讀到的位置配對，避免同一筆開出兩條紀錄。
      const stationary = Math.hypot(track.observedX - obs.x, track.observedY - obs.y)
      const d = Math.min(moved, stationary)
      // 中心靠近，或一個的中心落在另一個的字框內（例如這張只認出上橫，中心偏在字的頂端）
      const inside = (a: { x: number; y: number }, b: { x: number; y: number; shape: Shape }) =>
        Math.abs(a.x - b.x) <= b.shape.w / 2 && Math.abs(a.y - b.y) <= b.shape.h / 2
      if (d < 0.5 * Math.max(track.shape.w, track.shape.h, obs.shape.w, obs.shape.h) || inside(obs, track) || inside(track, obs)) pairs.push({ track, obs, d })
    }
    pairs.sort((a, b) => a.d - b.d)
    const matchedTracks = new Set<Track>(), matchedObs = new Set<(typeof seen)[number]>()
    for (const p of pairs) {
      if (matchedTracks.has(p.track) || matchedObs.has(p.obs)) continue
      matchedTracks.add(p.track); matchedObs.add(p.obs)
      // 位置與形狀用這次看到的；但這次的畫數比之前看到的少（只認出一部分）時，保留完整的形狀，
      // 位置也照舊（已經隨晃動更新過），框才不會縮成一小段。
      p.track.observedX = p.obs.x
      p.track.observedY = p.obs.y
      const before = p.track.shape.boxes.length
      if (p.obs.shape.boxes.length >= before) { p.track.x = p.obs.x; p.track.y = p.obs.y; p.track.shape = p.obs.shape }
      if (frame.thumb && p.obs.count === 5 && p.track.samples.some(s => s.count === 5 && s.t >= t - this.windowMs)) {
        p.track.reference = { level: frame.thumb.levels[0], x: p.obs.x, y: p.obs.y, verifiedAt: t }
      }
      p.track.samples.push({ t, count: p.obs.count })
    }
    for (const track of this.tracks) {
      if (matchedTracks.has(track)) continue
      let count = 0
      const ref = track.reference
      if (ref && frame.thumb) {
        const scale = frame.frameW / frame.thumb.levels[0].w
        const shift = locateCompleteGlyph(ref.level, frame.thumb.levels[0], ref.x / scale, ref.y / scale,
          track.shape.w / scale, track.shape.h / scale, (track.x - ref.x) / scale, (track.y - ref.y) / scale)
        if (shift) {
          const x = ref.x + shift.dx * scale, y = ref.y + shift.dy * scale
          // 這一幀若已把同一處墨跡配給其他字，不能再復原一次。
          if (!seen.some(obs => Math.abs(obs.x - x) < track.shape.w / 2 && Math.abs(obs.y - y) < track.shape.h / 2)) {
            track.x = x
            track.y = y
            ref.verifiedAt = t
            count = 5
          }
        }
      }
      track.samples.push({ t, count })
    }
    for (const obs of seen) if (!matchedObs.has(obs)) {
      this.tracks.push({ id: this.nextId++, clearFirstStroke: obs.clearFirstStroke, observedX: obs.x, observedY: obs.y, x: obs.x, y: obs.y, shape: obs.shape, samples: [{ t, count: obs.count }], born: t })
    }
    // 丟掉太舊的紀錄；最近都沒出現的字整個丟掉
    for (const track of this.tracks) track.samples = track.samples.filter(s => s.t >= t - this.windowMs)
    this.tracks = this.tracks.filter(track => track.samples.some(s => s.count > 0))
    return this.result(frame, t)
  }

  private motionFrom(frame: FusionFrame): Motion | null {
    const prev = this.last
    if (!prev?.thumb || !frame.thumb) return null
    const m = estimateMotion(prev.thumb, frame.thumb)
    const k = frame.frameW / THUMB_WIDTH
    const level = frame.thumb.levels[0]
    return { dx: m.dx * k, dy: m.dy * k, angle: m.angle, cx: (level.w - 1) / 2 * k, cy: (level.h - 1) / 2 * k }
  }

  private result(frame: FusionFrame, now: number): TallyReading {
    const glyphs: Glyph[] = []
    for (const track of this.tracks) {
      const present = track.samples.filter(s => s.count > 0)
      const retained = track.reference && now - track.reference.verifiedAt <= Math.min(1200, this.windowMs)
      if (!retained && present.length / track.samples.length < PRESENCE) continue
      // 新出現的字要再看到一次才顯示（偶發的誤判不會冒出來）；剛開始辨識的第一張例外，不必等
      if (!retained && present.length < 2 && track.born !== this.start && !track.clearFirstStroke) continue
      // 同一位置已重複看清五畫，短暫斷筆不應讓已完成的字倒退。
      const confirmedFull = present.filter(s => s.count === 5).length >= 2
      const count = retained || confirmedFull ? 5 : mode(present.map(s => s.count))
      glyphs.push(place(track, count, frame))
    }
    return {
      ...frame.r,
      glyphs,
      strokes: glyphs.flatMap(g => g.strokes),
      total: glyphs.reduce((sum, g) => sum + g.count, 0),
      complete: glyphs.filter(g => g.count === 5).length,
      uncertain: 0,
    }
  }
}

/** 出現最多次的值；同票取最新的 */
function mode(values: number[]): number {
  const counts = new Map<number, number>()
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1)
  let best = values[values.length - 1], bestCount = 0
  for (let i = values.length - 1; i >= 0; i--) {
    const c = counts.get(values[i])!
    if (c > bestCount) { best = values[i]; bestCount = c }
  }
  return best
}

// 辨識影像座標 ↔ 原影像座標
function toSource(frame: FusionFrame, u: number, v: number) {
  let x = u, y = v
  if (frame.skew) {
    const { angle, cx, cy, rx, ry } = frame.skew
    const c = Math.cos(angle), s = Math.sin(angle)
    x = cx + c * (u - rx) - s * (v - ry)
    y = cy + s * (u - rx) + c * (v - ry)
  }
  return { x: frame.rect.x + x / frame.scale, y: frame.rect.y + y / frame.scale }
}
function fromSource(frame: FusionFrame, x: number, y: number) {
  let u = (x - frame.rect.x) * frame.scale, v = (y - frame.rect.y) * frame.scale
  if (frame.skew) {
    const { angle, cx, cy, rx, ry } = frame.skew
    const c = Math.cos(angle), s = Math.sin(angle)
    const ox = u - cx, oy = v - cy
    u = rx + c * ox + s * oy
    v = ry - s * ox + c * oy
  }
  return { x: u, y: v }
}

function observe(g: Glyph, frame: FusionFrame) {
  const center = toSource(frame, (g.x0 + g.x1) / 2, (g.y0 + g.y1) / 2)
  const gx = (g.x0 + g.x1) / 2, gy = (g.y0 + g.y1) / 2
  // 相對位置以原影像像素記錄（辨識影像的像素 / scale）
  const rel = (b: Box): Box => ({ x0: (b.x0 - gx) / frame.scale, y0: (b.y0 - gy) / frame.scale, x1: (b.x1 - gx) / frame.scale, y1: (b.y1 - gy) / frame.scale })
  const shape: Shape = {
    boxes: [{ orientation: null, box: rel(g) }, ...g.strokes.map(s => ({ orientation: s.orientation, box: rel(s), stroke: s }))],
    w: (g.x1 - g.x0 + 1) / frame.scale,
    h: (g.y1 - g.y0 + 1) / frame.scale,
  }
  return { x: center.x, y: center.y, shape, count: g.count, clearFirstStroke: g.clearFirstStroke }
}

/** 把字放回這張影格的辨識座標（形狀用最近一次看到的樣子；畫數用投票結果） */
function place(track: Track, count: number, frame: FusionFrame): Glyph {
  const c = fromSource(frame, track.x, track.y)
  const abs = (b: Box): Box => ({ x0: c.x + b.x0 * frame.scale, y0: c.y + b.y0 * frame.scale, x1: c.x + b.x1 * frame.scale, y1: c.y + b.y1 * frame.scale })
  const [outline, ...rest] = track.shape.boxes
  // 最近一次看到的筆畫數可能跟投票結果不同；顯示時取前 count 畫（依筆順位置不重要，只是標示）
  const strokes = rest.slice(0, count).map(({ box, stroke }) => ({ ...stroke!, ...abs(box) }))
  return { ...abs(outline.box), strokes, count, valid: true, trackId: track.id }
}
