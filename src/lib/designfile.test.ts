import {
  DESIGN_EXT, DESIGN_FORMAT, DESIGN_VERSION, DESIGN_VERSION_LAYERS, DESIGN_VERSION_NO_QR, DESIGN_VERSION_QR, DesignFileError, MAX_DESIGN_FILE_BYTES, MAX_IMAGES, designFileBytes, designFileName,
  encodeDesign, encodeDraft, fromBase64, parseDesign, toBase64, type DesignDoc, type DesignImage, type DesignRender,
} from './designfile.ts'
import { DEFAULT_ADJUST, DITHER_MODES } from './image.ts'
import { ZOOM_MIN } from './photofit.ts'
import {
  FONTS, ICON_PATH_MAX, ICON_SIZE, MAX_DRAWING_LAYERS, MAX_ICONS, MAX_QR, changeIcon, clearSpot, fitIcon, iconBox, newIcon,
  type FileStack, type IconDrawing, type IconItem, type QrItem,
} from './compose.ts'
import { exifOrientation, stripImageMetadata } from './imagemeta.ts'
import { crc32 } from './protocol.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}
const throws = (label: string, fn: () => unknown, match: RegExp) => {
  try { fn(); check(`${label} (threw)`, 'no throw', 'DesignFileError') }
  catch (e) { check(label, e instanceof DesignFileError && match.test((e as Error).message), true) }
}
/** Bytes by length and content, so designs compare without dumping every byte. */
const digest = (b: Uint8Array) => `${b.length}:${b.reduce((h, v) => (h * 31 + v) >>> 0, 7)}`
/** A design as it should come back: text boxes, QR codes and icons get fresh ids, and bytes are new arrays. */
const comparable = (d: DesignDoc) => ({
  ...d,
  boxes: d.boxes.map(({ id: _id, ...b }) => b),
  qrs: d.qrs.map(({ id: _id, ...q }) => q),
  ...(d.icons ? { icons: d.icons.map(({ id: _id, ...it }) => it) } : {}),
  images: d.images.map((im) => ({ ...im, bytes: digest(im.bytes) })),
})

const bytesOf = (n: number, seed: number) => Uint8Array.from({ length: n }, (_, i) => (i * 131 + seed) & 0xff)
const photoBytes = bytesOf(70_001, 7)
const catFit = { zoom: 1.75, rotate: -32.5, x: 14.25, y: -40 }
/** Bottom to top. */
const IMAGES: DesignImage[] = [
  { type: 'image/png', name: 'cat.png', bytes: photoBytes, fit: catFit },
  { type: 'image/jpeg', name: 'sky.jpg', bytes: bytesOf(3_000, 11), fit: { zoom: 0.6, rotate: 90, x: -20, y: 12.5 } },
  { type: 'image/webp', name: 'logo.webp', bytes: bytesOf(512, 3), fit: { zoom: 0.35, rotate: 0, x: 0, y: 0 } },
]
/** Bottom to top. */
const QRS: QrItem[] = [
  { id: 'q1', text: 'https://birbtag.com/#Kitchen-Tag', ecc: 'M', scale: 4, margin: 4, dark: 'black', light: 'white', x: 18, y: 120 },
  { id: 'q2', text: 'Wi-Fi: Birbs\nPassword: café ☕', ecc: 'H', scale: 2, margin: 2, dark: 'red', light: 'yellow', x: 0, y: 290 },
]
const doc: DesignDoc = {
  name: 'Kitchen door',
  panel: '2.6',
  orientation: 'portrait',
  images: IMAGES.slice(0, 1),
  background: 'yellow',
  strokes: [
    { tool: 'pen', ink: 'red', w: 7, pts: [[1.25, 2.5], [3.125, 4], [10, 12.75]] },
    { tool: 'rect', ink: 'black', w: 2, pts: [[5, 5], [60, 40]] },
  ],
  boxes: [
    { id: 'a', text: 'Hello\nthere', x: 12, y: 30, ink: 'black', fill: 'white', size: 40, bold: false, font: FONTS[2].css, outline: null, outlineW: 2, scale: 3, align: 0 },
    { id: 'b', text: '{tempF}°F', x: 20, y: 200, ink: 'red', fill: null, size: 44, bold: true, font: FONTS[1].css, outline: null, outlineW: 2, scale: 4, align: 2 },
  ],
  qrs: [],
  adjust: { ...DEFAULT_ADJUST, mode: DITHER_MODES[3].mode, palette: 'ideal', exposure: 1.3, gamut: 0.4, serpentine: false },
  periodMin: 60,
}

console.log('1. Base64')
check('round trip, every byte value', Array.from(fromBase64(toBase64(Uint8Array.from({ length: 256 }, (_, i) => i)))),
      Array.from({ length: 256 }, (_, i) => i))
check('round trip, bigger than one chunk', fromBase64(toBase64(photoBytes)).every((v, i) => v === photoBytes[i]), true)

console.log('\n2. Round trip')
const text = encodeDesign(doc, new Date('2026-09-26T12:00:00Z'))
const j = JSON.parse(text)
check('format and version: 2 with no QR codes, so builds from before them still open it', [j.format, j.version, 'qr' in j],
      [DESIGN_FORMAT, DESIGN_VERSION_NO_QR, false])
check('version 5 with icons, 4 with layers, 3 with QR codes in the usual order, and 2 without',
  [DESIGN_VERSION, DESIGN_VERSION_LAYERS, DESIGN_VERSION_QR, DESIGN_VERSION_NO_QR], [5, 4, 3, 2])
check('display size recorded', j.display, { width: 184, height: 360 })
{
  // The screen it's for is its display size: the 2.9" tag's, either way up.
  const big = JSON.parse(encodeDesign({ ...doc, panel: '2.9' }))
  check('a 2.9" design: 168 x 384, and no field of its own', [big.display, 'panel' in big, 'screen' in big], [{ width: 168, height: 384 }, false, false])
  check('...reads back as the 2.9"', parseDesign(JSON.stringify(big)).doc.panel, '2.9')
  const land = JSON.parse(encodeDesign({ ...doc, panel: '2.9', orientation: 'landscape-flipped' }))
  check('landscape: 384 x 168, still the 2.9"', [land.display, parseDesign(JSON.stringify(land)).doc.panel], [{ width: 384, height: 168 }, '2.9'])
  check('the 2.6" reads back as the 2.6"', parseDesign(text).doc.panel, '2.6')
  const noSize = { ...j, display: undefined }
  const oddSize = { ...j, display: { width: 999, height: 3 } }
  check('no size or an odd one: the 2.6", as every file before the 2.9"',
        [noSize, oddSize].map((f) => parseDesign(JSON.stringify(f)).doc.panel), ['2.6', '2.6'])
  const turned = { ...j, display: { width: 384, height: 168 } }        // says portrait, sized landscape
  const lost = { ...j, orientation: 'sideways', display: { width: 384, height: 168 } }
  check('a 2.9" size either way round is the 2.9", whatever the orientation says',
        [turned, lost].map((f) => parseDesign(JSON.stringify(f)).doc.panel), ['2.9', '2.9'])
  // The 4.2": 400 x 300 its own way up (rot 0, 'portrait' by key).
  const wide = JSON.parse(encodeDesign({ ...doc, panel: '4.2' }))
  check('a 4.2" design: 400 x 300 at rot 0, read back as the 4.2"', [wide.display, wide.orientation, parseDesign(JSON.stringify(wide)).doc.panel],
        [{ width: 400, height: 300 }, 'portrait', '4.2'])
  const upright = JSON.parse(encodeDesign({ ...doc, panel: '4.2', orientation: 'landscape' }))
  check('...turned to portrait (rot 1): 300 x 400, still the 4.2"', [upright.display, parseDesign(JSON.stringify(upright)).doc.panel], [{ width: 300, height: 400 }, '4.2'])
  // No orientation: its size says which shape.
  const noWay = (display: { width: number; height: number }) => parseDesign(JSON.stringify({ ...j, orientation: undefined, display }))
  const tall42 = noWay({ width: 300, height: 400 }), flat42 = noWay({ width: 400, height: 300 }), flat26 = noWay({ width: 360, height: 184 })
  check('no orientation, 300 x 400: the 4.2" turned to portrait (rot 1), and it says so by shape',
        [tall42.doc.panel, tall42.doc.orientation, tall42.warnings.includes("It didn't say which way up it was made, so it's treated as portrait.")], ['4.2', 'landscape', true])
  check('...400 x 300: the 4.2" as it is (rot 0), landscape', [flat42.doc.orientation, flat42.warnings.includes("It didn't say which way up it was made, so it's treated as landscape.")],
        ['portrait', true])
  check('...360 x 184: the 2.6" turned (rot 1), landscape', [flat26.doc.panel, flat26.doc.orientation], ['2.6', 'landscape'])
  check('a size no screen here has: the 2.6", with a note', parseDesign(JSON.stringify(oddSize)).warnings
    .includes("It was made for a 999 × 3 screen, which this page doesn't know, so it's treated as for the 2.6-inch one."), true)
  check('...and no note for a file with no size at all', parseDesign(JSON.stringify(noSize)).warnings.some((w) => /doesn't know/.test(w)), false)
}
check('background ink saved by name', j.background, 'yellow')
check('images saved with where they sit', j.images.map((im: { type: string; name: string; fit: unknown }) => [im.type, im.name, im.fit]),
      [['image/png', 'cat.png', catFit]])
check('dither saved by name', j.look.dither, DITHER_MODES[3].key)
check('font saved by name', j.text.map((b: { font: string }) => b.font), [FONTS[2].label, FONTS[1].label])
for (const n of [0, 1, 3]) {
  const d = { ...doc, images: IMAGES.slice(0, n) }
  const back = parseDesign(encodeDesign(d))
  check(`${n} image${n === 1 ? '' : 's'}: same design, no warnings`, [comparable(back.doc), back.warnings], [comparable(d), []])
}
{
  const back = parseDesign(encodeDesign({ ...doc, images: IMAGES })).doc
  check('images keep their order, bottom to top', back.images.map((im) => im.name), ['cat.png', 'sky.jpg', 'logo.webp'])
  check('...and each its own place', back.images.map((im) => im.fit), IMAGES.map((im) => im.fit))
  check('image bytes intact', back.images[0].bytes.length === photoBytes.length && back.images[0].bytes.every((v, i) => v === photoBytes[i]), true)
  check('text boxes get fresh, distinct ids', new Set(back.boxes.map((b) => b.id)).size === 2 && back.boxes[0].id !== 'a', true)
}
check('the same design encodes to the same text',
      encodeDesign({ ...doc, images: IMAGES }, new Date(0)) === encodeDesign({ ...doc, images: IMAGES.map((im) => ({ ...im })) }, new Date(0)), true)
{
  const utf8 = (t: string) => new TextEncoder().encode(t).length
  const named = { ...doc, name: 'Café ☕ 日本', images: IMAGES.map((im, i) => ({ ...im, name: `ünï-${i}.png` })) }
  check('designFileBytes is the size of the text, without making it',
        [0, 1, 3].map((n) => designFileBytes({ ...named, images: named.images.slice(0, n) }, new Date(0))),
        [0, 1, 3].map((n) => utf8(encodeDesign({ ...named, images: named.images.slice(0, n) }, new Date(0)))))
}
check('every dither mode survives', DITHER_MODES.map((m) => parseDesign(encodeDesign({ ...doc, adjust: { ...doc.adjust, mode: m.mode } })).doc.adjust.mode),
      DITHER_MODES.map((m) => m.mode))
check('no live period', parseDesign(encodeDesign({ ...doc, periodMin: null })).doc.periodMin, null)
check('every palette survives', ['ideal', 'm42', 'm397', 'tag'].map((k) => parseDesign(encodeDesign({ ...doc, adjust: { ...doc.adjust, palette: k as 'ideal' } })).doc.adjust.palette),
      ['ideal', 'm42', 'm397', 'tag'])
for (const k of ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty']) {
  const r = parseDesign(JSON.stringify({ ...j, look: { ...j.look, palette: k } }))
  check(`palette "${k}" is not a palette`, [r.doc.adjust.palette, r.warnings.length], [DEFAULT_ADJUST.palette, 1])
}

console.log('\n3. The editor\'s draft keeps images beside the text')
{
  const { images: _images, ...rest } = { ...doc, images: IMAGES }
  const keyed = IMAGES.map((im, i) => ({ type: im.type, name: im.name, key: `k${i}`, fit: im.fit }))
  const draft = encodeDraft(rest, keyed, new Date(0))
  const j2 = JSON.parse(draft)
  check('no bytes in the draft, only each image\'s key', j2.images.map((im: { key: string; data?: string }) => [im.key, im.data]),
        [['k0', undefined], ['k1', undefined], ['k2', undefined]])
  check('the same design gives the same draft (an unchanged one isn\'t written again)',
        encodeDraft({ ...rest }, keyed.map((im) => ({ ...im })), new Date(0)), draft)
  const stored = new Map(IMAGES.map((im, i) => [`k${i}`, im.bytes]))
  const back = parseDesign(draft, { stored: (k) => stored.get(k) ?? null })
  check('read back with its images, in order, keys kept', [back.doc.images.map((im) => [im.name, im.key, digest(im.bytes)]), back.warnings],
        [IMAGES.map((im, i) => [im.name, `k${i}`, digest(im.bytes)]), []])
  check('...everything else as saved', comparable({ ...back.doc, images: [] }), comparable({ ...doc, images: [] }))
  const gone = parseDesign(draft, { stored: (k) => (k === 'k1' ? null : stored.get(k) ?? null) })
  check('a missing image record is left out, with a note', [gone.doc.images.map((im) => im.name), gone.warnings],
        [['cat.png', 'logo.webp'], ["An image in it couldn't be read, so it was left out."]])
  check('a design file can\'t point at stored images', parseDesign(draft).doc.images, [])
}

console.log('\n4. Version 1 files open as they looked')
/** A file as version 1 wrote it: one photo, and a background that was either that photo or a plain ink. */
const v1 = (o: Record<string, unknown> = {}) => {
  const { images: _images, ...rest } = JSON.parse(encodeDesign({ ...doc, images: [] }))
  return JSON.stringify({
    ...rest, version: 1, background: 'photo', plainInk: 'yellow',
    photo: { type: 'image/png', name: 'cat.png', data: toBase64(photoBytes) }, photoFit: catFit, ...o,
  })
}
{
  const r = parseDesign(v1())
  check('a photo background becomes one image, where it sat', [r.doc.images.length, r.doc.images[0]?.name, r.doc.images[0]?.fit, r.warnings],
        [1, 'cat.png', catFit, []])
  check('...its bytes intact', r.doc.images[0] && digest(r.doc.images[0].bytes), digest(photoBytes))
  check('...over the ink it had behind it', r.doc.background, 'yellow')
  check('...and everything else as before', comparable({ ...r.doc, images: [] }), comparable({ ...doc, images: [] }))
}
check('a plain background leaves its unused photo out, quietly', (() => {
  const r = parseDesign(v1({ background: 'plain' }))
  return [r.doc.images, r.doc.background, r.warnings, r.setAside]
})(), [[], 'yellow', [], null])
check('...or hands it back as set aside, when asked (the draft offers it back)', (() => {
  const r = parseDesign(v1({ background: 'plain' }), { setAside: true })
  return [r.doc.images, r.setAside && [r.setAside.name, digest(r.setAside.bytes), r.setAside.fit]]
})(), [[], ['cat.png', digest(photoBytes), catFit]])
check('a photo that shows is never set aside', parseDesign(v1(), { setAside: true }).setAside, null)
check('a file from before the photo controls opens as crop-to-fill, over white as it was', (() => {
  const { photoFit: _f, ...old } = JSON.parse(v1())
  const r = parseDesign(JSON.stringify(old)).doc
  return [r.images[0]?.fit, r.background]
})(), [{ zoom: 1, rotate: 0, x: 0, y: 0 }, 'white'])
check('a photo covering the screen had white behind it, whatever the ink', parseDesign(v1({ photoFit: { zoom: 1, rotate: 0, x: 0, y: 0 } })).doc.background, 'white')
check('its photo fit is clamped and normalised',
      parseDesign(v1({ photoFit: { zoom: 99, rotate: 270, x: 1e9, y: 'up' } })).doc.images[0]?.fit, { zoom: 8, rotate: -90, x: 4000, y: 0 })
check('an old colour-test background opens without it, with a note', (() => {
  const r = parseDesign(v1({ photo: 'test' }))
  return [r.doc.images, r.warnings.length]
})(), [[], 1])
check('a photo background with no photo chosen is just the ink', (() => {
  const r = parseDesign(v1({ photo: null }))
  return [r.doc.images, r.doc.background, r.warnings]
})(), [[], 'yellow', []])
check('its photo over the size limit is dropped, with a note', (() => {
  const r = parseDesign(v1(), { maxPhotoBytes: 1000 })
  return [r.doc.images, r.warnings]
})(), [[], ["The photo in it couldn't be read, so it was left out."]])
check('its broken base64 is dropped, with a note', (() => {
  const r = parseDesign(v1({ photo: { type: 'image/png', name: 'x', data: '!!!not base64' } }))
  return [r.doc.images, r.warnings.length]
})(), [[], 1])

console.log('\n5. QR codes (version 3)')
for (const n of [0, 2]) {
  const d = { ...doc, qrs: QRS.slice(0, n) }
  const saved = encodeDesign(d)
  const back = parseDesign(saved)
  check(`${n} QR codes: same design, no warnings, saved as version ${n ? 3 : 2}`,
        [comparable(back.doc), back.warnings, JSON.parse(saved).version], [comparable(d), [], n ? 3 : 2])
}
/** The test design as version 3 writes it, so the `qr` put in it below is read. */
const j3 = JSON.parse(encodeDesign({ ...doc, qrs: QRS }))
{
  check('saved as `qr`, in order, without ids', j3.qr, QRS.map(({ id: _id, ...q }) => q))
  const back = parseDesign(JSON.stringify(j3)).doc
  check('QR codes get fresh, distinct ids', new Set(back.qrs.map((q) => q.id)).size === 2 && !back.qrs.some((q) => q.id === 'q1'), true)
  const { images: _images, ...rest } = { ...doc, qrs: QRS }
  const draft = parseDesign(encodeDraft(rest, [], new Date(0)))
  check('the editor\'s draft keeps them too', [comparable(draft.doc).qrs, draft.warnings], [comparable({ ...doc, qrs: QRS }).qrs, []])
  check('...and is version 3 only while it has some', [JSON.parse(encodeDraft(rest, [], new Date(0))).version,
    JSON.parse(encodeDraft({ ...rest, qrs: [] }, [], new Date(0))).version], [3, 2])
}
{
  const good = { text: 'https://birbtag.com', ecc: 'M', scale: 4, margin: 4, dark: 'black', light: 'white', x: 10, y: 10 }
  const r = parseDesign(JSON.stringify({
    ...j3, qr: [
      good,
      'nonsense',
      { ...good, text: 42 },
      { ...good, text: '   ' },
      { ...good, text: 'x'.repeat(301) },
      { ...good, text: 'é'.repeat(151) },                  // 302 bytes of UTF-8 in 151 characters
      { ...good, text: 'x'.repeat(251), ecc: 'H' },        // too big at H for the 2.6", fine on the 4.2": kept
      { ...good, text: 'half a pair \ud83d' },
      { ...good, text: 'odd', ecc: 'X', scale: 99, margin: 0, dark: 'yellow', light: 'black', x: 1e9, y: 'up' },
      { ...good, text: 'round', scale: 2.6, x: 3.4 },
    ],
  }))
  check('codes with no code dropped, the rest kept in order (one only the 4.2" holds too)', r.doc.qrs.map((q) => q.text.slice(0, 20)),
        ['https://birbtag.com', 'x'.repeat(20), 'odd', 'round'])
  check('odd settings set to what the editor can make', (({ id: _id, ...q }) => q)(r.doc.qrs[2]),
        { text: 'odd', ecc: 'M', scale: 12, margin: 1, dark: 'black', light: 'white', x: 4000, y: 0 })
  check('...and sizes and places made whole', [r.doc.qrs[3].scale, r.doc.qrs[3].x], [3, 3])
  check('one note for the dropped, one for the adjusted', r.warnings,
        ["6 QR codes in it couldn't be read, so they were left out.", "2 QR codes in it had settings this editor can't make, so they were adjusted."])
}
{
  // The margins: 1 to 4. A saved code keeps its own, whatever a new one starts with.
  const good = { text: 'https://birbtag.com', ecc: 'M', scale: 4, margin: 4, dark: 'black', light: 'white', x: 10, y: 10 }
  const read = (...margins: unknown[]) => parseDesign(JSON.stringify({ ...j3, qr: margins.map((margin) => ({ ...good, margin })) }))
  const fine = read(1, 2, 3, 4)
  check('margins 1 to 4 kept as saved, with no note', [fine.doc.qrs.map((q) => q.margin), fine.warnings], [[1, 2, 3, 4], []])
  const one = { ...doc, qrs: [{ ...QRS[0], margin: 1 }] }
  const back = parseDesign(encodeDesign(one))
  check('margin 1 saved and opened: the same design, no warnings, still version 3',
        [comparable(back.doc), back.warnings, JSON.parse(encodeDesign(one)).version], [comparable(one), [], 3])
  const { images: _images, ...rest } = one
  const draft = parseDesign(encodeDraft(rest, [], new Date(0)))
  check('...the editor\'s draft too', [comparable(draft.doc).qrs, draft.warnings], [comparable(one).qrs, []])
  const note = ["A QR code in it had settings this editor can't make, so it was adjusted."]
  for (const [margin, to] of [[0, 1], [5, 4]]) {
    const r = read(margin)
    check(`margin ${margin}: set to ${to}, with the note`, [r.doc.qrs[0].margin, r.warnings], [to, note])
  }
  const odd = read('wide')
  check('a margin that isn\'t a number: what a new code starts with, with the note', [odd.doc.qrs[0].margin, odd.warnings], [2, note])
}
check(`more than ${MAX_QR} QR codes: the first ${MAX_QR} kept, with a note`, (() => {
  const many = Array.from({ length: MAX_QR + 2 }, (_, i) => ({ ...JSON.parse(encodeDesign({ ...doc, qrs: QRS })).qr[0], text: `code ${i}` }))
  const r = parseDesign(JSON.stringify({ ...j3, qr: many }))
  return [r.doc.qrs.map((q) => q.text), r.warnings]
})(), [Array.from({ length: MAX_QR }, (_, i) => `code ${i}`), [`A design holds ${MAX_QR} QR codes at most, so the last 2 were left out.`]])
check(`a broken one doesn't cost a good one its place under the cap of ${MAX_QR}`, (() => {
  const good = JSON.parse(encodeDesign({ ...doc, qrs: QRS })).qr[0]
  const r = parseDesign(JSON.stringify({ ...j3, qr: [{ ...good, text: '' }, ...Array.from({ length: MAX_QR }, (_, i) => ({ ...good, text: `code ${i}` }))] }))
  return [r.doc.qrs.length, r.warnings]
})(), [MAX_QR, ["A QR code in it couldn't be read, so it was left out."]])
check('QR codes that aren\'t a list are reported', (() => {
  const r = parseDesign(JSON.stringify({ ...j3, qr: { 0: QRS[0] } }))
  return [r.doc.qrs, r.warnings]
})(), [[], ["Its QR codes couldn't be read, so they were left out."]])
check('past the cap none is made: a file of a great many codes reads at once, and says so', (() => {
  const all = Array.from({ length: 200_000 }, (_, i) => ({ text: String(1_000_000 + i) }))
  const t0 = performance.now()
  const r = parseDesign(JSON.stringify({ ...j3, qr: all }))
  return [r.doc.qrs.length, r.warnings[0], performance.now() - t0 < 5000]
})(), [MAX_QR, `A design holds ${MAX_QR} QR codes at most, so the last ${200_000 - MAX_QR} were left out.`, true])
check('no QR codes at all is fine', parseDesign(JSON.stringify({ ...j3, qr: undefined })).doc.qrs, [])
{
  // Version 2: as it was saved, which had no QR codes.
  const v2 = JSON.parse(encodeDesign({ ...doc, images: IMAGES }))
  const r = parseDesign(JSON.stringify(v2))
  check('a version 2 file opens as it was, with no QR codes', [v2.version, comparable(r.doc), r.warnings], [2, comparable({ ...doc, images: IMAGES }), []])
  check('...and a `qr` in one is not read (they came with version 3)', parseDesign(JSON.stringify({ ...v2, qr: j3.qr })).doc.qrs, [])
  check('a version 1 file opens with no QR codes', parseDesign(v1()).doc.qrs, [])
}

console.log('\n5b. Layers: version 4')
{
  const at = new Date('2026-11-04T12:00:00Z')
  const withQr: DesignDoc = { ...doc, images: IMAGES, qrs: QRS }
  // The same design without layers: the keys version 4 adds must not be there, nor shift the rest.
  const usual = JSON.parse(encodeDesign(doc, at)), coded = JSON.parse(encodeDesign(withQr, at))
  check('the usual order: no stack, and no stroke has a layer', ['stack' in usual, usual.strokes.some((s: object) => 'layer' in s)], [false, false])
  check('...version 2, or 3 with QR codes', [usual.version, coded.version], [2, 3])
  check('...its keys in the order they\'ve always been in', Object.keys(coded),
        ['format', 'version', 'app', 'savedAt', 'name', 'orientation', 'display', 'background', 'images', 'strokes', 'text', 'qr', 'look', 'live'])
  check('...and null is the same as no stack', encodeDesign({ ...doc, stack: null }, at), encodeDesign(doc, at))
  check('...as is one that only says the usual order', encodeDesign({ ...doc, stack: [['image', 0], ['drawing', 0], ['text', 0], ['text', 1]] }, at), encodeDesign(doc, at))
  check('...and re-saves to the byte', encodeDesign(parseDesign(encodeDesign(withQr, at)).doc, at), encodeDesign(withQr, at))

  const stack: FileStack = [['image', 0], ['drawing', 0], ['text', 1], ['image', 1], ['qr', 0], ['drawing', 1], ['image', 2], ['qr', 1], ['text', 0]]
  const strokes = [doc.strokes[0], { ...doc.strokes[1], layer: 1 }]
  const { adjust, periodMin, ...head } = doc
  const v4: DesignDoc = { ...head, images: IMAGES, qrs: QRS, strokes, stack, adjust, periodMin }
  const out = encodeDesign(v4, at), jv = JSON.parse(out)
  check('an order out of the usual: version 4, with its stack', [jv.version, jv.stack], [DESIGN_VERSION_LAYERS, stack])
  check('...a stroke\'s layer saved only when it isn\'t 0', jv.strokes.map((s: { layer?: number }) => s.layer ?? null), [null, 1])
  const back = parseDesign(out)
  check('...reads back whole, with no warnings', [comparable(back.doc), back.warnings], [comparable(v4), []])
  check('...and re-saves to the byte', encodeDesign(back.doc, at), out)
  check('designFileBytes still agrees with the text', designFileBytes(v4, at), new TextEncoder().encode(out).length)
  const { images: _images, ...rest } = v4
  const draft = encodeDraft(rest, [], at)
  check('the editor\'s draft keeps the stack and layers', [JSON.parse(draft).version, JSON.parse(draft).stack, JSON.parse(draft).strokes[1].layer], [DESIGN_VERSION_LAYERS, stack, 1])
  const stored = IMAGES.map((im, i) => ({ type: im.type, name: im.name, key: `k${i}`, fit: im.fit }))
  const opened = parseDesign(encodeDraft(rest, stored, at), { stored: (k) => IMAGES[Number(k.slice(1))].bytes })
  check('...and opens with them', [opened.doc.stack, opened.doc.strokes[1].layer, opened.warnings], [stack, 1, []])

  check('two drawing layers are version 4 by themselves', JSON.parse(encodeDesign({ ...doc, strokes }, at)).version, DESIGN_VERSION_LAYERS)
  const lone = JSON.parse(encodeDesign({ ...doc, strokes: strokes.map((s) => ({ ...s, layer: 3 })) }, at))
  check('one drawing layer in the usual order is just the drawing, whatever its number: version 2, no layer key',
        [lone.version, lone.strokes.some((s: object) => 'layer' in s)], [DESIGN_VERSION_NO_QR, false])
  const under = JSON.parse(encodeDesign({ ...doc, strokes: strokes.map((s) => ({ ...s, layer: 3 })), stack: [['drawing', 3], ['image', 0]] }, at))
  check('...under an image it keeps its number, which the stack names', [under.version, under.strokes[0].layer, under.stack], [DESIGN_VERSION_LAYERS, 3, [['drawing', 3], ['image', 0]]])

  // Ignored before version 4, as `qr` is before 3.
  check('a stack in an older file isn\'t read', parseDesign(JSON.stringify({ ...coded, stack: [['text', 0], ['image', 0]] })).doc.stack, undefined)
  check('...nor a stroke\'s layer', parseDesign(JSON.stringify({ ...coded, strokes: [{ ...coded.strokes[0], layer: 2 }] })).doc.strokes[0].layer, undefined)
  const read = (s: unknown, more: object = {}) => parseDesign(JSON.stringify({ ...jv, stack: s, ...more }))
  check('the usual order in a file comes back as none', read([['image', 0], ['image', 1], ['image', 2], ['drawing', 0], ['qr', 0], ['qr', 1], ['text', 0], ['text', 1]], { strokes: usual.strokes }).doc.stack, undefined)
  check('...and so does none', read(undefined).doc.stack, undefined)
  const note = ["Some of its layers couldn't be read, so they're where they usually go."]
  const junk = read([['text', 0], ['image', 0], ['sticker', 0], ['image', 99], ['image', 1.5], ['image', -1], ['image', '1'], 'text', ['text'], ['text', 0], ['drawing', MAX_DRAWING_LAYERS], null])
  check('junk dropped with one note: kinds, places, halves, repeats', [junk.doc.stack, junk.warnings], [[['text', 0], ['image', 0]], note])
  check('a stack that isn\'t a list is reported', [read({ 0: 1 }).doc.stack, read({ 0: 1 }).warnings], [undefined, ["Its layers couldn't be read, so they're in the usual order."]])
  check('an entry for a drawing layer nothing is on goes quietly', [read([['text', 0], ['drawing', 5], ['image', 0]]).doc.stack, read([['text', 0], ['drawing', 5], ['image', 0]]).warnings],
        [[['text', 0], ['image', 0]], []])

  // A dropped entry mustn't shift what comes after it.
  const shifted = parseDesign(JSON.stringify({
    ...jv,
    images: [jv.images[0], { type: 'text/html', data: 'AAAA' }, jv.images[2]],
    text: ['nonsense', jv.text[0], jv.text[1]],
    qr: [{ ...jv.qr[0], text: '' }, jv.qr[1]],
    stack: [['image', 2], ['image', 1], ['text', 2], ['qr', 1], ['qr', 0], ['text', 0], ['image', 0], ['text', 1]],
  }))
  check('a dropped image, text box or code doesn\'t shift the rest', shifted.doc.stack, [['image', 1], ['text', 1], ['qr', 0], ['image', 0], ['text', 0]])
  check('...which have their own notes', shifted.warnings.length, 3)
  const tooMany = parseDesign(JSON.stringify({ ...jv, images: Array.from({ length: MAX_IMAGES + 1 }, () => jv.images[0]), stack: [['image', MAX_IMAGES], ['text', 0], ['image', 0]] }))
  check('an image past the cap is dropped from the stack too', tooMany.doc.stack, [['text', 0], ['image', 0]])

  const layered = (layer: unknown) => read(undefined, { strokes: [{ ...usual.strokes[0], layer }] })
  check(`a layer of 0 to ${MAX_DRAWING_LAYERS - 1} is read, and 0 is no layer at all`,
        [layered(MAX_DRAWING_LAYERS - 1).doc.strokes[0].layer, 'layer' in layered(0).doc.strokes[0], layered(0).warnings], [MAX_DRAWING_LAYERS - 1, false, []])
  check('one this editor can\'t make is the first, with a note', [MAX_DRAWING_LAYERS, -1, 1.5, 'top'].map((l) => [layered(l).doc.strokes[0].layer ?? 0, layered(l).warnings]),
        [MAX_DRAWING_LAYERS, -1, 1.5, 'top'].map(() => [0, ["1 drawn line had a layer this editor can't make, so it's on the first."]]))
}

console.log('\n5c. Overlay: an image\'s blend (version 4)')
{
  const at = new Date('2026-11-04T12:00:00Z')
  const [first, second] = IMAGES
  const plain: DesignDoc = { ...doc, images: [first, second] }
  const blended: DesignDoc = { ...plain, images: [first, { ...second, blend: 'white' }] }
  const jp = JSON.parse(encodeDesign(plain, at)), jb = JSON.parse(encodeDesign(blended, at))
  check('Normal is not written at all, nor does it raise the version', [encodeDesign(plain, at).includes('"blend"'), jp.version], [false, DESIGN_VERSION_NO_QR])
  check('a blend makes it version 4', jb.version, DESIGN_VERSION_LAYERS)
  check('...only on the image that has one', jb.images.map((im: { blend?: string }) => im.blend), [undefined, 'white'])
  check('...with its bytes as chosen: the whites are in the file', jb.images[1].data, jp.images[1].data)
  check('...and everything but the version and the blend as it was',
        { ...jb, version: 0, images: jb.images.map(({ blend: _b, ...im }: { blend?: string }) => im) }, { ...jp, version: 0 })
  const back = parseDesign(encodeDesign(blended, at))
  check('read back as it was, no warnings', [back.doc.images.map((im) => im.blend), back.warnings], [[undefined, 'white'], []])
  check('saved again, the same text', encodeDesign(back.doc, at), encodeDesign(blended, at))
  check('designFileBytes still counts it to the byte', designFileBytes(blended, at), new TextEncoder().encode(encodeDesign(blended, at)).length)
  const kept = new Map([['k', second.bytes]])
  const draft = encodeDraft(blended, [{ key: 'k', type: second.type, name: second.name, fit: second.fit, blend: 'white' }], new Date(0))
  check('the draft keeps it, and is version 4 too', [JSON.parse(draft).version, parseDesign(draft, { stored: (k) => kept.get(k) ?? null }).doc.images[0].blend], [DESIGN_VERSION_LAYERS, 'white'])
  check('a draft of a Normal image doesn\'t name one', encodeDraft(plain, [{ key: 'k', type: second.type, name: second.name, fit: second.fit }], new Date(0)).includes('"blend"'), false)
  const odd = parseDesign(JSON.stringify({ ...jb, images: [{ ...jb.images[0], blend: 'multiply' }, jb.images[1], { ...jb.images[1], blend: 7 }] }))
  check('one this editor can\'t make reads as Normal, with a warning', [odd.doc.images.map((im) => im.blend), odd.warnings],
        [[undefined, 'white', undefined], ["2 images had an overlay this editor can't make, so they're Normal."]])
  check('one image, said so', parseDesign(JSON.stringify({ ...jb, images: [{ ...jb.images[0], blend: 'cut' }] })).warnings, ["An image had an overlay this editor can't make, so it's Normal."])
  check('a dropped image doesn\'t pass its blend on', parseDesign(JSON.stringify({ ...jb, images: [{ ...jb.images[1], data: '!!!' }, jb.images[0]] })).doc.images.map((im) => im.blend), [undefined])
  check('before version 4 it isn\'t read', (() => {
    const r = parseDesign(JSON.stringify({ ...jb, version: 3 }))
    return [r.doc.images.map((im) => im.blend), r.warnings]
  })(), [[undefined, undefined], []])
  check('a build that only reads to version 3 refuses it: it\'s version 4, not an older one', jb.version > DESIGN_VERSION_QR, true)
  check('a blend and QR codes: still version 4', JSON.parse(encodeDesign({ ...blended, qrs: [{ id: 'q', text: 'x', ecc: 'M', scale: 3, margin: 2, dark: 'black', light: 'white', x: 0, y: 0 }] }, at)).version, DESIGN_VERSION_LAYERS)
}

console.log('\n6. Not a design')
throws('not JSON', () => parseDesign('\x89PNG...'), /isn't a BirB Tag design/)
throws('other JSON', () => parseDesign('{"hello":1}'), /isn't a BirB Tag design/)
throws('a JSON array', () => parseDesign('[1,2]'), /isn't a BirB Tag design/)
throws('no version', () => parseDesign(JSON.stringify({ format: DESIGN_FORMAT })), /damaged/)
throws('newer version', () => parseDesign(JSON.stringify({ ...j, version: DESIGN_VERSION + 1 })), /newer BirB Tag/)

console.log('\n7. Damaged or odd contents are cleaned up')
const odd = parseDesign(JSON.stringify({
  format: DESIGN_FORMAT, version: 1, name: 'x\u0000y‮',
  orientation: 'sideways', background: 'photo', plainInk: 'purple',
  photo: { type: 'text/html', data: 'AAAA' },
  strokes: [
    { tool: 'pen', ink: 'red', width: 99, points: [[1, 2], [NaN, 3], [5e9, -5e9]] },
    { tool: 'spray', ink: 'red', width: 3, points: [[1, 1]] },
    { tool: 'line', ink: 'red', width: 3, points: [] },
    { tool: 'line', ink: 'black', width: 0, points: [[0, 0], [1, 1], [2, 2]] },
    'nonsense',
  ],
  text: [
    { text: 'ok', x: 1.6, y: 'a', ink: 'green', fill: 'blue', size: 999, bold: 'yes', font: 'Wingdings', scale: 0.2, align: 7 },
    { text: 42 },
  ],
  look: { dither: 'crayon', palette: 'rainbow', exposure: 99, saturation: -1, shadows: 2, serpentine: 1 },
  live: { periodMin: 99999 },
}))
check('name loses control characters', odd.doc.name, 'xy')
check('unknown orientation -> portrait, the default', odd.doc.orientation, 'portrait')
check('...and it says so', odd.warnings.includes("It didn't say which way up it was made, so it's treated as portrait."), true)
check('unknown ink -> white background', odd.doc.background, 'white')
check('non-image photo dropped', odd.doc.images, [])
check('pen kept, clamped, NaN point dropped', odd.doc.strokes[0], { tool: 'pen', ink: 'red', w: 24, pts: [[1, 2], [4000, -4000]] })
check('line keeps first and last point, width at least 1', odd.doc.strokes[1], { tool: 'line', ink: 'black', w: 1, pts: [[0, 0], [2, 2]] })
check('bad strokes dropped', odd.doc.strokes.length, 2)
check('text box clamped to the editor', (({ id: _id, ...b }) => b)(odd.doc.boxes[0]),
      { text: 'ok', x: 2, y: 0, ink: 'black', fill: null, size: 140, bold: true, font: FONTS[1].css, outline: null, outlineW: 2, scale: 1, align: 0 })
check('bad text box dropped', odd.doc.boxes.length, 1)
check('unknown look -> defaults, values clamped', [odd.doc.adjust.mode, odd.doc.adjust.palette, odd.doc.adjust.exposure, odd.doc.adjust.saturation, odd.doc.adjust.shadows, odd.doc.adjust.serpentine],
      [DEFAULT_ADJUST.mode, DEFAULT_ADJUST.palette, 2.2, 0, 1, DEFAULT_ADJUST.serpentine])
check('out-of-range live period ignored', odd.doc.periodMin, null)
check('every problem is reported', odd.warnings.length, 7)

{
  const good = j.images[0]
  const r = parseDesign(JSON.stringify({
    ...j, background: 'purple',
    images: [
      good,
      { ...good, type: 'text/html' },
      { ...good, data: '!!!not base64' },
      { ...good, name: 'no-fit‮.png', fit: undefined },
      { ...good, fit: { zoom: 99, rotate: 270, x: 1e9, y: 'up' } },
      'nonsense',
    ],
  }))
  check('images that aren\'t pictures dropped, the rest kept in order', r.doc.images.map((im) => im.name), ['cat.png', 'no-fit.png', 'cat.png'])
  check('...with one note for all of them, and one for the background', r.warnings,
        ["Its background colour isn't one of the tag's inks, so it's white.", "3 images in it couldn't be read, so they were left out."])
  check('an image without a fit is crop-to-fill', r.doc.images[1].fit, { zoom: 1, rotate: 0, x: 0, y: 0 })
  check('an image\'s fit is clamped and normalised', r.doc.images[2].fit, { zoom: 8, rotate: -90, x: 4000, y: 0 })
  check('unknown background ink -> white', r.doc.background, 'white')
}
check(`more than ${MAX_IMAGES} images: the bottom ${MAX_IMAGES} kept, with a note`, (() => {
  const many = Array.from({ length: MAX_IMAGES + 2 }, (_, i) => ({ ...j.images[0], name: `p${i}.png` }))
  const r = parseDesign(JSON.stringify({ ...j, images: many }))
  return [r.doc.images.map((im) => im.name), r.warnings]
})(), [Array.from({ length: MAX_IMAGES }, (_, i) => `p${i}.png`), [`A design holds ${MAX_IMAGES} images at most, so the top 2 were left out.`]])
check(`a broken image doesn't cost a good one its place under the cap of ${MAX_IMAGES}`, (() => {
  const many = Array.from({ length: MAX_IMAGES + 1 }, (_, i) => (i === 0 ? { ...j.images[0], data: '!!!' } : { ...j.images[0], name: `p${i}.png` }))
  const r = parseDesign(JSON.stringify({ ...j, images: many }))
  return [r.doc.images.map((im) => im.name), r.warnings]
})(), [Array.from({ length: MAX_IMAGES }, (_, i) => `p${i + 1}.png`), ["An image in it couldn't be read, so it was left out."]])
check('images that aren\'t a list are reported', (() => {
  const r = parseDesign(JSON.stringify({ ...j, images: { 0: j.images[0] } }))
  return [r.doc.images, r.warnings]
})(), [[], ["Its images couldn't be read, so they were left out."]])
check('an image over the size limit dropped', (() => {
  const r = parseDesign(encodeDesign({ ...doc, images: IMAGES }), { maxPhotoBytes: 1000 })
  return [r.doc.images.map((im) => im.name), r.warnings.length]
})(), [['logo.webp'], 1])
check('no images at all is fine', parseDesign(JSON.stringify({ ...j, images: undefined })).doc.images, [])

console.log('\n8. Text outlines')
{
  const outlined: DesignDoc = { ...doc, boxes: [{ ...doc.boxes[0], outline: 'yellow', outlineW: 5 }, doc.boxes[1]] }
  const jo = JSON.parse(encodeDesign(outlined))
  check('saved as `outline`, only on a box that has one', jo.text.map((b: { outline?: unknown }) => b.outline), [{ ink: 'yellow', width: 5 }, undefined])
  check('...still version 2: a build from before outlines opens it, without them', jo.version, DESIGN_VERSION_NO_QR)
  const back = parseDesign(JSON.stringify(jo))
  check('read back as it was, no warnings', [comparable(back.doc).boxes, back.warnings], [comparable(outlined).boxes, []])
  check('the draft keeps it too', comparable(parseDesign(encodeDraft(outlined, [], new Date(0))).doc).boxes.map((b) => [b.outline, b.outlineW]),
        [['yellow', 5], [null, 2]])
  const odd = (outline: unknown) => (({ outline: o, outlineW: w }) => [o, w])(parseDesign(JSON.stringify({ ...jo, text: [{ ...jo.text[0], outline }] })).doc.boxes[0])
  check('an ink the tag hasn\'t got: no outline', odd({ ink: 'green', width: 3 }), [null, 3])
  check('a width out of range is clamped', [odd({ ink: 'red', width: 40 }), odd({ ink: 'red', width: 0 }), odd({ ink: 'red', width: 2.6 })],
        [['red', 6], ['red', 1], ['red', 3]])
  check('no width: the default', odd({ ink: 'white' }), ['white', 2])
  check('not an object: none', [odd('red'), odd(null)], [[null, 2], [null, 2]])
  check('a file from before outlines: none', parseDesign(text).doc.boxes.map((b) => [b.outline, b.outlineW]), [[null, 2], [null, 2]])
}

console.log('\n9. Pictures of the design (render)')
{
  // As the editor saves them (lib/render.ts): the tag's as a PNG, full colour as a WebP.
  const pic = (type: string) => (n: number, seed: number, width: number, height: number) => ({ type, bytes: bytesOf(n, seed), width, height })
  const png = pic('image/png'), webp = pic('image/webp')
  const render: DesignRender = { tag: png(4_000, 5, 184, 360), color: webp(90_001, 9, 552, 1080) }
  const withIt: DesignDoc = { ...doc, images: IMAGES, render }
  const t = encodeDesign(withIt, new Date(0))
  const jr = JSON.parse(t)
  check('saved as `render`: each picture\'s type, size and base64 bytes', [jr.render.tag.type, jr.render.tag.width, jr.render.tag.height,
    jr.render.color.type, jr.render.color.width, jr.render.color.height, digest(fromBase64(jr.render.color.data)), digest(fromBase64(jr.render.tag.data))],
  ['image/png', 184, 360, 'image/webp', 552, 1080, digest(render.color.bytes), digest(render.tag.bytes)])
  check('...last, after the design', Object.keys(jr).at(-1), 'render')
  check('...and no new version for it', jr.version, DESIGN_VERSION_NO_QR)
  const back = parseDesign(t)
  check('reading ignores it: the same design, no warnings', [comparable(back.doc), back.warnings],
        [comparable({ ...doc, images: IMAGES }), []])
  check('...and hands none back', 'render' in back.doc, false)
  check('a broken one is ignored too, quietly', parseDesign(JSON.stringify({ ...jr, render: { tag: 7, color: 'x' } })).warnings, [])
  check('designFileBytes counts it, without making it', designFileBytes(withIt, new Date(0)), new TextEncoder().encode(t).length)
  check('...and without one, the file is as before', designFileBytes({ ...withIt, render: null }, new Date(0)),
        new TextEncoder().encode(encodeDesign({ ...doc, images: IMAGES }, new Date(0))).length)
  const huge: DesignRender = { ...render, color: webp(12 * 2 ** 20, 1, 552, 1080) }
  check('a design that fits alone doesn\'t with pictures too big for the file (saving then drops them)',
        [designFileBytes({ ...withIt, render: null }) <= MAX_DESIGN_FILE_BYTES, designFileBytes({ ...withIt, render: huge }) > MAX_DESIGN_FILE_BYTES], [true, true])
  check('the editor\'s draft never carries them', 'render' in JSON.parse(encodeDraft(withIt, [], new Date(0))), false)
}

console.log('\n10. File names')
const at = new Date(2026, 8, 6)
check('plain name', designFileName('Kitchen door', at), `Kitchen-door${DESIGN_EXT}`)
check('unsafe characters removed', designFileName('a/b\\c:d*?"<>|e', at), `a-b-c-d-e${DESIGN_EXT}`)
check('accents kept', designFileName('Café menu', at), `Café-menu${DESIGN_EXT}`)
check('combining marks kept (Devanagari, Thai, Arabic)',
      ['नमस्ते दुनिया', 'สวัสดี', 'مُحَمَّد'].map((n) => designFileName(n, at)),
      ['नमस्ते-दुनिया', 'สวัสดี', 'مُحَمَّد'].map((n) => `${n.normalize('NFKC')}${DESIGN_EXT}`))
check('empty -> dated default', designFileName('  ', at), `birb-design-2026-09-06${DESIGN_EXT}`)
check('long names cut', designFileName('x'.repeat(200), at).length, 60 + DESIGN_EXT.length)

console.log('\n11. Greyscale')
{
  const gray: DesignDoc = { ...doc, adjust: { ...doc.adjust, grayscale: true } }
  const jg = JSON.parse(encodeDesign(gray, new Date(0)))
  check('saved in the look as `grayscale: true`', jg.look.grayscale, true)
  check('...still version 2: a build from before it opens it, in colour', jg.version, DESIGN_VERSION_NO_QR)
  const back = parseDesign(JSON.stringify(jg))
  check('read back as it was, no warnings', [comparable(back.doc), back.warnings], [comparable(gray), []])
  check('the draft keeps it too', parseDesign(encodeDraft(gray, [], new Date(0))).doc.adjust.grayscale, true)
  check('in colour, it isn\'t saved: the file is as it always was', 'grayscale' in j.look, false)
  check('...and reads back in colour', parseDesign(text).doc.adjust.grayscale, false)
  const old = { ...jg, look: Object.fromEntries(Object.entries(jg.look).filter(([k]) => k !== 'grayscale')) }
  check('a file from before it: in colour, no warnings', [parseDesign(JSON.stringify(old)).doc.adjust.grayscale, parseDesign(JSON.stringify(old)).warnings], [false, []])
  const odd = (v: unknown) => {
    const r = parseDesign(JSON.stringify({ ...jg, look: { ...jg.look, grayscale: v } }))
    return [r.doc.adjust.grayscale, r.warnings.length]
  }
  check('anything but true or false: in colour, quietly, as Scan pattern', ['yes', 1, 0, null, {}, [true]].map(odd), ['yes', 1, 0, null, {}, [true]].map(() => [false, 0]))
  check('false: in colour', odd(false), [false, 0])
  check('no look at all: in colour', parseDesign(JSON.stringify({ ...jg, look: undefined })).doc.adjust.grayscale, false)
  check('designFileBytes counts it', designFileBytes(gray, new Date(0)), new TextEncoder().encode(encodeDesign(gray, new Date(0))).length)
}

console.log('\n12. A photo\'s metadata is left out (imagemeta.ts stripImageMetadata)')
{
  const te = (t: string) => Uint8Array.from(t, (c) => c.charCodeAt(0))
  type Bytes = Uint8Array | string | number[]
  const bytes = (x: Bytes) => (typeof x === 'string' ? te(x) : Uint8Array.from(x))
  const cat = (...p: Bytes[]) => {
    const parts = p.map(bytes)
    const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0))
    let o = 0
    for (const x of parts) { out.set(x, o); o += x.length }
    return out
  }
  const text = (b: Uint8Array | null) => (b ? String.fromCharCode(...b) : '')
  const u16 = (v: number, le: boolean) => (le ? [v & 0xff, v >> 8] : [v >> 8, v & 0xff])
  const u32 = (v: number, le: boolean) => (le ? [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, v >>> 24] : [v >>> 24, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff])
  /** A phone's EXIF: the maker, the orientation and a GPS IFD with a place in it. */
  const tiff = (orientation: number | null, le = true) => {
    const entries = [[0x010f, 2, 6, 64], ...(orientation ? [[0x0112, 3, 1, orientation]] : []), [0x8825, 4, 1, 80]]
    const ifd = entries.flatMap(([tag, type, n, v]) => [...u16(tag, le), ...u16(type, le), ...u32(n, le), ...(type === 3 ? [...u16(v, le), 0, 0] : u32(v, le))])
    const head = [...(le ? te('II') : te('MM')), ...u16(42, le), ...u32(8, le), ...u16(entries.length, le), ...ifd, 0, 0, 0, 0]
    return cat(head, Array(64 - head.length).fill(0), 'Phone\0', Array(10).fill(0), u16(1, le), 'SECRET-GPS 51.5072N 0.1276W')
  }
  const seg = (m: number, body: Bytes) => {
    const d = bytes(body)
    return cat([0xff, m, (d.length + 2) >> 8, (d.length + 2) & 0xff], d)
  }
  const JFIF = seg(0xe0, cat('JFIF\0', [1, 1, 0, 0, 1, 0, 1, 0, 0]))
  const ICC = seg(0xe2, cat('ICC_PROFILE\0', [1, 1], 'a profile'))
  const TABLES = cat(seg(0xdb, cat([0], Array(64).fill(1))), seg(0xc0, [8, 0, 2, 0, 2, 1, 1, 0x11, 0]), seg(0xc4, [0, ...Array(16).fill(0)]))
  const SCAN1 = cat(seg(0xda, [1, 1, 0, 0, 63, 0]), [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xff])
  const SCAN2 = cat(seg(0xc4, [0x10, ...Array(16).fill(0)]), seg(0xda, [1, 1, 0, 1, 63, 0]), [0x78, 0xff, 0x00])
  const jpeg = (exif: Uint8Array | null) => cat([0xff, 0xd8], JFIF, exif ? seg(0xe1, cat('Exif\0\0', exif)) : [],
    seg(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>SECRET-XMP</x:xmpmeta>'), ICC, seg(0xe2, 'MPF\0SECRET-MPF'),
    seg(0xed, 'Photoshop 3.0\0SECRET-IPTC'), seg(0xfe, 'SECRET-COMMENT'), TABLES, SCAN1, seg(0xfe, 'SECRET-BETWEEN-SCANS'), SCAN2,
    [0xff, 0xd9], [0xff, 0xd8], seg(0xe1, cat('Exif\0\0', te('SECRET-SECOND-PICTURE'))), [0xff, 0xd9])
  const app1 = (b: Uint8Array) => {
    for (let i = 2; i + 4 < b.length && b[i] === 0xff && b[i + 1] !== 0xda; i += 2 + ((b[i + 2] << 8) | b[i + 3])) {
      if (b[i + 1] === 0xe1) return b.subarray(i + 4, i + 2 + ((b[i + 2] << 8) | b[i + 3]))
    }
    return null
  }
  const j6 = stripImageMetadata(jpeg(tiff(6)), 'image/jpeg')
  check('JPEG: nothing secret left (GPS, maker, XMP, IPTC, comments, a second picture)', [!!j6, /SECRET|Phone/.test(text(j6))], [true, false])
  check('...its orientation kept, alone (6: turned a quarter)', [exifOrientation(tiff(6)), app1(j6!) && exifOrientation(app1(j6!)!), app1(j6!)?.length], [6, 6, 6 + 26])
  check('...the rest as it was: JFIF, the profile, the tables, both scans, the end',
        text(j6), text(cat([0xff, 0xd8], JFIF, seg(0xe1, cat('Exif\0\0', app1(j6!)!.subarray(6))), ICC, TABLES, SCAN1, SCAN2, [0xff, 0xd9])))
  check('...big-endian EXIF too', exifOrientation(app1(stripImageMetadata(jpeg(tiff(3, false)), 'image/jpeg')!)!), 3)
  check('...upright (1) or none: no EXIF at all', [app1(stripImageMetadata(jpeg(tiff(1)), 'image/jpeg')!), app1(stripImageMetadata(jpeg(tiff(null)), 'image/jpeg')!),
    app1(stripImageMetadata(jpeg(null), 'image/jpeg')!)], [null, null, null])
  check('...twice is the same as once', text(stripImageMetadata(j6!, 'image/jpeg')), text(j6))
  const full = jpeg(tiff(6))
  check('...cut short, or not a JPEG: null (the caller redraws it)',
        [full.subarray(0, 30), full.subarray(0, full.length - 60), te('not a jpeg'), cat([0xff, 0xd8], [0xff, 0xd9])].map((b) => stripImageMetadata(b, 'image/jpeg')),
        [null, null, null, null])

  const chunk = (type: string, data: Bytes) => {
    const d = bytes(data)
    const body = cat(type, d)
    return cat(u32(d.length, false), body, u32(crc32(body), false))
  }
  const SIG = [137, 80, 78, 71, 13, 10, 26, 10]
  const IHDR = chunk('IHDR', [0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0]), IDAT = chunk('IDAT', [0x78, 0x9c, 1, 2, 3]), IEND = chunk('IEND', [])
  const png = (exif: Uint8Array | null) => cat(SIG, IHDR, chunk('tEXt', 'Comment\0SECRET-TEXT'), chunk('iTXt', 'XML:com.adobe.xmp\0\0\0\0\0SECRET-XMP'),
    chunk('zTXt', 'Raw profile type exif\0\0SECRET-Z'), exif ? chunk('eXIf', exif) : [], chunk('pHYs', [0, 0, 11, 19, 0, 0, 11, 19, 1]), IDAT,
    chunk('tIME', [7, 234, 10, 9, 12, 0, 0]), chunk('prVt', 'SECRET-PRIVATE'), IEND, 'SECRET-AFTER-THE-END')
  const chunks = (b: Uint8Array) => {
    const out: [string, boolean][] = []
    for (let i = 8; i + 12 <= b.length;) {
      const len = (b[i] << 24 | b[i + 1] << 16 | b[i + 2] << 8 | b[i + 3]) >>> 0
      const crc = (b[i + 8 + len] << 24 | b[i + 9 + len] << 16 | b[i + 10 + len] << 8 | b[i + 11 + len]) >>> 0
      out.push([text(b.subarray(i + 4, i + 8)), crc === crc32(b.subarray(i + 4, i + 8 + len))])
      i += 12 + len
    }
    return out
  }
  const p8 = stripImageMetadata(png(tiff(8)), 'image/png')!
  check('PNG: text, EXIF, time and private chunks out, nothing after the end; every CRC good', [/SECRET|Phone/.test(text(p8)), chunks(p8)],
        [false, [['IHDR', true], ['eXIf', true], ['pHYs', true], ['IDAT', true], ['IEND', true]]])
  check('...the orientation kept (8)', exifOrientation(p8.subarray(8 + IHDR.length + 8, 8 + IHDR.length + 8 + 26)), 8)
  check('...upright: no eXIf', chunks(stripImageMetadata(png(tiff(1)), 'image/png')!).map(([t]) => t), ['IHDR', 'pHYs', 'IDAT', 'IEND'])
  check('...a critical chunk it doesn\'t know, or cut short: null',
        [cat(SIG, IHDR, chunk('ABCD', 'x'), IDAT, IEND), png(null).subarray(0, 60)].map((b) => stripImageMetadata(b, 'image/png')), [null, null])

  const riff = (...cs: Uint8Array[]) => { const body = cat('WEBP', ...cs); return cat('RIFF', u32(body.length, true), body) }
  const wchunk = (tag: string, data: Bytes) => {
    const d = bytes(data)
    return cat(tag, u32(d.length, true), d, d.length & 1 ? [0] : [])
  }
  const vp8x = (flags: number) => wchunk('VP8X', [flags, 0, 0, 0, 1, 0, 0, 1, 0, 0])
  const ICCP = wchunk('ICCP', 'a profile'), VP8 = wchunk('VP8 ', [1, 2, 3, 4, 5])      // odd: padded
  const webp = (exif: Uint8Array | null) => riff(vp8x(0x20 | 0x08 | 0x04), ICCP, VP8, exif ? wchunk('EXIF', exif) : new Uint8Array(0), wchunk('XMP ', 'SECRET-XMP'))
  const w6 = stripImageMetadata(webp(tiff(6)), 'image/webp')!
  const minimal = stripImageMetadata(webp(tiff(6)), 'image/webp')!.subarray(12 + 18 + ICCP.length + VP8.length)
  check('WebP: EXIF down to its orientation, no XMP, VP8X\'s flags and the RIFF size to match',
        [/SECRET|Phone/.test(text(w6)), text(w6.subarray(12, 16)), w6[20], text(minimal.subarray(0, 4)), exifOrientation(minimal.subarray(8)),
          (w6[4] | w6[5] << 8 | w6[6] << 16 | w6[7] << 24) + 8 === w6.length],
        [false, 'VP8X', 0x20 | 0x08, 'EXIF', 6, true])
  const w1 = stripImageMetadata(webp(tiff(1)), 'image/webp')!
  check('...upright: no EXIF, its flag off', [w1[20], text(w1), w1.length], [0x20, text(riff(vp8x(0x20), ICCP, VP8)), riff(vp8x(0x20), ICCP, VP8).length])
  check('...a simple one (no VP8X) as it was', text(stripImageMetadata(riff(VP8), 'image/webp')), text(riff(VP8)))
  check('...cut short: null', stripImageMetadata(webp(null).subarray(0, 40), 'image/webp'), null)

  const sub = (d: Bytes) => { const x = bytes(d); return cat([x.length], x, [0]) }
  const NETSCAPE = cat([0x21, 0xff], sub('NETSCAPE2.0').subarray(0, 12), [3, 1, 0, 0, 0])
  const GCE = cat([0x21, 0xf9, 4, 0, 10, 0, 0, 0])
  const IMAGE = cat([0x2c, 0, 0, 0, 0, 2, 0, 2, 0, 0], [2], [3, 0x44, 0x01, 0x05], [0])
  const HEAD = cat('GIF89a', [2, 0, 2, 0, 0x80, 0, 0], [0, 0, 0, 255, 255, 255])
  const gif = cat(HEAD, NETSCAPE, cat([0x21, 0xfe], sub('SECRET-COMMENT')), cat([0x21, 0xff], sub('XMP DataXMP').subarray(0, 12), sub('SECRET-XMP').subarray(0, -1), [0]),
    GCE, IMAGE, [0x3b], 'SECRET-AFTER')
  check('GIF: comments and XMP out, the loop, timing and picture kept', text(stripImageMetadata(gif, 'image/gif')), text(cat(HEAD, NETSCAPE, GCE, IMAGE, [0x3b])))
  check('...cut short: null', stripImageMetadata(gif.subarray(0, 40), 'image/gif'), null)
  check('other types: null (redrawn instead)', [stripImageMetadata(jpeg(null), 'image/heic'), stripImageMetadata(png(null), 'image/avif')], [null, null])
}

console.log('\nA frame on an image, and a template\'s placeholder')
{
  const at = new Date('2026-11-04T12:00:00Z')
  const [first, second] = IMAGES
  const plain: DesignDoc = { ...doc, images: [first, second] }
  const frame = { round: true, x: 20, y: 40, w: 120, h: 120 }
  const framed: DesignDoc = { ...plain, images: [first, { ...second, frame }] }
  const blank: DesignDoc = { ...plain, images: [{ ...first, blank: true }, second] }
  const jp = JSON.parse(encodeDesign(plain, at)), jf = JSON.parse(encodeDesign(framed, at)), jb = JSON.parse(encodeDesign(blank, at))
  check('without either: neither word in the file, and the version it was', [encodeDesign(plain, at).includes('"frame"'), encodeDesign(plain, at).includes('"blank"'), jp.version], [false, false, DESIGN_VERSION_NO_QR])
  check('a frame makes it version 4', jf.version, DESIGN_VERSION_LAYERS)
  check('...only on its image, all five numbers', jf.images.map((im: { frame?: unknown }) => im.frame), [undefined, frame])
  check('...and everything but the version and the frame as it was',
        { ...jf, version: 0, images: jf.images.map(({ frame: _f, ...im }: { frame?: unknown }) => im) }, { ...jp, version: 0 })
  check('blank makes it version 4 too, as true', [jb.version, jb.images.map((im: { blank?: unknown }) => im.blank)], [DESIGN_VERSION_LAYERS, [true, undefined]])
  check('...and everything but the version and blank as it was',
        { ...jb, version: 0, images: jb.images.map(({ blank: _b, ...im }: { blank?: unknown }) => im) }, { ...jp, version: 0 })
  check('a frame and QR codes: still version 4', JSON.parse(encodeDesign({ ...framed, qrs: [{ id: 'q', text: 'x', ecc: 'M', scale: 3, margin: 2, dark: 'black', light: 'white', x: 0, y: 0 }] }, at)).version, DESIGN_VERSION_LAYERS)
  const back = parseDesign(encodeDesign({ ...framed, images: [{ ...first, blank: true, blend: 'white' }, { ...second, frame }] }, at))
  check('read back as it was, no warnings', [back.doc.images.map((im) => [im.frame, im.blank, im.blend]), back.warnings], [[[undefined, true, 'white'], [frame, undefined, undefined]], []])
  check('saved again, the same text', encodeDesign(parseDesign(encodeDesign(framed, at)).doc, at), encodeDesign(framed, at))
  check('designFileBytes still counts it to the byte', designFileBytes(framed, at), new TextEncoder().encode(encodeDesign(framed, at)).length)

  const kept = new Map([['k', second.bytes]])
  const draft = encodeDraft(framed, [{ key: 'k', type: second.type, name: second.name, fit: second.fit, frame, blank: true }], new Date(0))
  const backDraft = parseDesign(draft, { stored: (k) => kept.get(k) ?? null }).doc.images[0]
  check('the draft keeps both, and is version 4', [JSON.parse(draft).version, backDraft.frame, backDraft.blank], [DESIGN_VERSION_LAYERS, frame, true])
  check('a draft without them doesn\'t name them', /"frame"|"blank"/.test(encodeDraft(plain, [{ key: 'k', type: second.type, name: second.name, fit: second.fit }], new Date(0))), false)

  const withFrame = (f: unknown) => parseDesign(JSON.stringify({ ...jf, images: [{ ...jf.images[1], frame: f }] }))
  for (const [label, f] of [['not an object', 'round'], ['null', null], ['no round', { x: 1, y: 2, w: 40, h: 40 }], ['round isn\'t true or false', { ...frame, round: 1 }],
    ['a size that isn\'t a number', { ...frame, w: '120' }], ['no y', { round: false, x: 1, w: 40, h: 40 }]] as [string, unknown][]) {
    const r = withFrame(f)
    check(`a bad frame (${label}) is dropped, with a warning; the image stays`,
          [r.doc.images.length, r.doc.images[0].frame, r.warnings], [1, undefined, ["An image had a frame that couldn't be read, so all of it shows."]])
  }
  check('several, one warning', parseDesign(JSON.stringify({ ...jf, images: [{ ...jf.images[1], frame: 1 }, { ...jf.images[1], frame: 2 }, jf.images[1]] })).warnings,
        ["2 images had a frame that couldn't be read, so all of them show."])
  check('one too big for its screen comes out whole on it, its shape kept, with no warning', (() => {
    const r = withFrame({ round: true, x: 300, y: 900, w: 300, h: 200 })
    return [r.doc.images[0].frame, r.warnings]
  })(), [{ round: true, x: 0, y: 237, w: 184, h: 123 }, []])
  check('a frame goes by the design\'s own screen, not the 2.6"', (() => {
    const j4 = JSON.parse(encodeDesign({ ...framed, panel: '4.2', orientation: 'portrait' }, at))
    j4.images[1].frame = { round: false, x: 150, y: 150, w: 240, h: 240 }
    return parseDesign(JSON.stringify(j4)).doc.images[0]?.frame ?? parseDesign(JSON.stringify(j4)).doc.images[1]?.frame
  })(), { round: false, x: 150, y: 60, w: 240, h: 240 })
  const small = { zoom: 0.03, rotate: 0, x: 1, y: 2 }
  check('a picture in a frame keeps a zoom under ZOOM_MIN: a long one needs it to fit', parseDesign(encodeDesign({ ...framed, images: [{ ...second, frame, fit: small }] }, at)).doc.images[0].fit, small)
  check('...one without a frame is held to it, as ever', parseDesign(encodeDesign({ ...framed, images: [{ ...second, fit: small }] }, at)).doc.images[0].fit.zoom, ZOOM_MIN)
  check('...a bad frame leaves it held too', withFrame('round').doc.images[0].fit.zoom >= ZOOM_MIN, true)
  check('...and a zoom of 0 is no zoom', parseDesign(JSON.stringify({ ...jf, images: [{ ...jf.images[1], fit: { ...small, zoom: 0 } }] })).doc.images[0].fit.zoom > 0, true)
  check('fractions come out whole', withFrame({ round: false, x: 10.4, y: 20.6, w: 60.2, h: 60.2 }).doc.images[0].frame, { round: false, x: 10, y: 21, w: 60, h: 60 })
  check('blank is true or nothing', parseDesign(JSON.stringify({ ...jb, images: [{ ...jb.images[0], blank: 'yes' }, { ...jb.images[0], blank: 1 }] })).doc.images.map((im) => im.blank), [undefined, undefined])
  check('before version 4 neither is read', (() => {
    const r = parseDesign(JSON.stringify({ ...jf, version: 3, images: [{ ...jf.images[1], blank: true }] }))
    return [r.doc.images.map((im) => [im.frame, im.blank]), r.warnings]
  })(), [[[undefined, undefined]], []])
  check('a dropped image doesn\'t pass its frame on', parseDesign(JSON.stringify({ ...jf, images: [{ ...jf.images[1], data: '!!!' }, jf.images[0]] })).doc.images.map((im) => im.frame), [undefined])
}

console.log('\n5e. Icons: version 5')
{
  const at = new Date('2026-11-14T12:00:00Z')
  const PAW = 'M234.5 92.9c14.3 42.9-.3 86.2-32.6 96.8s-70.1-15.6-84.4-58.5 .3-86.2 32.6-96.8 70.1 15.6 84.4 58.5zM69.2 401.2C121.6 259.9 214.7 224 256 224z'
  const ICONS: IconItem[] = [
    { id: 'p', set: 'solid', name: 'paw', w: 512, h: 512, path: PAW, x: 12, y: 30, size: 96, ink: 'red' },
    { id: 'e', set: 'regular', name: 'eye', w: 576, h: 512, path: 'M0 0L576 0 576 512 0 512z', x: -20, y: 300, size: 40, ink: 'black' },
    { id: 'g', set: 'brands', name: 'github', w: 512, h: 512, path: 'M0 0h512v512H0z', x: 100, y: 100, size: ICON_SIZE[1], ink: 'yellow' },
  ]
  // In the order a design comes back in, so the two compare.
  const { adjust: look, periodMin: period, ...head } = doc
  const iconic: DesignDoc = { ...head, images: IMAGES.slice(0, 2), qrs: QRS, icons: ICONS, adjust: look, periodMin: period }
  const out = encodeDesign(iconic, at), ji = JSON.parse(out)
  check('a design with icons is version 5: an older build refuses it rather than drop them', [ji.version, DESIGN_VERSION], [5, 5])
  check('...each with its set, name, place, size, ink and its own drawing', ji.icons[0],
        { set: 'solid', name: 'paw', x: 12, y: 30, size: 96, ink: 'red', width: 512, height: 512, path: PAW })
  check('...after the codes, before the look', Object.keys(ji),
        ['format', 'version', 'app', 'savedAt', 'name', 'orientation', 'display', 'background', 'images', 'strokes', 'text', 'qr', 'icons', 'look', 'live'])
  const back = parseDesign(out)
  check('reads back whole, with no warnings', [comparable(back.doc), back.warnings], [comparable(iconic), []])
  check('...new ids, each its own', [back.doc.icons!.every((it) => it.id && !ICONS.some((o) => o.id === it.id)), new Set(back.doc.icons!.map((it) => it.id)).size], [true, 3])
  check('...and re-saves to the byte', encodeDesign(back.doc, at), out)
  check('designFileBytes agrees with the text', designFileBytes(iconic, at), new TextEncoder().encode(out).length)
  const { images: _images, ...rest } = iconic
  const draft = encodeDraft(rest, [], at)
  check('the editor\'s draft keeps them, version 5', [JSON.parse(draft).version, comparable(parseDesign(draft).doc).icons], [5, comparable(iconic).icons])

  // Without icons, every design is what it was: the lower versions, to the byte.
  for (const [label, d] of [['plain', doc], ['with QR codes', { ...doc, qrs: QRS }], ['layered', { ...doc, stack: [['text', 0], ['image', 0]] as FileStack }]] as [string, DesignDoc][]) {
    check(`${label}: no icons, or none in the list, is the same text`, [encodeDesign({ ...d, icons: [] }, at) === encodeDesign(d, at), JSON.parse(encodeDesign(d, at)).version < DESIGN_VERSION],
          [true, true])
    check(`${label}: ...and opens with no list of icons at all`, 'icons' in parseDesign(encodeDesign(d, at)).doc, false)
  }
  check('icons with layers out of the usual order: still version 5, with its stack', (() => {
    const stack: FileStack = [['icon', 2], ['image', 0], ['text', 0], ['icon', 0], ['drawing', 0], ['qr', 1], ['image', 1], ['icon', 1], ['qr', 0], ['text', 1]]
    const j5 = JSON.parse(encodeDesign({ ...iconic, stack }, at)), r = parseDesign(JSON.stringify(j5))
    return [j5.version, j5.stack, r.doc.stack, r.warnings]
  })(), [5, [['icon', 2], ['image', 0], ['text', 0], ['icon', 0], ['drawing', 0], ['qr', 1], ['image', 1], ['icon', 1], ['qr', 0], ['text', 1]],
         [['icon', 2], ['image', 0], ['text', 0], ['icon', 0], ['drawing', 0], ['qr', 1], ['image', 1], ['icon', 1], ['qr', 0], ['text', 1]], []])
  check('icons in the usual order need no stack', 'stack' in JSON.parse(encodeDesign({ ...iconic, stack: [['image', 0], ['image', 1], ['drawing', 0], ['icon', 0], ['icon', 1], ['icon', 2], ['qr', 0], ['qr', 1], ['text', 0], ['text', 1]] }, at)), false)

  // Before version 5 there were none.
  check('icons in an older file aren\'t read', [4, 3, 2].map((v) => 'icons' in parseDesign(JSON.stringify({ ...ji, version: v })).doc), [false, false, false])
  const v4 = parseDesign(JSON.stringify({ ...ji, version: 4, stack: [['icon', 0], ['text', 0], ['image', 0]] }))
  check('...nor an icon in its stack, which is odd there', [v4.doc.stack, v4.warnings], [[['text', 0], ['image', 0]], ["Some of its layers couldn't be read, so they're where they usually go."]])
  throws('a version 6 file is a newer app\'s', () => parseDesign(JSON.stringify({ ...ji, version: 6 })), /newer BirB Tag/)

  // Somebody's file: every icon checked.
  const read = (icons: unknown, more: object = {}) => parseDesign(JSON.stringify({ ...ji, icons, ...more }))
  const good = ji.icons[0]
  const dropped = (label: string, bad: object) => {
    const r = read([good, { ...good, ...bad }, ji.icons[1]])
    check(`${label}: left out, with a warning, the rest kept`, [r.doc.icons!.map((it) => it.name), r.warnings], [['paw', 'eye'], ["An icon in it couldn't be read, so it was left out."]])
  }
  dropped('script in its path', { path: 'M0 0"/><script>alert(1)</script>' })
  dropped('a CSS url() in its path', { path: 'M0 0 url(javascript:alert(1))' })
  dropped('a line break in its path', { path: 'M0 0\nL9 9' })
  dropped('a path that doesn\'t start with a move', { path: 'L0 0' })
  dropped('a huge path', { path: `M${'1 '.repeat(ICON_PATH_MAX)}` })
  dropped('no path', { path: undefined })
  dropped('a path that isn\'t text', { path: ['M0 0'] })
  dropped('a viewBox of 0', { width: 0 })
  dropped('a negative viewBox', { height: -512 })
  dropped('a viewBox past the most', { width: 1e9 })
  dropped('a viewBox that isn\'t a number', { height: '512' })
  dropped('a set it hasn\'t (Pro)', { set: 'duotone' })
  dropped('a set by prototype name', { set: '__proto__' })
  dropped('no set', { set: undefined })
  dropped('a name with a path in it', { name: '../../paw' })
  dropped('a name in capitals', { name: 'Paw' })
  dropped('a name past 64', { name: 'p'.repeat(65) })
  check('not an object: left out', read([good, 'paw', null, 7]).warnings, ["3 icons in it couldn't be read, so they were left out."])
  check('a list that isn\'t one: none, with a warning', [read({ 0: good }).doc.icons, read({ 0: good }).warnings], [undefined, ["Its icons couldn't be read, so they were left out."]])
  check('an empty list: none, quietly', [read([]).doc.icons, read([]).warnings], [undefined, []])
  const many = read(Array.from({ length: MAX_ICONS + 3 }, (_, i) => ({ ...good, x: i })))
  check(`${MAX_ICONS} at most: the first kept, the last left out, with a warning`, [many.doc.icons!.length, many.doc.icons!.at(-1)!.x, many.warnings],
        [MAX_ICONS, MAX_ICONS - 1, [`A design holds ${MAX_ICONS} icons at most, so the last 3 were left out.`]])
  check('a million: no time at all, as none past the cap is looked at', (() => {
    const all = Array.from({ length: 1_000_000 }, () => good)
    const t0 = performance.now()
    const r = read(all)
    return [r.doc.icons!.length, performance.now() - t0 < 5000]
  })(), [MAX_ICONS, true])
  const odd = read([{ ...good, x: 1e9, y: -7.6, size: 9999, ink: 'blue' }, { ...good, size: 2 }, { ...good, size: 'big', x: undefined }])
  check('a place, size or ink it can\'t make: adjusted, with a warning', [odd.doc.icons!.map((it) => [it.x, it.y, it.size, it.ink]), odd.warnings],
        [[[4000, -8, ICON_SIZE[1], 'black'], [12, 30, ICON_SIZE[0], 'red'], [0, 30, 64, 'red']], ["3 icons in it had settings this editor can't make, so they were adjusted."]])
  check('a place a fraction off (an earlier build saved some): to the nearest px, quietly, as text\'s', [read([{ ...good, x: 12.4, y: -65.78 }]).doc.icons!.map((it) => [it.x, it.y]),
    read([{ ...good, x: 12.4, y: -65.78 }]).warnings], [[[12, -66]], []])
  // The editor's own places, for an icon that isn't square too (92 x 81.8 here): whole px (compose.ts fitIcon), so they open as they were.
  const S = { width: 184, height: 360 }
  const XMARK: IconDrawing = { set: 'solid', name: 'volume-xmark', w: 576, h: 512, path: 'M0 0L576 0 576 512 0 512z' }
  const mine = newIcon(S, XMARK), box = iconBox(mine)
  const edges = [{ x: -1000 }, { y: -1000 }, { x: 1000 }, { y: 1000 }].map((p) => changeIcon(mine, p, S.width, S.height))
  const beside = fitIcon({ ...mine, ...clearSpot(box.w, box.h, S.width, S.height, mine, [{ x: 20, y: 160, w: 144, h: 40 }])! }, S.width, S.height)
  const placed = { ...iconic, icons: [...edges, beside] }
  const { images: _im, ...placedRest } = placed
  check('icons the editor put past each edge, or beside text, open again where they were, with nothing to say',
    [parseDesign(encodeDesign(placed, at)), parseDesign(encodeDraft(placedRest, [], at))].map((r) => [r.doc.icons!.map((it) => [it.x, it.y]), r.warnings]),
    Array(2).fill([placed.icons.map((it) => [it.x, it.y]), []]))
  const shifted = parseDesign(JSON.stringify({ ...ji, icons: [{ ...good, path: '<x>' }, ji.icons[1], ji.icons[2]], stack: [['icon', 2], ['text', 0], ['icon', 0], ['icon', 1], ['image', 0]] }))
  check('a dropped icon doesn\'t shift the rest in the stack', shifted.doc.stack, [['icon', 1], ['text', 0], ['icon', 0], ['image', 0]])
  check('the file\'s other parts untouched by a bad icon', [shifted.doc.boxes.length, shifted.doc.qrs.length, shifted.doc.images.length], [2, 2, 2])
}

console.log(fail ? `\n${fail} FAILURE(S)` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
