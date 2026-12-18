// 逐幀重播網頁 Worker 的流程（不改 src/），印出每一步的結果，用來找出漏偵原因。
// node research/n04r/probe.mjs <影片> [起秒] [片長秒] [--count 6] [--zone 1] [--every 1]
// 預設讀網頁實測用的 ballot-media/web/n04r/source.mp4（544×408，已裁切）。
import { parseArgs } from 'node:util'
import { readFileSync } from 'node:fs'
import { execFileSync, spawn } from 'node:child_process'
import { readColumns } from '../../src/ballot-columns.ts'
import { LongPaperGuide } from '../../src/ballot-long.ts'
import { BallotTracker, NearYellowTrack } from '../../src/ballot-tracker.ts'
import { classifyStamps, classifyThreeYellow, classifyTwoYellow } from '../../src/stamp-model.ts'
import { createDetector, frameSeals, withDetection } from '../../src/ballot-detector.ts'
import { proposals, smallYellowProposals } from '../../src/ballot-proposals.ts'
import { measureMultiScale } from '../../src/multiscale-model.ts'
import { createRingReader, sampleRings } from '../../src/ballot-rings.ts'
import { createInkReader } from '../../src/ballot-ink.ts'
import { sampleFace } from '../../src/ballot-face.ts'
import { BallotSession } from '../../src/ballot-session.ts'
import { smallYellowProposalsSplit } from './split.mjs'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    count: { type: 'string', default: '6' },
    zone: { type: 'string', default: '1' },
    quiet: { type: 'boolean' },
    json: { type: 'boolean' },
    split: { type: 'boolean' },
    radius: { type: 'string', default: '2' },
    fps: { type: 'string' },
    events: { type: 'boolean' },
    dump: { type: 'boolean' },
    'no-raised': { type: 'boolean' },
  },
})
const [video = 'ballot-media/web/n04r/source.mp4', from = '0', length] = positionals
const count = Number(values.count)
const userZone = Number(values.zone)
const model = (file) => readFileSync(new URL('../../public/models/' + file, import.meta.url))
const meta = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
  'stream=width,height,r_frame_rate:stream_side_data=rotation', '-of', 'json', video], { encoding: 'utf8' })).streams[0]
// 與 tools/count-ballots.mjs 相同：長邊最多 1920，考慮手機旋轉。
let { width: w, height: h } = meta
if (Math.abs(meta.side_data_list?.find((e) => Number.isFinite(e.rotation))?.rotation ?? 0) % 180 === 90) [w, h] = [h, w]
const scale = Math.min(1, 1920 / Math.max(w, h))
w = Math.round(w * scale / 2) * 2
h = Math.round(h * scale / 2) * 2
const [num, den] = meta.r_frame_rate.split('/').map(Number)
const fps = values.fps ? Number(values.fps) : num / den
const decoder = spawn('ffmpeg', ['-nostdin', '-v', 'error', '-ss', from, ...(length ? ['-t', length] : []), '-i', video,
  '-map', '0:v:0', '-vf', `${values.fps ? 'fps=' + values.fps + ',' : ''}scale=${w}:${h}`, '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1'], { stdio: ['ignore', 'pipe', 'inherit'] })

const base = createDetector(async (file) => model(file))
// --split：只替換小票候選區的產生方式，ONNX 權重與其他流程不變。
const pinnedSmall = createDetector(model('ballot-small.onnx'))
const detector = values.split
  ? { ...base, release: async () => { await base.release(); await pinnedSmall.release() },
      small: (pixels, width, height, zone) => pinnedSmall.predict(pixels, width, height,
        smallYellowProposalsSplit(pixels, width, height, zone, { radius: Number(values.radius) })) }
  : base
const guide = new LongPaperGuide()
const tracker = new BallotTracker()
const nearYellow = new NearYellowTrack()
const session = new BallotSession(count, true, count === 6, count === 6)
// --no-raised：關閉「未判號時改用最高點附近的遠距圈印幀」備援，供前後比較。
if (values['no-raised']) session.raisedRings = function () { return this.rings }
let ringReader, inkReader, previousPaper
const frame = Buffer.alloc(w * h * 4)
const rows = []
const fmt = (a) => a ? '[' + Array.from(a, (v) => v.toFixed(2)).join(' ') + ']' : '-'
const box = (b) => b ? `${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.w)}x${Math.round(b.h)}` : '-'

async function step(time, pixels) {
  const paper = session.paper
  const six = count === 6 && (!paper || paper === 'yellow')
  const zone = six && userZone === 0.44 && paper === 'yellow' ? 0.85 : userZone
  if (previousPaper && !paper) guide.reset()
  if (!six || (previousPaper && !paper)) nearYellow.reset()
  previousPaper = paper
  let crops, gridQuality
  const classify = (cells, quality, paperWidth = 0) => {
    crops = cells
    gridQuality = quality
    if (count === 2 && paper === 'yellow' && quality === 0 && paperWidth >= 235) return classifyTwoYellow(cells)
    return count === 3 && paper === 'yellow' && quality === 0 ? classifyThreeYellow(cells) : classifyStamps(cells)
  }
  const seals = frameSeals(pixels, w, h, count, paper)
  const columns = readColumns(pixels, w, h, count, zone, paper, guide, classify, seals)
  let reading = columns
  const tint = paper === 'printed-yellow' ? 'yellow' : paper === 'other' ? undefined : paper
  const props = proposals(pixels, w, h, zone, tint, count, seals)
  const smallProps = values.split ? smallYellowProposalsSplit(pixels, w, h, zone, { radius: Number(values.radius) }) : smallYellowProposals(pixels, w, h, zone)
  const close = six && nearYellow.select(time, pixels, w, h, reading, userZone)
  if (close) reading = close
  else reading = await withDetection(detector, reading, pixels, w, h, count, zone, paper, classify, seals,
    six ? userZone : undefined)
  const result = tracker.update(time, pixels, w, h, reading)
  if (six && (!result.paper || result.paper === 'yellow')) {
    measureMultiScale(pixels, w, h, zone, userZone, result, crops, gridQuality, !!close)
    if (!close && result.bounds && result.bounds.y + result.bounds.h / 2 <= userZone * h) {
      const cells = sampleRings(pixels, w, h, result)
      if (cells) {
        ringReader ??= await createRingReader(model('ballot-rings.onnx'))
        result.rings = await ringReader.predict(cells)
        result.face = sampleFace(pixels, w, h, result)
      }
    }
  }
  if (!result.rings && crops && result.stampScores && result.present && result.distant !== null && !result.detection?.small) {
    inkReader ??= await createInkReader(model('ballot-ink.onnx'))
    result.ink = await inkReader.predict(crops)
  }
  // --dump：事件結束前的跨幀證據（TS 的 private 欄位在執行時可讀）
  const snapshot = values.dump && JSON.stringify({ rings: session.rings, stampFrames: session.stampFrames,
    ringPoses: session.ringPoses, stampHits: session.stampHits, strongHits: session.strongHits, smallHits: session.smallHits,
    presented: session.presented, candidate: session.candidate() })
  const event = session.observe(time, result)
  if (values.dump && event) console.log('DUMP', JSON.stringify(event), snapshot)
  const row = {
    t: +time.toFixed(3), paper: paper ?? '', props: props.length, propTints: props.map((p) => p.tint).join(''),
    propBoxes: props.map(box).join(' | '), small: smallProps.length,
    columns: columns.present ? (columns.paper ?? '?') + ' ' + box(columns.bounds) : '',
    close: !!close, det: reading.detection ? reading.detection.confidence.toFixed(3) + (reading.detection.small ? 's' : '') : '',
    present: !!result.present, held: !!result.held, bounds: box(result.bounds),
    stamp: fmt(result.stampScores), rings: fmt(result.rings), distant: result.distant === null ? 'null' : result.distant ? 'y' : '',
    tracking: session.tracking, event: event ? JSON.stringify(event) : '',
  }
  rows.push(row)
  if (values.events && event) console.log(JSON.stringify({ t: row.t, ...event }))
  if (!values.quiet && !values.json && !values.events) {
    console.log(`${row.t.toFixed(3)} paper=${row.paper || '-'} props=${row.props}(${row.propTints}) small=${row.small}` +
      ` cols=${row.columns || '-'} close=${row.close ? 1 : 0} det=${row.det || '-'} present=${row.present ? 1 : 0}` +
      ` held=${row.held ? 1 : 0} bounds=${row.bounds} stamp=${row.stamp} rings=${row.rings} trk=${row.tracking ? 1 : 0}` +
      (row.event ? ' EVENT ' + row.event : ''))
  }
}

let used = 0, n = 0
for await (const chunk of decoder.stdout) {
  let at = 0
  while (at < chunk.length) {
    const take = Math.min(frame.length - used, chunk.length - at)
    chunk.copy(frame, used, at, at + take)
    used += take
    at += take
    if (used < frame.length) continue
    used = 0
    await step(Number(from) + n++ / fps, frame)
  }
}
const last = session.finish()
if (values.json) console.log(JSON.stringify(rows))
console.error(JSON.stringify({ frames: n, counts: session.counts, unresolved: session.unresolved, last }))
await detector.release()
