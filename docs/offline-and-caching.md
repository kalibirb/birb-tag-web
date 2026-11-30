# Offline, caching and the service worker

Release builds (`npm run build`) add three things. Dev (`npm run dev`, the simulator's server) has none of them, and a full-simulator build (`VITE_BIRB_SIM=1`) ships the off switch instead of the worker. The demo tag ("Try a demo tag") is in every release build and runs under the worker.

1. **A service worker** (`<app>/sw.js`). Repeat visits load instantly, and the app works offline after one visit.
2. **Precompressed files**: `.br`, `.gz` and `.zst` copies next to each text file, for the server to send as they are.
3. **Add to Home Screen**: `manifest.webmanifest` and icons (`npm run icons` remakes them from `favicon.svg`).

## The service worker

Code: `src/sw/sw.ts` (the worker), `src/sw/policy.ts` (its rules, tested in `policy.test.ts`), `src/lib/swclient.ts` (the page's side) and `tools/sw-build.ts` (the build step).

**Hand-written, not vite-plugin-pwa (Workbox).** It adds no packages; Workbox brings dozens through `workbox-build`. It is about 6 KB (3 KB gzipped), smaller than Workbox's runtime. And the rules below, like never caching firmware and never reloading by itself, are each a few lines rather than Workbox config.

**What it caches:**

| Request (inside the app's folder) | How |
|---|---|
| A page load of `/` or `/index.html` (any `?query` or `#name`) | The precached `index.html`, refreshed in the background |
| A page load of anything else (the leaderboard's `leaderboard/` and the Tag Wiki's `wiki/` among them) | Never the app: the network |
| Precached: `index.html`, every JS and CSS file but the Icon picker's catalogue and the demo tag's chunks, the UI's three fonts (Latin), `favicon.svg`, `manifest.webmanifest` | This version's cache |
| Other `assets/<name>-<hash>.*` (the other 26 fonts, the Icon picker's catalogue, the demo tag's `sim-*.js` and `sim-advanced-*.js`, older builds' chunks) | Cache first, saved on first use |
| `examples/index.json`, `leaderboard.json` | Network first; the cached copy if offline, a 5xx or no answer in 3 s |
| Other `examples/*`, the icons, `og.png` | Cached copy at once, refreshed in the background |
| `firmware/…` (however it is spelled), `sw.js`, another origin, non-GET, Range, a query on a file | **Never touched**: straight to the network |

- **Install:** each precached file is checked against its SHA-256. A file the old version already has with the same hash is copied, not downloaded, so a deploy costs only what changed. An install that fails part-way keeps what it got and resumes on the next visit. If a copy fails the check (a stale CDN copy, say), it is fetched once more with `?v=<version>`, past the CDN's cache.
- **Updates:** the browser checks `sw.js` on every page load, and an open page also checks hourly and when it comes back online. A new version installs in the background, then the app shows **New version ready · Reload**. The prompt shows only when a reload is safe: no tag connected or connecting, nothing being sent, no firmware update and no slot repainting (`src/lib/appupdate.ts`). Only a tap reloads, and only that tab.
- **Activate:** the old version's caches are deleted. Cache names start with `birb-tag-sw-`, and nothing else is touched.
- **Headers:** a page served from the cache carries the headers it was fetched with. The background refresh of `index.html` picks up header changes (a CSP edit, say) on the following load, without a new build.

## Off switch

A broken worker can't trap anyone. Either way below, the next page load (or within an hour on an open page) installs a tiny worker (`tools/sw-kill.js`). It deletes the caches, unregisters itself and has no fetch handler, so everything comes from the network again. It doesn't reload open pages.

A full-simulator build (`VITE_BIRB_SIM=1 npm run build`) always ships the off switch: the full simulator never runs under a worker. The demo tag of a normal build doesn't touch it.

- **Normal way:** build with the switch and deploy as usual:
  ```sh
  VITE_BIRB_SW=off npm run build
  ```
  With Docker: `docker compose build --build-arg VITE_BIRB_SW=off && docker compose up -d`.
  `sw.js` is then the off switch, and the page unregisters any worker for its folder. To turn the worker back on later, deploy a normal build.
- **Emergency, no build:** copy `tools/sw-kill.js` over the served `sw.js`. With Docker:
  ```sh
  docker compose cp tools/sw-kill.js web:/srv/birb/app/sw.js
  ```
  It lasts until the container is made again, so make the next deploy a fixed build or an `off` build.

## What the server must send

[`docker/Caddyfile`](../docker/Caddyfile) sends these, and `npm run check:build` checks it against a build. The full table is at the top of the Caddyfile.

| Path | Header |
|---|---|
| `/sw.js` | `Cache-Control: no-cache, no-transform` (the page also registers with `updateViaCache: 'none'`) |
| `/`, `/index.html` | `Cache-Control: no-cache, no-transform` |
| `/manifest.webmanifest` | `Content-Type: application/manifest+json`, `Cache-Control: no-cache, no-transform` |
| `/examples/index.json` | `Cache-Control: no-cache, no-transform` |
| `/assets/*` | `Cache-Control: public, max-age=31536000, immutable` |
| `/firmware/manifest.json` | `no-cache`; the worker never caches anything under `firmware/` |

- **CSP:** add `worker-src 'self'`. `manifest-src 'self'` is already there. Nothing else changes: the worker and the page's registration code are same-origin scripts, with no inline code.
- **Precompressed files:** `file_server { precompressed br zstd gzip }`. Put br first: at these levels it is the smallest (see below). Keep `encode zstd gzip` for everything else. (`sw.js` goes uncompressed: Caddy's `encode` leaves `no-transform` responses alone, and it is about 7 KB.)
- **`no-transform` matters behind a CDN.** The worker checks `index.html` against its hash. Anything that rewrites HTML in transit (Cloudflare's Rocket Loader, Email Obfuscation or Web Analytics beacon, say) would make every install fail. The app still works from the network, just without offline use. `no-transform` asks proxies not to; turn such features off anyway (the CSP blocks what they inject).
- Each image is built new, so no stale `.br` copy can sit beside a newer file. Don't edit a served file by hand (the off switch above aside).

## Measurements

Front-page first visit, from the build (KB over the wire; "before" is Caddy compressing on the fly with zstd level 3):

| | Before | After |
|---|---|---|
| Text (HTML, JS, CSS, JSON, SVG) | 187 | 155 (br 11, precompressed) |
| Fonts (Inter, Urbanist, JetBrains Mono, Latin) | 114 | 114, Inter and Urbanist now preloaded |
| **First visit** | **300** | **269** |
| Pane chunks fetched at idle (13) | 205 | 170 |
| **Repeat visit** | everything revalidated or re-fetched | 0 KB from the network; two small checks (`index.html`, `sw.js`) |

Whole build: text files 2,800 KB raw, 766 KB br, 817 KB zstd (level 19), 900 KB gzip (level 9), half of it the Icon picker's catalogue (below). The precache is 24 files, 1,446 KB raw, about 476 KB over the wire. On a first visit most of it comes from the HTTP cache: the page has just loaded it.

The Icon picker's catalogue (Font Awesome Free, 2,163 icons; `tools/icon-catalogue.ts`) is not in the precache: 8 chunks, `icon-catalogue-*.js`, 1,415 KB raw, 392 KB br, fetched a set at a time when the picker asks (Solid 175 KB br, Regular 25 KB, Brands 193 KB). Each set is a loader under 1 KB plus parts that import nothing, so the parts keep their names, and stay cached, across releases until Font Awesome changes. It adds nothing to the front page or the precache.

The demo tag (`src/sim`, all but `flag.ts`) is two chunks of its own, `sim-*.js` and `sim-advanced-*.js` (the panel's ?advanced parts), not precached either: about 165 KB raw, 47 KB br, fetched by "Try a demo tag" or `?demo`. Once used it works offline: it needs no network.

## Checking it by hand

```sh
npx vite build --outDir /tmp/birb-dist --emptyOutDir
BIRB_HTTP=1 npx vite preview --outDir /tmp/birb-dist     # http://localhost:4173
```
DevTools → Application → Service workers / Cache storage. Stop the preview server and reload: the app still loads. Rebuild with a change and reload: **New version ready** appears. Unregister the worker afterwards: it belongs to `localhost:4173`.
