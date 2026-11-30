/**
 * tools/sw-build.ts and tools/precompress.ts.
 * node --experimental-strip-types tools/sw-build.test.ts
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import zlib from 'node:zlib'
import {
  DEFAULT_OPTIONS, PLACEHOLDER, fontPreloads, injectManifest, integrityOf, pageBase, precacheList, swManifest, swOff,
} from './sw-build.ts'
import { MAX_RATIO, MIN_SIZE, compressAll, precompressDir, shouldCompress } from './precompress.ts'
import { CACHE_PREFIX, MSG_SKIP_WAITING, MSG_WARM, routeOf } from '../src/sw/policy.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}
const throws = (label: string, fn: () => unknown, re: RegExp) => {
  let msg = ''
  try { fn() } catch (e) { msg = (e as Error).message }
  check(label, re.test(msg), true)
  if (!re.test(msg)) console.log(`         threw: ${msg || '(nothing)'}`)
}

console.log('precache list')
const built = [
  'index.html', 'sw.js', 'favicon.svg', 'og.png', 'manifest.webmanifest', 'icon-192.png',
  'assets/index-Dd9AR7g5.js', 'assets/index-togv7119.css', 'assets/Create-C3w9Jx03.js',
  'assets/inter-latin-wght-normal-Dx4kXJAl.woff2', 'assets/inter-latin-ext-wght-normal-DO1Apj_S.woff2',
  'assets/inter-cyrillic-wght-normal-DqGufNeO.woff2', 'assets/urbanist-latin-wght-normal-D69JTELx.woff2',
  'assets/jetbrains-mono-latin-wght-normal-B9CIFXIH.woff2', 'assets/caveat-latin-wght-normal-C1hSzPvX.woff2',
  'assets/pacifico-latin-400-normal-7HIToT7q.woff2', 'assets/pacifico-latin-400-normal-DArfF-vd.woff',
  'examples/index.json', 'examples/image1-tag.png', 'firmware/manifest.json', 'assets/index-Dd9AR7g5.js.br',
]
check('index.html (as the folder), every chunk and stylesheet, the three UI fonts (Latin), the favicon and manifest', precacheList(built), [
  '', 'assets/Create-C3w9Jx03.js', 'assets/index-Dd9AR7g5.js', 'assets/index-togv7119.css',
  'assets/inter-latin-wght-normal-Dx4kXJAl.woff2', 'assets/jetbrains-mono-latin-wght-normal-B9CIFXIH.woff2',
  'assets/urbanist-latin-wght-normal-D69JTELx.woff2', 'favicon.svg', 'manifest.webmanifest',
])
check('the tag-text fonts, examples and firmware are not precached', precacheList(built).some((f) => /caveat|pacifico|examples|firmware|sw\.js|\.br$/.test(f)), false)
const withIcons = [...built, 'assets/icon-catalogue-solid-Ab1_-cD2.js', 'assets/icon-catalogue-solid-1-Xy9-zW8_.js', 'assets/icon-catalogue-regular-Xy9-zW8_.js',
  'assets/icon-catalogue-brands-12345678.js', 'assets/icons-AbCd_-12.js']
check('nor the Icon picker\'s catalogue, which is cached when first used; every other chunk still is',
  precacheList(withIcons).filter((f) => !precacheList(built).includes(f)), ['assets/icons-AbCd_-12.js'])
const withSim = [...built, 'assets/sim-Ab1_-cD2.js', 'assets/sim-advanced-Xy9-zW8_.js', 'assets/simple-12345678.js', 'assets/sim-advanced-x-12345678.js']
check('nor the demo tag\'s chunks, cached when first used; a chunk only named like them still is',
  precacheList(withSim).filter((f) => !precacheList(built).includes(f)), ['assets/sim-advanced-x-12345678.js', 'assets/simple-12345678.js'])
check('...the worker keeps those once fetched, as any hashed file', ['assets/icon-catalogue-solid-Ab1_-cD2.js', 'assets/icon-catalogue-solid-1-Xy9-zW8_.js']
  .map((f) => routeOf({ method: 'GET', url: `https://birbtag.com/${f}`, mode: 'cors' }, 'https://birbtag.com/', new Set(precacheList(withIcons)))), ['immutable', 'immutable'])
check('preloads: Inter and Urbanist (Latin)', fontPreloads(built, DEFAULT_OPTIONS.preloadFonts), [
  '<link rel="preload" href="./assets/inter-latin-wght-normal-Dx4kXJAl.woff2" as="font" type="font/woff2" crossorigin>',
  '<link rel="preload" href="./assets/urbanist-latin-wght-normal-D69JTELx.woff2" as="font" type="font/woff2" crossorigin>',
])

check('the leaderboard page\'s preloads go up a folder', [pageBase('/index.html'), pageBase('/leaderboard/index.html'), fontPreloads(built, DEFAULT_OPTIONS.preloadFonts, pageBase('/leaderboard/index.html'))[0]],
  ['./', '../', '<link rel="preload" href="../assets/inter-latin-wght-normal-Dx4kXJAl.woff2" as="font" type="font/woff2" crossorigin>'])
check('the leaderboard page and its file are not precached', precacheList([...built, 'leaderboard/index.html', 'leaderboard.json']).some((f) => f.startsWith('leaderboard')), false)
check('nor the wiki\'s page or its downloads', precacheList([...built, 'wiki/index.html', 'wiki/files/birb-tag-inks.gpl', 'wiki/files/birb-tag-canvas-184x360.png']).some((f) => f.startsWith('wiki')), false)
check('the wiki page\'s preloads go up a folder too', pageBase('/wiki/index.html'), '../')

console.log('manifest and version')
const a = swManifest([{ url: 'b', integrity: integrityOf('B') }, { url: '', integrity: integrityOf('<html>') }])
const b = swManifest([{ url: '', integrity: integrityOf('<html>') }, { url: 'b', integrity: integrityOf('B') }])
const c = swManifest([{ url: '', integrity: integrityOf('<html>!') }, { url: 'b', integrity: integrityOf('B') }])
check('entries sorted', a.precache.map((e) => e.url), ['', 'b'])
check('same files, same version, whatever the order', a.version, b.version)
check('one byte changed, a new version', a.version !== c.version, true)
check('integrity is SRI sha256', integrityOf(''), 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=')
const code = `var m=\`${PLACEHOLDER}\`,v=m.version;`
const out = injectManifest(code, a)
check('the placeholder becomes the manifest', out.includes(`(${JSON.stringify(a)})`) && !out.includes(PLACEHOLDER), true)
check('the result is valid script', (() => { try { new Function(out); return true } catch { return false } })(), true)
check('double quotes too', injectManifest(`x="${PLACEHOLDER}"`, a).startsWith('x=({'), true)
throws('a missing placeholder fails the build', () => injectManifest('var m=1', a), /found it 0 times/)
throws('a doubled one too', () => injectManifest(`"${PLACEHOLDER}";'${PLACEHOLDER}'`, a), /found it 2 times/)
check('$ in the manifest is kept as is', injectManifest(`"${PLACEHOLDER}"`, swManifest([{ url: "a$&b$'", integrity: 'x' }])).includes("a$&b$'"), true)

console.log('precompressed copies')
check('text files of 1 KB or more', [shouldCompress('a.js', 5000), shouldCompress('index.html', MIN_SIZE), shouldCompress('a.svg', 2000),
  shouldCompress('manifest.webmanifest', 2000), shouldCompress('index.json', 2000)], [true, true, true, true, true])
check('not small files, fonts or pictures', [shouldCompress('a.js', 100), shouldCompress('a.woff2', 50000), shouldCompress('a.png', 50000),
  shouldCompress('a.webp', 50000), shouldCompress('a.js.br', 50000), shouldCompress('a.gbl', 50000)], [false, false, false, false, false, false])
check('never sw.js (the off switch replaces it by a plain copy)', [shouldCompress('/out/sw.js', 6000), shouldCompress('sw.js', 6000), shouldCompress('assets/sw.json', 6000)], [false, false, true])
const text = Buffer.from('const hello = "BirB";\n'.repeat(400))
const all = compressAll(text)
check('br and gzip decode to the original', [zlib.brotliDecompressSync(all.br!).equals(text), zlib.gunzipSync(all.gz!).equals(text)], [true, true])
const unzstd = (zlib as unknown as { zstdDecompressSync?: (b: Buffer) => Buffer }).zstdDecompressSync
check('zstd too, where Node has it', all.zst && unzstd ? unzstd(all.zst).equals(text) : !unzstd, true)
const dir = mkdtempSync(join(tmpdir(), 'birb-precompress-'))
try {
  writeFileSync(join(dir, 'app.js'), text)
  writeFileSync(join(dir, 'tiny.js'), 'x')
  writeFileSync(join(dir, 'font.woff2'), text)
  const random = Buffer.from(Array.from({ length: 4096 }, () => Math.floor(Math.random() * 256)))
  writeFileSync(join(dir, 'noise.json'), random)
  const s = precompressDir(dir)
  const names = readdirSync(dir).sort()
  check('app.js gets its copies; tiny, fonts and incompressible files none', names.filter((n) => /\.(br|gz|zst)$/.test(n)).map((n) => n.replace(/\.zst$/, '.br')).filter((n, i, l) => l.indexOf(n) === i),
    ['app.js.br', 'app.js.gz'])
  check('stats', [s.files, s.bytes], [2, text.length + random.length])
  check('a copy is smaller than the original by 5% or more', readFileSync(join(dir, 'app.js.br')).length <= text.length * MAX_RATIO, true)
  precompressDir(dir)
  check('running again leaves the same files (no .br.br)', readdirSync(dir).sort(), names)
} finally {
  rmSync(dir, { recursive: true, force: true })
}

console.log('page and worker agree')
const client = readFileSync(new URL('../src/lib/swclient.ts', import.meta.url), 'utf8')
const kill = readFileSync(new URL('./sw-kill.js', import.meta.url), 'utf8')
check('message names', [client.includes(`'${MSG_SKIP_WAITING}'`), client.includes(`'${MSG_WARM}'`)], [true, true])
check('cache prefix (page and off switch)', [client.includes(`'${CACHE_PREFIX}'`), kill.includes(`'${CACHE_PREFIX}'`)], [true, true])
check('off switch: VITE_BIRB_SW=off and simulator builds only', [swOff({ VITE_BIRB_SW: 'off' }), swOff({ VITE_BIRB_SIM: '1' }), swOff({}), swOff({ VITE_BIRB_SW: 'on', VITE_BIRB_SIM: '0' })], [true, true, false, false])
const main = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8')
check('main.tsx turns the worker off for the same builds', /startServiceWorker\(import\.meta\.env\.VITE_BIRB_SW === 'off' \|\| import\.meta\.env\.VITE_BIRB_SIM === '1'\)/.test(main), true)
check('the off switch has no fetch handler and unregisters', [/addEventListener\(\s*'fetch'/.test(kill), kill.includes('registration.unregister()')], [false, true])

console.log(fail ? `\n${fail} FAILED` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
