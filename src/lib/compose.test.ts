import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { encode } from 'uqr'
import {
  ICON_PATH_MAX, ICON_SIZE, ICON_VIEWBOX_MAX, changeIcon, fitIcon, iconBleedRect, iconBox, iconRect, isIconDrawing, newIcon, type IconDrawing, type IconItem, type LayerIds,
  FONTS, FONT_GROUPS, MAX_DRAWING_LAYERS, QR_LEVELS, QR_MAX_BYTES, QR_MAX_VERSION, QrError, TEXT_ON_SCREEN, boxRect, boxSize, canMoveRow, centreShift, changeQr, clearSpot,
  coverTouches, dropRow, encodeQr, fitQr, fitTextBox, fontGrid, inStackOrder, isDefaultStack, layerIds, layerRows, mmPerPx, moveLayer, moveRow, newQr, newTextBox, orderWithout, overlaps,
  placeQr, qrCovers, qrMaxVersion, qrProblem, qrRect, shiftDesign, shortSide, stackFromFile, stackOf, stackToFile, stampQr, stampRuns, stampStack, strokeBounds, strokeLayerFor,
  strokeLayerId, type LayerKind, type LayerRef, type QrEcc, type QrItem, type Rect, type StampCache, type Stroke, type TextBox,
} from './compose.ts'
import { LIVE, liveMaxWidth } from './live.ts'
import { PANEL_26, PANEL_29, PANEL_42, PANELS, displaySize, sameView, type Ink } from './panel.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}
const throws = (label: string, fn: () => unknown, match: RegExp) => {
  try { fn(); check(`${label} (threw)`, 'no throw', 'QrError') }
  catch (e) { check(label, e instanceof QrError && match.test(e.message), true) }
}

const PORTRAIT = displaySize('portrait', PANEL_26)
const { width: W, height: H } = PORTRAIT
const LAND = displaySize('landscape', PANEL_26)
/** A palette out of ink order (black 2, white 0, yellow 3, red 1), so mixing up ink codes and indices shows. */
const INDEX: Record<Ink, number> = { 0: 2, 1: 0, 2: 3, 3: 1 }
const inkIndex = (k: Ink) => INDEX[k]
const [BLACK, WHITE, YELLOW, RED] = [INDEX[0], INDEX[1], INDEX[2], INDEX[3]]
/** What was there before: an index no ink maps to, so any pixel a code didn't touch shows. */
const BEFORE = 7
const blank = (w = W, h = H) => new Uint8Array(w * h).fill(BEFORE)
const LINK = 'https://birbtag.com/#Kitchen-Tag'
const qr = (p: Partial<QrItem> = {}): QrItem =>
  ({ id: 't', text: LINK, ecc: 'M', scale: 3, margin: 4, dark: 'black', light: 'white', x: 10, y: 20, ...p })
/** uqr's own modules for the text: what the tag must show. */
const reference = (text: string, ecc: QrEcc) => encode(text, { ecc, border: 0, boostEcc: false }).data

/** Every value in a w x h rectangle of a W-wide buffer. */
const valuesIn = (px: Uint8Array, width: number, x0: number, y0: number, w: number, h: number) => {
  const seen = new Set<number>()
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) seen.add(px[y * width + x])
  return [...seen].sort()
}
/** Read the modules back off the stamped pixels: each must be one solid s x s block. null if any isn't. */
function readModules(px: Uint8Array, width: number, x0: number, y0: number, s: number, n: number, dark: number, light: number) {
  const rows: boolean[][] = []
  for (let r = 0; r < n; r++) {
    const row: boolean[] = []
    for (let c = 0; c < n; c++) {
      const v = valuesIn(px, width, x0 + c * s, y0 + r * s, s, s)
      if (v.length !== 1 || (v[0] !== dark && v[0] !== light)) return null
      row.push(v[0] === dark)
    }
    rows.push(row)
  }
  return rows
}
/** Pixels outside the rectangle that changed. */
function touchedOutside(px: Uint8Array, width: number, x0: number, y0: number, side: number) {
  let n = 0
  for (let i = 0; i < px.length; i++) {
    const x = i % width, y = Math.floor(i / width)
    if ((x < x0 || x >= x0 + side || y < y0 || y >= y0 + side) && px[i] !== BEFORE) n++
  }
  return n
}

console.log('1. The stamped grid is uqr\'s, module for module')
const want = reference(LINK, 'M')
for (const s of [1, 2, 3, 4]) {
  const q = qr({ scale: s })
  const out = stampQr(blank(), W, H, [q], inkIndex)
  const quiet = q.margin * s, side = (want.length + 2 * q.margin) * s
  check(`${s} px a module: every module a solid block, matching uqr`,
        readModules(out, W, q.x + quiet, q.y + quiet, s, want.length, BLACK, WHITE), want)
  // The quiet zone: the whole rectangle minus the modules is light.
  const ring = new Set<number>()
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    if (x < quiet || y < quiet || x >= side - quiet || y >= side - quiet) ring.add(out[(q.y + y) * W + q.x + x])
  }
  check(`${s} px: the quiet zone, ${q.margin} modules wide, is all light`, [...ring], [WHITE])
  check(`${s} px: only its two inks inside, nothing touched outside`,
        [valuesIn(out, W, q.x, q.y, side, side), touchedOutside(out, W, q.x, q.y, side)], [[WHITE, BLACK].sort(), 0])
}
{
  const q = qr({ dark: 'red', light: 'yellow', margin: 2, scale: 2 })
  const out = stampQr(blank(), W, H, [q], inkIndex)
  const side = (want.length + 4) * 2
  check('red on yellow: only red and yellow', valuesIn(out, W, q.x, q.y, side, side), [RED, YELLOW].sort())
  check('...the same grid, margin 2', readModules(out, W, q.x + 4, q.y + 4, 2, want.length, RED, YELLOW), want)
}
{
  // The narrowest there is: one module of light all round.
  const q = qr({ margin: 1, scale: 3 })
  const out = stampQr(blank(), W, H, [q], inkIndex)
  const side = (want.length + 2) * 3
  check('margin 1: every module a solid block, matching uqr', readModules(out, W, q.x + 3, q.y + 3, 3, want.length, BLACK, WHITE), want)
  const ring = new Set<number>()
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    if (x < 3 || y < 3 || x >= side - 3 || y >= side - 3) ring.add(out[(q.y + y) * W + q.x + x])
  }
  check('...a ring one module wide, all light', [...ring], [WHITE])
  check('...nothing touched outside it', touchedOutside(out, W, q.x, q.y, side), 0)
}
for (const l of QR_LEVELS) {
  const text = `Level ${l.ecc}: ${'birb '.repeat(20)}`
  const out = stampQr(blank(), W, H, [qr({ text, ecc: l.ecc, scale: 2, x: 0, y: 0 })], inkIndex)
  const m = reference(text, l.ecc)
  check(`level ${l.ecc}: uqr's grid at exactly that level`, readModules(out, W, 8, 8, 2, m.length, BLACK, WHITE), m)
}
check('no codes: the same pixels, untouched', (() => { const px = blank(); return stampQr(px, W, H, [], inkIndex) === px })(), true)
check('the input is never changed', (() => { const px = blank(); stampQr(px, W, H, [qr()], inkIndex); return valuesIn(px, W, 0, 0, W, H) })(), [BEFORE])
{
  // In list order: a later code covers an earlier one.
  const a = qr({ x: 0, y: 0, dark: 'red' }), b = qr({ x: 30, y: 30, text: 'second' })
  const out = stampQr(blank(), W, H, [a, b], inkIndex)
  const pb = placeQr(b, W, H)!
  check('a later code covers an earlier one where they overlap',
        readModules(out, W, pb.x + 4 * pb.scale, pb.y + 4 * pb.scale, pb.scale, pb.modules.length, BLACK, WHITE), reference('second', 'M'))
}

console.log('\n2. Kept whole on the screen')
{
  const q = qr({ x: -50, y: 9999, scale: 4 })
  const p = placeQr(q, W, H)!
  check('off the top-left and bottom: moved just on', [p.x, p.y, p.side], [0, H - p.side, (want.length + 8) * 4])
  const out = stampQr(blank(), W, H, [q], inkIndex)
  check('...and stamped there, whole', readModules(out, W, p.x + 16, p.y + 16, 4, want.length, BLACK, WHITE), want)
  const l = placeQr(qr({ x: 9999, y: -3 }), LAND.width, LAND.height)!
  check('landscape: off the right, moved just on', [l.x, l.y], [LAND.width - l.side, 0])
}
{
  // 12 px a module can't fit 37 modules in 184 px: 4 can (148), 5 can't (185).
  const p = placeQr(qr({ scale: 12 }), W, H)!
  check('too big to fit: modules made smaller, never cropped', [p.scale, p.maxScale, p.side <= W], [4, 4, true])
  const out = stampQr(blank(), W, H, [qr({ scale: 12 })], inkIndex)
  check('...the whole grid still there', readModules(out, W, p.x + 16, p.y + 16, 4, want.length, BLACK, WHITE), want)
  check('fitQr: the item says where it\'s drawn, and keeps the module size chosen',
        (({ x, y, scale }) => [x, y, scale])(fitQr(qr({ scale: 12, x: 500 }), W, H)), [W - p.side, p.y, 12])
  const placed = qr({ x: 5, y: 5, scale: 2 })
  check('fitQr: the same object when it\'s there already', fitQr(placed, W, H) === placed, true)
  check('...even when it\'s drawn smaller than chosen', (() => { const big = qr({ x: 0, y: 0, scale: 12 }); return fitQr(big, W, H) === big })(), true)
}
{
  // What the editor does with each change: the change, then fitQr.
  const start = newQr(PORTRAIT, LINK)
  const drawn = (q: QrItem) => placeQr(q, W, H)!.scale
  const long = fitQr({ ...start, text: `https://example.com/${'a'.repeat(100)}` }, W, H)
  const back = fitQr({ ...long, text: LINK }, W, H)
  check('longer text: drawn smaller while it doesn\'t fit; back to the chosen size once it does',
        [drawn(start), drawn(long), long.scale, drawn(back)], [4, 3, 4, 4])
  const url = `https://example.com/${'b'.repeat(60)}`
  const m = fitQr({ ...start, text: url }, W, H)
  const h = fitQr({ ...m, ecc: 'H' }, W, H)
  const m2 = fitQr({ ...h, ecc: 'M' }, W, H)
  check('level H then back to M: the same module size as before', [drawn(m), drawn(h), drawn(m2)], [4, 3, 4])
  const land = fitQr(start, LAND.width, LAND.height)
  check('landscape and back: the same module size', [placeQr(land, LAND.width, LAND.height)!.scale, drawn(fitQr(land, W, H))], [4, 4])
}
{
  // changeQr, as the editor makes every change to a code.
  const centre = (q: QrItem) => { const p = placeQr(q, W, H)!; return [p.x + p.side / 2, p.y + p.side / 2] }
  const start = changeQr(newQr(PORTRAIT, 'https://'), { text: 'https://' }, W, H)
  const typed = changeQr(start, { text: LINK }, W, H)
  check('a code that grows as its text is typed stays centred', [placeQr(start, W, H)!.side, placeQr(typed, W, H)!.side, centre(typed)],
        [100, 132, centre(start)])
  const shrunk = changeQr(typed, { scale: 3 }, W, H)
  const regrown = changeQr(shrunk, { scale: 4 }, W, H)
  check('smaller modules and back: where it started', [regrown.x, regrown.y], [typed.x, typed.y])
  const long = changeQr(typed, { text: `https://example.com/${'a'.repeat(100)}` }, W, H)
  const back = changeQr(long, { text: LINK }, W, H)
  check('...and longer text and back: its size and place as they were', [back.scale, back.x, back.y, placeQr(long, W, H)!.scale], [4, typed.x, typed.y, 3])
  check('a change that places it is where it goes', (({ x, y }) => [x, y])(changeQr(typed, { text: 'x', x: 3, y: 4 }, W, H)), [3, 4])
  const edge = changeQr({ ...start, x: W - 100, y: 0 }, { text: LINK }, W, H)
  check('growing at an edge: still kept whole on the screen', [edge.x, edge.y], [W - 132, 0])
}
{
  // A narrower margin leaves the modules where they are.
  const S = displaySize('landscape', PANEL_29)
  const change = (q: QrItem, margin: number) => changeQr(q, { margin }, S.width, S.height)
  const at = (q: QrItem) => { const p = placeQr(q, S.width, S.height)!; return [p.x, p.y, p.side, p.x + q.margin * p.scale, p.y + q.margin * p.scale] }
  const code = qr({ text: 'https://example.org/', x: 273, y: 9 })
  const m2 = change(code, 2), m1 = change(m2, 1)
  check('margin 4, 2, 1 on the 2.9": the square shrinks about its centre, the modules stay put',
        [code, m2, m1].map(at), [[273, 9, 99, 285, 21], [279, 15, 87, 285, 21], [282, 18, 81, 285, 21]])
  check('...and back: where it started', at(change(m1, 4)), at(code))
  const edge = change(fitQr({ ...code, margin: 1, x: S.width, y: 0 }, S.width, S.height), 4)
  check('a wider margin at an edge: still kept whole on the screen', at(edge).slice(0, 3), [S.width - 99, 0, 99])
}
for (const l of QR_LEVELS) {
  // The most each level holds on the 2.6": a byte mode code of its limit (16) at most, and QR_MAX_BYTES.
  const max = qrMaxVersion(184)
  let n = 1
  while (n < QR_MAX_BYTES && !qrProblem('x'.repeat(n + 1), l.ecc, max)) n++
  const q = qr({ text: 'x'.repeat(n), ecc: l.ecc, scale: 2, margin: 4 })
  const fits = [W, LAND.width].map((w) => placeQr(q, w, w === W ? H : LAND.height)?.scale)
  check(`level ${l.ecc}: its longest on the 2.6" (${n} bytes) is version ${max} or less, and fits at 2 px with a margin of 4`,
        [encodeQr(q.text, l.ecc, max).version <= max, fits], [true, [2, 2]])
}
{
  const q = newQr(PORTRAIT, LINK)
  const p = placeQr(q, W, H)!
  check('a new code: centred, 4 px a module', [q.x, q.y, q.scale, q.ecc, q.margin, q.dark, q.light],
        [Math.floor((W - p.side) / 2), Math.floor((H - p.side) / 2), 4, 'M', 2, 'black', 'white'])
  const more = newQr(PORTRAIT, 'x'.repeat(200))
  const pm = placeQr(more, W, H)!
  check('a new code with more in it: drawn with the largest modules that fit, centred', [pm.scale, more.x, more.y],
        [3, Math.floor((W - pm.side) / 2), Math.floor((H - pm.side) / 2)])
}

console.log('\n2b. Finding a clear place')
{
  const code = qrRect(placeQr(newQr(PORTRAIT, LINK), W, H)!)
  check('a code\'s square is its quiet zone and all', [code.w, code.h], [132, 132])
  check('overlaps: sharing a pixel does, touching doesn\'t',
        [overlaps(code, { x: code.x + code.w - 1, y: code.y, w: 5, h: 5 }), overlaps(code, { x: code.x + code.w, y: code.y, w: 5, h: 5 })], [true, false])
  check('clear already: stays where it is', clearSpot(60, 30, W, H, { x: 10, y: 20 }, [code]), { x: 10, y: 20 })
  // Text over a centred code's top edge: moved just above it (nearer than below).
  const at = { x: 11, y: code.y + 10 }
  const s = clearSpot(120, 57, W, H, at, [code])!
  check('on a code: moved to the nearest clear place, just off it', [s, overlaps({ ...s, w: 120, h: 57 }, code)], [{ x: 11, y: code.y - 57 - 2 }, false])
  check('kept on the screen', clearSpot(120, 57, W, H, { x: 500, y: -40 }, []), { x: W - 120, y: 0 })
  check('no room anywhere: null', clearSpot(W, H, W, H, { x: 0, y: 0 }, [{ x: 50, y: 50, w: 1, h: 1 }]), null)
  check('too big for the screen: null', clearSpot(W + 1, 10, W, H, { x: 0, y: 0 }, []), null)
}

console.log('\n2c. Live text kept on the screen as the tag paints it')
{
  // Live boxes only: a static box is measured on a canvas, which Node hasn't got.
  const live = (text: string, scale: number, x = 20) => newTextBox(PORTRAIT, text, { scale, x, y: 40 })
  check('as wide as its longest text, up to the widest box the tag takes',
        [boxSize(live('Temp {tempC}', 3)).w, boxSize(live('TEMPERATURE NOW {tempC}C', 3)).w, boxSize(live('Temp {tempC}', 8)).w],
        [177, LIVE.maxWidth, LIVE.maxWidth])
  const far = fitTextBox(live('TEMPERATURE NOW {tempC}C', 3, -1000), W, H)
  check(`pushed off the left: ${TEXT_ON_SCREEN} px of what the tag paints stays on`, far.x + LIVE.maxWidth, TEXT_ON_SCREEN)
  check('...and off the right', fitTextBox(live('Temp {tempC}', 8, 1000), W, H).x, W - TEXT_ON_SCREEN)
  const on = live('Temp {tempC}', 3)
  check('on the screen already: the same box, not a copy', fitTextBox(on, W, H) === on, true)
}

console.log('\n2d. The 2.9" screen: 168 px across, so smaller codes')
{
  const S = displaySize('portrait', PANEL_29), L = displaySize('landscape', PANEL_29)
  check('the biggest code: version 16 on the 2.6", 14 on the 2.9", 31 for a file (the 4.2"\'s)', [qrMaxVersion(184), qrMaxVersion(168), QR_MAX_VERSION], [16, 14, 31])
  // A version 16 code: (81 + 8) x 2 = 178 px, more than 168.
  const v16 = qr({ text: 'x'.repeat(250), ecc: 'H', scale: 2, margin: 4 })
  check('a code only version 16 holds: 2 px a module on the 2.6"; on the 2.9" still there, but 1 px (too small to scan)',
        [placeQr(v16, W, H)?.scale, placeQr(v16, S.width, S.height)?.version, placeQr(v16, S.width, S.height)?.scale, placeQr(v16, L.width, L.height)?.scale],
        [2, 16, 1, 1])
  check('...and the 2.9" says why, where the 2.6" has nothing to say',
        [qrProblem(v16.text, 'H', qrMaxVersion(168)), qrProblem(v16.text, 'H', qrMaxVersion(184))],
        ['Too long for level H on this screen: level Q would fit, or shorten it.', null])
  const v14 = qr({ text: 'x'.repeat(194), ecc: 'H', scale: 2, margin: 4 })
  check('194 bytes at H: version 14, 2 px a module on the 2.9" either way up',
        [placeQr(v14, S.width, S.height)?.version, placeQr(v14, S.width, S.height)?.scale, placeQr(v14, L.width, L.height)?.scale], [14, 2, 2])
  const q = newQr(S, LINK), p = placeQr(q, S.width, S.height)!
  check('a new code on the 2.9": centred', [q.x, q.y], [Math.floor((S.width - p.side) / 2), Math.floor((S.height - p.side) / 2)])
  check('a pixel: about 0.17 mm on the 2.6", 0.18 mm on the 2.9"', [mmPerPx(PANEL_26).toFixed(3), mmPerPx(PANEL_29).toFixed(3)], ['0.167', '0.176'])
}
{
  // 2.6" -> 2.9" the same way up: half the difference, so things keep their place about the middle.
  const S = displaySize('portrait', PANEL_29)
  check('portrait 184 x 360 -> 168 x 384: 8 left, 12 down; back: 8 right, 12 up',
        [centreShift(PORTRAIT, S), centreShift(S, PORTRAIT)], [{ dx: -8, dy: 12 }, { dx: 8, dy: -12 }])
  check('landscape 360 x 184 -> 384 x 168: 12 right, 8 up', centreShift(LAND, displaySize('landscape', PANEL_29)), { dx: 12, dy: -8 })
  const d = {
    boxes: [newTextBox(PORTRAIT, '{time24}', { x: 20, y: 40 })],
    strokes: [{ tool: 'line' as const, ink: 'red' as const, w: 2, pts: [[0, 0], [183, 359]] as [number, number][] }],
    qrs: [{ ...newQr(PORTRAIT, LINK), x: 10, y: 20 }],
  }
  const m = shiftDesign(d, -8, 12)
  check('shiftDesign moves text, drawing and QR codes alike',
        [m.boxes[0].x, m.boxes[0].y, m.strokes[0].pts, m.qrs[0].x, m.qrs[0].y], [12, 52, [[-8, 12], [175, 371]], 2, 32])
  check('...leaves what it was given alone', [d.boxes[0].x, d.strokes[0].pts[1], d.qrs[0].x], [20, [183, 359], 10])
  check('...and moving by nothing is the same object', shiftDesign(d, 0, 0) === d, true)
  const onLayer = shiftDesign({ boxes: [], strokes: [{ tool: 'pen', ink: 'red', w: 2, pts: [[1, 1]], layer: 2 }], qrs: [] }, 3, 4).strokes[0]
  check('...a stroke stays on its drawing layer', [onLayer.pts, onLayer.layer], [[[4, 5]], 2])
}

console.log('\n3. Text that makes no code says why')
check('250 bytes fit level H', encodeQr('x'.repeat(250), 'H').version, 16)
throws('251 bytes at H on the 2.6": too long, and Q would fit', () => encodeQr('x'.repeat(251), 'H', qrMaxVersion(184)), /^Too long for level H on this screen: level Q would fit/)
check('...qrProblem says the same, without throwing', qrProblem('x'.repeat(251), 'H', qrMaxVersion(184)), 'Too long for level H on this screen: level Q would fit, or shorten it.')
check('...and nothing about Q or lower', ['L', 'M', 'Q'].map((e) => qrProblem('x'.repeat(251), e as QrEcc, qrMaxVersion(184))), [null, null, null])
check('...while a file (and the 4.2") takes it at H', [qrProblem('x'.repeat(251), 'H'), qrProblem('x'.repeat(QR_MAX_BYTES), 'H', qrMaxVersion(300))], [null, null])
throws(`over ${QR_MAX_BYTES} bytes`, () => encodeQr('x'.repeat(QR_MAX_BYTES + 1), 'L'), /301 bytes, and a code here holds 300 at most/)
throws('counted in UTF-8 bytes, not characters', () => encodeQr('é'.repeat(151), 'L'), /302 bytes/)
throws('empty', () => encodeQr('', 'M'), /Type a link/)
throws('only spaces', () => encodeQr('   ', 'M'), /Type a link/)
throws('half a surrogate pair', () => encodeQr('birb \ud83d', 'M'), /character a QR code can't hold/)
check('no place for a code with no code', placeQr(qr({ text: '' }), W, H), null)
check('...and nothing stamped for it', valuesIn(stampQr(blank(), W, H, [qr({ text: '' })], inkIndex), W, 0, 0, W, H), [BEFORE])

console.log('fonts')
{
  // Every font face styles.ts loads (directly or through fonts.css): family -> weights it covers.
  const src = (p: string) => fileURLToPath(new URL(p, import.meta.url))
  const faces = new Map<string, number[][]>()
  const addFaces = (css: string) => {
    for (const m of css.matchAll(/@font-face\s*{([^}]*)}/g)) {
      const fam = /font-family:\s*'([^']+)'/.exec(m[1])?.[1]
      const wt = /font-weight:\s*(\d+)(?:\s+(\d+))?/.exec(m[1])
      if (!fam || !wt) continue
      faces.set(fam, [...(faces.get(fam) ?? []), [Number(wt[1]), Number(wt[2] ?? wt[1])]])
    }
  }
  const imports = [...readFileSync(src('../styles.ts'), 'utf8').matchAll(/^import '([^']+\.css|@fontsource[^']*)'/gm)].map((m) => m[1])
  for (const imp of imports) {
    if (imp === './index.css') continue
    const path = imp.startsWith('./') ? src(`.${imp}`) : src(`../../node_modules/${imp}${imp.endsWith('.css') ? '' : '/index.css'}`)
    addFaces(readFileSync(path, 'utf8'))
  }
  check('fonts.css is imported', imports.includes('./fonts.css'), true)
  const SYSTEM = ['System', 'Serif', 'Mono', 'Condensed']
  const family = (f: (typeof FONTS)[number]) => f.css.split(',').map((s) => s.trim().replace(/^"|"$/g, '')).find((n) => faces.has(n))
  check('labels are unique', new Set(FONTS.map((f) => f.label)).size, FONTS.length)
  check('css stacks are unique', new Set(FONTS.map((f) => f.css)).size, FONTS.length)
  check('the default (Display) stays second', FONTS[1].label, 'Display')
  check('each group in one run', FONTS.map((f) => f.group).filter((g, i, a) => g !== a[i - 1]), FONT_GROUPS)
  check('every web font is loaded', FONTS.filter((f) => !SYSTEM.includes(f.label) && !family(f)).map((f) => f.label), [])
  check("'bold' only where a 700 face is loaded",
    FONTS.filter((f) => !SYSTEM.includes(f.label) && f.bold !== !!faces.get(family(f)!)?.some(([a, b]) => a <= 700 && 700 <= b)).map((f) => f.label), [])
  check('pixel grids are whole px', FONTS.filter((f) => fontGrid(f.css) % 1 !== 0).map((f) => f.label), [])
  check('grids', FONTS.filter((f) => fontGrid(f.css)).map((f) => `${f.label} ${fontGrid(f.css)}`),
    ['Press Start 2P 8', 'Silkscreen 8', 'Tiny5 8', 'Micro 5 11'])
}

console.log('\n7. The 4.2" screen: 400 x 300, landscape its own way up')
{
  const N = displaySize('portrait', PANEL_42), T = displaySize('landscape', PANEL_42)
  check('its short side is its height: 300 (the small panels\' is their width)', PANELS.map(shortSide), [184, 168, 300])
  check('the biggest code there: version 31 (by the short side, not the native width\'s 43), and that\'s a file\'s limit',
        [qrMaxVersion(shortSide(PANEL_42)), qrMaxVersion(400), QR_MAX_VERSION], [31, 40, 31])
  const big = qr({ text: 'x'.repeat(QR_MAX_BYTES), ecc: 'H', scale: 2, margin: 4 })
  check('QR_MAX_BYTES at level H: a code, at 2 px a module either way up on the 4.2"; too small on the 2.6"',
        [placeQr(big, N.width, N.height)?.scale, placeQr(big, T.width, T.height)?.scale, placeQr(big, W, H)?.scale,
          qrProblem(big.text, 'H', qrMaxVersion(300)), qrProblem(big.text, 'H', qrMaxVersion(184)) !== null], [2, 2, 1, null, true])
  const q = newQr(N, LINK), p = placeQr(q, N.width, N.height)!
  check('a new code: centred on 400 x 300, 4 px a module', [q.x, q.y, p.scale], [Math.floor((400 - p.side) / 2), Math.floor((300 - p.side) / 2), 4])
  check('a pixel: about 0.21 mm', mmPerPx(PANEL_42).toFixed(3), '0.213')
  // Live boxes as wide as the tag takes: 400 on the 4.2", 360 on the small panels.
  const live = (text: string, scale: number, x = 0) => newTextBox(N, text, { scale, x, y: 40 })
  const wide = live('TEMPERATURE NOW {tempC}C', 4)              // 524 px of text
  check('a live box on the 4.2": up to 400 px (360 left unsaid)', [boxSize(wide, liveMaxWidth(PANEL_42)).w, boxSize(wide).w, liveMaxWidth(PANEL_26), liveMaxWidth(PANEL_29)],
        [400, LIVE.maxWidth, 360, 360])
  check('...its rect too', boxRect(wide, 400).w, 400)
  const far = fitTextBox(live('TEMPERATURE NOW {tempC}C', 4, -1000), N.width, N.height, 400)
  check(`pushed off the left on the 4.2": ${TEXT_ON_SCREEN} px of the 400 the tag paints stays on`, far.x + 400, TEXT_ON_SCREEN)
  // 2.6" portrait -> the 4.2" the same shape (rot 1, 300 x 400): half the difference.
  const tall = displaySize(sameView('portrait', PANEL_26, PANEL_42), PANEL_42)
  check('2.6" portrait 184 x 360 -> 4.2" portrait 300 x 400: 58 right, 20 down', [tall, centreShift(PORTRAIT, tall)], [{ width: 300, height: 400 }, { dx: 58, dy: 20 }])
  check('2.6" landscape 360 x 184 -> 4.2" landscape 400 x 300: 20 right, 58 down', centreShift(LAND, N), { dx: 20, dy: 58 })
}

console.log('\n8. Layers: what goes where in the stack')
{
  const ref = (kind: LayerKind, id: string): LayerRef => ({ kind, id })
  const text = (s: readonly LayerRef[]) => s.map((r) => `${r.kind} ${r.id}`).join(', ')
  const ids = { image: ['a', 'b'], drawing: ['0'], icon: [], qr: ['q'], text: ['t', 'u'] }
  check('no order: images, drawing, QR codes, text', text(stackOf(null, ids)), 'image a, image b, drawing 0, qr q, text t, text u')
  check('a stack in the usual order is default', isDefaultStack(stackOf(null, ids)), true)
  check('...and one with nothing in it', isDefaultStack([]), true)
  check('...one with text under an image isn\'t', isDefaultStack([ref('text', 't'), ref('image', 'a')]), false)
  check('...nor two drawing layers, side by side though they are', isDefaultStack(stackOf(null, { ...ids, drawing: ['0', '1'] })), false)
  check('...nor a QR code under the drawing', isDefaultStack([ref('qr', 'q'), ref('drawing', '0')]), false)

  const order = [ref('text', 't'), ref('image', 'a'), ref('qr', 'q'), ref('drawing', '0'), ref('text', 'u'), ref('image', 'b')]
  check('an order comes back as it is', text(stackOf(order, ids)), text(order))
  check('what\'s gone is dropped, and what\'s said twice', text(stackOf([ref('image', 'gone'), ...order, ref('text', 't'), ref('image', 'a')], ids)), text(order))
  const bare = [ref('text', 't'), ref('image', 'a')]
  const add = (more: Partial<typeof ids>) => text(stackOf(bare, { image: ['a'], drawing: [], icon: [], qr: [], text: ['t'], ...more }))
  check('a new image: over the other images, though there\'s text under them', add({ image: ['a', 'n'] }), 'text t, image a, image n')
  check('a new code: over the images, and so over this text', add({ qr: ['n'] }), 'text t, image a, qr n')
  check('new text: on top', add({ text: ['t', 'n'] }), 'text t, image a, text n')
  check('a new drawing layer: over the highest image, so nothing drawn lands out of sight', add({ drawing: ['1'] }), 'text t, image a, drawing 1')
  check('...under text and codes there, as drawing goes',
    text(stackOf([ref('image', 'a'), ref('qr', 'q'), ref('text', 't')], { image: ['a'], drawing: ['1'], icon: [], qr: ['q'], text: ['t'] })), 'image a, drawing 1, qr q, text t')
  check('a new code goes under text on top', text(stackOf([ref('image', 'a'), ref('text', 't')], { image: ['a'], drawing: [], icon: [], qr: ['n'], text: ['t'] })), 'image a, qr n, text t')
  // Undo or a set-aside photo can leave a list ahead of the order: the list has the last word on its kind.
  check('each kind\'s places go to its list, in order',
    text(stackOf([ref('image', 'a'), ref('text', 't'), ref('image', 'b')], { image: ['b', 'a'], drawing: [], icon: [], qr: [], text: ['t'] })), 'image b, text t, image a')
  check('...a photo added at the bottom stays there', text(stackOf(bare, { image: ['n', 'a'], drawing: [], icon: [], qr: [], text: ['t'] })), 'text t, image n, image a')
  check('...but not drawing, which has no list: its order is the stack\'s',
    text(stackOf([ref('drawing', '1'), ref('image', 'a'), ref('drawing', '0')], { image: ['a'], drawing: ['0', '1'], icon: [], qr: [], text: [] })), 'drawing 1, image a, drawing 0')
  const keepOrder = stackOf(order, ids)
  check('a size is nowhere in it: the same on any screen', Object.keys(keepOrder[0]), ['kind', 'id'])

  const strokes: Stroke[] = [{ tool: 'pen', ink: 'red', w: 2, pts: [[0, 0]], layer: 3 }, { tool: 'pen', ink: 'red', w: 2, pts: [[0, 0]] }, { tool: 'pen', ink: 'red', w: 2, pts: [[0, 0]], layer: 3 }]
  check('a design\'s drawing layers: each once, lowest first', layerIds({ images: [], strokes, qrs: [], boxes: [] }).drawing, ['0', '3'])
  check('a stroke with no layer is on layer 0', strokes.map(strokeLayerId), ['3', '0', '3'])

  check('moveLayer up', moveLayer(['a', 'b', 'c', 'd'], 0, 2), ['b', 'c', 'a', 'd'])
  check('moveLayer down', moveLayer(['a', 'b', 'c', 'd'], 3, 1), ['a', 'd', 'b', 'c'])
  const src = ['a', 'b']
  moveLayer(src, 0, 1)
  check('...the stack given is left as it is', src, ['a', 'b'])

  const boxes = [{ id: 't' }, { id: 'u' }, { id: 'v' }]
  const s = [ref('text', 'v'), ref('image', 'a'), ref('text', 't'), ref('text', 'u')]
  check('a list follows the stack', inStackOrder(boxes, s, 'text').map((b) => b.id), ['v', 't', 'u'])
  check('...the very same list when it\'s so already, so nothing downstream sees an edit',
    inStackOrder(boxes, [ref('text', 't'), ref('image', 'a'), ref('text', 'u'), ref('text', 'v')], 'text') === boxes, true)
  check('...and never loses anything the stack doesn\'t name', inStackOrder(boxes, [ref('text', 't')], 'text') === boxes, true)

  // Rows: top first, live text ahead.
  const live = new Set(['l', 'm'])
  const st = [ref('text', 'l'), ref('image', 'a'), ref('text', 't'), ref('qr', 'q'), ref('text', 'm'), ref('drawing', '0')]
  const { rows, pinned } = layerRows(st, (id) => live.has(id))
  check('rows, top first, live text pinned ahead in its own order', [text(rows), pinned], ['text m, text l, drawing 0, qr q, text t, image a', 2])
  check('a row in a list of live rows moves only among them, and the rest among the rest',
    [canMoveRow(rows, pinned, 0, 1), canMoveRow(rows, pinned, 1, 2), canMoveRow(rows, pinned, 2, 1), canMoveRow(rows, pinned, 2, 3), canMoveRow(rows, pinned, 5, 6), canMoveRow(rows, pinned, 0, -1), canMoveRow(rows, pinned, 2, 2)],
    [true, false, false, true, false, false, false])
  check('the top baked row down one: under what was next', text(layerRows(moveRow(st, rows, 2, 3), (id) => live.has(id)).rows), 'text m, text l, qr q, drawing 0, text t, image a')
  check('the bottom row up two', text(layerRows(moveRow(st, rows, 5, 3), (id) => live.has(id)).rows), 'text m, text l, drawing 0, image a, qr q, text t')
  check('live rows swap, and leave the baked order alone', text(layerRows(moveRow(st, rows, 0, 1), (id) => live.has(id)).rows), 'text l, text m, drawing 0, qr q, text t, image a')
  const mids = rows.map((_, i) => i * 40 + 20)
  check('a dragged row lands on the row nearest the pointer', dropRow(mids, 175, rows, pinned, 2), 4)
  check('...past the ends: the last it can go to', [dropRow(mids, 900, rows, pinned, 2), dropRow(mids, -50, rows, pinned, 5)], [5, 2])
  check('...a live row stops at the last live row', dropRow(mids, 900, rows, pinned, 0), 1)
  check('...and where it starts, it stays', dropRow(mids, 100, rows, pinned, 2), 2)
  const noTokens = layerRows(st, () => false)
  check('text whose {tokens} went is back in its place', [text(noTokens.rows), noTokens.pinned], ['drawing 0, text m, qr q, text t, image a, text l', 0])

  // The new-stroke rule.
  const d = (...parts: LayerRef[]) => parts
  check('nothing drawn yet: layer 0', strokeLayerFor(d(ref('image', 'a')), null), 0)
  check('the usual order: on the drawing there is', strokeLayerFor(d(ref('image', 'a'), ref('drawing', '0'), ref('text', 't')), null), 0)
  check('the topmost layer when no image sits over it', strokeLayerFor(d(ref('drawing', '0'), ref('image', 'a'), ref('drawing', '2')), null), 2)
  check('an image over it: a new layer, the lowest number free', strokeLayerFor(d(ref('drawing', '0'), ref('image', 'a')), null), 1)
  check('...skipping those in use', strokeLayerFor(d(ref('drawing', '1'), ref('drawing', '0'), ref('image', 'a')), null), 2)
  check('the layer selected wins, under an image or not', strokeLayerFor(d(ref('drawing', '1'), ref('image', 'a'), ref('drawing', '0')), '1'), 1)
  check('one selected that\'s gone counts for nothing', strokeLayerFor(d(ref('drawing', '0')), '5'), 0)
  const full = Array.from({ length: MAX_DRAWING_LAYERS }, (_, i) => ref('drawing', String(i)))
  check(`${MAX_DRAWING_LAYERS} layers: no more, the topmost after all`, strokeLayerFor([...full, ref('image', 'a')], null), MAX_DRAWING_LAYERS - 1)

  // Taking something out: what's left stays where it is.
  const is = (k: LayerKind, i: string) => (r: LayerRef) => r.kind === k && r.id === i
  const after = (o: LayerRef[] | null, next: Partial<typeof ids>) => stackOf(o, { image: [], drawing: [], icon: [], qr: [], text: [], ...next })
  {
    const under = [ref('drawing', '0'), ref('image', 'a')]
    const o = orderWithout(under, is('drawing', '0'))
    check('the last drawing layer out of [d0, a]: no order left', o, null)
    const layer = strokeLayerFor(after(o, { image: ['a'] }), null)
    check('...and the next line lands over the image', [layer, text(after(o, { image: ['a'], drawing: [String(layer)] }))], [0, 'image a, drawing 0'])
    const under2 = [ref('drawing', '0'), ref('drawing', '1'), ref('image', 'a')]
    const o2 = orderWithout(under2, is('drawing', '0'))
    check('d0 out of [d0, d1, a]: d1 keeps its place', text(o2!), 'drawing 1, image a')
    const layer2 = strokeLayerFor(after(o2, { image: ['a'], drawing: ['1'] }), null)
    check('...and the next line, on the number freed, over the image', [layer2, text(after(o2, { image: ['a'], drawing: ['0', '1'] }))], [0, 'drawing 1, image a, drawing 0'])
    check('every drawing layer at once (Clear drawing)', text(orderWithout([...under2, ref('drawing', '3')], (r) => r.kind === 'drawing') ?? []), '')
    check('...with the rest as they are', text(orderWithout([ref('drawing', '1'), ref('text', 't'), ref('drawing', '0'), ref('image', 'a')], (r) => r.kind === 'drawing')!), 'text t, image a')
  }
  {
    // What came since the order was set has its place from what's there.
    const set = [ref('text', 't'), ref('image', 'a')]
    const added = after(set, { image: ['a', 'b'], text: ['t'] })
    check('an image added over one over the text', text(added), 'text t, image a, image b')
    check('...stays over the text when that one goes', text(after(orderWithout(added, is('image', 'a')), { image: ['b'], text: ['t'] })), 'text t, image b')
    const coded = after(set, { image: ['a'], qr: ['q'], text: ['t'] })
    check('a code added over it stays over the text too', text(after(orderWithout(coded, is('image', 'a')), { qr: ['q'], text: ['t'] })), 'text t, qr q')
    check('the usual order left: none needed', orderWithout([ref('text', 't'), ref('image', 'a'), ref('image', 'b')], is('text', 't')), null)
    check('nothing left', orderWithout([ref('text', 't')], is('text', 't')), null)
    const two = [ref('image', 'a'), ref('drawing', '0'), ref('drawing', '1'), ref('text', 't')]
    check('two drawing layers side by side need one', text(orderWithout(two, is('text', 't'))!), 'image a, drawing 0, drawing 1')
  }

  // A file names each by its place in its list.
  const fileIds = { image: ['a', 'b'], drawing: ['0', '1'], icon: [], qr: ['q'], text: ['t', 'u'] }
  check('the usual order isn\'t saved', stackToFile(stackOf(null, ids), ids), null)
  const saved = stackToFile(stackOf(order, ids), fileIds)
  check('another is, by place', saved, [['text', 0], ['image', 0], ['qr', 0], ['drawing', 0], ['text', 1], ['image', 1]])
  check('...and comes back for fresh ids', text(stackFromFile(saved, { image: ['A', 'B'], qr: ['Q'], text: ['T', 'U'] })!), 'text T, image A, qr Q, drawing 0, text U, image B')
  check('a drawing layer goes by its number', stackToFile([ref('drawing', '3'), ref('image', 'a')], fileIds), [['drawing', 3], ['image', 0]])
  check('no stack: null', [stackFromFile(null, fileIds), stackFromFile(undefined, fileIds)], [null, null])
  check('an image that didn\'t open has no id: stackOf drops it, and the next keeps its own place',
    text(stackOf(stackFromFile([['text', 0], ['image', 0], ['image', 1]], { image: ['', 'B'], qr: [], text: ['T'] }), { image: ['B'], drawing: [], icon: [], qr: [], text: ['T'] })), 'text T, image B')
}

console.log('\n9. Layers: the walk')
{
  const box = (id: string, text: string): TextBox => newTextBox({ width: W, height: H }, text, { id })
  const stroke = (layer?: number): Stroke => ({ tool: 'line', ink: 'red', w: 2, pts: [[0, 0], [9, 9]], ...(layer === undefined ? {} : { layer }) })
  const r = (kind: LayerKind, id: string): LayerRef => ({ kind, id })
  const a = qr({ id: 'a', x: 0, y: 0, margin: 1, scale: 2 }), b = qr({ id: 'b', x: 80, y: 200, margin: 1, scale: 2 })
  const s0 = stroke(), s1 = stroke(1), t = box('t', 'Hello'), u = box('u', 'There'), l = box('l', '{tempC}')
  const design = { strokes: [s0], qrs: [a, b], boxes: [t, u] }
  const shape = (runs: ReturnType<typeof stampRuns>) => runs.map((x) => (x.kind === 'qr' ? `qr ${x.qrs.map((q) => q.id)}` : x.kind === 'text' ? `text ${x.boxes.map((c) => c.id)}`
    : x.kind === 'icon' ? `icon ${x.icons.map((c) => c.id)}` : x.kind === 'drawing' ? `drawing ${x.strokes.length}` : `image ${x.id}`))
  const usual = stackOf(null, layerIds({ images: [{ id: 'i' }, { id: 'j' }], ...design }))
  check('the usual order: three steps, the drawing, the codes, the text', shape(stampRuns(usual, design)), ['drawing 1', 'qr a,b', 'text t,u'])
  check('an image below every stamp needs no step', shape(stampRuns([r('image', 'i'), r('qr', 'a')], design)), ['qr a'])
  check('an image over a stamp does', shape(stampRuns([r('qr', 'a'), r('image', 'i'), r('qr', 'b')], design)), ['qr a', 'image i', 'qr b'])
  check('codes apart are apart', shape(stampRuns([r('qr', 'a'), r('text', 't'), r('qr', 'b')], design)), ['qr a', 'text t', 'qr b'])
  check('live text is never stamped, and doesn\'t split a run', shape(stampRuns([r('text', 't'), r('text', 'l'), r('text', 'u')], { ...design, boxes: [t, l, u] })), ['text t,u'])
  check('empty text is no step', shape(stampRuns([r('text', 'e'), r('image', 'i')], { ...design, boxes: [box('e', '  ')] })), [])
  check('each drawing layer a step of its own, its strokes together',
    shape(stampRuns([r('drawing', '0'), r('drawing', '1')], { ...design, strokes: [s0, s1, s0] })), ['drawing 2', 'drawing 1'])

  // With stand-ins for the canvas ones, so the calls show.
  const calls: string[] = []
  const stamper = (name: string, mark: number) => (ix: Uint8Array, _w: number, _h: number, items: unknown[]) => {
    calls.push(`${name} ${items.length}`)
    const out = ix.slice()
    out[mark] = 200 + mark
    return out
  }
  const fakes = { strokes: stamper('strokes', 0), qr: stamper('qr', 1), text: stamper('text', 2) } as unknown as Parameters<typeof stampStack>[7]
  const dithered = new Uint8Array(W * H).map((_, i) => i % 4)
  const runs = stampRuns(usual, design)
  stampStack(dithered, W, H, runs, inkIndex, new Map(), [], fakes)
  check('the usual order makes exactly today\'s three stamp calls, in today\'s order', calls, ['strokes 1', 'qr 2', 'text 2'])

  // The cache: stamps stay independent.
  calls.length = 0
  const cache: StampCache = []
  const first = stampStack(dithered, W, H, runs, inkIndex, new Map(), cache, fakes)
  calls.length = 0
  check('the same again: the same picture, and nothing stamped', [stampStack(dithered, W, H, stampRuns(usual, design), inkIndex, new Map(), cache, fakes) === first, calls], [true, []])
  const moved = { ...design, boxes: [{ ...t, x: 40 }, u] }
  stampStack(dithered, W, H, stampRuns(usual, moved), inkIndex, new Map(), cache, fakes)
  check('text moved: only the text stamped again', calls, ['text 2'])
  calls.length = 0
  const live = { ...moved, boxes: [...moved.boxes, l] }
  stampStack(dithered, W, H, stampRuns(stackOf(null, layerIds({ images: [{ id: 'i' }, { id: 'j' }], ...live })), live), inkIndex, new Map(), cache, fakes)
  check('live text added: nothing stamped at all', calls, [])
  calls.length = 0
  const coded = { ...moved, qrs: [{ ...a, x: 2 }, b] }
  stampStack(dithered, W, H, stampRuns(usual, coded), inkIndex, new Map(), cache, fakes)
  check('a code moved: the code, then the text over it, and not the drawing', calls, ['qr 2', 'text 2'])
  calls.length = 0
  stampStack(dithered.slice(), W, H, stampRuns(usual, coded), inkIndex, new Map(), cache, fakes)
  check('a new picture under it all: everything', calls, ['strokes 1', 'qr 2', 'text 2'])
  calls.length = 0
  const fresh: StampCache = []
  stampStack(dithered, W, H, stampRuns(usual, coded), inkIndex, new Map(), fresh, fakes)
  check('an emptied cache (a font landed) stamps everything again', calls, ['strokes 1', 'qr 2', 'text 2'])
  const shorter = stampRuns([r('qr', 'a')], design)
  stampStack(dithered, W, H, shorter, inkIndex, new Map(), fresh, fakes)
  check('the cache holds only the last walk\'s steps', fresh.length, 1)

  // Real stamps over a stand-in for the dithered picture.
  const picture = new Uint8Array(W * H).map((_, i) => (i * 7) % 4)
  const code = qr({ id: 'c', x: 20, y: 30, margin: 1, scale: 2 })
  const p = placeQr(code, W, H)!
  const plain = stampQr(picture, W, H, [code], inkIndex)
  check('in the usual order the walk is the old chain, to the byte',
    Buffer.compare(stampStack(picture, W, H, stampRuns([r('image', 'i'), r('qr', 'c')], { strokes: [], qrs: [code], boxes: [] }), inkIndex, new Map()), plain), 0)
  const inRect = (fn: (x: number, y: number) => boolean) => new Uint8Array(W * H).map((_, i) => (fn(i % W, Math.floor(i / W)) ? 1 : 0))
  const over = stampRuns([r('qr', 'c'), r('image', 'i')], { strokes: [], qrs: [code], boxes: [] })
  const opaque = stampStack(picture, W, H, over, inkIndex, new Map([['i', inRect(() => true)]]))
  check('a code wholly under an opaque image leaves exactly the dithered picture', Buffer.compare(opaque, picture), 0)
  const half = inRect((x) => x < p.x + p.side / 2)
  const cut = stampStack(picture, W, H, over, inkIndex, new Map([['i', half]]))
  check('an image over part of a code: the picture where it covers, the code where it doesn\'t',
    [cut.every((v, i) => v === (half[i] ? picture[i] : plain[i])), Buffer.compare(cut, plain) !== 0], [true, true])
  check('stamps over it still go on top', Buffer.compare(stampStack(picture, W, H, [...over, { kind: 'qr', qrs: [code] }], inkIndex, new Map([['i', inRect(() => true)]])), plain), 0)
  const before = picture.slice()
  stampStack(picture, W, H, over, inkIndex, new Map([['i', half]]))
  check('the picture given is left as it is', Buffer.compare(picture, before), 0)
  check('no mask for it (it didn\'t open): nothing to put back', Buffer.compare(stampStack(picture, W, H, over, inkIndex, new Map()), plain), 0)
  check('nothing to walk: the picture itself', stampStack(picture, W, H, [], inkIndex, new Map()) === picture, true)
  const cache2: StampCache = []
  const hits = stampStack(picture, W, H, over, inkIndex, new Map([['i', half]]), cache2)
  const other = inRect((x) => x >= p.x + p.side / 2)
  const moved2 = stampStack(picture, W, H, over, inkIndex, new Map([['i', other]]), cache2)
  check('the image moved: a new mask, so a new picture', [moved2 !== hits, moved2.every((v, i) => v === (other[i] ? picture[i] : plain[i]))], [true, true])
}

console.log('\n10. Layers: over a QR code')
{
  const r = (kind: LayerKind, id: string): LayerRef => ({ kind, id })
  const live = (id: string) => id === 'l'
  const rect = (x: number): Rect => ({ x, y: 0, w: 20, h: 20 })
  const code = { q: rect(0), p: rect(100) } as Record<string, Rect>
  const rectOf = (id: string) => code[id] ?? null
  /** Everything but `clear` lies over every code. */
  const near = (clear: string[] = []) => (o: LayerRef) => !clear.includes(o.id)
  const found = (m: Map<string, LayerRef[]>) => Object.fromEntries([...m].map(([id, rs]) => [id, rs.map((x) => `${x.kind} ${x.id}`)]))
  check('the usual order: only text and later codes can cover one',
    found(qrCovers([r('image', 'i'), r('drawing', '0'), r('qr', 'q'), r('qr', 'p'), r('text', 't')], live, rectOf, near())),
    { q: ['qr p', 'text t'], p: ['text t'] })
  check('an image and drawing above a code count', found(qrCovers([r('qr', 'q'), r('image', 'i'), r('drawing', '0')], live, rectOf, near())), { q: ['image i', 'drawing 0'] })
  check('text under a code doesn\'t', found(qrCovers([r('text', 't'), r('qr', 'q')], live, rectOf, near())), {})
  check('live text does, wherever it\'s stacked: the tag paints it over everything', found(qrCovers([r('text', 'l'), r('qr', 'q')], live, rectOf, near())), { q: ['text l'] })
  check('only what touches it', found(qrCovers([r('qr', 'q'), r('text', 't'), r('text', 'u')], live, rectOf, near(['t']))), { q: ['text u'] })
  check('a code with no place isn\'t covered', found(qrCovers([r('qr', 'gone'), r('text', 't')], live, rectOf, near())), {})

  const pen: Stroke = { tool: 'pen', ink: 'black', w: 4, pts: [[10, 20], [30, 5], [20, 40]] }
  check('a stroke\'s bounds take in its width', strokeBounds(pen), { x: 8, y: 3, w: 24, h: 39 })
  check('a filled box has no line round it', strokeBounds({ tool: 'fillRect', ink: 'black', w: 6, pts: [[40, 50], [10, 20]] }), { x: 10, y: 20, w: 30, h: 30 })
  const mask = new Uint8Array(20 * 10)
  mask[3 * 20 + 7] = 1
  check('a mask counts inside a rectangle', coverTouches(mask, 20, { x: 7, y: 3, w: 1, h: 1 }), true)
  check('...not beside it, as a see-through part hides nothing', [coverTouches(mask, 20, { x: 8, y: 3, w: 5, h: 5 }), coverTouches(mask, 20, { x: 0, y: 4, w: 20, h: 6 })], [false, false])
  check('...and off the screen is nothing', [coverTouches(mask, 20, { x: -9, y: -9, w: 5, h: 5 }), coverTouches(mask, 20, { x: 25, y: 3, w: 9, h: 9 })], [false, false])
}

console.log('\n11. Icons')
{
  /** Font Awesome's paw (solid), as the catalogue and a design file have it. */
  const PAW: IconDrawing = { set: 'solid', name: 'paw', w: 512, h: 512, path: 'M234.5 92.9c14.3 42.9-.3 86.2-32.6 96.8s-70.1-15.6-84.4-58.5 .3-86.2 32.6-96.8 70.1 15.6 84.4 58.5zM69.2 401.2C121.6 259.9 214.7 224 256 224z' }
  /** A wide one: 640 x 512. */
  const WIDE: IconDrawing = { set: 'regular', name: 'eye-low-vision', w: 640, h: 512, path: 'M0 0L640 0 640 512 0 512z' }
  const icon = (p: Partial<IconItem> = {}): IconItem => ({ id: 'i', ...PAW, x: 10, y: 20, size: 64, ink: 'black', ...p })

  // Untrusted drawings: a design file's, the catalogue's.
  const ok = (d: Partial<Record<keyof IconDrawing, unknown>>) => isIconDrawing({ ...PAW, ...d })
  check('Font Awesome\'s own: fine, every set', [ok({}), ok({ set: 'regular' }), ok({ set: 'brands', name: '500px' }), ok({ name: '42-group' }), isIconDrawing(WIDE)], [true, true, true, true, true])
  check('a set it hasn\'t: refused', ['pro', 'fas', 'Solid', 'constructor', '__proto__', '', 1, null].map((set) => ok({ set })), Array(8).fill(false))
  check('a name not as Font Awesome spells them: refused',
    ['Paw', 'paw_print', '../paw', '-paw', 'paw-', 'paw--x', 'paw x', '', 'p'.repeat(65), 7].map((name) => ok({ name })), Array(10).fill(false))
  check('...a long one up to 64 is fine', ok({ name: 'p'.repeat(64) }), true)
  check('anything but SVG path data: refused', [
    'M0 0<script>alert(1)</script>', 'M0 0"/><image href=x>', 'M0 0;', 'M0 0\nL1 1', 'M0 0\tL1 1', 'M0 0 url(#x)', 'M0 0 &amp;', 'M0 0 %', 'M0 0 #',
  ].map((path) => ok({ path })), Array(9).fill(false))
  check('...and it starts with a move', ['L0 0', ' M0 0', '0 0', '', 'z'].map((path) => ok({ path })), [false, false, false, false, false])
  check('...numbers in every form SVG has, and every command', ok({ path: 'm1e2,-3.5E-1+4 .5.5L1 1H2V3C1 2 3 4 5 6S1 2 3 4Q1 2 3 4T5 6A1 1 0 0 1 2 2Zl1 1h1v1c0 0 0 0 0 0s0 0 0 0q0 0 0 0t0 0a1 1 0 0 0 1 1z' }), true)
  check('a huge path: refused, the longest allowed fine', [ok({ path: `M${'0 '.repeat(ICON_PATH_MAX)}` }), ok({ path: `M${' '.repeat(ICON_PATH_MAX - 1)}` })], [false, true])
  check('an odd viewBox: refused', [0, -512, 0.5, NaN, Infinity, ICON_VIEWBOX_MAX + 1, '512', null].flatMap((v) => [ok({ w: v }), ok({ h: v })]), Array(16).fill(false))
  check('...any from 1 to the most is fine', [ok({ w: 1, h: ICON_VIEWBOX_MAX }), ok({ w: 37.5 })], [true, true])
  check('no path at all, or not a string', [ok({ path: undefined }), ok({ path: ['M0 0'] }), isIconDrawing({})], [false, false, false])

  // Where it is.
  check('a square one: size each way', iconBox(icon()), { w: 64, h: 64 })
  check('a wide one: size across, the rest in proportion', iconBox({ ...WIDE, size: 100 }), { w: 100, h: 80 })
  check('...and a tall one: size down', iconBox({ w: 256, h: 512, size: 100 }), { w: 50, h: 100 })
  check('its rectangle', iconRect(icon({ x: -3, y: 7 })), { x: -3, y: 7, w: 64, h: 64 })
  const it = icon()
  check('kept on the screen as it is: the same object', fitIcon(it, W, H) === it, true)
  check('off any edge, but some of it stays on, as text', [fitIcon(icon({ x: -500, y: 900 }), W, H), fitIcon(icon({ x: 900, y: -500 }), W, H)].map((i) => [i.x, i.y]),
    [[TEXT_ON_SCREEN - 64, H - TEXT_ON_SCREEN], [W - TEXT_ON_SCREEN, TEXT_ON_SCREEN - 64]])
  // A box that isn't square is a fraction across (92 x 73.6 here): its place stays whole, so its file opens as it was.
  const wide = icon({ ...WIDE, size: 92 })
  const pushed = [{ x: -500 }, { y: -500 }, { x: 900 }, { y: 900 }].map((p) => changeIcon(wide, p, W, H))
  check('...a wide one too, off each edge: in whole px, still 15 px and more of it on', pushed.map((i) => {
    const r = iconRect(i), on = Math.min(r.x + r.w, W) - Math.max(r.x, 0), down = Math.min(r.y + r.h, H) - Math.max(r.y, 0)
    return Number.isInteger(i.x) && Number.isInteger(i.y) && Math.min(on, down) > TEXT_ON_SCREEN - 1
  }), [true, true, true, true])
  check('...and it stays put when fitted again', pushed.every((i) => fitIcon(i, W, H) === i), true)
  check('a place a fraction off comes in whole', [fitIcon(icon({ x: 10.4, y: 20.6 }), W, H)].map((i) => [i.x, i.y]), [[10, 21]])
  check('...a new size of a wide one too', [changeIcon(wide, { size: 61 }, W, H)].map((i) => [Number.isInteger(i.x), Number.isInteger(i.y)]), [[true, true]])
  check('all it may draw on: its box and a sixth of its size round it', iconBleedRect(icon({ size: 60 })), { x: 0, y: 10, w: 80, h: 80 })
  const bigger = changeIcon(it, { size: 100 }, W, H)
  check('a new size grows about its centre', [bigger.x, bigger.y, bigger.size], [-8, 2, 100])
  check('...and shrinking back lands where it started', [changeIcon(bigger, { size: 64 }, W, H)].map((i) => [i.x, i.y]), [[10, 20]])
  check('...unless the change places it', [changeIcon(it, { size: 100, x: 50, y: 60 }, W, H)].map((i) => [i.x, i.y]), [[50, 60]])
  const swapped = changeIcon(it, { ...WIDE }, W, H)
  check('another icon in its place: the same size, about the same centre', [swapped.name, swapped.size, swapped.x, swapped.y, iconBox(swapped)], ['eye-low-vision', 64, 10, 26, { w: 64, h: 51.2 }])
  check('the same object handed in is left as it was', [it.x, it.size, it.name], [10, 64, 'paw'])
  const n = newIcon(PORTRAIT, PAW)
  check('a new one: centred, half the short side, black, with its drawing', [n.x, n.y, n.size, n.ink, n.path === PAW.path, typeof n.id], [46, 134, 92, 'black', true, 'string'])
  check('...on every screen, in the size range', PANELS.flatMap((p) => (['portrait', 'landscape'] as const).map((o) => {
    const s = displaySize(o, p), i = newIcon(s, WIDE), r = iconRect(i)
    return i.size >= ICON_SIZE[0] && i.size <= ICON_SIZE[1] && r.x >= 0 && r.y >= 0 && r.x + r.w <= s.width && r.y + r.h <= s.height
  })), Array(PANELS.length * 2).fill(true))
  check('...two new ones never share an id', newIcon(PORTRAIT, PAW).id !== newIcon(PORTRAIT, PAW).id, true)
  const moved = shiftDesign({ boxes: [], strokes: [], qrs: [], icons: [it] }, 8, -12)
  check('moved to another screen with the rest', [moved.icons[0].x, moved.icons[0].y], [18, 8])
  check('...a design with no list of icons gets none', 'icons' in shiftDesign({ boxes: [], strokes: [], qrs: [] }, 8, -12), false)

  // Layers.
  const ref = (kind: LayerKind, id: string): LayerRef => ({ kind, id })
  const text = (st: readonly LayerRef[]) => st.map((r) => `${r.kind} ${r.id}`).join(', ')
  const ids: LayerIds = { image: ['a'], drawing: ['0'], icon: ['i', 'j'], qr: ['q'], text: ['t'] }
  check('the usual order: images, drawing, icons, QR codes, text', text(stackOf(null, ids)), 'image a, drawing 0, icon i, icon j, qr q, text t')
  check('...is default, and needs no order saved', [isDefaultStack(stackOf(null, ids)), stackToFile(stackOf(null, ids), ids)], [true, null])
  check('an icon over the text isn\'t', isDefaultStack([ref('text', 't'), ref('icon', 'i')]), false)
  check('...nor one under the drawing', isDefaultStack([ref('icon', 'i'), ref('drawing', '0')]), false)
  const bare = [ref('text', 't'), ref('image', 'a')]
  check('a new icon in an order: over the images, under codes and text on top',
    [text(stackOf(bare, { ...ids, drawing: [], icon: ['n'], qr: [] })), text(stackOf([ref('image', 'a'), ref('qr', 'q'), ref('text', 't')], { ...ids, drawing: [], icon: ['n'] }))],
    ['text t, image a, icon n', 'image a, icon n, qr q, text t'])
  check('...and its list has the last word on which icon is over which',
    text(stackOf([ref('icon', 'i'), ref('text', 't'), ref('icon', 'j')], { ...ids, image: [], drawing: [], qr: [], icon: ['j', 'i'] })), 'icon j, text t, icon i')
  const order = [ref('icon', 'j'), ref('image', 'a'), ref('text', 't'), ref('icon', 'i'), ref('qr', 'q'), ref('drawing', '0')]
  const saved = stackToFile(stackOf(order, ids), ids)
  // The places go to the list in its order, as for every kind: i first.
  check('a file names icons by their place', saved, [['icon', 0], ['image', 0], ['text', 0], ['icon', 1], ['qr', 0], ['drawing', 0]])
  check('...and they come back for fresh ids', text(stackFromFile(saved, { image: ['A'], icon: ['I', 'J'], qr: ['Q'], text: ['T'] })!), 'icon I, image A, text T, icon J, qr Q, drawing 0')
  check('...or go, read where there\'s no list of icons (stackOf puts them back in their place)', text(stackFromFile(saved, { image: ['A'], qr: ['Q'], text: ['T'] })!), 'image A, text T, qr Q, drawing 0')
  check('a design\'s icons, by id; none without a list', [layerIds({ images: [], strokes: [], qrs: [], boxes: [], icons: [icon({ id: 'x' }), icon({ id: 'y' })] }).icon,
    layerIds({ images: [], strokes: [], qrs: [], boxes: [] }).icon], [['x', 'y'], []])
  const { rows } = layerRows(stackOf(null, ids), () => false)
  check('rows, top first: icons under codes and text', text(rows), 'text t, qr q, icon j, icon i, drawing 0, image a')
  // Without icons nothing moves: the stacks of section 8, by the very same code.
  const old = { image: ['a', 'b'], drawing: ['0'], icon: [], qr: ['q'], text: ['t', 'u'] }
  check('a design without icons stacks as it always did', [text(stackOf(null, old)), isDefaultStack(stackOf(null, old))], ['image a, image b, drawing 0, qr q, text t, text u', true])

  // The walk.
  const boxOf = (id: string): TextBox => newTextBox({ width: W, height: H }, 'Hi', { id })
  const st: Stroke = { tool: 'line', ink: 'red', w: 2, pts: [[0, 0], [9, 9]] }
  const i1 = icon({ id: 'i' }), i2 = icon({ id: 'j', x: 100 }), code = qr({ id: 'q' }), t = boxOf('t')
  const design = { strokes: [st], qrs: [code], boxes: [t], icons: [i1, i2] }
  const shape = (runs: ReturnType<typeof stampRuns>) => runs.map((x) => (x.kind === 'icon' ? `icon ${x.icons.map((c) => c.id)}` : x.kind === 'qr' ? `qr ${x.qrs.map((c) => c.id)}`
    : x.kind === 'text' ? `text ${x.boxes.map((c) => c.id)}` : x.kind === 'drawing' ? `drawing ${x.strokes.length}` : `image ${x.id}`))
  const usual = stackOf(null, layerIds({ images: [{ id: 'a' }], ...design }))
  check('the usual order: drawing, the icons as one step, codes, text', shape(stampRuns(usual, design)), ['drawing 1', 'icon i,j', 'qr q', 'text t'])
  check('icons apart are apart', shape(stampRuns([ref('icon', 'i'), ref('qr', 'q'), ref('icon', 'j')], design)), ['icon i', 'qr q', 'icon j'])
  check('an image over an icon is a step', shape(stampRuns([ref('icon', 'i'), ref('image', 'a'), ref('icon', 'j')], design)), ['icon i', 'image a', 'icon j'])
  check('one that isn\'t in the design is no step, and no list of icons none', [shape(stampRuns([ref('icon', 'gone')], design)), shape(stampRuns(usual, { ...design, icons: undefined }))],
    [[], ['drawing 1', 'qr q', 'text t']])
  const calls: string[] = []
  const stamper = (name: string, mark: number) => (ix: Uint8Array, _w: number, _h: number, items: unknown[]) => {
    calls.push(`${name} ${items.length}`)
    const out = ix.slice()
    out[mark] = 200 + mark
    return out
  }
  const fakes = { strokes: stamper('strokes', 0), icon: stamper('icon', 3), qr: stamper('qr', 1), text: stamper('text', 2) } as unknown as Parameters<typeof stampStack>[7]
  const dithered = new Uint8Array(W * H).map((_, i) => i % 4)
  const cache: StampCache = []
  const first = stampStack(dithered, W, H, stampRuns(usual, design), inkIndex, new Map(), cache, fakes)
  check('stamped in that order, each once', [calls.splice(0), [...first.slice(0, 4)]], [['strokes 1', 'icon 2', 'qr 1', 'text 1'], [200, 201, 202, 203]])
  stampStack(dithered, W, H, stampRuns(usual, design), inkIndex, new Map(), cache, fakes)
  check('the same again: nothing stamped', calls.splice(0), [])
  const nudged = { ...design, icons: [{ ...i1, x: 11 }, i2] }
  stampStack(dithered, W, H, stampRuns(usual, nudged), inkIndex, new Map(), cache, fakes)
  check('an icon moved: the icons and what\'s over them, not the drawing', calls.splice(0), ['icon 2', 'qr 1', 'text 1'])
  const covered = stampStack(dithered, W, H, stampRuns([ref('icon', 'i'), ref('image', 'a')], design), inkIndex, new Map([['a', new Uint8Array(W * H).fill(1)]]), [], fakes)
  check('an opaque image over an icon hides it: the dithered picture', Buffer.compare(covered, dithered), 0)
}

console.log(fail ? `\n${fail} FAILURE(S)` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
