// Run after pnpm build. Optional argument: a silent, browser-playable clip
// of IMG_0011.MOV from 0 to 17 seconds (see docs/offline-startup.md).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { build } from 'vite'

const clip = process.argv[2] && resolve(process.argv[2])
const dist = resolve('dist')
const base = readFileSync(join(dist, 'index.html'), 'utf8')
  .match(/href="([^"]*)manifest.webmanifest"/)[1]
function buildFiles(dir) {
  return new Map(readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(item => item.isFile())
    .map(item => {
      const file = join(item.parentPath, item.name)
      return [base + file.slice(dir.length + 1).replaceAll('\\', '/'), file]
    }))
}
let files = buildFiles(dist)
const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json', '.png': 'image/png' }
let broken = true
let wasmDownloads = 0
const server = createServer((req, res) => {
  const file = files.get(req.url === base ? base + 'index.html' : req.url)
  if (!file) return res.writeHead(404).end()
  if (file.endsWith('.wasm')) wasmDownloads++
  res.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
  // Simulate a missing model being served as the site's SPA fallback.
  res.end(broken && req.url.endsWith('ballot-small.onnx') ? '<html></html>' : readFileSync(file))
})
const work = mkdtempSync(join(tmpdir(), 'tally-offline-'))
const sheet = join(work, 'tally.y4m')
let context
async function open(offline = false) {
  context = await chromium.launchPersistentContext(join(work, 'profile'), {
    offline, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--use-file-for-fake-video-capture=' + sheet],
  })
  const page = context.pages()[0]
  page.setDefaultTimeout(15000)
  page.on('pageerror', err => console.error(err.message))
  return page
}
async function expectStatus(page, status) {
  try {
    await page.waitForSelector('.offline[data-status="' + status + '"]')
  } catch (error) {
    console.error(await page.locator('body').innerText())
    throw error
  }
  console.log(await page.locator('.offline [role=status]').innerText())
}
async function start(page, role) {
  await page.click('#role-' + role)
  await page.click('#roleApply')
  await page.click('#startBig')
}
async function replay(page) {
  const input = await page.evaluateHandle(() => Object.assign(document.createElement('input'), { type: 'file' }))
  await input.setInputFiles(clip)
  const source = await page.evaluateHandle(async input => {
    const video = document.createElement('video')
    video.muted = video.playsInline = true
    video.src = URL.createObjectURL(input.files[0])
    await new Promise((ok, fail) => { video.onloadeddata = ok; video.onerror = () => fail(Error(video.error.message)) })
    navigator.mediaDevices.getUserMedia = async () => { await video.play(); return video.captureStream() }
    return video
  }, input)
  await start(page, 'ballot')
  await page.getByLabel('亮票位置').selectOption('0.5')
  await page.getByLabel('本場候選人數').selectOption('6')
  await page.waitForFunction(v => v.ended, source, { timeout: 35000 })
  await page.waitForTimeout(500)
  const totals = await page.locator('.ballot-totals span').allTextContents()
  console.log('離線亮票', totals)
  assert.deepEqual(totals, ['1 號 0 票', '2 號 0 票', '3 號 1 票', '4 號 0 票', '5 號 2 票', '6 號 0 票'])
}

try {
  execFileSync(process.execPath, ['tests/make-sample.mjs', join(work, 'sample.png'), sheet])
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const url = 'http://127.0.0.1:' + server.address().port + base
  let page = await open()
  await page.goto(url)
  await expectStatus(page, 'idle')
  await page.getByText('準備離線使用', { exact: true }).click()
  await expectStatus(page, 'error')
  assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller), false)
  broken = false
  await page.getByText('重新準備', { exact: true }).click()
  await expectStatus(page, 'ready')
  const cached = await page.evaluate(async () => {
    const [name] = await caches.keys()
    const cache = await caches.open(name)
    return (await cache.keys()).map(r => new URL(r.url).pathname)
  })
  assert.deepEqual(cached.sort(), [...files.keys()].filter(path => !path.endsWith('/sw.js')).sort())
  console.log('離線快取', cached.length, '個檔案')
  // Simulate partial eviction. Do not silently treat a cached page as ready.
  const wasm = cached.find(path => path.endsWith('.wasm'))
  await page.evaluate(async path => (await caches.open((await caches.keys())[0])).delete(path), wasm)
  await context.setOffline(true)
  await page.reload()
  await expectStatus(page, 'error')
  assert.match(await page.locator('.offline').innerText(), /wasm/)
  await context.setOffline(false)
  await page.getByText('重新準備', { exact: true }).click()
  await expectStatus(page, 'ready')

  // The old tab must survive a deployment, even if it asks for a model
  // for the first time after the next version has finished installing.
  const next = join(work, 'next')
  await build({ base, build: { outDir: next }, logLevel: 'error', plugins: [{
    name: 'next-version',
    transformIndexHtml: html => html.replace('</head>', '<meta name="next-version"></head>'),
  }] })
  files = buildFiles(next)
  const before = wasmDownloads
  const registration = await page.evaluateHandle(() => navigator.serviceWorker.ready)
  await registration.evaluate(async reg => { await reg.update() })
  await page.waitForFunction(reg => reg.waiting?.state === 'installed', registration)
  assert.equal(wasmDownloads, before)
  assert.equal(await page.locator('meta[name=next-version]').count(), 0)
  assert.equal(await page.evaluate(async () => (await fetch('models/ballot-white-v2.onnx')).ok), true)
  console.log('新版等待中，舊頁仍可使用，未重下載 WASM')
  await context.close()
  page = await open()
  await page.goto(url)
  await page.waitForSelector('meta[name=next-version]', { state: 'attached' })
  await expectStatus(page, 'ready')
  assert.equal(await page.evaluate(async () => (await caches.keys()).length), 1)
  await context.close()
  await new Promise(done => server.close(done))

  for (const role of ['tally', ...(clip ? ['ballot'] : [])]) {
    page = await open(true)
    if (role === 'ballot') await page.setViewportSize({ width: 1024, height: 768 })
    const nav = await page.goto(url + (role === 'tally' ? '?from=home' : 'index.html'))
    assert(nav.fromServiceWorker())
    assert(await page.evaluate(() => !navigator.onLine))
    await expectStatus(page, 'ready')
    assert.equal(await page.evaluate(async () => {
      try { await fetch('ballot-report.html'); return true } catch { return false }
    }), false)
    if (role === 'tally') {
      await start(page, 'tally')
      await page.waitForFunction(() => document.querySelector('#total')?.textContent === '158')
      console.log('離線計數 158 票')
    } else await replay(page)
    await context.close()
  }
} finally {
  await context?.close()
  if (server.listening) await new Promise(done => server.close(done))
  rmSync(work, { recursive: true, force: true })
}
