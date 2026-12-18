// Per-cell model classes. A masked or low-confidence crop is never an empty vote.
export const UNKNOWN = -1
const EMPTY = 0,
  CIRCLE = 1,
  SYMBOL = 2,
  DENSE = 3

export type InkReason = 'unmarked' | 'multiple' | 'symbol' | 'dense' | 'unclear'
export interface InkFinding {
  reason: InkReason
  columns: number[]
  support: number
  frames: number
}

export function describeInk({ reason, columns }: InkFinding) {
  const where = columns.join('、') + ' 號'
  switch (reason) {
    case 'unmarked':
      return '圈選列未見清楚印記，請查整張票'
    case 'multiple':
      return where + ' 同時有印痕，請確認是否反印'
    case 'symbol':
      return where + ' 有異常筆畫，請核對圈印'
    case 'dense':
      return where + ' 有大片印痕，請核對是否重疊'
    case 'unclear':
      return '影像證據不足，請人工覆核'
  }
}

// The worker batches the whole row in one call. Keep the runtime out of
// regular tally mode and reuse one session until the worker terminates.
export async function createInkReader(model: Uint8Array, wasmUrl?: string) {
  const ort = await import('onnxruntime-web/wasm')
  ort.env.wasm.numThreads = 1
  if (wasmUrl) ort.env.wasm.wasmPaths = { wasm: wasmUrl }
  const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] })
  return {
    release: () => session.release(),
    async predict(cells: Uint8Array[]): Promise<number[]> {
      if (!cells.length) return []
      const data = new Uint8Array(cells.length * 400)
      cells.forEach((cell, i) => {
        if (cell.length !== 400) throw new RangeError('Expected a 20 × 20 ink cell')
        data.set(cell, i * 400)
      })
      const tensor = new ort.Tensor('uint8', data, [cells.length, 1, 20, 20])
      try {
        const { probabilities } = await session.run({ cells: tensor })
        try {
          const scores = probabilities.data as Float32Array
          return cells.map((cell, i) => {
            if (!cell.some((v) => v > 0)) return UNKNOWN
            const row = scores.subarray(4 * i, 4 * i + 4)
            const best = Math.max(...row)
            const k = row.indexOf(best)
            return best >= (k === CIRCLE ? 0.8 : k === EMPTY ? 0.9 : 0.85) ? k : UNKNOWN
          })
        } finally {
          probabilities.dispose()
        }
      } finally {
        tensor.dispose()
      }
    },
  }
}

// Review only the stamp band. Never infer the legal validity of the full
// sheet from these crops, and never join marks seen on different frames.
export class InkReview {
  private frames = 0
  private empty = 0
  private pairs = new Map<string, number>()
  private marks: number[][]

  constructor(count: number) {
    this.marks = Array.from({ length: count }, () => [0, 0, 0, 0])
  }

  add(row: number[]) {
    if (!row.length || row.length !== this.marks.length) return
    this.frames++
    if (row.every((k) => k === EMPTY)) this.empty++
    const stamped: number[] = []
    row.forEach((kind, i) => {
      if (kind >= EMPTY && kind <= DENSE) this.marks[i][kind]++
      if (kind === CIRCLE) stamped.push(i + 1)
    })
    if (stamped.length > 1) {
      const key = stamped.join(',')
      this.pairs.set(key, (this.pairs.get(key) ?? 0) + 1)
    }
  }

  result(candidate: number | null): InkFinding | undefined {
    const frames = this.frames
    if (!frames) return
    for (const [key, support] of this.pairs) {
      if (support >= Math.max(3, frames * 0.25))
        return { reason: 'multiple', columns: key.split(',').map(Number), support, frames }
    }
    for (const [i, hits] of this.marks.entries()) {
      const support = hits[SYMBOL] + hits[DENSE]
      if (support >= Math.max(6, frames * 0.5) && hits[CIRCLE] < frames * 0.15) {
        return { reason: hits[SYMBOL] > hits[DENSE] ? 'symbol' : 'dense', columns: [i + 1], support, frames }
      }
    }
    if (candidate !== null) return
    if (
      this.empty >= Math.max(8, frames * 0.45) &&
      this.marks.every((h) => h[CIRCLE] + h[SYMBOL] + h[DENSE] < frames * 0.1)
    )
      return { reason: 'unmarked', columns: [], support: this.empty, frames }
    return { reason: 'unclear', columns: [], support: 0, frames }
  }
}
