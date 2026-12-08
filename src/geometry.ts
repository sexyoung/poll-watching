import type { Point, Quad } from './sheet'

export interface Rect { x: number; y: number; w: number; h: number }

export const CORNER_NAMES = ['左上', '右上', '右下', '左下']

/** 點的四個角，不論點選順序，排成左上、右上、右下、左下。 */
export function orderCorners(points: Point[]): Quad {
  const cx = points.reduce((s, p) => s + p.x, 0) / 4, cy = points.reduce((s, p) => s + p.y, 0) / 4
  const sorted = [...points].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx))
  let first = 0
  sorted.forEach((p, i) => { if (p.x + p.y < sorted[first].x + sorted[first].y) first = i })
  return [0, 1, 2, 3].map(k => sorted[(first + k) % 4]) as Quad
}
