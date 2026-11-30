/**
 * My templates' rules (lib/mytemplates.ts): the order, both bounds, malformed
 * records, what a template never carries, a browser with no IndexedDB or one
 * that never answers; and which way Share goes (lib/files.ts).
 * node --experimental-strip-types src/lib/mytemplates.test.ts
 */
import { QR_DEFAULTS, placeQr, type IconItem, type QrItem } from './compose.ts'
import { DESIGN_FORMAT, MAX_DESIGN_FILE_BYTES, encodeDesign, parseDesign, type DesignDoc } from './designfile.ts'
import { passOnFile } from './files.ts'
import {
  TEMPLATES_BYTES, TEMPLATES_KEPT, TEMPLATE_NAME_MAX, keepTemplate, listTemplates, nothingIn, placeTemplate, plainQrs, readTemplate, removeTemplate, templateFrom, templateImageName,
  templateImages, templateList, type TemplateRow,
} from './mytemplates.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}

const MB = 2 ** 20
const THUMB = 'data:image/png;base64,AAAA'
const row = (key: unknown, size = 1, name = `t${String(key)}`): TemplateRow => ({ key, value: { name, size, width: 184, height: 360, thumb: THUMB } })
/** `count` records, n 1 up. */
const many = (count: number, size = 1) => Array.from({ length: count }, (_, i) => row(i + 1, size))

console.log('1. The order')
check('the first takes 1', placeTemplate([], 10), 1)
check('the next is above the highest, wherever that is', placeTemplate([row(9), row(2)], 10), 10)
check('a gap isn\'t filled', placeTemplate([row(1), row(5)], 10), 6)
check('above a record that\'s no good too: nothing is written over', placeTemplate([row(1), { key: 7, value: 'junk' }], 10), 8)
check('newest first, whatever order they\'re read in', templateList([row(2), row(11), row(5)]).map((t) => t.n), [11, 5, 2])
check('a record keeps what it had', templateList([row(3, 9, 'Name')]), [{ n: 3, name: 'Name', size: 9, width: 184, height: 360, thumb: THUMB }])
const last = (n: unknown): TemplateRow => ({ key: 'last', value: n })
check('never a number used before, though it\'s gone', placeTemplate([row(2), last(7)], 10), 8)
check('with all of them gone too', placeTemplate([last(7)], 10), 8)
check('that record is no template', [templateList([row(2), last(7)]).length, placeTemplate([...many(TEMPLATES_KEPT - 1), last(TEMPLATES_KEPT - 1)], 1)], [1, TEMPLATES_KEPT])
check('nor does a number that isn\'t one count', placeTemplate([row(2), last('x')], 10), 3)
check('a key past what a number holds is left out of it', placeTemplate([row(2 ** 53), row(1)], 10), 2)
check('and the last number there is gets no next', placeTemplate([row(Number.MAX_SAFE_INTEGER)], 10), null)

console.log('2. By count: refused, never dropped')
check('the bounds are what they are', [TEMPLATES_KEPT, TEMPLATES_BYTES, TEMPLATE_NAME_MAX], [48, 256 * MB, 80])
check('one short of the bound: kept', placeTemplate(many(TEMPLATES_KEPT - 1), 1), TEMPLATES_KEPT)
check('at the bound: refused', placeTemplate(many(TEMPLATES_KEPT), 1), null)
check('over it (an older build, say): refused', placeTemplate(many(TEMPLATES_KEPT + 2), 1), null)

console.log('3. By size: refused, never dropped')
check('256 MB exactly: kept', placeTemplate([row(1, 128 * MB), row(2, 112 * MB)], 16 * MB), 3)
check('a byte over: refused', placeTemplate([row(1, 128 * MB), row(2, 112 * MB)], 16 * MB + 1), null)
check('one that\'s over by itself: refused', placeTemplate([], TEMPLATES_BYTES + 1), null)

console.log('4. Malformed records')
const odd: unknown[] = [
  null, undefined, 3, 'x', {}, { name: 'a', size: 1, width: 1, height: 1 }, { name: 2, size: 1, width: 1, height: 1, thumb: THUMB },
  { name: 'a', size: '1', width: 1, height: 1, thumb: THUMB }, { name: 'a', size: 1.5, width: 1, height: 1, thumb: THUMB },
  { name: 'a', size: 1, width: NaN, height: 1, thumb: THUMB }, { name: 'a', size: 1, width: 1, height: 1, thumb: 'https://example.com/x.png' },
  { name: 'a', size: 1, width: 1, height: 1, thumb: 'javascript:alert(1)' },
  { name: 'a', size: 1, width: 1, thumb: THUMB }, { name: 'a', size: 1, width: 1, height: 1, thumb: 7 }, { name: 'a', size: -1, width: 1, height: 1, thumb: THUMB },
]
const oddRows: TemplateRow[] = odd.map((value, i) => ({ key: 100 + i, value }))
check('none is listed, and nothing throws', templateList([...oddRows, row(1)]).map((t) => t.n), [1])
check('a key that isn\'t a number: skipped', templateList([{ key: 'a', value: row(1).value }, { key: 1.5, value: row(1).value }, { key: 2 ** 53, value: row(1).value }]), [])
check('none counts against the bound', placeTemplate([...oddRows, ...many(TEMPLATES_KEPT - 1)], 1), 100 + odd.length)
check('nor by its size', placeTemplate([{ key: 1, value: { size: TEMPLATES_BYTES } }], 1), 2)
check('a size below nothing doesn\'t make room', placeTemplate([row(1, -1e12), row(2, TEMPLATES_BYTES)], 1), null)

console.log('5. A tag\'s link')
const TAG_LINK = 'https://birbtag.com/#BirBTag0B24D7'
const W = 184, H = 360
const qr = (text: string, x = 20, y = 60): QrItem => ({ id: text, text, ...QR_DEFAULTS, x, y })
const other = qr('https://example.com/menu')
check('none: the same list', (() => { const l = [other]; return plainQrs(l, W, H) === l })(), true)
check('this tag\'s: the site', plainQrs([qr(TAG_LINK)], W, H)[0].text, 'https://birbtag.com')
check('another tag\'s, which a design kept across tags may hold: the same', plainQrs([qr('https://birbtag.com/#Kitchen')], W, H)[0].text, 'https://birbtag.com')
check('the old site\'s: the same', plainQrs([qr('https://birb.best/tag/#Kitchen')], W, H)[0].text, 'https://birbtag.com')
check('a code beside it is left as it is', plainQrs([other, qr(TAG_LINK)], W, H).map((q) => q.text), [other.text, 'https://birbtag.com'])
for (const form of [
  'birbtag.com/#BirBTag0B24D7', 'www.birbtag.com/#Kitchen', 'birb.best/tag/#BirBTag0B24D7', 'https://www.birbtag.com/#Kitchen', 'https://birbtag.com#Kitchen', 'http://birbtag.com/#Kitchen',
  'https://birbtag.com/index.html#Kitchen', 'HTTPS://BIRBTAG.COM/#BIRBTAG0B24D7', 'https://www.birb.best/tag/#Kitchen', 'https://birb.best/tag#Kitchen', '  https://birbtag.com/#Kitchen'.trim(),
]) check(`any form it takes: ${form}`, plainQrs([qr(form)], W, H)[0].text, 'https://birbtag.com')
for (const form of ['https://birbtag.com/?utm_source=x#Kitchen', 'birbtag.com?a=1&b=2#Kitchen', 'https://birbtag.com/index.html?x#Kitchen', 'https://birb.best/tag/?x#Kitchen'])
  check(`with a query, which still opens the tag: ${form}`, plainQrs([qr(form)], W, H)[0].text, 'https://birbtag.com')
check('a query with no tag after it isn\'t a tag\'s link', plainQrs([qr('https://birbtag.com/?utm_source=x')], W, H)[0].text, 'https://birbtag.com/?utm_source=x')
check('among other words: they stay', plainQrs([qr(`My tag: ${TAG_LINK} (say hi)`)], W, H)[0].text, 'My tag: https://birbtag.com (say hi)')
check('after a space at the start, or a line', plainQrs([qr(` ${TAG_LINK}\nbirbtag.com/#Kitchen`)], W, H)[0].text, ' https://birbtag.com\nhttps://birbtag.com')
for (const text of ['https://birbtag.com', 'https://birbtag.com/', 'https://birbtag.com/#', 'https://birbtag.com/wiki/#Kitchen', 'BirBTag0B24D7', 'notbirbtag.com/#Kitchen', 'https://example.com/birbtag.com/#Kitchen', 'ftp://birbtag.com/#Kitchen']) {
  check(`not a tag's link: ${text}`, plainQrs([qr(text)], W, H)[0].text, text)
}
const was = placeQr(qr(TAG_LINK), W, H)!, now = placeQr(plainQrs([qr(TAG_LINK)], W, H)[0], W, H)!
check('a smaller code stays about the same centre', Math.abs(now.x + now.side / 2 - (was.x + was.side / 2)) <= 1 && Math.abs(now.y + now.side / 2 - (was.y + was.side / 2)) <= 1, true)
check('it keeps its id, for the stack', plainQrs([qr(TAG_LINK)], W, H)[0].id, TAG_LINK)

console.log('6. An image\'s name')
check('a picture', templateImageName(undefined), 'Picture')
check('a photo slot', templateImageName(true), 'Photo')

console.log('7. What\'s kept of a file')
const PNG = 'iVBORw0KGgo='
const file = {
  format: DESIGN_FORMAT, version: 4, name: '', orientation: 'portrait', display: { width: 184, height: 360 }, background: 'white',
  images: [{ type: 'image/png', name: 'IMG_2031.png', data: PNG, fit: { zoom: 1, rotate: 0, x: 0, y: 0 }, exif: 'where it was taken' },
    { type: 'image/png', name: 'x.png', data: PNG, fit: { zoom: 1, rotate: 0, x: 0, y: 0 }, frame: { round: true, x: 1, y: 2, w: 40, h: 40 }, blank: true }],
  strokes: [], text: [{ text: 'Hi', x: 1, y: 2, ink: 'black', size: 20, secret: 'junk' }], qr: [{ text: TAG_LINK, ecc: 'M', scale: 3, margin: 2, dark: 'black', light: 'white', x: 1, y: 1 }],
  look: {}, live: null, junk: { deep: 'field' }, render: { tag: { type: 'image/png', width: 1, height: 1, data: 'U0hPV04=' } },
}
const read = parseDesign(JSON.stringify(file))
const kept = templateFrom(read.doc, 'Mine.birb')
const back = JSON.parse(kept.text)
check('its name, from the file\'s name when it has none', [kept.name, back.name], ['Mine', 'Mine'])
check('its own name when it has one', templateFrom({ ...read.doc, name: 'Own' }, 'Mine.birb').name, 'Own')
check('nothing usable either way: a plain one', templateFrom(read.doc, '‮​.birb').name, 'Template')
check('a file\'s name is cleaned as a design\'s is', templateFrom(read.doc, 'a‮b\u0007c.json').name, 'abc')
const picture = { type: 'image/png', width: 1, height: 1, bytes: new Uint8Array(1) }
check('no pictures of it', ['render' in back, 'render' in JSON.parse(templateFrom({ ...read.doc, render: { tag: picture, color: picture } }, 'Mine.birb').text)], [false, false])
check('no field the parser didn\'t take', ['junk' in back, 'exif' in back.images[0], 'secret' in back.text[0]], [false, false, false])
check('no image names', back.images.map((im: { name: string }) => im.name), ['Picture', 'Photo'])
check('no tag link', [back.qr[0].text, kept.swapped], ['https://birbtag.com', true])
check('a photo slot stays one', [back.images[1].blank, back.images[1].frame.w], [true, 40])
check('it reads back as it was kept', { ...JSON.parse(encodeDesign(parseDesign(kept.text).doc)), savedAt: '' }, { ...back, savedAt: '' })

console.log('8. What\'s kept of a file\'s images')
const pngChunk = (type: string, data: string) => {
  const c = new Uint8Array(12 + data.length)
  new DataView(c.buffer).setUint32(0, data.length)
  c.set(Buffer.from(type), 4)
  c.set(Buffer.from(data), 8)
  return c
}
const exifPng = new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('tEXt', 'GPSSECRET'), pngChunk('IEND', ''), Buffer.from('TRAILINGJUNK')]))
const image = (bytes: Uint8Array<ArrayBuffer>, name: string) => ({ type: 'image/png', name, bytes, fit: read.doc.images[0].fit })
const opens = (bytes: Uint8Array) => Buffer.from(bytes).includes('GPSSECRET') || Buffer.from(bytes).includes('PNG')
// As far as this file needs a browser's decoder: only pictures open.
;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = async (b: Blob) => {
  if (!opens(new Uint8Array(await b.arrayBuffer()))) throw new Error('not a picture')
  return { width: 10, height: 10, close: () => {} }
}
const payload = new Uint8Array(Buffer.from('#!/bin/sh\n'))
const mixed: DesignDoc = {
  ...read.doc, images: [image(payload, 'bad'), image(exifPng, 'good')],
  stack: [['image', 1], ['text', 0], ['image', 0], ['qr', 0]],
}
const plain = await templateImages(mixed)
const has = (s: string) => plain.doc.images.some((im) => Buffer.from(im.bytes).includes(s))
check('one that can\'t be opened is left out, and counted', [plain.doc.images.map((im) => im.name), plain.lost], [['good'], 1])
check('nothing of it stays', has('/bin/sh'), false)
check('metadata goes, and what\'s after the picture', [has('GPSSECRET'), has('TRAILINGJUNK')], [false, false])
check('the stack follows it', plain.doc.stack, [['image', 0], ['text', 0], ['qr', 0]])
check('with nothing left out, the same places', (await templateImages({ ...mixed, images: [image(exifPng, 'a')], stack: [['text', 0], ['image', 0]] })).doc.stack, [['text', 0], ['image', 0]])
check('no stack: none made', (await templateImages({ ...read.doc, images: [], stack: undefined })).doc.stack === undefined, true)
const none: DesignDoc = { ...read.doc, images: [], strokes: [], boxes: [], qrs: [], background: 'white' }
check('nothing in it', nothingIn(none), true)
check('a background is something, as Save as template has it', nothingIn({ ...none, background: 'red' }), false)
check('so is a box', nothingIn({ ...none, boxes: read.doc.boxes }), false)
check('so is a code', nothingIn({ ...none, qrs: read.doc.qrs }), false)
const ICON: IconItem = { id: 'i', set: 'solid', name: 'paw', w: 512, h: 512, path: 'M0 0h512v512H0z', x: 10, y: 20, size: 64, ink: 'red' }
check('so is an icon, and an empty list of them isn\'t', [nothingIn({ ...none, icons: [ICON] }), nothingIn({ ...none, icons: [] })], [false, true])
{
  // A template is a design file: what's in it goes as it is, icons too, drawing and all.
  const t = templateFrom({ ...read.doc, icons: [ICON] }, 'Mine.birb'), j = JSON.parse(t.text), back = parseDesign(t.text).doc.icons!
  const { id: _id, ...drawn } = ICON
  check('a template keeps its icons: version 5, each with its drawing', [j.version, back.map(({ id: _i, ...it }) => it)], [5, [drawn]])
  // Each says when it was saved, which can be a millisecond apart.
  const noTime = (text: string) => { const { savedAt: _at, ...rest } = JSON.parse(text); return JSON.stringify(rest) }
  check('...and one without any is what it was', noTime(templateFrom({ ...read.doc, icons: [] }, 'Mine.birb').text), noTime(templateFrom(read.doc, 'Mine.birb').text))
}

console.log('9. In a store')
/** IndexedDB, as little of it as lib/mytemplates.ts uses: writes land when a transaction commits. `stuck`: one never does. */
function fakeStore(stuck = false) {
  const stores: Record<string, Map<unknown, unknown>> = { meta: new Map(), text: new Map() }
  const asked = <T>(f: () => T) => { const r: { result?: T; onsuccess?: () => void } = {}; queueMicrotask(() => { r.result = f(); r.onsuccess?.() }); return r }
  const transaction = () => {
    const writes: (() => void)[] = []
    const t = {
      aborted: false, oncomplete: () => {}, onabort: () => {}, abort: () => { t.aborted = true; t.onabort() },
      objectStore: (name: string) => {
        const m = stores[name]
        return {
          get: (k: unknown) => asked(() => m.get(k)), getAll: () => asked(() => [...m.values()]), getAllKeys: () => asked(() => [...m.keys()]),
          put: (v: unknown, k: unknown) => void writes.push(() => m.set(k, v)), delete: (k: unknown) => void writes.push(() => m.delete(k)),
        }
      },
    }
    if (!stuck) setTimeout(() => { if (!t.aborted) { for (const w of writes) w(); t.oncomplete() } })
    return t
  }
  const open = () => {
    const r: { result: unknown; onsuccess?: () => void } = { result: { close: () => {}, transaction } }
    queueMicrotask(() => r.onsuccess?.())
    return r
  }
  ;(globalThis as { indexedDB?: unknown }).indexedDB = { open }
  return stores
}
const said = (p: Promise<unknown>) => p.then(() => 'read', (e: Error) => e.message)
const entry = { name: 'a', width: 1, height: 1, thumb: THUMB }
const designText = encodeDesign(read.doc)
const stores = fakeStore()
check('kept', await keepTemplate(entry, designText), 'kept')
check('listed, and read back', [(await listTemplates())?.map((t) => t.n), (await readTemplate(1)).text === designText], [[1], true])
check('removed, from both stores', [await removeTemplate(1), stores.text.size, await listTemplates()], [true, 0, []])
check('a template removed says so, and isn\'t called damaged', await said(readTemplate(1)), 'That template has gone.')
await keepTemplate(entry, designText)
check('its number isn\'t used again', (await listTemplates())?.map((t) => t.n), [2])
stores.meta.set(9, { ...entry, size: 1 })
check('listed, with no text: damaged, not gone', await said(readTemplate(9)), 'That template is damaged.')
stores.text.set(9, 'not a design')
check('text that isn\'t a design: damaged', await said(readTemplate(9)), 'That template is damaged.')
stores.text.set(9, { not: 'text' })
check('not even text: damaged', await said(readTemplate(9)), 'That template is damaged.')
stores.text.set(9, designText + ' '.repeat(MAX_DESIGN_FILE_BYTES))
check('too long to be one: damaged', await said(readTemplate(9)), 'That template is damaged.')
stores.text.set(9, designText.replace(/"version":\d+/, '"version":99'))
check('from a newer build: says so, and isn\'t called damaged', (await said(readTemplate(9))).includes('newer BirB Tag'), true)
stores.text.delete(9)
stores.meta.delete(9)
for (let i = 3; i <= TEMPLATES_KEPT + 1; i++) stores.meta.set(i, { ...entry, size: 1 })
check('at the bound: full, and nothing written', [await keepTemplate(entry, designText), stores.meta.size, stores.text.size], ['full', TEMPLATES_KEPT + 1, 1])

console.log('10. No IndexedDB')
delete (globalThis as { indexedDB?: unknown }).indexedDB
const meta = { name: 'a', width: 1, height: 1, thumb: THUMB }
check('keeps nothing', await keepTemplate(meta, 'x'), 'failed')
check('can\'t list', await listTemplates(), null)
check('reads nothing, and says so', await said(readTemplate(1)), "This browser couldn't read that template.")
check('removes nothing', await removeTemplate(1), false)

console.log('11. A browser that never answers')
;(globalThis as { indexedDB?: unknown }).indexedDB = { open: () => ({}) }
check('can\'t list, and doesn\'t wait for ever', await listTemplates(), null)
check('keeps nothing', await keepTemplate(meta, 'x'), 'failed')
check('reads nothing', await said(readTemplate(1)), "This browser couldn't read that template.")
check('removes nothing', await removeTemplate(1), false)

console.log('12. A transaction that never finishes')
fakeStore(true)
check('keeps nothing, and doesn\'t wait for ever', await keepTemplate(meta, 'x'), 'failed')

console.log('13. Passing one on (lib/files.ts)')
const KIND = { description: 'x', mime: 'application/json', ext: '.birb' }
let tried: string[] = []
let wrote: unknown[] = []
const dialog = async () => {
  tried.push('dialog')
  return { name: 'chosen.birb', createWritable: async () => ({ write: async (b: Blob) => void wrote.push(await b.text()), close: async () => {} }) }
}
let sharing: () => Promise<void> = async () => {}
Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => { tried.push('canShare'); return true } })
Object.defineProperty(navigator, 'share', { configurable: true, value: () => { tried.push('share'); return sharing() } })
;(globalThis as { window?: unknown }).window = { showSaveFilePicker: dialog }
check('with a save dialog, that way, whatever canShare says', [await passOnFile('x.birb', KIND, async () => 'text'), tried, wrote], ['chosen.birb', ['dialog'], ['text']])
wrote = []
check('called off once the dialog\'s answered: nothing written', [await passOnFile('x.birb', KIND, async () => null), wrote], [null, []])
tried = []
;(globalThis as { window?: unknown }).window = {}
check('without one, the share sheet', [await passOnFile('x.birb', KIND, async () => 'text'), tried], [null, ['canShare', 'share']])
sharing = async () => { throw new DOMException('Cancelled.', 'AbortError') }
check('cancelled there: nothing to say', await passOnFile('x.birb', KIND, async () => 'text'), null)

if (fail) { console.log(`\n${fail} FAILED`); process.exit(1) }
console.log('\nall passed')
