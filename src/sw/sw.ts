/**
 * The app's service worker: instant repeat loads and offline use, release
 * builds only. Built by tools/sw-build.ts into <app>/sw.js, with this build's
 * precache list in place of SW_MANIFEST. Scope: the app's folder.
 *
 *  - Install: precache every file in the list into a cache named for this
 *    version, each checked against its SHA-256. A file the old version has
 *    with the same hash is copied, so a deploy costs only what changed. An
 *    install that fails part-way keeps what it got and resumes next time.
 *  - Updates wait until the user taps Reload (src/lib/swclient.ts sends
 *    MSG_SKIP_WAITING). It never reloads by itself.
 *  - Activate: delete this app's other caches.
 *  - Fetch: see policy.ts. firmware/ and other origins are never touched.
 *
 * The off switch is tools/sw-kill.js (docs/offline-and-caching.md).
 */
/// <reference lib="webworker" />
import {
  FRESH_TIMEOUT_MS, MSG_SKIP_WAITING, MSG_WARM, cacheable, isFirmwarePath, overCap, relPath, routeOf, runtimeCacheName, shellCacheName, sri,
  staleCaches, warmable, type Route,
} from './policy.ts'

declare const self: ServiceWorkerGlobalScope

interface Entry { url: string; integrity: string }
interface SwManifest { version: string; precache: Entry[] }

/* Replaced by tools/sw-build.ts with this build's manifest (an object). */
const SW_MANIFEST = '__BIRB_SW_MANIFEST__' as unknown as SwManifest

const VERSION = SW_MANIFEST.version
const SHELL = shellCacheName(VERSION)
const RUNTIME = runtimeCacheName()
const scope = () => self.registration.scope
const PRECACHED: ReadonlySet<string> = new Set(SW_MANIFEST.precache.map((e) => e.url))
const abs = (rel: string) => new URL(rel, scope()).href

async function digestOf(res: Response): Promise<string> {
  return sri(await crypto.subtle.digest('SHA-256', await res.arrayBuffer()))
}

/** A copy without the redirected flag (a navigation can't use a redirected response). */
function clean(res: Response): Response {
  return res.redirected ? new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers }) : res
}

/** One precache file: from any cache that has it with the right hash, else
 *  the network, checked by the browser (fetch integrity). A copy served stale
 *  (a CDN) fails the check and is fetched once more past the CDN's cache. */
async function precacheOne(cache: Cache, e: Entry): Promise<void> {
  const url = abs(e.url)
  if (await cache.match(url)) return                           // an earlier, interrupted install got it
  const had = await caches.match(url)
  if (had && (await digestOf(had.clone())) === e.integrity) return cache.put(url, had)
  let res: Response
  try {
    // Hashed files can come from the HTTP cache (the page just loaded them); the rest are checked with the server.
    res = await fetch(url, { cache: e.url.startsWith('assets/') ? 'default' : 'no-cache', integrity: e.integrity })
  } catch {
    const bust = new URL(url)
    bust.searchParams.set('v', VERSION)
    res = await fetch(bust.href, { cache: 'reload', integrity: e.integrity })
  }
  if (!cacheable(res)) throw new Error(`precache ${e.url || 'index.html'}: ${res.status}`)
  await cache.put(url, clean(res))
}

/** Up to `n` at a time: a phone on a poor link shouldn't open 30 requests at once. */
async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<void>): Promise<void> {
  let i = 0
  const worker = async () => { while (i < items.length) await fn(items[i++]) }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker))
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL)
    await pool(SW_MANIFEST.precache, 4, (e) => precacheOne(cache, e))
    // The first install has no page to disrupt; an update waits for Reload.
    if (!self.registration.active) await self.skipWaiting()
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of staleCaches(await caches.keys(), VERSION)) await caches.delete(name)
    await self.clients.claim()
  })())
})

self.addEventListener('message', (event) => {
  const data = event.data as { type?: string; urls?: unknown } | null
  if (data?.type === MSG_SKIP_WAITING) void self.skipWaiting()
  else if (data?.type === MSG_WARM) event.waitUntil(warm(warmable(data.urls, scope(), PRECACHED)))
})

/** Keep a response in the runtime cache (never firmware), oldest out past the cap. */
async function keep(url: string, res: Response): Promise<void> {
  const rel = relPath(new URL(url), new URL(scope()))
  if (rel === null || isFirmwarePath(rel) || !cacheable(res)) return
  const cache = await caches.open(RUNTIME)
  await cache.put(url, res)
  const keys = await cache.keys()
  for (const k of keys.slice(0, overCap(keys.length))) await cache.delete(k)
}

/** Files the first page loaded before this worker controlled it (the examples, say). */
async function warm(urls: string[]): Promise<void> {
  for (const url of urls) {
    try {
      if (await caches.match(url)) continue
      const res = await fetch(url)
      await keep(url, res)
    } catch { /* offline: next time */ }
  }
}

async function fromNetwork(req: Request, event: FetchEvent): Promise<Response> {
  const res = await fetch(req)
  if (cacheable(res)) event.waitUntil(keep(req.url, res.clone()))
  return res
}

/** index.html for a page load: the precached copy, refreshed in the background
 *  (same bytes, so only its headers can change: a CSP edit on the server
 *  reaches returning visitors without a new build). */
async function shell(event: FetchEvent): Promise<Response> {
  const url = abs('')
  const cache = await caches.open(SHELL)
  const hit = await cache.match(url)
  if (!hit) return fetch(event.request)
  const entry = SW_MANIFEST.precache.find((e) => e.url === '')
  if (entry) {
    event.waitUntil(fetch(url, { cache: 'no-cache', integrity: entry.integrity })
      .then((res) => (cacheable(res) ? cache.put(url, clean(res)) : undefined))
      .catch(() => {}))                                      // offline, or a new deploy: the update flow handles that
  }
  return hit
}

/** The network first, so a list stays in step with the server's files; the
 *  cached copy if the network fails, errs (5xx) or takes over FRESH_TIMEOUT_MS
 *  (poor signal). A late answer still refreshes the cache. */
async function fresh(event: FetchEvent): Promise<Response> {
  const req = event.request
  const net = fetch(req)
  const late = new Promise<null>((r) => setTimeout(() => r(null), FRESH_TIMEOUT_MS))
  const res = await Promise.race([net.catch(() => null), late])
  if (res && res.status < 500) {
    if (cacheable(res)) event.waitUntil(keep(req.url, res.clone()))
    return res
  }
  const hit = await caches.match(req.url, { cacheName: RUNTIME })
  if (!hit) return res ?? net
  if (!res) event.waitUntil(net.then((r) => keep(req.url, r)).catch(() => {}))
  return hit
}

async function respond(route: Route, event: FetchEvent): Promise<Response> {
  const req = event.request
  switch (route) {
    case 'shell':
      return shell(event)
    case 'precache':
      return (await caches.match(req.url, { cacheName: SHELL })) ?? (await caches.match(req.url)) ?? fetch(req)
    case 'immutable':
      return (await caches.match(req.url)) ?? fromNetwork(req, event)
    case 'fresh':
      return fresh(event)
    case 'revalidate': {
      const hit = await caches.match(req.url, { cacheName: RUNTIME })
      if (!hit) return fromNetwork(req, event)
      event.waitUntil(fetch(req).then((res) => keep(req.url, res)).catch(() => {}))
      return hit
    }
    default:
      return fetch(req)
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request
  const route = routeOf({ method: req.method, url: req.url, mode: req.mode, range: req.headers.has('range') }, scope(), PRECACHED)
  if (route === 'network') return                            // not answered here: the browser fetches as if no worker
  event.respondWith(respond(route, event))
})
