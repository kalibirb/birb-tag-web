/**
 * Templates: every one, on every screen it's made for, both shapes, at QR
 * margins 2, 3 and 4, sized by a fixture of Urbanist's real numbers (read in
 * Chrome). Node has no font: how they look takes a browser.
 * node --experimental-strip-types src/lib/templates.test.ts
 */
import { faEyeLowVision } from '@fortawesome/free-solid-svg-icons/faEyeLowVision'
import { faPaw } from '@fortawesome/free-solid-svg-icons/faPaw'
import { faVolumeXmark } from '@fortawesome/free-solid-svg-icons/faVolumeXmark'
import {
  boxSize, changeQr, iconRect, isDefaultStack, isIconDrawing, isLive, layerIds, overlaps, placeQr, qrMaxVersion, qrProblem, qrRect, shortSide, stackOf, stampRuns,
  ICON_SIZE, QR_DEFAULTS, QR_MARGIN, type Measure, type Rect, type TextBox,
} from './compose.ts'
import { iconDrawing } from './icons.ts'
import { DEFAULT_ADJUST, DITHER_MODES } from './image.ts'
import { LIVE, compileTemplate, encodeLayout, liveMaxWidth, rotOf } from './live.ts'
import { PANELS, displaySize, orientationFor, shapeOf, type Panel, type PanelKey, type Shape } from './panel.ts'
import { DESIGN_VERSION, DESIGN_VERSION_QR, encodeDesign, parseDesign, type DesignDoc } from './designfile.ts'
import { FRAME_MIN, clampFrame, frameFit, frameSides, clampFramed, photoRect, type PhotoFrame } from './photofit.ts'
import { figureMask, figurePixels } from './photoslot.ts'
import { TEMPLATES, TEMPLATE_GROUPS, TEMPLATE_QR, layoutTemplate, showsTemp, templatesFor, type Template, type TemplateDesign } from './templates.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}

/** Each placeholder's width in ems. One that isn't here throws: change a word, measure it again. */
const EM: Record<string, number> = {
  'Name|700': 2.699, '1 piece|400': 2.891, '$|700': 0.604, '67|700': 1.099, '.00|400': 1.361, 'Without card $621.00|400': 9.069,
  'SALE|700': 2.36, '@handle|400': 3.845, 'Scan me|700': 3.939, 'HELLO|700': 2.967, 'my name is|400': 5.034,
  'SPECIAL|700': 3.919, 'Was $621.00|400': 5.345, 'NOW|700': 2.341, 'FRESH TODAY|700': 6.38, 'Event name|700': 5.368,
  'Role|400': 1.835, 'Ask me anything|700': 7.576,
  'each|400': 2.159, '500 g|400': 2.532, 'Per 100 g|400': 3.906, '$13.40|700': 2.824, '$4 each|400': 3.534, '3 for $10|700': 3.814,
  '3 for|700': 2.036, '$10|700': 1.539, '30%|700': 1.87, 'OFF|700': 1.73, 'Scan to pay|700': 5.402, 'Size|400': 1.855, 'M|700': 0.935,
  'Small|400': 2.451, 'Medium|400': 3.589, 'Large|400': 2.496, '4|700': 0.579, '5|700': 0.575, '6|700': 0.549,
  'COMMISSIONS|700': 7.126, 'OPEN|700': 2.526, 'Headshot|400': 4.192, 'Half body|400': 4.22, 'Full body|400': 3.852,
  '$30|700': 1.72, '$50|700': 1.753, '$80|700': 1.754, 'MENU|700': 2.817, 'Item|400': 1.994,
  '$3.00|700': 2.527, '$4.00|700': 2.594, '$5.00|700': 2.59, '$6.00|700': 2.565, '$7.00|700': 2.565,
  'Hugs|700': 2.231, 'Photos|700': 2.974, 'Ask first|700': 3.653, 'Go ahead|700': 4.461, 'Boops|700': 2.705, 'Yes please|700': 4.752,
  'Pronouns|700': 4.041, 'they / them|700': 5.222, 'they|700': 1.995, 'them|700': 2.342, 'Social battery|700': 6.368, 'Charged|700': 3.959,
  'My first con!|700': 5.514, 'Say hi!|700': 3.019, 'My|700': 1.451, 'first|700': 1.757, 'con!|700': 1.826, 'Fox|700': 1.55,
  'Suit by @maker|400': 6.919, 'Suit by|400': 2.984, '@maker|400': 3.695, 'Silent|700': 2.554, 'suiter|700': 2.494,
  "I can't|700": 2.67, 'see well|700': 3.617, 'Say hi from the front|700': 9.313, 'Say hi from|700': 5.187, 'the front|700': 3.886, 'Come in|400': 3.631, 'Back soon|700': 4.502, 'Back at 3:00|700': 5.539, 'Back|700': 2.18,
  'soon|700': 2.083, 'Back at|400': 3.268, '3:00|700': 1.922, 'Busy|700': 2.087, 'In a meeting|700': 5.635, 'DO NOT|700': 3.704, 'DISTURB|700': 4.02,
  'Sleeping|400': 3.798, 'TABLE|700': 2.888, '42|700': 1.15, 'Artist alley|400': 4.575, 'SERVING|700': 4.198, '17|700': 0.88, 'Wi-Fi|700': 2.272,
  'Network|400': 3.7, 'Network name|700': 6.665, 'Password|400': 4.18, 'password|700': 4.391, 'IF FOUND|700': 4.245, 'please return to|400': 6.883,
  '@handle|700': 4.026, 'UP NEXT|700': 4.034, 'Event|700': 2.543, '3:00 PM|700': 3.591, 'Room B|400': 3.33, 'SCHEDULE|700': 4.916,
  '10:00|700': 2.345, 'Event|400': 2.439, '11:30|700': 2.001, '1:00|700': 1.741, '2:30|700': 1.913, '4:00|700': 1.99, 'Winter clothes|700': 6.376,
  'Packed Nov 12|400': 6.128, 'Winter|700': 2.967, 'clothes|700': 3.17, 'Packed|400': 3.159, 'Nov 12|700': 2.91, 'Inside|700': 2.655,
  'Is Name fed?|700': 5.959, 'YES|700': 1.816, 'Ignore the begging|400': 8.284, 'Is Name|700': 3.645, 'fed?|700': 2.074, 'CAT|700': 1.942, 'Flight risk|400': 4.027, 'INSIDE|700': 3.052,
  'Shut the door|700': 6.121, 'Loves|700': 2.54, 'naps|400': 2.134, 'Hates|700': 2.578, 'baths|400': 2.483, 'Best|700': 1.905, 'friends|700': 3.12,
  'Caption|700': 3.562,
  // Typed over them, below.
  '20|700': 1.151, 'XXL|700': 1.977,
  'CLOSED|700': 3.784, 'Opens at 10|400': 5.146, '128|700': 1.447, '105|700': 1.509, 'No thanks|700': 4.475, 'ArtistAlley-Guest-5G|700': 9.561,
  'sunny-otter-tea-2026|700': 9.871, '10:30 PM|700': 3.944, 'Fursuit parade|400': 6.276, 'Dance battle|700': 5.817, 'Main Hall B|400': 4.779,
  'she / they|700': 4.421, 'she|700': 1.542, 'My 10th con!|700': 5.607, '10th|700': 1.85, 'Say hello!|700': 4.343, 'Sparkles|700': 3.948,
  'Maned wolf|700': 5.403,
}
/** Urbanist with textBaseline 'top': the top of a capital, the baseline and the bottom of a descender, ems down. */
const [CAP, BASE, LOW] = [0.0917, 0.7917, 1.0417]
/** As compose.ts lays a box out. */
const fixture = (wider = 1): Measure => (b) => {
  const em = EM[`${b.text}|${b.bold ? 700 : 400}`]
  if (em === undefined) throw new Error(`no width for ${b.text}: measure it`)
  const top = 3 + b.size * 0.08
  return {
    w: Math.ceil(em * b.size * wider) + 6, h: Math.round(b.size * 1.15) + 6, pad: 3,
    capTop: top + CAP * b.size, baseline: top + BASE * b.size, descent: top + LOW * b.size,
  }
}
const measure = fixture()

const SHAPES: Shape[] = ['landscape', 'portrait']
const screens = PANELS.flatMap((panel) => SHAPES.map((shape) => {
  const orientation = orientationFor(shape, panel)
  return { panel, shape, orientation, size: displaySize(orientation, panel) }
}))
const MARGINS = [2, 3, 4]
/** The screens a template is made for. */
const screensOf = (t: Template) => screens.filter((s) => !t.panels || t.panels.includes(s.panel.key))

/** The letters of a box, or all of it where it has a fill: what's really drawn. */
function drawnRect(b: TextBox, m: Measure): Rect {
  if (isLive(b)) return { x: b.x, y: b.y, ...boxSize(b) }
  const f = m(b)
  if (b.fill) return { x: b.x, y: b.y, w: f.w, h: f.h }
  const bottom = /[gjpqy@]/.test(b.text) ? f.descent : f.baseline
  return { x: b.x + f.pad, y: b.y + f.capTop, w: f.w - 2 * f.pad, h: bottom - f.capTop }
}
/** The whole box, as the editor's "may not scan" warning compares it. */
function wholeRect(b: TextBox, m: Measure): Rect {
  if (isLive(b)) return { x: b.x, y: b.y, ...boxSize(b) }
  const { w, h } = m(b)
  return { x: b.x, y: b.y, w, h }
}
const onScreen = (r: Rect, W: number, H: number) => r.x >= 0 && r.y >= 0 && r.x + r.w <= W && r.y + r.h <= H
/** A band's rectangle. */
const bandRect = ({ pts: [[x0, y0], [x1, y1]] }: TemplateDesign['strokes'][number]): Rect => ({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 })

/** The inks all over a rectangle: a band, or the background. */
function inksIn(r: Rect, d: TemplateDesign): Set<string> {
  const inks = new Set<string>(), STEPS = 8
  for (let i = 0; i <= STEPS; i++) for (let j = 0; j <= STEPS; j++) {
    const x = r.x + (r.w * i) / STEPS, y = r.y + (r.h * j) / STEPS
    inks.add(d.strokes.findLast((s) => s.pts[0][0] <= x && x <= s.pts[1][0] && s.pts[0][1] <= y && y <= s.pts[1][1])?.ink ?? d.background)
  }
  return inks
}
/** The inks all over a box's letters: its fill, a band, or the background. */
const behind = (b: TextBox, d: TemplateDesign, m: Measure): Set<string> => (b.fill ? new Set([b.fill]) : inksIn(drawnRect(b, m), d))

/** What a template's codes hold on a screen this shape, in order: each slot's own text, or the site. */
const codesOf = (t: Template, W: number, H: number) => (H > W ? t.tall : t.wide).flatMap((s) => (s.kind === 'qr' ? [s.text ?? TEMPLATE_QR] : []))

/** All that's wrong with a design on a screen, its codes holding `codes`. */
function problems(d: TemplateDesign, panel: Panel, W: number, H: number, m: Measure, margin: number, codes: string[]): string[] {
  const bad: string[] = []
  const drawn = d.boxes.map((b) => ({ b, r: drawnRect(b, m) }))
  for (const { b, r } of drawn) {
    if (!onScreen(r, W, H)) bad.push(`${b.text} off the screen: ${JSON.stringify(r)}`)
    const under = behind(b, d, m)
    if (under.has(b.ink)) bad.push(`${b.text} is ${b.ink} on ${b.ink}`)
    if (under.size > 1) bad.push(`${b.text} half off its band: ${[...under].join(' and ')}`)
    if (!isLive(b) && (!Number.isInteger(b.size) || b.size < 10 || b.size > 140)) bad.push(`${b.text} size ${b.size}`)
    if (isLive(b) && (!Number.isInteger(b.scale) || b.scale < 1 || b.scale > LIVE.maxScale)) bad.push(`${b.text} scale ${b.scale}`)
    if (!Number.isInteger(b.x) || !Number.isInteger(b.y)) bad.push(`${b.text} between pixels`)
  }
  drawn.forEach((a, i) => drawn.slice(i + 1).forEach((o) => { if (overlaps(a.r, o.r)) bad.push(`${a.b.text} on ${o.b.text}`) }))
  for (const s of d.strokes) if (s.pts.some(([x, y]) => x < 0 || y < 0 || x > W || y > H)) bad.push('a band off the screen')
  // An icon: whole, in whole px, on one ink not its own, clear of the text and of the other icons.
  for (const [i, it] of d.icons.entries()) {
    const r = iconRect(it), under = inksIn(r, d)
    if (!onScreen(r, W, H)) bad.push(`the ${it.name} icon off the screen: ${JSON.stringify(r)}`)
    if (![it.x, it.y, it.size].every(Number.isInteger)) bad.push(`the ${it.name} icon between pixels`)
    if (it.size < ICON_SIZE[0] || it.size > ICON_SIZE[1]) bad.push(`the ${it.name} icon size ${it.size}`)
    if (!isIconDrawing({ ...it } as object)) bad.push(`the ${it.name} icon can't be drawn`)
    if (under.has(it.ink)) bad.push(`the ${it.name} icon is ${it.ink} on ${it.ink}`)
    if (under.size > 1) bad.push(`the ${it.name} icon half off its band: ${[...under].join(' and ')}`)
    for (const { b, r: t } of drawn) if (overlaps(t, r)) bad.push(`${b.text} on the ${it.name} icon`)
    for (const o of d.icons.slice(i + 1)) if (overlaps(iconRect(o), r)) bad.push(`the ${it.name} icon on the ${o.name} icon`)
  }
  if (d.qrs.length !== codes.length) bad.push(`${d.qrs.length} codes for ${codes.length} slots`)
  for (const [i, q] of d.qrs.entries()) {
    const p = placeQr(q, W, H)
    if (!p) { bad.push('no room for the code'); continue }
    if (p.x !== q.x || p.y !== q.y || p.scale !== q.scale) bad.push(`the code was moved: ${JSON.stringify([q.x, q.y, q.scale, p.x, p.y, p.scale])}`)
    if (p.scale < 3) bad.push(`${p.scale} px a module`)
    if (q.margin !== margin) bad.push(`margin ${q.margin}`)
    if (q.text !== codes[i]) bad.push(`it holds ${q.text}`)
    const why = qrProblem(q.text, q.ecc, qrMaxVersion(shortSide(panel)))
    if (why) bad.push(why)
    for (const b of d.boxes) if (overlaps(wholeRect(b, m), qrRect(p))) bad.push(`${b.text} over the code`)
    for (const it of d.icons) if (overlaps(iconRect(it), qrRect(p))) bad.push(`the ${it.name} icon over the code`)
    if (d.photo && overlaps(d.photo.frame, qrRect(p))) bad.push('the frame over the code')
  }
  if (d.photo) bad.push(...frameProblems(d.photo.frame, d, W, H, m))
  return bad
}

/** All that's wrong with a photo slot: it's stacked under the rest (bands too), so nothing may cover it. */
function frameProblems(f: PhotoFrame, d: TemplateDesign, W: number, H: number, m: Measure): string[] {
  const bad: string[] = []
  if (!onScreen(f, W, H)) bad.push(`the frame off the screen: ${JSON.stringify(f)}`)
  if (![f.x, f.y, f.w, f.h].every(Number.isInteger)) bad.push('the frame between pixels')
  if (f.w < FRAME_MIN || f.h < FRAME_MIN) bad.push(`the frame ${f.w} x ${f.h}`)
  if (JSON.stringify(clampFrame(f, W, H)) !== JSON.stringify(f)) bad.push('the frame would be moved on opening')
  if (f.w % 2 || f.h % 2) bad.push('an odd frame: no middle pixel, and off the Frame size slider\'s steps')
  const [least, most] = frameSides(f, W, H)
  if (f.w < least || f.w > most) bad.push(`the frame ${f.w} wide, off the Frame size slider's ${least} to ${most}`)
  for (const b of d.boxes) if (overlaps(wholeRect(b, m), f)) bad.push(`${b.text} over the frame`)
  for (const s of d.strokes) if (overlaps(bandRect(s), f)) bad.push('a band over the frame')
  for (const it of d.icons) if (overlaps(iconRect(it), f)) bad.push(`the ${it.name} icon over the frame`)
  return bad
}

const docOf = (d: TemplateDesign, s: (typeof screens)[number]): DesignDoc => ({
  ...d, name: '', panel: s.panel.key, orientation: s.orientation, images: [],
  adjust: { ...DEFAULT_ADJUST, mode: DITHER_MODES.find((m) => m.key === 'none')!.mode },
})
const noIds = <T extends { id: string }>(l: T[]) => l.map((x) => ({ ...x, id: '' }))
const same = (d: TemplateDesign) => ({ ...d, boxes: noIds(d.boxes), qrs: noIds(d.qrs), icons: noIds(d.icons) })
const byId = (id: string) => TEMPLATES.find((t) => t.id === id)!

console.log('The list')
check('in the order they\'re offered', TEMPLATES.map((t) => t.label), [
  'Price tag', 'Photo price', 'Shelf label', 'Was / now', 'Deli label', 'Big price', 'Unit price', 'Bundle', 'Percent off', 'Scan to pay',
  'Shelf edge', 'Size tag', 'Two items', 'Product card', 'Sizes', 'Commissions', 'Menu', 'Name badge', 'Photo badge', 'Staff tag',
  'Hugs / Photos', 'Boops', 'Pronouns', 'Social battery', 'First con', 'Character card', 'Silent suiter', "Can't see well",
  'Open / Closed', 'Back soon', 'Busy / Free', 'Do not disturb', 'Table number', 'Now serving', 'Wi-Fi', 'If found', 'Up next', 'Schedule', 'Storage label',
  'Calendar', 'Today', 'Thermometer', 'Fed?', 'Cat inside', 'Pet profile', 'Scan me', 'Photo card',
])
check('the groups, in that order', TEMPLATE_GROUPS.map((g) => [g, TEMPLATES.filter((t) => t.group === g).map((t) => t.id)]), [
  ['Price labels', [
    'price-tag', 'photo-price', 'shelf-label', 'was-now', 'deli-label', 'big-price', 'unit-price', 'bundle', 'percent-off', 'scan-to-pay',
    'shelf-edge', 'size-tag', 'two-items', 'product-card',
  ]],
  ['Price lists', ['sizes', 'commissions', 'menu']],
  ['Name tags', ['name-badge', 'photo-badge', 'staff-tag']],
  ['Con', ['hugs-photos', 'boops', 'pronouns', 'social-battery', 'first-con', 'character-card', 'silent-suiter', 'cant-see']],
  ['Signs', ['open-closed', 'back-soon', 'busy-free', 'do-not-disturb', 'table-number', 'now-serving']],
  ['Info', ['wifi', 'if-found', 'up-next', 'schedule', 'storage-label']],
  ['Live', ['calendar', 'today', 'thermometer']],
  ['Pets', ['fed', 'cat-inside', 'pet-profile']],
  ['More', ['scan-me', 'photo-card']],
])
check('a group\'s templates stand together, as the list has them', TEMPLATES.map((t) => t.group), TEMPLATE_GROUPS.flatMap((g) => TEMPLATES.filter((t) => t.group === g).map(() => g)))
check('the ids are all different', new Set(TEMPLATES.map((t) => t.id)).size, TEMPLATES.length)
check('the ones with a photo', TEMPLATES.filter((t) => layoutTemplate(t, screens[0].size, measure).photo).map((t) => t.id),
  ['photo-price', 'shelf-label', 'was-now', 'deli-label', 'product-card', 'photo-badge', 'character-card', 'pet-profile', 'photo-card'])
check('at most one photo a shape', TEMPLATES.flatMap((t) => [t.wide, t.tall]).map((l) => l.filter((x) => x.kind === 'photo').length).filter((n) => n > 1), [])
check('a template with a photo has it both ways', TEMPLATES.filter((t) => t.wide.some((x) => x.kind === 'photo') !== t.tall.some((x) => x.kind === 'photo')).map((t) => t.id), [])
check('the default margin is what they start at', layoutTemplate(TEMPLATES[0], screens[0].size, measure).qrs[0].margin, QR_DEFAULTS.margin)

console.log('By screen size')
const KEYS = PANELS.map((p) => p.key)
const madeRight = (p: readonly PanelKey[]) => p.length > 0 && p.every((k) => KEYS.includes(k)) && new Set(p).size === p.length
check('each made for some real screens, none twice', TEMPLATES.filter((t) => t.panels && !madeRight(t.panels)).map((t) => t.id), [])
check('the ones made for some only', TEMPLATES.filter((t) => t.panels).map((t) => [t.id, t.panels]),
  [['shelf-edge', ['2.6', '2.9']], ['size-tag', ['2.6', '2.9']], ['two-items', ['4.2']], ['product-card', ['4.2']], ['menu', ['4.2']],
    ['up-next', ['2.6', '2.9']], ['schedule', ['4.2']]])
/** Made for every screen, from Con to If found. */
const EVERY = [
  'hugs-photos', 'boops', 'pronouns', 'social-battery', 'first-con', 'character-card', 'silent-suiter', 'cant-see',
  'open-closed', 'back-soon', 'busy-free', 'do-not-disturb', 'table-number', 'now-serving', 'wifi', 'if-found',
]
/** Made for every screen, from Live on. */
const FROM_LIVE = ['calendar', 'today', 'thermometer', 'fed', 'cat-inside', 'pet-profile', 'scan-me', 'photo-card']
const SMALL = [
  'price-tag', 'photo-price', 'shelf-label', 'was-now', 'deli-label', 'big-price', 'unit-price', 'bundle', 'percent-off', 'scan-to-pay',
  'shelf-edge', 'size-tag', 'sizes', 'commissions', 'name-badge', 'photo-badge', 'staff-tag', ...EVERY, 'up-next', 'storage-label', ...FROM_LIVE,
]
const BIG = [
  'price-tag', 'photo-price', 'shelf-label', 'was-now', 'deli-label', 'big-price', 'unit-price', 'bundle', 'percent-off', 'scan-to-pay',
  'two-items', 'product-card', 'sizes', 'commissions', 'menu', 'name-badge', 'photo-badge', 'staff-tag', ...EVERY, 'schedule', 'storage-label', ...FROM_LIVE,
]
const [SMALL_COUNTS, BIG_COUNTS] = [[12, 2, 3, 8, 6, 4, 3, 3, 2], [12, 3, 3, 8, 6, 4, 3, 3, 2]]
check('43 on the smaller screens, 44 on the 4.2"', [SMALL.length, BIG.length], [43, 44])
for (const [k, want, counts] of [['2.6', SMALL, SMALL_COUNTS], ['2.9', SMALL, SMALL_COUNTS], ['4.2', BIG, BIG_COUNTS]] as const) {
  const offered = templatesFor(k)
  check(`${k}": what's offered`, offered.map((t) => t.id), want)
  check(`${k}": in the groups' order`, offered.map((t) => t.group), TEMPLATE_GROUPS.flatMap((g) => offered.filter((t) => t.group === g).map(() => g)))
  check(`${k}": how many in each group, none empty`, TEMPLATE_GROUPS.map((g) => offered.filter((t) => t.group === g).length), counts)
  check(`${k}": every one made for all screens`, TEMPLATES.filter((t) => !t.panels && !offered.includes(t)).map((t) => t.id), [])
}
check('those are all the screens', KEYS, ['2.6', '2.9', '4.2'])
for (const p of PANELS) check(`${p.key}": no group empty`, TEMPLATE_GROUPS.filter((g) => !templatesFor(p.key).some((t) => t.group === g)), [])

console.log('Every template, screen, shape and QR margin')
for (const t of TEMPLATES) for (const s of screensOf(t)) for (const margin of MARGINS) {
  const { width: W, height: H } = s.size, d = layoutTemplate(t, s.size, measure, margin)
  check(`${t.id} ${s.panel.key}" ${W}x${H} margin ${margin}`, problems(d, s.panel, W, H, measure, margin, codesOf(t, W, H)), [])
}

console.log('A font 5% wider still fits')
for (const t of TEMPLATES) for (const s of screensOf(t)) {
  const { width: W, height: H } = s.size, wide = fixture(1.05)
  check(`${t.id} ${W}x${H}`, problems(layoutTemplate(t, s.size, wide), s.panel, W, H, wide, QR_DEFAULTS.margin, codesOf(t, W, H)), [])
}

console.log('Room for what\'s typed in')
/** The design with `from` typed over as `to`, and the cents after it moved along, as by hand. */
const typed = (d: TemplateDesign, from: string, to: string): TemplateDesign => {
  const boxes = d.boxes.map((b) => ({ ...b }))
  boxes.forEach((b, i) => {
    if (b.text !== from) return
    const grow = measure({ ...b, text: to }).w - measure(b).w
    b.text = to
    if (boxes[i + 1]?.text === '.00') boxes[i + 1].x += grow
  })
  return { ...d, boxes }
}
/** What's typed over what, in turn: a word split over lines upright is typed over line by line. */
const TYPED: [id: string, edits: [from: string, to: string][]][] = [
  ['sizes', [['4', '20'], ['5', '20'], ['6', '20']]], ['size-tag', [['M', 'XXL']]],
  // A sign's other state, on another slot.
  ['open-closed', [['OPEN', 'CLOSED'], ['Come in', 'Opens at 10']]],
  ['table-number', [['42', '128']]], ['now-serving', [['17', '105']]],
  ['hugs-photos', [['Ask first', 'No thanks'], ['Go ahead', 'No thanks']]],
  ['wifi', [['Network name', 'ArtistAlley-Guest-5G'], ['password', 'sunny-otter-tea-2026']]],
  ['schedule', [['10:00', '10:30 PM'], ['11:30', '10:30 PM'], ['1:00', '10:30 PM'], ['2:30', '10:30 PM'], ['4:00', '10:30 PM'], ['Event', 'Fursuit parade']]],
  ['up-next', [['Event', 'Dance battle'], ['3:00 PM', '10:30 PM'], ['Room B', 'Main Hall B']]],
  ['pronouns', [['they / them', 'she / they'], ['they', 'she'], ['them', 'they']]],
  ['first-con', [['My first con!', 'My 10th con!'], ['first', '10th'], ['Say hi!', 'Say hello!']]],
  ['character-card', [['Name', 'Sparkles'], ['Fox', 'Maned wolf']]],
]
for (const [id, edits] of TYPED) for (const s of screensOf(byId(id))) {
  const { width: W, height: H } = s.size, d = edits.reduce((d, [from, to]) => typed(d, from, to), layoutTemplate(byId(id), s.size, measure))
  const what = edits.map(([from, to]) => `${to} for ${from}`).join(', ')
  check(`${id} ${W}x${H}: ${what}`, problems(d, s.panel, W, H, measure, QR_DEFAULTS.margin, codesOf(byId(id), W, H)), [])
}

console.log('An ordinary design')
for (const t of TEMPLATES) for (const s of screensOf(t)) {
  const { width: W, height: H } = s.size, name = `${t.id} ${W}x${H}`
  const d = layoutTemplate(t, s.size, measure)
  check(`${name}: nothing but a design's fields, and its photo slot`, Object.keys(d), ['background', 'strokes', 'boxes', 'qrs', 'icons', 'periodMin', 'photo'])
  const text = encodeDesign(docOf(d, s), new Date(0))
  const { doc, warnings } = parseDesign(text)
  check(`${name}: a file opens with no warnings`, warnings, [])
  check(`${name}: and nothing changed`,
    same({ background: doc.background, strokes: doc.strokes, boxes: doc.boxes, qrs: doc.qrs, icons: doc.icons ?? [], periodMin: doc.periodMin!, photo: d.photo }), same(d))
  const file = JSON.parse(text)
  // Icons need version 5; without, an older version, which older builds open.
  check(`${name}: the lowest file version that holds it, no stack`, [d.icons.length ? file.version === DESIGN_VERSION : file.version <= DESIGN_VERSION_QR, 'stack' in file], [true, false])
  check(`${name}: the usual stacking order`, isDefaultStack(stackOf(null, layerIds({ ...d, images: [] }))), true)
  const live = d.boxes.filter(isLive)
  const boxes = live.map((b) => ({ x: b.x, y: b.y, w: boxSize(b).w, scale: b.scale, ink: 1 as const, fill: null, align: b.align, tpl: b.text }))
  check(`${name}: the tag takes its live values`, encodeLayout({ rot: rotOf(s.orientation), periodMin: d.periodMin, boxes }, liveMaxWidth(s.panel)).length > 0, true)
  check(`${name}: all of them known tokens`, live.flatMap((b) => compileTemplate(b.text).bad), [])
  check(`${name}: the same each time`, same(layoutTemplate(t, s.size, measure)), same(d))
  check(`${name}: new ids each time`, layoutTemplate(t, s.size, measure).boxes.some((b, i) => b.id === d.boxes[i].id), false)
  check(`${name}: made for this shape`, shapeOf(s.orientation, s.panel), s.shape)
}

console.log('Its code, changed in the editor')
/** The longest of a tag's own links (lib/bootscreen.ts). */
const TAG_LINK = `https://birbtag.com/#${'x'.repeat(16)}`
/** A Wi-Fi code for a 20-character network and password: 58 bytes, a version-4 code. */
const WIFI_20 = 'WIFI:T:WPA;S:ArtistAlley-Guest-5G;P:sunny-otter-tea-2026;;'
for (const t of TEMPLATES.filter((x) => layoutTemplate(x, screens[0].size, measure).qrs.length)) for (const s of screensOf(t)) {
  const { width: W, height: H } = s.size, d = layoutTemplate(t, s.size, measure)
  const after = (p: Parameters<typeof changeQr>[1]) => {
    const q = changeQr(d.qrs[0], p, W, H), at = placeQr(q, W, H)!
    return [at.x === q.x && at.y === q.y, at.scale === q.scale, [
      ...d.boxes.filter((b) => overlaps(wholeRect(b, measure), qrRect(at))).map((b) => b.text),
      ...(d.photo && overlaps(d.photo.frame, qrRect(at)) ? ['the frame'] : []),
    ]]
  }
  for (let margin = QR_MARGIN[0]; margin <= QR_MARGIN[1]; margin++) {
    check(`${t.id} ${W}x${H}: margin ${margin}, whole and clear of the text`, after({ margin }), [true, true, []])
  }
  check(`${t.id} ${W}x${H}: a tag's own link too`, after({ text: TAG_LINK }), [true, true, []])
  // Its own text is the link's size: what's typed in it is the next size up.
  if (t.id === 'wifi') check(`${t.id} ${W}x${H}: a 20-character network and password too`, after({ text: WIFI_20 }), [true, true, []])
}

console.log('A code with its own text')
const WIFI = byId('wifi')
check('the ones with one', TEMPLATES.filter((t) => [...t.wide, ...t.tall].some((s) => s.kind === 'qr' && s.text)).map((t) => t.id), ['wifi'])
for (const s of screensOf(WIFI)) {
  const { width: W, height: H } = s.size, d = layoutTemplate(WIFI, s.size, measure), [q] = d.qrs
  check(`Wi-Fi ${W}x${H}: it joins the network its words show`, [q.text, ['Network name', 'password'].every((w) => d.boxes.some((b) => b.text === w))],
    ['WIFI:T:WPA;S:Network name;P:password;;', true])
  check(`Wi-Fi ${W}x${H}: sized as a link's, no more`, [new TextEncoder().encode(q.text).length <= 42, placeQr(q, W, H)!.modules.length], [true, 29])
}
const [{ size: { width: W0, height: H0 } }] = screens, wifi20 = { ...layoutTemplate(WIFI, screens[0].size, measure).qrs[0], text: WIFI_20 }
check('20 characters each takes the next size up', [new TextEncoder().encode(WIFI_20).length, placeQr(wifi20, W0, H0)!.modules.length], [58, 33])

console.log('What\'s read first is no smaller')
/** Upright, a label or a note, and what it's for. */
const FIRST: [id: string, label: string, value: string][] = [
  ['wifi', 'Network', 'Network name'], ['wifi', 'Password', 'password'], ['if-found', 'please return to', '@handle'], ['up-next', 'Room B', 'Event'],
]
for (const [id, label, value] of FIRST) for (const s of screensOf(byId(id)).filter((x) => x.size.height > x.size.width)) {
  const d = layoutTemplate(byId(id), s.size, measure), size = (text: string) => d.boxes.find((b) => b.text === text)!.size
  check(`${id} ${s.size.width}x${s.size.height}: ${label} no bigger than ${value}`, size(label) <= size(value), true)
}

console.log('Today on its side')
for (const s of screens.filter((x) => x.size.width > x.size.height)) {
  const { width: W, height: H } = s.size, [weekday, month, day] = layoutTemplate(byId('today'), s.size, measure).boxes
  const after = (a: TextBox, b: TextBox) => b.x - a.x - boxSize(a).w
  check(`${W}x${H}: the weekday, the month and the day, spaced about evenly`,
    [[weekday, month, day].map((b) => b.text), Math.abs(after(weekday, month) - after(month, day)) <= 8], [['{weekday}', '{monthName}', '{day}'], true])
  check(`${W}x${H}: a day of one digit stays by its month`, day.align, 0)
}

console.log('Photo slots')
const INKS = { black: '0,0,0', white: '255,255,255', yellow: '255,255,0', red: '255,0,0' }
for (const t of TEMPLATES.filter((x) => layoutTemplate(x, screens[0].size, measure).photo)) for (const s of screensOf(t)) {
  const { width: W, height: H } = s.size, d = layoutTemplate(t, s.size, measure), { frame: f, field, figure } = d.photo!, name = `${t.id} ${W}x${H}`
  check(`${name}: a good size, and it stands out`, [f.w >= 100, f.h >= 100, field !== figure, field !== d.background], [true, true, true, true])
  const px = figurePixels(d.photo!), seen = new Map<string, number>()
  for (let i = 0; i < px.length; i += 4) {
    const c = `${px[i]},${px[i + 1]},${px[i + 2]}`
    seen.set(c, (seen.get(c) ?? 0) + 1)
    if (px[i + 3] !== 255) seen.set('see-through', 1)
  }
  check(`${name}: its placeholder, the frame's size, in exactly its two inks`, [px.length, [...seen.keys()].sort()], [f.w * f.h * 4, [INKS[field], INKS[figure]].sort()])
  check(`${name}: a figure, with room around it`, [seen.get(INKS[figure])! > 0.15 * f.w * f.h, seen.get(INKS[figure])! < 0.6 * f.w * f.h], [true, true])
  const fit = frameFit(f.w, f.h, W, H, f, 'cover'), r = photoRect(f.w, f.h, W, H, fit)
  check(`${name}: it lands pixel for pixel in its frame`, [r.w, r.h, r.cx - r.w / 2, r.cy - r.h / 2].map((v) => +v.toFixed(6)), [f.w, f.h, f.x, f.y])
  check(`${name}: and stays there`, clampFramed(fit, f, f.w, f.h, W, H), fit)
  // What the editor saves with it in. It keeps a file at version 4, whatever a design without one is.
  const bytes = new TextEncoder().encode('png')
  const text = encodeDesign({ ...docOf(d, s), images: [{ bytes, type: 'image/png', name: 'Photo', fit, frame: f, blank: true }] }, new Date(0))
  const { doc, warnings } = parseDesign(text), im = doc.images[0]
  check(`${name}: a file keeps the slot`, [warnings, JSON.parse(text).version, im.name, im.blank, im.frame, im.fit], [[], 4, 'Photo', true, f, fit])
}

console.log('The figure')
const shoulders = (w: number, h: number) => { const m = figureMask(w, h); return m.slice((h - 1) * w).reduce((a, b) => a + b, 0) }
check('it stands on the bottom edge of a square one', shoulders(120, 120) > 80, true)
check('and in the middle, side to side', [120, 180, 200].map((w) => { const m = figureMask(w, 300); return m.every((v, i) => v === m[i - (i % w) + w - 1 - (i % w)]) }), [true, true, true])
const top = (w: number, h: number) => figureMask(w, h).findIndex(Boolean) / w
check('a tall frame\'s reaches well up it', top(200, 300) / 300 < 0.35, true)

console.log('Icons')
/** Each template's icons, by shape: set, name and ink. */
const iconsOf = (t: Template) => [t.wide, t.tall].map((l) => l.flatMap((x) => (x.kind === 'icon' ? [`${iconDrawing(x.icon).set} ${x.icon.iconName} ${x.ink}`] : [])))
check('the ones with icons, the same both ways', TEMPLATES.filter((t) => iconsOf(t).flat().length).map((t) => [t.id, ...iconsOf(t)]), [
  ['boops', ['solid paw yellow'], ['solid paw yellow']],
  ['silent-suiter', ['solid volume-xmark black'], ['solid volume-xmark black']],
  ['cant-see', ['solid eye-low-vision black'], ['solid eye-low-vision black']],
])
check('Font Awesome\'s own drawings, whole', [faPaw, faVolumeXmark, faEyeLowVision].map((f) => { const d = iconDrawing(f); return [d.w, d.h, d.path === f.icon[4]] }),
  [[512, 512, true], [576, 512, true], [576, 512, true]])
for (const t of TEMPLATES.filter((x) => iconsOf(x).flat().length)) for (const s of screensOf(t)) {
  const { width: W, height: H } = s.size, name = `${t.id} ${W}x${H}`, d = layoutTemplate(t, s.size, measure)
  const slots = (H > W ? t.tall : t.wide).filter((x) => x.kind === 'icon')
  check(`${name}: an icon for each slot, as big as fits it`, d.icons.map((it, i) => {
    const [x, y, w, h] = slots[i].at, r = iconRect(it), slot = { x: x * W, y: y * H, w: w * W, h: h * H }
    // Within its slot (a pixel's rounding aside), and touching it on one side or the other.
    const inside = r.x >= slot.x - 0.5 && r.y >= slot.y - 0.5 && r.x + r.w <= slot.x + slot.w + 0.5 && r.y + r.h <= slot.y + slot.h + 0.5
    return [inside, Math.min(slot.w - r.w, slot.h - r.h) < 1.5]
  }), slots.map(() => [true, true]))
  check(`${name}: stacked over the bands, under the codes and text`, stampRuns(stackOf(null, layerIds({ ...d, images: [] })), d).map((r) => r.kind).filter((k, i, l) => l.indexOf(k) === i),
    [d.strokes.length && 'drawing', 'icon', d.boxes.length && 'text'].filter(Boolean))
  const { doc } = parseDesign(encodeDesign(docOf(d, s), new Date(0)))
  check(`${name}: a file keeps the icons, drawing and all`, noIds(doc.icons ?? []), noIds(d.icons))
}
{
  // The words and the icon, and nothing else: no bands.
  const SUIT = byId('silent-suiter')
  for (const s of screensOf(SUIT)) {
    const { width: W, height: H } = s.size, d = layoutTemplate(SUIT, s.size, measure), [it] = d.icons, r = iconRect(it)
    const words = d.boxes.map((b) => drawnRect(b, measure)), wide = W > H
    check(`silent-suiter ${W}x${H}: Silent suiter, a mute icon, black on yellow, nothing else`,
      [d.boxes.map((b) => b.text).join(' '), d.icons.length, it.name, it.ink, d.boxes.map((b) => b.ink), d.background, d.strokes.length, d.qrs.length, d.photo],
      ['Silent suiter', 1, 'volume-xmark', 'black', ['black', 'black'], 'yellow', 0, 0, null])
    check(`silent-suiter ${W}x${H}: ${wide ? 'the icon beside the words' : 'the icon above the words'}`,
      wide ? words.every((w) => w.x >= r.x + r.w) : words.every((w) => w.y >= r.y + r.h), true)
    check(`silent-suiter ${W}x${H}: both words one size, and big`, [new Set(d.boxes.map((b) => b.size)).size, d.boxes.every((b) => b.size >= 48)], [1, true])
  }
}

console.log('The price tag')
const PRICE = byId('price-tag')
const placed = (d: TemplateDesign) => d.boxes.map((b) => `${b.text} ${b.size}${b.bold ? 'b' : ''}@${b.x},${b.y}`)
const at = (w: number, h: number) => layoutTemplate(PRICE, { width: w, height: h }, measure)
check('384 x 168, by the numbers checked on a real one', placed(at(384, 168)),
  ['Name 44b@5,-2', '1 piece 24@9,42', '$ 33b@9,92', '67 74b@29,62', '.00 34@111,68', 'Without card $621.00 22@9,133', 'SALE 36b@270,118'])
check('168 x 384', placed(at(168, 384)),
  ['Name 50b@5,-6', '1 piece 26@5,46', '$ 33b@5,97', '67 74b@25,67', '.00 34@107,74', 'Without card $621.00 16@5,146', 'SALE 33b@42,179'])
const [{ scale: wide, x: wx, y: wy }] = at(384, 168).qrs, [{ scale: tall, x: tx, y: ty }] = at(168, 384).qrs
check('its code on each', [wide, wx, wy, tall, tx, ty], [3, 272, 5, 4, 26, 244])
check('white on red, on yellow, and no drawing', [at(384, 168).background, at(384, 168).boxes.at(-1)!.fill, at(384, 168).strokes.length], ['yellow', 'red', 0])

console.log('The calendar')
const CAL = byId('calendar')
for (const s of screens) {
  const d = layoutTemplate(CAL, s.size, measure)
  check(`${s.size.width}x${s.size.height}: all live, hourly, date only`,
    [d.boxes.every(isLive), d.periodMin, d.boxes.flatMap((b) => [...b.text.matchAll(/\{(\w+)\}/g)].map((x) => x[1])).filter((k) => !['day', 'monthName', 'weekday', 'year'].includes(k))], [true, 60, []])
}

console.log('The °F/°C setting')
check('the ones with a temperature', TEMPLATES.filter(showsTemp).map((t) => t.id), ['today', 'thermometer'])
const temps = (d: TemplateDesign) => d.boxes.filter((b) => b.text.includes('{temp')).map((b) => b.text)
for (const t of TEMPLATES) for (const s of screensOf(t)) {
  const { width: W, height: H } = s.size, name = `${t.id} ${W}x${H}`
  const f = layoutTemplate(t, s.size, measure), c = layoutTemplate(t, s.size, measure, QR_DEFAULTS.margin, 'C')
  check(`${name}: °F unless asked`, same(layoutTemplate(t, s.size, measure, QR_DEFAULTS.margin, 'F')), same(f))
  if (!showsTemp(t)) { check(`${name}: nothing in °C changes`, same(c), same(f)); continue }
  check(`${name}: °F, and °C`, [temps(f), temps(c)], [['{tempF}°F'], ['{tempC}°C']])
  check(`${name}: °C known to the tag`, temps(c).flatMap((x) => compileTemplate(x).bad), [])
  const inF = { ...c, boxes: c.boxes.map((b) => ({ ...b, text: b.text.replace('{tempC}°C', '{tempF}°F') })) }
  check(`${name}: the same room, and nothing else changes`, [c.boxes.filter(isLive).map(boxSize), same(inF)], [f.boxes.filter(isLive).map(boxSize), same(f)])
}

console.log(fail ? `\n${fail} FAILURE(S)` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
