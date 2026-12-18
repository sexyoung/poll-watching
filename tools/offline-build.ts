import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'vite'

const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')

// Use the final bytes on disk, including Vite's hashed workers, WASM and
// public/models (whose filenames stay the same across training runs).
export function offlineBuild(): Plugin {
  return {
    name: 'tally-offline',
    apply: 'build',
    writeBundle(options, bundle) {
      if (!options.dir || !bundle['index.html']) return
      const dir = options.dir
      const assets = Object.keys(bundle).filter(f => /\.(js|css|wasm)$/.test(f))
      for (const pattern of [/\/worker-.*\.js$/, /\/ballot-worker-.*\.js$/, /\.wasm$/]) {
        if (!assets.some(f => pattern.test(f))) this.error('Missing offline asset ' + pattern)
      }
      const models = readdirSync(join(dir, 'models')).filter(f => f.endsWith('.onnx'))
      for (const name of ['compact', 'detector', 'ink', 'rings', 'small', 'white-v2']) {
        if (!models.includes('ballot-' + name + '.onnx')) this.error('Missing ballot model ' + name)
      }
      const files = ['index.html', 'manifest.webmanifest', 'tally-192.png', 'tally-512.png',
        ...assets, ...models.map(f => 'models/' + f)].sort()
      const entries = files.map(path => [path, sha256(readFileSync(join(dir, path)))])
      const worker = readFileSync(new URL('./offline-worker.js', import.meta.url), 'utf8')
      const version = sha256(JSON.stringify(entries) + worker).slice(0, 16)
      writeFileSync(join(dir, 'sw.js'),
        `const VERSION = '${version}'\nconst FILES = ${JSON.stringify(entries)}\n` + worker)
    },
  }
}
