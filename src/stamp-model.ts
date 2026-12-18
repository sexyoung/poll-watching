// CPU inference for StampNet. Kernels use PyTorch's [out, in, y, x] order.
import weights from './stamp-model.json' with { type: 'json' }
import two from './stamp-two.json' with { type: 'json' }
import compact from './stamp-compact.json' with { type: 'json' }
import { CELL_SIZE } from './stamp-cells.ts'

export function classifyStamps(cells: Uint8Array[]): number[] {
  return classify(cells, weights)
}

export function classifyTwoYellow(cells: Uint8Array[]): number[] {
  if (cells.length !== 2) throw new RangeError('Expected a two-column paper')
  return classify(cells, two)
}

export function classifyThreeYellow(cells: Uint8Array[]): number[] {
  if (cells.length !== 3) throw new RangeError('Expected a three-column paper')
  return classify(cells, compact)
}

function classify(cells: Uint8Array[], model: number[][]): number[] {
  const [kernel1, bias1, kernel2, bias2, output, bias] = model
  const input = new Float32Array(CELL_SIZE ** 2)
  const features = new Float32Array(6 * 64)
  return cells.map((cell) => {
    if (cell.length !== input.length) throw new RangeError('Expected a 20 × 20 stamp cell')
    let mean = 0
    for (let i = 0; i < cell.length; i++) mean += cell[i]
    if (!mean) return 0
    mean /= cell.length
    for (let i = 0; i < cell.length; i++) input[i] = Math.max(-2, Math.min(3, (mean - cell[i]) / 16))
    for (let c = 0; c < 6; c++) {
      for (let i = 0; i < 64; i++) {
        let value = bias1[c]
        let p = (i >> 3) * 40 + (i % 8) * 2
        let k = c * 25
        for (let y = 0; y < 5; y++, p += 20, k += 5) {
          for (let x = 0; x < 5; x++) value += input[p + x] * kernel1[k + x]
        }
        features[c * 64 + i] = Math.max(0, value)
      }
    }
    // Fuse the second convolution, 1x1 output layer and global max pooling.
    let best = -Infinity
    for (let y = 0; y < 6; y++) {
      for (let x = 0; x < 6; x++) {
        let score = bias[0]
        for (let c = 0; c < 8; c++) {
          let value = bias2[c]
          let k = c * 54
          for (let channel = 0; channel < 6; channel++) {
            let p = channel * 64 + y * 8 + x
            for (let j = 0; j < 3; j++, p += 8, k += 3) {
              value +=
                features[p] * kernel2[k] + features[p + 1] * kernel2[k + 1] + features[p + 2] * kernel2[k + 2]
            }
          }
          score += Math.max(0, value) * output[c]
        }
        best = Math.max(best, score)
      }
    }
    return 1 / (1 + Math.exp(-best))
  })
}
