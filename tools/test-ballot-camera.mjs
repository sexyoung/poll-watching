// The only simulated input is the camera. Read the same HUD users see, with
// no access to model predictions, reference answers or session internals.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'
import { preview } from 'vite'

const string = { type: 'string' }
const { values: args } = parseArgs({ options: {
  input: string, count: string, out: string, start: string, duration: string, crop: string,
  size: string, role: string, zone: string, zoom: string, prepared: { type: 'boolean' }, dist: string, 'reset-at': string,
} })
if (!args.input || !args.count || !args.out)
  throw new Error('Usage: pnpm test:camera --input FILE --count N --out PATH_PREFIX [--start SEC --duration SEC --crop W:H:X:Y --zoom FACTOR --zone 0.5]')
const start = Number(args.start ?? 0)
const [width, height] = (args.size ?? '1024x768').split('x').map(Number)
const viewport = { width, height }
const role = args.role ?? 'solo'
if (!['ballot', 'solo'].includes(role)) throw new Error('Invalid role')
if (args.crop && !/^\d+:\d+:\d+:\d+$/.test(args.crop)) throw new Error('Expected crop W:H:X:Y')
const zoom = Number(args.zoom ?? 1)
if (!Number.isFinite(zoom) || zoom < 1 || (zoom > 1 && !args.crop))
  throw new Error('Use --crop W:H:X:Y and a zoom factor of at least 1')
if (args.prepared && (args.start || args.duration || args.crop || args.zoom)) throw new Error('Prepared inputs must run in full')
if (!Number.isFinite(start) || start < 0 || (args.duration && !(Number(args.duration) > 0))) throw new Error('Invalid time range')
const out = resolve(args.out)
if (out + '.mp4' === resolve(args.input)) throw new Error('Choose a different output path from the original video')
mkdirSync(dirname(out), { recursive: true })
const work = mkdtempSync(join(tmpdir(), 'ballot-camera-'))
const clip = args.prepared ? resolve(args.input) : join(work, 'source.mp4')
function save(suffix, data) {
  writeFileSync(out + suffix + '.tmp', JSON.stringify(data))
  renameSync(out + suffix + '.tmp', out + suffix)
}
let server, browser
const ffmpeg = (...options) => execFileSync('ffmpeg', ['-v', 'error', '-nostdin', ...options], { stdio: 'inherit' })
try {
  // Isolate a single station before scaling. Use the same crop on every
  // frame, including the empty scene, hand-off, lift and withdrawal.
  const filters = args.crop ? ['crop=' + args.crop] : []
  if (zoom > 1) {
    const [w, h] = args.crop.split(':').map(Number)
    const factor = Math.min(zoom, 1920 / Math.max(w, h))
    filters.push('scale=' + Math.round(w * factor / 2) * 2 + ':' + Math.round(h * factor / 2) * 2 + ':flags=lanczos', 'setsar=1')
  }
  if (!args.prepared) ffmpeg('-ss', String(start), '-i', args.input, ...(args.duration ? ['-t', args.duration] : []),
    ...(filters.length ? ['-vf', filters.join(',')] : []), '-an', '-c:v', 'libx264', '-preset', 'veryfast',
    '-crf', '11', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', clip)
  server = await preview({ ...(args.dist ? { build: { outDir: resolve(args.dist) } } : {}), preview: { host: '127.0.0.1', open: false, port: 0 }, logLevel: 'error' })
  browser = await chromium.launch()
  const created = Date.now()
  const page = await browser.newPage({ viewport, hasTouch: true, isMobile: true, recordVideo: { dir: work, size: viewport } })
  const errors = []
  const models = new Set()
  page.on('pageerror', err => errors.push(err.message))
  page.on('response', res => {
    if (!res.ok() && res.status() >= 400) errors.push(res.url() + ' ' + res.status())
    if (res.ok() && res.url().endsWith('.onnx')) models.add(res.url().split('/').at(-1))
  })
  await page.goto(server.resolvedUrls.local[0])
  if (process.env.TC_FONT) {
    await page.route('**/test-font.otf', route => route.fulfill({ path: process.env.TC_FONT, contentType: 'font/otf' }))
    await page.addStyleTag({ content: '@font-face{font-family:"Noto Sans TC";src:url(/test-font.otf)}' })
    await page.evaluate(() => document.fonts.ready)
  }

  // A local File URL avoids exposing any source footage through the server.
  const input = await page.evaluateHandle(() => Object.assign(document.createElement('input'), { type: 'file' }))
  await input.setInputFiles(clip)
  const source = await page.evaluateHandle(async input => {
    const v = document.createElement('video')
    v.muted = v.playsInline = true
    v.src = URL.createObjectURL(input.files[0])
    await new Promise((ok, fail) => { v.onloadeddata = ok; v.onerror = () => fail(new Error(v.error.message)) })
    navigator.mediaDevices.getUserMedia = async () => {
      v.addEventListener('playing', () => { v.started = performance.now() }, { once: true })
      await v.play()
      return v.captureStream()
    }
    return v
  }, input)
  await page.click('#role-' + role)
  await page.click('#roleApply')
  await page.click('#startBig')
  const count = page.getByLabel('本場候選人數')
  const zone = page.getByLabel('亮票位置')
  if (!await count.evaluate(el => el.required && el.validity.valueMissing) ||
      await zone.inputValue() !== '1' || await zone.evaluate(el => el.required))
    throw new Error('Expected mandatory candidate count and optional full-frame zone')
  if (args.zone && args.zone !== '0.44') await zone.selectOption(args.zone)
  await count.selectOption(args.count)
  if (args.zone === '0.44') await zone.selectOption(args.zone)
  // Store only changes to the visible stage. This lets the report play
  // the source file with the browser's actual strokes and provisional labels.
  // No worker, detector, or session state is read here.
  const outlines = args.prepared ? await page.evaluateHandle(source => {
    const stage = document.querySelector('#stage')
    const ctx = stage.getContext('2d')
    const frames = []
    let path = [], drawing = null, previous = ''
    function observe(name, read) {
      const original = ctx[name]
      ctx[name] = function (...args) {
        const result = original.apply(this, args)
        read(...args)
        return result
      }
    }
    function point(x, y) {
      const p = ctx.getTransform().transformPoint({ x, y })
      path.push(Math.round(p.x), Math.round(p.y))
    }
    observe('beginPath', () => { path = [] })
    observe('moveTo', point)
    observe('lineTo', point)
    observe('stroke', () => {
      if (path.length === 8) drawing = [ctx.strokeStyle, ...path]
    })
    observe('fillText', label => {
      if (!drawing) return
      // Keep the vote slot empty on a grey outline. Framing advice has
      // its own slot after the candidate number or invalid-vote reason.
      if (drawing[0] === '#b8bec4' && drawing.length === 9) drawing.push(null)
      drawing.push(label)
    })
    observe('clearRect', () => {
      // The application clears the layer once per animation frame. Read
      // its completed drawing after that callback, including blank frames.
      drawing = null
      queueMicrotask(() => {
        const value = drawing ? drawing.join(',') : ''
        if (previous === value) return
        previous = value
        frames.push([Math.round(source.currentTime * 1000), ...(drawing || [])])
      })
    })
    return { frames, size: () => [stage.width, stage.height] }
  }, source) : null
  const log = await page.evaluateHandle(({ source, start }) => {
    const hud = document.querySelector('.ballot-hud')
    const changes = []
    const read = () => {
      if (hud.hidden) return
      const status = hud.querySelector('output').textContent
      const totals = [...hud.querySelectorAll('.ballot-totals span')].map(el => el.textContent)
      const review = hud.querySelector('[role=status]')?.textContent
      const paper = hud.querySelector('.ballot-paper')?.textContent
      const sizeHint = hud.querySelector('.ballot-size')?.textContent
      const sourceSeconds = Number((start + source.currentTime).toFixed(3))
      const elapsed = Number(((performance.now() - source.started) / 1000).toFixed(3))
      changes.push({ sourceSeconds, elapsed, status, totals, review, paper, sizeHint })
    }
    read()
    new MutationObserver(read).observe(hud, { childList: true, subtree: true, characterData: true })
    return { changes, first: performance.timeOrigin + source.started, duration: source.duration, size: [source.videoWidth, source.videoHeight],
      build: document.querySelector('script[type=module]').src, settings: [...hud.querySelectorAll('select')].map(el => el.value) }
  }, { source, start })
  const duration = await source.evaluate(v => v.duration)
  const samples = []
  const readPlayback = async () => {
    const sample = await source.evaluate(v => {
      const q = v.getVideoPlaybackQuality()
      const hud = document.querySelector('.ballot-hud')
      return { seconds: v.currentTime, elapsed: (performance.now() - v.started) / 1000,
        dropped: q.droppedVideoFrames, frames: q.totalVideoFrames, ended: v.ended,
        error: v.error?.message || (!v.ended && hud.hidden ? 'Camera interrupted' : ''),
        totals: [...hud.querySelectorAll('.ballot-totals span')].map(el => el.textContent) }
    })
    samples.push(sample)
    if (args.prepared) save('.progress', { duration, ...sample, updated: Date.now(), errors })
    if (sample.error) throw new Error(sample.error)
    if (samples.length > 5 && !sample.ended && samples.at(-5).seconds === sample.seconds)
      throw new Error('Playback stalled at ' + sample.seconds)
    return sample
  }
  const interventions = []
  if (args['reset-at']) {
    const at = Number(args['reset-at'])
    if (!(at > 0 && at < duration)) throw new Error('Reset time needs to be within the clip')
    await page.waitForFunction(({ v, at }) => v.currentTime >= at || v.ended || v.error,
      { v: source, at }, { polling: 50, timeout: (duration + 40) * 1000 })
    const button = page.getByRole('button', { name: /重新偵測票色/ })
    const before = await page.locator('.ballot-paper').innerText()
    if (await button.isVisible()) {
      await button.click()
      interventions.push({ before, seconds: await source.evaluate(v => v.currentTime), action: '重新偵測票色' })
    } else interventions.push({ before, seconds: at, action: '未鎖定，沒有操作' })
  }
  await readPlayback()
  while (!samples.at(-1).ended) {
    await source.evaluate((v) => new Promise(resolve => {
      if (v.ended || v.error) return resolve()
      const done = () => { clearTimeout(timer); v.removeEventListener('ended', done); resolve() }
      const timer = setTimeout(done, 10000)
      v.addEventListener('ended', done)
    }))
    await readPlayback()
  }
  // Large movies can generate tens of thousands of DOM updates. Keep
  // protocol messages small when transferring a completed observation log.
  const { length, ...metadata } = await log.evaluate(({ changes, ...rest }) => ({ ...rest, length: changes.length }))
  const result = { ...metadata, changes: [] }
  for (let i = 0; i < length; i += 1000)
    result.changes.push(...await log.evaluate(({ changes }, offset) => changes.slice(offset, offset + 1000), i))
  if (outlines) {
    const { count, size } = await outlines.evaluate(o => ({ count: o.frames.length, size: o.size() }))
    const frames = []
    for (let i = 0; i < count; i += 2000)
      frames.push(...await outlines.evaluate(o => o.frames.splice(0, 2000)))
    save('.outlines', { size, frames })
  }
  const recording = page.video()
  await page.close()
  const path = await recording.path()
  const output = { args, viewport, browser: browser.version(), ...result, created, samples, interventions, models: [...models], errors }
  if (args.prepared) {
    save('.pending', output)
    await recording.saveAs(out + '.webm.part')
    renameSync(out + '.webm.part', out + '.webm')
  } else {
    ffmpeg('-y', '-i', path, '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '15',
      '-movflags', '+faststart', out + '.mp4')
    save('.json', output)
  }
  console.log(out, result.changes.at(-1))
  if (errors.length) throw new Error(errors.join('\n'))
} finally {
  await browser?.close()
  await server?.close()
  rmSync(work, { recursive: true, force: true })
}
