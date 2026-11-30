/**
 * The page's side of the service worker (src/sw/sw.ts), release builds only.
 *
 *  - Registers sw.js for the app's folder once the page has loaded, with
 *    updateViaCache 'none' so a new sw.js is never missed behind the HTTP
 *    cache. An open page also checks hourly and when it comes back online.
 *  - A new version installs in the background and waits; `updateReady` then
 *    turns true. Only a tap reloads, and only this tab.
 *  - The first install takes over the page at once; the page then hands it
 *    the same-folder files it loaded before that, so a reload offline has them.
 *  - VITE_BIRB_SW=off (docs/offline-and-caching.md): the page unregisters this
 *    folder's worker and deletes its caches instead.
 *
 * The message names match src/sw/policy.ts (checked in policy.test.ts); this
 * module doesn't import it, so the worker's code stays out of the app.
 */
const MSG_SKIP_WAITING = 'birb-sw-skip-waiting'
const MSG_WARM = 'birb-sw-warm'
const CACHE_PREFIX = 'birb-tag-sw-'
const CHECK_EVERY_MS = 60 * 60 * 1000

type Listener = () => void
const listeners = new Set<Listener>()
let ready = false
let registration: ServiceWorkerRegistration | null = null
let reloading = false

function setReady(v: boolean) {
  if (ready === v) return
  ready = v
  for (const l of listeners) l()
}

/** For useSyncExternalStore: a new version is installed and waiting. */
export const updateStore = {
  subscribe(l: Listener) { listeners.add(l); return () => { listeners.delete(l) } },
  getSnapshot: () => ready,
}

/** Take the waiting version and reload this tab once it's in charge. `safe`
 *  is asked again just before reloading; if it says no, the reload waits for
 *  the next page load. */
export function applyUpdate(safe: () => boolean): void {
  const waiting = registration?.waiting
  if (!waiting) { if (safe()) location.reload(); return }
  reloading = true
  const go = () => { if (reloading && safe()) location.reload(); reloading = false }
  navigator.serviceWorker.addEventListener('controllerchange', go, { once: true })
  setTimeout(go, 4000)                                    // the worker never took over: load what's there
  waiting.postMessage({ type: MSG_SKIP_WAITING })
}

function track(reg: ServiceWorkerRegistration) {
  registration = reg
  const check = () => setReady(!!reg.waiting && !!navigator.serviceWorker.controller)
  check()
  reg.addEventListener('updatefound', () => {
    const w = reg.installing
    w?.addEventListener('statechange', () => { if (w.state === 'installed' || w.state === 'redundant') check() })
  })
  // The waiting version became the active one (here or in another tab).
  navigator.serviceWorker.addEventListener('controllerchange', check)
}

/** Same-folder files this page loaded before the worker controlled it. */
function loadedFiles(): string[] {
  const base = new URL('./', location.href)
  return performance.getEntriesByType('resource').map((e) => e.name)
    .filter((u) => u.startsWith(base.href) && !u.slice(base.href.length).toLowerCase().includes('firmware'))
}

async function turnOff() {
  const base = new URL('./', location.href).href
  for (const reg of await navigator.serviceWorker.getRegistrations()) if (reg.scope === base) await reg.unregister()
  if ('caches' in window) for (const k of await caches.keys()) if (k.startsWith(CACHE_PREFIX)) await caches.delete(k)
}

async function register() {
  const first = !navigator.serviceWorker.controller
  if (first) {
    // Again a little later, for files still loading at the switch (the worker skips any it has).
    const warm = () => navigator.serviceWorker.controller?.postMessage({ type: MSG_WARM, urls: loadedFiles() })
    navigator.serviceWorker.addEventListener('controllerchange', () => { warm(); setTimeout(warm, 10_000) }, { once: true })
  }
  const reg = await navigator.serviceWorker.register('sw.js', { scope: './', updateViaCache: 'none' })
  track(reg)
  const update = () => { if (document.visibilityState === 'visible' && navigator.onLine) reg.update().catch(() => {}) }
  setInterval(update, CHECK_EVERY_MS)
  window.addEventListener('online', update)
}

export function startServiceWorker(off = false): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || !window.isSecureContext) return
  const go = () => { void (off ? turnOff() : register()).catch(() => { /* no worker: the app works as before */ }) }
  if (document.readyState === 'complete') go()
  else window.addEventListener('load', go, { once: true })
}
