/**
 * The service worker's rules (policy.ts): what is cached how, and that
 * firmware and other origins never are.
 * node --experimental-strip-types src/sw/policy.test.ts
 */
import {
  CACHE_PREFIX, cacheable, isFirmwarePath, overCap, routeOf, runtimeCacheName, shellCacheName, sri, staleCaches, warmable,
  type RequestInfo, type Route,
} from './policy.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}

const SCOPE = 'https://birbtag.com/'
const PRE = new Set(['', 'assets/index-AbCd1234.js', 'assets/index-AbCd1234.css', 'assets/inter-latin-wght-normal-Dx4kXJAl.woff2', 'favicon.svg'])
const get = (path: string, mode = 'cors', more: Partial<RequestInfo> = {}): Route =>
  routeOf({ method: 'GET', url: new URL(path, SCOPE).href, mode, ...more }, SCOPE, PRE)

console.log('page loads')
check('the folder itself: the shell', get('', 'navigate'), 'shell')
check('index.html: the shell', get('index.html', 'navigate'), 'shell')
check('with a query (?sim=0, ?demo): still the shell', get('?demo', 'navigate'), 'shell')
check('another page in the folder: the network', get('og.png', 'navigate'), 'network')
check('another page on the site: the network', get('/about/', 'navigate'), 'network')
check('a tag\'s link (#name): the shell', get('#Kitchen', 'navigate'), 'shell')

console.log('the leaderboard page: never the app\'s shell')
for (const p of ['leaderboard/', 'leaderboard', 'leaderboard/index.html', 'leaderboard/?q=x', 'LEADERBOARD/', '%6Ceaderboard/']) {
  check(`a page load of ${p}: the network`, get(p, 'navigate'), 'network')
}
check('its file: fresh (network first)', get('leaderboard.json'), 'fresh')
check('its file with a query: the network', get('leaderboard.json?v=2'), 'network')
check('its file as a page load: the network', get('leaderboard.json', 'navigate'), 'network')
check('one in a folder: the network', get('leaderboard/leaderboard.json'), 'network')
check('its chunk: cache first, as any', get('assets/leaderboard-AbCd1234.js'), 'immutable')
check('warm takes its file', warmable([`${SCOPE}leaderboard.json`, `${SCOPE}leaderboard/`], SCOPE, PRE), [`${SCOPE}leaderboard.json`])

console.log('the Tag Wiki\'s page: never the app\'s shell')
for (const p of ['wiki/', 'wiki', 'wiki/index.html', 'wiki/#pin', 'wiki/?q=stealth', 'WIKI/', '%77iki/', 'wiki/index.html#faq']) {
  check(`a page load of ${p}: the network`, get(p, 'navigate'), 'network')
}
check('the page fetched (not loaded): the network', get('wiki/'), 'network')
check('its downloads: the network', [get('wiki/files/birb-tag-inks.gpl'), get('wiki/files/birb-tag-canvas-184x360.png'), get('wiki/files/birb-tag-canvas-184x360.png', 'navigate')], ['network', 'network', 'network'])
check('its chunk: cache first, as any', get('assets/wiki-AbCd1234.js'), 'immutable')
check('warm takes none of it', warmable([`${SCOPE}wiki/`, `${SCOPE}wiki/files/birb-tag-inks.gpl`], SCOPE, PRE), [])

console.log('firmware: never cached, however it is asked for')
for (const p of ['firmware/manifest.json', 'firmware/birb-tag-v0.42.gbl', 'firmware/', 'FIRMWARE/manifest.json',
  '%66irmware/manifest.json', 'firmware%2Fmanifest.json', 'assets/../firmware/manifest.json', 'firmware/x.js']) {
  check(`${p}: the network`, get(p), 'network')
}
check('a firmware page load: the network', get('firmware/manifest.json', 'navigate'), 'network')
check('even if a build listed it', routeOf({ method: 'GET', url: `${SCOPE}firmware/manifest.json`, mode: 'cors' }, SCOPE, new Set(['firmware/manifest.json'])), 'network')
check('isFirmwarePath: //firmware', isFirmwarePath('//firmware/a.gbl'), true)
check('isFirmwarePath: a file merely named so', isFirmwarePath('assets/firmware-AbCd1234.js'), false)
check('a chunk named Firmware-<hash>.js is the app\'s own', get('assets/Firmware-CNYRryek.js'), 'immutable')

console.log('the app\'s files')
check('a precached chunk', get('assets/index-AbCd1234.js'), 'precache')
check('a precached font', get('assets/inter-latin-wght-normal-Dx4kXJAl.woff2'), 'precache')
check('another font: cache first', get('assets/caveat-latin-wght-normal-C1hSzPvX.woff2'), 'immutable')
check('a chunk of another build: cache first', get('assets/Create-2NdxZhK6.js'), 'immutable')
check('an unhashed file in assets/: the network', get('assets/readme.txt'), 'network')
check('an example picture: revalidate', get('examples/image1-tag.png'), 'revalidate')
check('the examples list: fresh (network first)', get('examples/index.json'), 'fresh')
check('the manifest: revalidate', get('manifest.webmanifest'), 'revalidate')
check('a home-screen icon: revalidate', get('icon-192.png'), 'revalidate')
check('a precached public file', get('favicon.svg'), 'precache')
check('sw.js itself: the network', get('sw.js'), 'network')
check('an unknown file: the network', get('notes.txt'), 'network')
check('with a query: the network', get('assets/index-AbCd1234.js?v=2'), 'network')
check('an example in a subfolder: the network', get('examples/a/b.png'), 'network')

console.log('never')
check('another origin', routeOf({ method: 'GET', url: 'https://cdn.example.com/assets/x-AbCd1234.js', mode: 'cors' }, SCOPE, PRE), 'network')
check('the old address', routeOf({ method: 'GET', url: 'https://birb.best/tag/assets/x-AbCd1234.js', mode: 'cors' }, SCOPE, PRE), 'network')
check('http, not https', routeOf({ method: 'GET', url: 'http://birbtag.com/assets/x-AbCd1234.js', mode: 'cors' }, SCOPE, PRE), 'network')
check('the icon sprite Vite\'s template had is gone', get('icons.svg'), 'network')
check('a POST', get('assets/index-AbCd1234.js', 'cors', { method: 'POST' }), 'network')
check('a HEAD', get('assets/index-AbCd1234.js', 'cors', { method: 'HEAD' }), 'network')
check('a Range request', get('examples/image1-color.webp', 'no-cors', { range: true }), 'network')
check('a bad URL', routeOf({ method: 'GET', url: 'not a url', mode: 'cors' }, SCOPE, PRE), 'network')

console.log('a folder deploy (scope /tag/)')
const IN = (url: string, mode = 'cors') => routeOf({ method: 'GET', url, mode }, 'https://x.test/tag/', PRE)
check('the folder', IN('https://x.test/tag/', 'navigate'), 'shell')
check('firmware', IN('https://x.test/tag/firmware/manifest.json'), 'network')
check('the site root and /tagged/ are outside it', [IN('https://x.test/', 'navigate'), IN('https://x.test/tagged/', 'navigate')], ['network', 'network'])

console.log('caches')
check('names', [shellCacheName('abc'), runtimeCacheName()], ['birb-tag-sw-shell-abc', 'birb-tag-sw-runtime-v1'])
check('an activated version deletes its family\'s other caches only',
  staleCaches(['birb-tag-sw-shell-old', 'birb-tag-sw-shell-new', 'birb-tag-sw-runtime-v1', 'birb-tag-sw-runtime-v0', 'other-app', 'birb-tag-draft'], 'new'),
  ['birb-tag-sw-shell-old', 'birb-tag-sw-runtime-v0'])
check('the prefix is the worker\'s own', CACHE_PREFIX, 'birb-tag-sw-')
check('cacheable: a plain 200', cacheable({ status: 200, type: 'basic' }), true)
check('cacheable: not a 206, 404 or opaque', [cacheable({ status: 206, type: 'basic' }), cacheable({ status: 404, type: 'basic' }), cacheable({ status: 0, type: 'opaque' }), cacheable({ status: 200, type: 'cors' })], [false, false, false, false])
check('over the cap', [overCap(10, 120), overCap(120, 120), overCap(125, 120)], [0, 0, 5])

console.log('warm (files the first page loaded before the worker took over)')
check('keeps examples and other fonts, drops the rest', warmable([
  `${SCOPE}examples/image1-tag.png`, `${SCOPE}examples/image1-tag.png`, `${SCOPE}assets/caveat-latin-wght-normal-C1hSzPvX.woff2`,
  `${SCOPE}firmware/manifest.json`, `${SCOPE}assets/index-AbCd1234.js`, 'https://evil.example/examples/x.png', `${SCOPE}?x`, 42,
  `${SCOPE}examples/index.json`,
], SCOPE, PRE), [`${SCOPE}examples/image1-tag.png`, `${SCOPE}assets/caveat-latin-wght-normal-C1hSzPvX.woff2`, `${SCOPE}examples/index.json`])
check('not a list', warmable('x', SCOPE, PRE), [])
check('at most 60', warmable(Array.from({ length: 100 }, (_, i) => `${SCOPE}examples/i${i}.png`), SCOPE, PRE).length, 60)

console.log('sri')
const empty = await crypto.subtle.digest('SHA-256', new Uint8Array(0))
check('sha256 of nothing', sri(empty), 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=')

console.log(fail ? `\n${fail} FAILED` : '\nALL TESTS PASSED')
if (fail) throw new Error(`${fail} failed`)
