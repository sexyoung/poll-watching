// 最小的 PNG 解碼器（8 位元、非交錯；灰階/RGB/RGBA/調色盤），讀標註工具存下的樣本用，不必裝套件。
import { deflateSync, inflateSync } from 'node:zlib'

export function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('不是 PNG')
  let pos = 8, width = 0, height = 0, depth = 0, type = 0, interlace = 0
  const idat = []
  let palette = null
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), name = buf.toString('ascii', pos + 4, pos + 8)
    const body = buf.subarray(pos + 8, pos + 8 + len)
    if (name === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4)
      depth = body[8]; type = body[9]; interlace = body[12]
    } else if (name === 'PLTE') palette = body
    else if (name === 'IDAT') idat.push(body)
    else if (name === 'IEND') break
    pos += 12 + len
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type]
  if (depth !== 8 || !channels || interlace) throw new Error(`不支援的 PNG 格式（depth ${depth}, type ${type}, interlace ${interlace}）`)
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const px = new Uint8Array(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? px[dst + x - channels] : 0
      const b = y ? px[dst - stride + x] : 0
      const c = x >= channels && y ? px[dst - stride + x - channels] : 0
      let v = raw[src + x]
      if (filter === 1) v += a
      else if (filter === 2) v += b
      else if (filter === 3) v += (a + b) >> 1
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      px[dst + x] = v
    }
  }
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    const s = i * channels
    if (type === 3) { const k = 3 * px[s]; data[4 * i] = palette[k]; data[4 * i + 1] = palette[k + 1]; data[4 * i + 2] = palette[k + 2]; data[4 * i + 3] = 255 }
    else if (channels <= 2) { data[4 * i] = data[4 * i + 1] = data[4 * i + 2] = px[s]; data[4 * i + 3] = channels === 2 ? px[s + 1] : 255 }
    else { data[4 * i] = px[s]; data[4 * i + 1] = px[s + 1]; data[4 * i + 2] = px[s + 2]; data[4 * i + 3] = channels === 4 ? px[s + 3] : 255 }
  }
  return { data, width, height }
}

/** RGBA 像素存成 PNG（RGB、不壓縮濾波，檔案稍大但簡單） */
export function encodePng({ data, width, height }) {
  const rows = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = 4 * (y * width + x), q = y * (width * 3 + 1) + 1 + 3 * x
    rows[q] = data[p]; rows[q + 1] = data[p + 1]; rows[q + 2] = data[p + 2]
  }
  const chunk = (type, body) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(body.length)
    const tb = Buffer.concat([Buffer.from(type), body])
    const c = Buffer.alloc(4); c.writeUInt32BE(crc32(tb))
    return Buffer.concat([len, tb, c])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}
const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
