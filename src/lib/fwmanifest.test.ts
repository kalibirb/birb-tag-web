/**
 * Firmware from the site: the manifest, version comparison, the download
 * checks, the dev server's firmware folder, and the one-tap path end to end
 * against the simulated tag.
 * node --experimental-strip-types src/lib/fwmanifest.test.ts
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DownloadError, MANIFEST_PATH, checkDownload, compareVersions, downloadFirmware, fetchManifest, isNewer, manifestUrl,
  parseManifest, parseVersion, sha256Hex, updateOffer, type FirmwareManifest,
} from './fwmanifest.ts'
import { SIM_PRODUCT_ID, parseGbl } from './gbl.ts'
import { parseFirmwareVersion } from './protocol.ts'
import { installMemoryStorage } from './teststorage.ts'
import { sampleGbl } from '../sim/firmware.ts'
import { devFirmware, firmwareFileOf } from '../../tools/dev-firmware.ts'

installMemoryStorage()

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}
const rejects = async (label: string, p: Promise<unknown>, re: RegExp) => {
  try { await p; console.log(`  [FAIL] ${label} (resolved)`); fail++ }
  catch (e) {
    const ok = re.test((e as Error).message)
    if (!ok) fail++
    console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` -> ${(e as Error).message}`}`)
  }
}
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

const BASE = 'https://birbtag.com/'
const MURL = 'https://birbtag.com/firmware/manifest.json'
const gbl42 = sampleGbl({ version: 0x002a, size: 40_000, seed: 42 })
const SRC = 'birb-tag-firmware-v0.42-src.tar.gz'
const good = { version: '0.42.0', file: 'birb-tag-v0.42.gbl', size: gbl42.length, sha256: sha(gbl42), source: SRC, date: '2026-10-05', notes: 'Short notes.' }

console.log('1. Versions')
{
  check('0.42.0, 0.42, v0.42.1', [parseVersion('0.42.0'), parseVersion('0.42'), parseVersion('v0.42.1')],
        [{ major: 0, minor: 42, patch: 0 }, { major: 0, minor: 42, patch: 0 }, { major: 0, minor: 42, patch: 1 }])
  check('not versions', ['', '0', '0.42.0.1', 'x.y', '0.256', '-1.2', ' ', 42, null].map(parseVersion), Array(9).fill(null))
  const v = (s: string) => parseVersion(s)!
  check('compare: patch, minor, major', [compareVersions(v('0.42.1'), v('0.42.0')) > 0, compareVersions(v('0.41.9'), v('0.42.0')) < 0,
    compareVersions(v('1.0'), v('0.255.255')) > 0, compareVersions(v('0.42'), v('0.42.0'))], [true, true, true, 0])
  check('numeric, not text: 0.10 > 0.9', compareVersions(v('0.10'), v('0.9')) > 0, true)
  check('isNewer', [isNewer(v('0.42.0'), v('0.41.0')), isNewer(v('0.42.0'), v('0.42.0')), isNewer(v('0.41.0'), v('0.42.0')), isNewer(v('0.42.0'), null)],
        [true, false, false, false])
}

console.log('\n2. The manifest')
{
  check('its URL, relative to the app', [manifestUrl(BASE), manifestUrl('https://birbtag.com/index.html'), manifestUrl('https://birbtag.com/?demo#Kitchen'),
    manifestUrl('https://localhost:5173/'), manifestUrl('https://x.test/tag/')],
        [MURL, MURL, MURL, 'https://localhost:5173/firmware/manifest.json', 'https://x.test/tag/firmware/manifest.json'])
  check('MANIFEST_PATH', MANIFEST_PATH, 'firmware/manifest.json')
  const m = parseManifest(good, MURL)
  check('a good one', m && [m.version, m.major, m.minor, m.patch, m.file, m.size, m.sha256, m.date, m.notes, m.sim, m.url, m.source],
        ['0.42.0', 0, 42, 0, 'birb-tag-v0.42.gbl', gbl42.length, sha(gbl42), '2026-10-05', 'Short notes.', false, 'https://birbtag.com/firmware/birb-tag-v0.42.gbl',
          SRC])
  check('"0.42" reads as 0.42.0; sha256 lower-cased; no date or notes',
        (() => { const x = parseManifest({ ...good, version: '0.42', sha256: good.sha256.toUpperCase(), date: undefined, notes: '  ' }, MURL)!
          return [x.version, x.sha256 === good.sha256, x.date, x.notes] })(), ['0.42.0', true, null, null])
  check('notes kept short', parseManifest({ ...good, notes: 'x'.repeat(1000) }, MURL)!.notes!.length, 280)
  check('sim flag only when true', [parseManifest({ ...good, sim: true }, MURL)!.sim, parseManifest({ ...good, sim: 'yes' }, MURL)!.sim], [true, false])
  const bad: [string, unknown][] = [
    ['not an object', 'manifest'], ['an array', [good]], ['null', null],
    ['no version', { ...good, version: undefined }], ['a bad version', { ...good, version: 'latest' }],
    ['no file', { ...good, file: undefined }], ['a path', { ...good, file: '../birb-tag-v0.42.gbl' }],
    ['a sub-folder', { ...good, file: 'old/birb-tag-v0.42.gbl' }], ['a URL', { ...good, file: 'https://evil.example/x.gbl' }],
    ['not a .gbl', { ...good, file: 'birb-tag-v0.42.bin' }], ['a dotfile', { ...good, file: '.x.gbl' }],
    ['no size', { ...good, size: undefined }], ['size as text', { ...good, size: '245000' }], ['size 0', { ...good, size: 0 }],
    ['a fractional size', { ...good, size: 1.5 }], ['too big', { ...good, size: 600 * 1024 }],
    ['no sha256', { ...good, sha256: undefined }], ['a short sha256', { ...good, sha256: 'abc' }], ['not hex', { ...good, sha256: 'z'.repeat(64) }],
  ]
  for (const [label, j] of bad) check(`refused: ${label}`, parseManifest(j, MURL), null)

  // The source archive (GPL-3.0): publish-firmware.py's name for this version, beside the .gbl.
  const src = (over: object) => { const x = parseManifest({ ...good, ...over }, MURL); return x && [x.version, x.source] }
  check('source: its name (a patch in it only when there is one)',
        [src({}), src({ version: '0.42.1', source: 'birb-tag-firmware-v0.42.1-src.tar.gz' })],
        [['0.42.0', SRC], ['0.42.1', 'birb-tag-firmware-v0.42.1-src.tar.gz']])
  check('source: none, another version\'s or anything else is left out (null), the update still counts',
        [undefined, 'birb-tag-firmware-v0.41-src.tar.gz', 'birb-tag-firmware-v0.42.0-src.tar.gz', 'birb-tag-firmware-v0.42.1-src.tar.gz',
          '../birb-tag-firmware-v0.42-src.tar.gz', 'old/birb-tag-firmware-v0.42-src.tar.gz', 'https://evil.example/birb-tag-firmware-v0.42-src.tar.gz',
          'birb-tag-firmware-v0.42-src.tgz', 'birb-tag-firmware-v0.42-src.zip', 'birb-tag-firmware-vX-src.tar.gz', 'birb-tag-firmware-v0.42-src.tar.gz?x=1',
          'javascript:alert(1)', 'source.tar.gz', ' birb-tag-firmware-v0.42-src.tar.gz', '', 42, null, [SRC]].map((source) => src({ source })),
        Array(18).fill(['0.42.0', null]))
}

console.log('\n2b. What the card offers (updateOffer)')
{
  const m = parseManifest(good, MURL)!
  const sm = parseManifest({ ...good, sim: true }, MURL)!
  const reply = (...b: number[]) => parseFirmwareVersion(Uint8Array.from(b))
  const v41 = reply(0, 41, 0)
  const o = (latest: FirmwareManifest | null, fw: ReturnType<typeof reply> | null, birb = true, sim = false) => {
    const r = updateOffer(latest, { fw, birb, sim })
    return [r.offer?.version ?? null, r.newer, r.upToDate]
  }
  check('BirB tag on 0.41: 0.42 offered', o(m, v41), ['0.42.0', true, false])
  check('on 0.42: up to date', o(m, reply(0, 42, 0)), ['0.42.0', false, true])
  check('on 0.42.1 (newer than the site): up to date, no offer', o(m, reply(0, 42, 0, 1)), ['0.42.0', false, true])
  check('a 1-byte version reply ("(unknown)", parsed as 0.0.0): nothing', o(m, reply(7)), [null, false, false])
  check('an empty reply: nothing', o(m, reply()), [null, false, false])
  check('a reply of 0.0: nothing', o(m, reply(0, 0, 0)), [null, false, false])
  check('version not read yet: nothing', o(m, null), [null, false, false])
  check('no BirB INFO (stock firmware) on 0.20: nothing', o(m, reply(0, 20, 0), false), [null, false, false])
  check('no manifest: nothing', o(null, v41), [null, false, false])
  check('a sim manifest, real tag: nothing', o(sm, v41), [null, false, false])
  check('a sim manifest, simulated tag: offered', o(sm, v41, true, true), ['0.42.0', true, false])
}

/* A fake fetch: a map of URL -> body (Uint8Array, object for JSON) or HTTP status. */
type Body = Uint8Array | object | number | Error
function fakeFetch(routes: Record<string, Body | Body[]>) {
  const calls: { url: string; cache?: RequestCache }[] = []
  const f = async (url: string, init?: RequestInit): Promise<Response> => {
    calls.push({ url, cache: init?.cache })
    let r = routes[url]
    if (Array.isArray(r)) r = r.length > 1 ? r.shift()! : r[0]
    if (r === undefined) return new Response('not found', { status: 404 })
    if (r instanceof Error) throw r
    if (typeof r === 'number') return new Response('', { status: r })
    if (r instanceof Uint8Array) return new Response(r as BodyInit)
    return new Response(JSON.stringify(r), { headers: { 'Content-Type': 'application/json' } })
  }
  return { f, calls }
}

console.log('\n3. Fetching it: anything wrong is just "no update"')
{
  const ok = fakeFetch({ [MURL]: good })
  const m = await fetchManifest({ base: BASE, fetch: ok.f })
  check('found, from <app>/firmware/manifest.json, not cached', [m?.version, ok.calls], ['0.42.0', [{ url: MURL, cache: 'no-cache' }]])
  check('404', await fetchManifest({ base: BASE, fetch: fakeFetch({}).f }), null)
  check('500', await fetchManifest({ base: BASE, fetch: fakeFetch({ [MURL]: 500 }).f }), null)
  check('offline (fetch throws)', await fetchManifest({ base: BASE, fetch: fakeFetch({ [MURL]: new TypeError('Failed to fetch') }).f }), null)
  check('not JSON (an index.html)', await fetchManifest({ base: BASE, fetch: async () => new Response('<!doctype html><html>') }), null)
  check('invalid', await fetchManifest({ base: BASE, fetch: fakeFetch({ [MURL]: { ...good, sha256: 'x' } }).f }), null)
}

console.log('\n4. The download checks')
{
  const m = parseManifest(good, MURL)!
  const GURL = m.url
  {
    const { f, calls } = fakeFetch({ [GURL]: gbl42 })
    const d = await downloadFirmware(m, { fetch: f })
    check('good: the file, checked, as the update flow takes it', [d.name, d.bytes.length, d.info.versionText, d.info.isBirbTag, d.info.errors, d.sim],
          ['birb-tag-v0.42.gbl', gbl42.length, '0.42', true, [], undefined])
    check('...fetched once, from next to the manifest', calls, [{ url: GURL, cache: 'default' }])
    check('...dated from the manifest', d.released, '2026-10-05')
  }
  check('sha256Hex matches node:crypto', await sha256Hex(gbl42), sha(gbl42))

  const short = gbl42.slice(0, gbl42.length - 100)
  await rejects('wrong size: refused', downloadFirmware(m, { fetch: fakeFetch({ [GURL]: short }).f }), /wrong size/)
  const flipped = gbl42.slice(); flipped[9000] ^= 0x40
  await rejects('wrong sha256: refused', downloadFirmware(m, { fetch: fakeFetch({ [GURL]: flipped }).f }), /damaged \(checksum\)/)
  {
    // A stale copy in the browser's cache: fetched again past it, once.
    const { f, calls } = fakeFetch({ [GURL]: [flipped, gbl42] })
    const d = await downloadFirmware(m, { fetch: f })
    check('a stale cached copy: fetched again with cache "reload", then good', [d.info.versionText, calls.map((c) => c.cache)], ['0.42', ['default', 'reload']])
    const both = fakeFetch({ [GURL]: [flipped, flipped] })
    await rejects('...still wrong after that: refused', downloadFirmware(m, { fetch: both.f }), /checksum/)
    check('...and only tried twice', both.calls.length, 2)
  }
  // The rest pass size and sha256 (the manifest matches the file) but the file itself is wrong.
  const as = (bytes: Uint8Array, over: object = {}): FirmwareManifest =>
    parseManifest({ ...good, size: bytes.length, sha256: sha(bytes), ...over }, MURL)!
  const gbl41 = sampleGbl({ version: 0x0029, size: 40_000, seed: 41 })
  await rejects('version not the manifest\'s (0.41 file, 0.42 manifest): refused',
                downloadFirmware(as(gbl41), { fetch: fakeFetch({ [GURL]: gbl41 }).f }), /The file is 0\.41, not 0\.42/)
  const gbl43 = sampleGbl({ version: 0x002b, size: 40_000, seed: 43 })
  await rejects('a newer file than the manifest says: refused too',
                downloadFirmware(as(gbl43), { fetch: fakeFetch({ [GURL]: gbl43 }).f }), /The file is 0\.43, not 0\.42/)
  const unstamped = sampleGbl({ version: 1, size: 40_000 })
  await rejects('an unstamped local build: refused', checkDownload(as(unstamped), unstamped), /unstamped build, not 0\.42/)
  const other = sampleGbl({ version: 0x002a, size: 40_000, productId: new TextEncoder().encode('SOMEONE-ELSE-FW1') })
  await rejects('not BirB Tag firmware: refused', checkDownload(as(other), other), /Not BirB Tag firmware/)
  const badCrc = gbl42.slice(); badCrc[badCrc.length - 1] ^= 1
  await rejects('parseGbl still runs: a bad CRC is refused', checkDownload(as(badCrc), badCrc), /CRC mismatch/)
  const notGbl = new TextEncoder().encode('<!doctype html><html><body>index</body></html>'.repeat(4))
  await rejects('not a GBL at all: refused', checkDownload(as(notGbl), notGbl), /Not a GBL/)
  await rejects('HTTP 404: refused', downloadFirmware(m, { fetch: fakeFetch({}).f }), /HTTP 404/)
  await rejects('offline: refused', downloadFirmware(m, { fetch: fakeFetch({ [GURL]: new TypeError('Failed to fetch') }).f }), /Couldn't download it/)
  const e = await downloadFirmware(m, { fetch: fakeFetch({ [GURL]: short }).f }).catch((x) => x)
  check('refusals are DownloadErrors', e instanceof DownloadError, true)
  const sm = parseManifest({ ...good, sim: true }, MURL)!
  check('a sim manifest marks the file sim-only', (await downloadFirmware(sm, { fetch: fakeFetch({ [GURL]: gbl42 }).f })).sim, true)

  // Sim test images: their own product id, only from a sim manifest.
  const simImg = sampleGbl({ version: 0x002a, size: 40_000, seed: 9, productId: SIM_PRODUCT_ID })
  const si = parseGbl(simImg)
  check('a sim image parses as sim, not BirB, with a warning', [si.errors, si.isSim, si.isBirbTag, si.warnings.some((w) => /simulated tag only/.test(w))],
        [[], true, false, true])
  check('a BirB image is not sim', parseGbl(gbl42).isSim, false)
  await rejects('a sim image from a real manifest: refused', checkDownload(as(simImg), simImg), /Test firmware, not for a real tag/)
  check('a sim image from a sim manifest: taken', (await checkDownload(as(simImg, { sim: true }), simImg)).isSim, true)

  // The connection drops while the body arrives.
  const cut = async () => new Response(new ReadableStream({ start(c) { c.enqueue(gbl42.slice(0, 1000)); c.error(new TypeError('network error')) } }))
  await rejects('a body cut short: the short connection error', downloadFirmware(m, { fetch: cut }), /^Couldn't download it\. Check the connection\.$/)
  // A server that never answers: ends at the timeout.
  const hang = (_url: string, init?: RequestInit) => new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
  })
  const t0 = Date.now()
  await rejects('a stalled server: times out with the short error', downloadFirmware(m, { fetch: hang, timeoutMs: 60 }), /^Couldn't download it\. Check the connection\.$/)
  check('...after the timeout, not later', Date.now() - t0 < 2000, true)
  // The caller went away: its AbortError, not an error for the card.
  const ac = new AbortController()
  const gone = downloadFirmware(m, { fetch: hang, signal: ac.signal }).catch((x) => x)
  ac.abort()
  check('the caller aborts: AbortError', ((await gone) as Error).name, 'AbortError')
  const pre = new AbortController(); pre.abort()
  const site = fakeFetch({ [GURL]: gbl42 })
  check('already aborted: AbortError, nothing fetched', [((await downloadFirmware(m, { fetch: site.f, signal: pre.signal }).catch((x) => x)) as Error).name, site.calls.length],
        ['AbortError', 0])
}

console.log('\n5. The dev server\'s firmware folder (tools/dev-firmware.ts)')
{
  check('served names', ['/firmware/manifest.json', '/firmware/birb-tag-v0.42.gbl', '/firmware/manifest.json?x=1',
    '/firmware/birb-tag-firmware-v0.42-src.tar.gz'].map(firmwareFileOf),
        ['manifest.json', 'birb-tag-v0.42.gbl', 'manifest.json', 'birb-tag-firmware-v0.42-src.tar.gz'])
  check('nothing else', ['/firmware/', '/firmware/../package.json', '/firmware/%2e%2e/x.gbl', '/firmware/a/b.gbl', '/firmware/.env',
    '/firmware/other.json', '/firmware/x.s37', '/manifest.json', '/firmware/..gbl', '/firmware/backup.tar.gz', '/firmware/a/birb-tag-firmware-v0.42-src.tar.gz']
    .map(firmwareFileOf), Array(11).fill(null))
  const dir = mkdtempSync(join(tmpdir(), 'birb-fw-'))
  try {
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(good))
    writeFileSync(join(dir, 'birb-tag-v0.42.gbl'), gbl42)
    writeFileSync(join(dir, 'birb-tag-firmware-v0.42-src.tar.gz'), Uint8Array.of(0x1f, 0x8b, 8, 0))
    writeFileSync(join(dir, 'secret.txt'), 'no')
    let mw: ((req: unknown, res: unknown, next: () => void) => void) | null = null
    const plugin = devFirmware(dir)
    const hook = plugin.configureServer as unknown as (s: unknown) => void
    hook({ middlewares: { use: (fn: typeof mw) => { mw = fn } } })
    const get = (url: string, method = 'GET') => new Promise<{ status: number; headers: Record<string, unknown>; body: Buffer | null; next: boolean }>((done) => {
      const headers: Record<string, unknown> = {}
      const res = {
        statusCode: 200,
        setHeader: (k: string, v: unknown) => { headers[k.toLowerCase()] = v },
        end: (b?: Buffer) => done({ status: res.statusCode, headers, body: b ?? null, next: false }),
      }
      mw!({ url, method }, res, () => done({ status: 0, headers, body: null, next: true }))
    })
    const man = await get('/firmware/manifest.json')
    check('manifest: 200, JSON, no-cache', [man.status, man.headers['content-type'], man.headers['cache-control'], JSON.parse(String(man.body)).version],
          [200, 'application/json', 'no-cache', '0.42.0'])
    const g = await get('/firmware/birb-tag-v0.42.gbl')
    check('the .gbl: 200, its bytes', [g.status, g.headers['content-type'], g.body && sha(new Uint8Array(g.body))], [200, 'application/octet-stream', sha(gbl42)])
    const a = await get('/firmware/birb-tag-firmware-v0.42-src.tar.gz')
    check('the source archive: 200, gzip', [a.status, a.headers['content-type'], a.body?.length], [200, 'application/gzip', 4])
    check('HEAD: headers, no body', await get('/firmware/manifest.json', 'HEAD').then((r) => [r.status, r.body]), [200, null])
    check('missing, other files, traversal, POST: 404 (not the app\'s index.html)',
          await Promise.all(['/firmware/birb-tag-v0.43.gbl', '/firmware/secret.txt', '/firmware/../package.json', '/firmware/'].map((u) => get(u).then((r) => r.status))
            .concat([get('/firmware/manifest.json', 'POST').then((r) => r.status)])), [404, 404, 404, 404, 404])
    check('anything else goes on to Vite', (await get('/index.html')).next, true)
    const none = devFirmware(join(dir, 'nope'))
    ;(none.configureServer as unknown as (s: unknown) => void)({ middlewares: { use: (fn: typeof mw) => { mw = fn } } })
    check('no folder: a 404, so no update is offered', (await get('/firmware/manifest.json')).status, 404)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log('\n6. One tap, end to end: the simulated tag on 0.41 is offered 0.42 and updated')
{
  const { OTA_TIMING, updateFirmware } = await import('./ota.ts')
  const { link } = await import('./transport.ts')
  const { SimTag } = await import('../sim/tag.ts')
  const { simBluetoothDevice } = await import('../sim/device.ts')
  Object.assign(OTA_TIMING, {
    dfuCloseMs: 500, settleMs: 30, reconnectMs: 3000, connectMs: 3000, discoverMs: 400, retryMs: 40, restoreMs: 1500,
    startDelayMs: 0, endDelayMs: 0, chunkMs: 3000, endMs: 3000, closeMs: 20, appBackMs: 6000, releaseMs: 2000,
  })
  const t = new SimTag({ load: () => null, save: () => {} }, { uid: 0x0f1a42, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
  const dev = simBluetoothDevice(t)
  for (let i = 0; i < 400 && t.getView().phase !== 'advertising'; i++) await new Promise((r) => setTimeout(r, 20))
  t.seedFirmware(0, 41)               // the stock sim build is 0.47: this tag was flashed with 0.41
  await link.attach(dev)
  await link.unlock(t.currentPin!)
  await link.setPin('271828')

  // A sim test image is refused for a tag the link doesn't know as simulated (no dev chooser here).
  const simImg = sampleGbl({ version: 0x002a, size: 30_000, seed: 7, productId: SIM_PRODUCT_ID })
  check('the link: not simulated without a dev chooser', link.isSimulated(), false)
  await rejects('a sim image on a real tag: refused before anything happens', updateFirmware(simImg, { onProgress: () => {} }), /test firmware for the simulated tag/)
  link.setDevChooser({ owns: (d) => d.id === dev.id, request: async () => dev })
  check('...simulated once a dev chooser owns it', [link.isSimulated(), link.isSimulated(dev)], [true, true])
  link.setDevChooser(null)

  const fw = sampleGbl({ version: 0x002a, size: 30_000, seed: 7 })
  const site = fakeFetch({
    [MURL]: { version: '0.42.0', file: 'birb-tag-v0.42.gbl', size: fw.length, sha256: sha(fw), source: SRC, notes: 'Test.' },
    'https://birbtag.com/firmware/birb-tag-v0.42.gbl': fw,
  })
  const before = await link.firmwareVersion()
  const info = await link.galleryInfo()
  const m = await fetchManifest({ base: BASE, fetch: site.f })
  check('the tag runs 0.41.0, answers BirB INFO; the site offers 0.42.0, newer',
        [`${before.major}.${before.minor}.${before.patch}`, m?.version, updateOffer(m, { fw: before, birb: !!info }).newer],
        ['0.41.0', '0.42.0', true])
  const got = await downloadFirmware(m!, { fetch: site.f })
  const r = await updateFirmware(got.bytes, { onProgress: () => {} })
  check('updated: the tag now runs 0.42.0', r.versionAfter?.startsWith('0.42.0'), true)
  const after = await link.firmwareVersion()
  const m2 = await fetchManifest({ base: BASE, fetch: site.f })
  check('...and is up to date: no offer any more', [updateOffer(m2, { fw: after, birb: true }).newer, updateOffer(m2, { fw: after, birb: true }).upToDate], [false, true])
  check('...back unlocked on its own PIN', [link.getState().phase, link.getState().unlocked, link.getState().mustChangePin], ['ready', true, false])
  await link.disconnect().catch(() => {})
  t.dispose()
}

console.log(fail ? `\n${fail} FAILED` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
