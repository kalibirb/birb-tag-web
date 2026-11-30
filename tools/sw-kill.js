// BirB Tag: the service worker's off switch (docs/offline-and-caching.md).
//
// Served as <app>/sw.js in place of the real one -- a build made with
// VITE_BIRB_SW=off ships it, or it is copied over the live sw.js -- and
// installed at the browser's next update check. It takes over at once, deletes
// the app's caches and unregisters itself. With no fetch handler, every
// request then goes to the network. Open pages are not reloaded.
self.addEventListener('install', () => { self.skipWaiting() })
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith('birb-tag-sw-')) await caches.delete(name)
    await self.registration.unregister()
  })())
})
