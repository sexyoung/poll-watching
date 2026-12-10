// 標註工具（label.html）的開發伺服器端：列出可用的影片/照片，讀寫評測樣本。
// 只在 `vite`（dev）時啟用，不會進到正式版。樣本存在 tests/eval/samples/，不進版本控制。
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Plugin } from 'vite'

const MEDIA = /\.(mp4|m4v|mov|webm|jpe?g|png)$/i
const SKIP = new Set(['node_modules', 'dist', '.git', 'graphify-out', 'tests'])
const safeId = (id: string) => /^[\w.@-]+$/.test(id) && !id.includes('..')

export function evalPlugin(): Plugin {
  let root = process.cwd()
  const dir = () => join(root, 'tests/eval/samples')

  function sources() {
    const out: { path: string; size: number }[] = []
    const walk = (d: string, depth: number) => {
      for (const name of readdirSync(d)) {
        if (name.startsWith('.') || SKIP.has(name)) continue
        const p = join(d, name)
        const s = statSync(p)
        if (s.isDirectory()) { if (depth < 3) walk(p, depth + 1) }
        else if (MEDIA.test(name)) out.push({ path: relative(root, p), size: s.size })
      }
    }
    walk(root, 0)
    return out.sort((a, b) => a.path.localeCompare(b.path))
  }

  function samples() {
    mkdirSync(dir(), { recursive: true })
    return readdirSync(dir()).filter(f => f.endsWith('.json'))
      .map(f => JSON.parse(readFileSync(join(dir(), f), 'utf8')))
      .sort((a, b) => String(a.id).localeCompare(String(b.id)))
  }

  return {
    name: 'tally-eval',
    apply: 'serve',
    configResolved(config) { root = config.root },
    configureServer(server) {
      server.middlewares.use('/__eval', (req, res) => {
        const send = (status: number, body: unknown) => {
          res.statusCode = status
          res.setHeader('content-type', 'application/json; charset=utf-8')
          res.end(JSON.stringify(body))
        }
        try {
          const url = new URL(req.url ?? '/', 'http://x')
          if (req.method === 'GET' && url.pathname === '/sources') return send(200, sources())
          if (req.method === 'GET' && url.pathname === '/samples') return send(200, samples())
          // 樣本影像（id 含 @，Vite 的靜態檔案服務不會解碼 %40，所以由這裡提供）
          if (req.method === 'GET' && url.pathname.startsWith('/image/')) {
            const name = decodeURIComponent(url.pathname.slice('/image/'.length))
            if (!name.endsWith('.png') || !safeId(name.replace(/\.png$/, ''))) return send(400, { error: 'bad name' })
            res.setHeader('content-type', 'image/png')
            res.setHeader('cache-control', 'no-store')
            return res.end(readFileSync(join(dir(), name)))
          }
          if (req.method === 'DELETE' && url.pathname.startsWith('/samples/')) {
            const id = decodeURIComponent(url.pathname.slice('/samples/'.length))
            if (!safeId(id)) return send(400, { error: 'bad id' })
            for (const ext of ['.json', '.png', '.detail.png']) rmSync(join(dir(), id + ext), { force: true })
            return send(200, { ok: true })
          }
          if (req.method === 'POST' && url.pathname === '/samples') {
            const chunks: Buffer[] = []
            req.on('data', (c: Buffer) => chunks.push(c))
            req.on('end', () => {
              try {
                const { sample, png, detailPng } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
                if (!safeId(sample?.id ?? '')) return send(400, { error: 'bad id' })
                mkdirSync(dir(), { recursive: true })
                const base = join(dir(), sample.id)
                if (png) writeFileSync(base + '.png', Buffer.from(png, 'base64'))
                if (detailPng) writeFileSync(base + '.detail.png', Buffer.from(detailPng, 'base64'))
                writeFileSync(base + '.json', JSON.stringify(sample, null, 2) + '\n')
                send(200, { ok: true })
              } catch (e) { send(500, { error: String(e) }) }
            })
            return
          }
          send(404, { error: 'not found' })
        } catch (e) { send(500, { error: String(e) }) }
      })
    },
  }
}
