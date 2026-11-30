/**
 * The service worker's rules (src/sw/sw.ts), kept apart so they can be tested
 * without a browser (policy.test.ts).
 *
 * Routes, for a request inside the app's scope:
 *   - 'shell': a page load of the scope or index.html (other pages are the network's)
 *   - 'precache': from this version's cache
 *   - 'immutable': hashed assets, cache first
 *   - 'fresh': the network first; the cached copy if it fails or is slow
 *   - 'revalidate': the cached copy at once, refreshed in the background
 *   - 'network': firmware/, other origins, not GET, Range, a query: the worker stays out
 */

/** Cache names start with this; nothing else on the origin is touched. */
export const CACHE_PREFIX = 'birb-tag-sw-'
/** Bump when the runtime cache's layout changes: the old one is then deleted. */
export const RUNTIME_SCHEMA = 1
export const runtimeCacheName = () => `${CACHE_PREFIX}runtime-v${RUNTIME_SCHEMA}`
export const shellCacheName = (version: string) => `${CACHE_PREFIX}shell-${version}`
/** The runtime cache keeps at most this many files (oldest out first). */
export const RUNTIME_MAX_ENTRIES = 120

/** Messages between the page (src/lib/swclient.ts) and the worker. */
export const MSG_SKIP_WAITING = 'birb-sw-skip-waiting'
export const MSG_WARM = 'birb-sw-warm'
/** At most this many URLs from one warm message. */
export const WARM_MAX = 60

export type Route = 'network' | 'shell' | 'precache' | 'immutable' | 'fresh' | 'revalidate'

/** 'fresh': how long the network gets before the cached copy is used. */
export const FRESH_TIMEOUT_MS = 3000
/** Lists that must match the server's files: the network first ('fresh'). */
const FRESH_FILES = new Set(['examples/index.json', 'leaderboard.json'])

/** Unhashed files that are fine to serve from cache while refreshing. */
const REVALIDATE_FILES = new Set([
  'favicon.svg', 'og.png', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png',
])
/** Vite's hashed file names: name-<8 url-safe base64 chars>.ext */
const HASHED = /^assets\/[^/]+-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/
const EXAMPLE = /^examples\/[A-Za-z0-9._-]+$/

/** The path inside the scope (no leading slash), or null when outside it. */
export function relPath(url: URL, scope: URL): string | null {
  if (url.origin !== scope.origin) return null
  if (!url.pathname.startsWith(scope.pathname)) return null
  return url.pathname.slice(scope.pathname.length)
}

/** A firmware path, however it is spelled (%66irmware, FIRMWARE, //firmware). */
export function isFirmwarePath(rel: string): boolean {
  let p = rel
  try { p = decodeURIComponent(rel) } catch { /* keep it as is */ }
  return /^\/*firmware(\/|$)/i.test(p)
}

export interface RequestInfo {
  method: string
  url: string
  /** Request.mode: 'navigate' for a page load. */
  mode: string
  /** A Range header is set (media, resumable downloads). */
  range?: boolean
}

/** Where a request is answered from. `precached`: this version's precache
 *  list, as paths in the scope ('' is index.html). */
export function routeOf(req: RequestInfo, scopeUrl: string, precached: ReadonlySet<string>): Route {
  if (req.method !== 'GET' || req.range) return 'network'
  let url: URL, scope: URL
  try { url = new URL(req.url); scope = new URL(scopeUrl) } catch { return 'network' }
  const rel = relPath(url, scope)
  if (rel === null || isFirmwarePath(rel)) return 'network'
  if (req.mode === 'navigate') return rel === '' || rel === 'index.html' ? 'shell' : 'network'
  if (url.search || rel === 'sw.js') return 'network'
  if (precached.has(rel)) return 'precache'
  if (HASHED.test(rel)) return 'immutable'
  if (FRESH_FILES.has(rel)) return 'fresh'
  if (EXAMPLE.test(rel) || REVALIDATE_FILES.has(rel)) return 'revalidate'
  return 'network'
}

/** Whether a response may be kept: a whole, plain, same-origin 200. */
export function cacheable(res: { status: number; type: string }): boolean {
  return res.status === 200 && res.type === 'basic'
}

/** The caches an activated version deletes: its own family's other versions,
 *  never another app's. */
export function staleCaches(names: readonly string[], version: string): string[] {
  const keep = new Set([shellCacheName(version), runtimeCacheName()])
  return names.filter((n) => n.startsWith(CACHE_PREFIX) && !keep.has(n))
}

/** How many of the oldest runtime entries to drop to get back under the cap. */
export const overCap = (count: number, max = RUNTIME_MAX_ENTRIES) => Math.max(0, count - max)

/** The URLs a warm message may fetch: same-scope, cacheable routes, no repeats. */
export function warmable(urls: unknown, scopeUrl: string, precached: ReadonlySet<string>): string[] {
  if (!Array.isArray(urls)) return []
  const out = new Set<string>()
  for (const u of urls) {
    if (typeof u !== 'string' || out.size >= WARM_MAX) continue
    const r = routeOf({ method: 'GET', url: u, mode: 'cors' }, scopeUrl, precached)
    if (r === 'immutable' || r === 'fresh' || r === 'revalidate') out.add(new URL(u).href)
  }
  return [...out]
}

/** Base64 of a SHA-256 digest, as an SRI string ("sha256-..."). */
export function sri(digest: ArrayBuffer): string {
  const b = new Uint8Array(digest)
  let s = ''
  for (const x of b) s += String.fromCharCode(x)
  return `sha256-${btoa(s)}`
}
