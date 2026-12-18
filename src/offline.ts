// The first install needs a user action. A returning page can verify its
// controlling worker without asking the network for a new registration.
const script = new URL(import.meta.env.BASE_URL + 'sw.js', document.baseURI).href
type Report = (message: string) => void
type Progress = { done?: number; total?: number; error?: string; version?: string }

export function offlineController() {
  const controller = navigator.serviceWorker?.controller
  return controller?.scriptURL === script ? controller : null
}

function progressText({ done, total }: Progress) {
  return '正在核對離線檔案 ' + done + ' / ' + total
}

async function install(report: Report, signal: AbortSignal): Promise<ServiceWorker> {
  const sw = navigator.serviceWorker
  const active = new AbortController()
  const changed = new Promise<ServiceWorker>((resolve, reject) => {
    const check = () => {
      const controller = offlineController()
      if (controller) resolve(controller)
    }
    const fail = (text: string) => reject(Error(text))
    const options = { signal: active.signal }
    sw.addEventListener('controllerchange', check, options)
    sw.addEventListener('message', event => {
      if (!(event.source instanceof ServiceWorker) || event.source.scriptURL !== script || event.data?.type !== 'offline-install') return
      if (event.data.error) fail(event.data.error)
      else report(progressText(event.data))
    }, options)
    signal.addEventListener('abort', () => reject(signal.reason), { ...options, once: true })
    sw.register(script, { updateViaCache: 'none' }).then(registration => {
      const worker = registration.installing ?? registration.waiting ?? registration.active
      if (!worker) return fail('離線安裝失敗')
      const state = () => {
        if (worker.state === 'redundant') fail('安裝中斷，請檢查連線與儲存空間')
        else if (worker.state === 'activated' && !offlineController()) fail('請關閉本站的所有分頁再開啟')
        else check()
      }
      worker.addEventListener('statechange', state, options)
      state()
    }).catch(() => fail('無法安裝，請檢查連線與瀏覽器設定'))
  })
  try {
    return await changed
  } finally {
    active.abort()
  }
}

function verify(controller: ServiceWorker, repair: boolean, report: Report, signal: AbortSignal) {
  const channel = new MessageChannel()
  const result = new Promise<string>((resolve, reject) => {
    channel.port1.onmessage = ({ data }: MessageEvent<Progress>) => {
      if (data.error) reject(Error(data.error))
      else if (data.version) resolve(data.version)
      else report(progressText(data))
    }
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    controller.postMessage({ type: 'offline-check', repair }, [channel.port2])
  })
  return result.finally(() => channel.port1.close())
}

// Use disposable workers with no camera, counters or access to a live session.
async function probe(worker: Worker, label: string, signal: AbortSignal, message?: unknown) {
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(Error(label + '無法啟動'))
      worker.onerror = fail
      worker.onmessage = ({ data }) => data ? resolve() : fail()
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      if (message) worker.postMessage(message)
    })
  } finally {
    worker.terminate()
  }
}

export async function prepareOffline(repair: boolean, report: Report, signal: AbortSignal) {
  const controller = offlineController() ?? await install(report, signal)
  signal.throwIfAborted()
  const version = await verify(controller, repair, report, signal)
  signal.throwIfAborted()
  report('正在測試計數與亮票辨識')
  await probe(new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
    '計數端', signal, { id: 0, kind: 'free', wholeFrame: true, width: 96, height: 96, data: new Uint8ClampedArray(96 * 96 * 4) })
  signal.throwIfAborted()
  await probe(new Worker(new URL('./ballot-worker.ts', import.meta.url), { type: 'module', name: 'offline-check' }),
    '亮票模型', signal)
  return version
}
