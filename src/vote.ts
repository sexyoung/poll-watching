// 跨影格投票
//
// 即時辨識時，手機晃動、光線變化會讓個別影格多算或少算一兩畫。
// 不直接顯示最新一張的結果，而是取最近一小段時間內「出現最多次」的讀數；
// 偶爾讀錯的影格會被多數蓋過去，畫面上的數字就不會一直跳。

export interface Vote<T> {
  /** 出現最多次的讀數 */
  value: number
  /** 這個讀數佔全部影格的比例（0～1） */
  share: number
  /** 參與投票的影格數 */
  count: number
  /** 讀數等於 value 的影格中，最新那一張的完整結果（畫面標示用，跟顯示的數字一致） */
  data: T
}

export class Voter<T> {
  private samples: { t: number; value: number; data: T }[] = []

  readonly windowMs: number

  constructor(windowMs = 1500) { this.windowMs = windowMs }

  push(t: number, value: number, data: T) {
    this.samples.push({ t, value, data })
    while (this.samples.length && this.samples[0].t < t - this.windowMs) this.samples.shift()
  }

  clear() { this.samples = [] }

  result(): Vote<T> | null {
    if (!this.samples.length) return null
    const counts = new Map<number, number>()
    for (const s of this.samples) counts.set(s.value, (counts.get(s.value) ?? 0) + 1)
    // 同票時取最近出現的讀數（畫面剛改變時，比較快跟上新的數字）
    let best: { value: number; data: T } | null = null, bestCount = 0
    for (let i = this.samples.length - 1; i >= 0; i--) {
      const s = this.samples[i], c = counts.get(s.value)!
      if (c > bestCount) { best = s; bestCount = c }
    }
    return { value: best!.value, share: bestCount / this.samples.length, count: this.samples.length, data: best!.data }
  }
}

/** 至少要有幾張影格、最多數佔多少比例，才算「讀數穩定」 */
export const MIN_VOTES = 3
export const MAJORITY = 0.5
export const isSteady = (v: Vote<unknown> | null) => !!v && v.count >= MIN_VOTES && v.share >= MAJORITY
