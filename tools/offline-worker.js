// VERSION and FILES are supplied by offline-build.ts. A registration owns
// only its own scope's caches, even when several sites share an origin.
const scope = self.registration.scope
const prefix = 'tally-lens:' + scope + '#'
const cacheName = prefix + VERSION
const hashes = new Map(FILES.map(([path, hash]) => [new URL(path, scope).href, hash]))

async function matches(response, hash) {
  if (!response || response.status !== 200) return false
  const digest = await crypto.subtle.digest('SHA-256', await response.arrayBuffer())
  return Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, '0')).join('') === hash
}

async function download(cache, url) {
  const response = await fetch(url, { cache: 'no-store', redirect: 'error' })
  if (!await matches(response.clone(), hashes.get(url))) throw Error('Unexpected content')
  await cache.put(url, response)
}

async function verify(repair, notify) {
  const cache = await caches.open(cacheName)
  const prior = repair && (await caches.keys()).find(key => key.startsWith(prefix) && key !== cacheName)
  let done = 0
  for (const [url, hash] of hashes) {
    try {
      if (!await matches(await cache.match(url), hash)) {
        if (!repair) throw Error('Missing or damaged')
        // An interface-only update needn't download the 15 MB runtime again.
        const saved = prior && await caches.match(url, { cacheName: prior })
        if (saved && await matches(saved.clone(), hash)) await cache.put(url, saved)
        else await download(cache, url)
      }
    } catch (error) {
      const file = url.slice(scope.length)
      throw Error(error.name === 'QuotaExceededError' ? '裝置儲存空間不足' : '無法驗證 ' + file)
    }
    notify({ done: ++done, total: hashes.size })
  }
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' })
    const notify = progress => {
      for (const page of pages) {
        if (page.url.startsWith(scope)) page.postMessage({ type: 'offline-install', ...progress })
      }
    }
    try {
      await verify(true, notify)
    } catch (error) {
      notify({ error: error instanceof DOMException ? '離線儲存空間無法使用' : error.message })
      await caches.delete(cacheName)
      throw error
    }
  })())
})

// Never skipWaiting or reload a page that may still be counting ballots.
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    await self.clients.claim()
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key)
    }
  })())
})

self.addEventListener('message', event => {
  const port = event.ports[0]
  if (!port || event.data?.type !== 'offline-check') return
  event.waitUntil(verify(event.data.repair === true, progress => port.postMessage(progress))
    .then(() => port.postMessage({ version: VERSION }))
    .catch(error => port.postMessage({ error: error instanceof DOMException ? '離線儲存空間無法使用' : error.message })))
})

self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET' || !request.url.startsWith(scope)) return
  const url = new URL(request.url)
  if (request.mode === 'navigate') url.search = ''
  const key = url.href === scope ? scope + 'index.html' : url.href
  // No runtime caching of footage, reports or unrelated endpoints.
  if (!hashes.has(key)) return
  event.respondWith((async () => {
    const cache = await caches.open(cacheName)
    const saved = await cache.match(key)
    if (saved) return saved
    await download(cache, key)
    return cache.match(key)
  })())
})
