/**
 * The images' dithering (lib/image.ts dither): greyscale gives only the
 * palette's black and white, in the whole palette's indices, so red and
 * yellow put on over it still reach the tag; off, it's plain ditherImage.
 * The grey is made in image.ts, the library's own (section 7).
 * node --experimental-strip-types src/lib/image.test.ts
 */
import { ditherImage, getPalette, ColorScheme, type ColorPalette } from '@opendisplay/epaper-dithering'
import { DEFAULT_ADJUST, DITHER_MODES, LOOK_PROFILES, PALETTES, TAG_INKS, WHITE_KEY, WHITE_RAMP, blackWhite, coverMask, dither, framePath, inkMap, keyWhite, paletteOf, photoLayer, process as processImage, profileOf, type Adjust, type PaletteKey, type Placed } from './image.ts'
import { INK, INK_RGB, PANELS, ORIENTATIONS, displaySize, packPanelNative, unpackPanelNative, type Ink } from './panel.ts'
import { INK_CODE, placeQr, stampQr, type InkName, type QrItem } from './compose.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}

const KEYS = Object.keys(PALETTES) as PaletteKey[]
const W = 184, H = 360
/** A colourful "photo": hue across, lightness down, a saturated red and yellow block in it. */
function photo(w = W, h = H) {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, hue = (x / w) * 6, l = 1 - y / h
    const f = hue % 1, k = Math.floor(hue)
    const rgb = [[1, f, 0], [1 - f, 1, 0], [0, 1, f], [0, 1 - f, 1], [f, 0, 1], [1, 0, 1 - f]][k] ?? [1, 0, 0]
    const block = y > h / 3 && y < h / 2 ? (x < w / 2 ? [255, 0, 0] : [255, 255, 0]) : null
    for (let c = 0; c < 3; c++) data[i + c] = block ? block[c] : Math.round(255 * Math.min(1, rgb[c] * l * 1.4))
    data[i + 3] = 255
  }
  return { width: w, height: h, data }
}
const PHOTO = photo()
const look = (p: Partial<Adjust> = {}): Adjust => ({ ...DEFAULT_ADJUST, ...p })
/** ditherImage without greyscale: the reference for "off". */
const before = (img: { width: number; height: number; data: Uint8ClampedArray }, a: Adjust, source = PALETTES[a.palette].value) =>
  ditherImage({ width: img.width, height: img.height, data: img.data }, source, {
    mode: a.mode, serpentine: a.serpentine, exposure: a.exposure, saturation: a.saturation,
    shadows: a.shadows, highlights: a.highlights, tone: a.tone, gamut: a.gamut,
  })
const colorsOf = (k: PaletteKey) => {
  const v = PALETTES[k].value
  return (typeof v === 'number' ? getPalette(v) : v as ColorPalette).colors
}
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i])
const used = (ix: Uint8Array) => [...new Set(ix)].sort()
/** Every setting off its default, so a knob that went missing shows. */
const BUSY = { exposure: 1.3, saturation: 1.6, shadows: 0.3, highlights: 0.4, tone: 0.5, gamut: 0.6, serpentine: false }
/** The images over nothing, as photoLayer gives them: `own` colour (the photo's by default), `cover` as alpha. */
function layer(cover: (x: number, y: number) => number, own?: () => number[]) {
  const data = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4
    data.set([...(own ? own() : PHOTO.data.subarray(i, i + 3)), cover(x, y)], i)
  }
  return { width: W, height: H, data }
}
/** ...and as placePhotos lays them: over the background's colour, by how much they cover. */
function over(l: ReturnType<typeof layer>, bg: InkName) {
  const data = new Uint8ClampedArray(l.data.length), under = INK_RGB[INK_CODE[bg]]
  for (let i = 0; i < data.length; i += 4) {
    const a = l.data[i + 3] / 255
    for (let c = 0; c < 3; c++) data[i + c] = Math.round(l.data[i + c] * a + under[c] * (1 - a))
    data[i + 3] = 255
  }
  return { width: l.width, height: l.height, data }
}
const count = (ix: Uint8Array, v: number) => ix.reduce((n, k) => n + (k === v ? 1 : 0), 0)

console.log('1. Off: byte for byte as before')
check('off by default', DEFAULT_ADJUST.grayscale, false)
{
  let n = 0, ok = 0
  for (const palette of KEYS) for (const m of DITHER_MODES) for (const extra of [{}, BUSY]) {
    const a = look({ palette, mode: m.mode, ...extra })
    const want = before(PHOTO, a)
    const got = dither(PHOTO, a)
    // A backdrop only says where no image is: where they all are, it changes nothing.
    const withBackdrop = dither(PHOTO, a, { ink: INK.RED, photos: layer(() => 128) })
    n++
    if (same(got.indices, want.indices) && same(withBackdrop.indices, want.indices)
        && JSON.stringify(got.palette) === JSON.stringify(want.palette)) ok++
  }
  check(`every palette x mode, default and busy settings (${n}): same indices and palette, backdrop or not`, ok, n)
  const a = look({ mode: DITHER_MODES[1].mode })
  const p = processImage(PHOTO, a, 'portrait', PANELS[0])
  const ref = before(PHOTO, a, paletteOf(a.palette, PANELS[0]))
  check('process() packs the same frame as before, in the screen\'s own inks', same(p.frame, packPanelNative(ref.indices, ref.palette, 'portrait', PANELS[0])), true)
}

console.log('\n2. On: only the palette\'s black and white, in the whole palette')
for (const palette of KEYS) {
  const c = colorsOf(palette)
  const full = Object.values(c)
  const black = full.indexOf(c.black), white = full.indexOf(c.white)
  let onlyBW = 0, both = 0, samePalette = 0
  for (const m of DITHER_MODES) {
    const d = dither(PHOTO, look({ palette, mode: m.mode, ...BUSY, grayscale: true }))
    if (used(d.indices).every((i) => i === black || i === white)) onlyBW++
    if (used(d.indices).length === 2) both++
    if (JSON.stringify(d.palette) === JSON.stringify(full)) samePalette++
  }
  const n = DITHER_MODES.length
  check(`${palette}: every mode gives black and white only`, onlyBW, n)
  check(`${palette}: ...both of them (the photo isn't one flat ink)`, both, n)
  check(`${palette}: ...told in the four-ink palette, as off gives it`, [samePalette, full.length], [n, 4])
  const { indexOf } = inkMap(dither(PHOTO, look({ palette, grayscale: true })).palette)
  check(`${palette}: inkMap still finds red and yellow in it`, [INK.RED, INK.YELLOW].map((k) => full[indexOf(k as Ink)]), [c.red, c.yellow])
}
{
  // The red and yellow blocks: in colour they're red and yellow; in greyscale, not.
  const at = (y0: number, y1: number, x0: number, x1: number) => (ix: Uint8Array) => {
    const s = new Set<number>()
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) s.add(ix[y * W + x])
    return [...s].sort()
  }
  const redBlock = at(H / 3 + 4, H / 2 - 4, 4, W / 2 - 4), yellowBlock = at(H / 3 + 4, H / 2 - 4, W / 2 + 4, W - 4)
  const colour = dither(PHOTO, look()), gray = dither(PHOTO, look({ grayscale: true }))
  const { indexOf } = inkMap(colour.palette)
  check('a red and a yellow block: all red, all yellow in colour', [redBlock(colour.indices), yellowBlock(colour.indices)],
        [[indexOf(INK.RED)], [indexOf(INK.YELLOW)]])
  check('...black and white dots in greyscale', [redBlock(gray.indices), yellowBlock(gray.indices)],
        [[indexOf(INK.BLACK), indexOf(INK.WHITE)].sort(), [indexOf(INK.BLACK), indexOf(INK.WHITE)].sort()])
}

console.log('\n3. On: what still counts, and what doesn\'t')
{
  const g = (p: Partial<Adjust>) => dither(PHOTO, look({ grayscale: true, mode: DITHER_MODES[0].mode, ...p })).indices
  const blacks = (ix: Uint8Array) => ix.reduce((n, v) => n + (v === 0 ? 1 : 0), 0)
  check('Colour boost doesn\'t', same(g({ saturation: 0 }), g({ saturation: 2 })), true)
  check('Tame vivid colours doesn\'t', same(g({ palette: 'm42', gamut: 0 }), g({ palette: 'm42', gamut: 1 })), true)
  check('Brightness does: darker, more black', blacks(g({ exposure: 0.6 })) > blacks(g({})) && blacks(g({})) > blacks(g({ exposure: 1.6 })), true)
  for (const k of ['shadows', 'highlights'] as const) check(`${k} does`, same(g({ [k]: 0 }), g({ [k]: 1 })), false)
  check('Even out contrast does, on a measured palette', same(g({ palette: 'm42', tone: 0 }), g({ palette: 'm42', tone: 1 })), false)
  check('Scan pattern does', same(g({ serpentine: true }), g({ serpentine: false })), false)
  check('Colours does: each palette\'s own black and white', KEYS.map((k) => KEYS.filter((o) => o !== k).every((o) => !same(g({ palette: k }), g({ palette: o })))),
        KEYS.map(() => true))
  // The two it dithers with are the palette's own.
  for (const k of KEYS) {
    const two = blackWhite(PALETTES[k].value)
    const c = (typeof two === 'number' ? getPalette(two) : two).colors
    check(`${k}: dithered with its own black and white, nothing else`, [Object.keys(c), c.black, c.white], [['black', 'white'], colorsOf(k).black, colorsOf(k).white])
  }
  check('the idealised one is MONO (its black and white are BWRY\'s)', blackWhite(PALETTES.ideal.value), ColorScheme.MONO)
}

console.log('\n4. Red and yellow put on over it reach the tag')
{
  // A red-on-yellow QR code, stamped in exact inks as the editor does, then packed and read back off the wire.
  const q: QrItem = { id: 'q', text: 'https://birbtag.com/', ecc: 'M', scale: 3, margin: 2, dark: 'red', light: 'yellow', x: 10, y: 10 }
  let n = 0
  const wrong: string[] = []
  for (const panel of PANELS) for (const palette of KEYS) for (const o of ORIENTATIONS.map((x) => x.key)) {
    const { width: w, height: h } = displaySize(o, panel)
    const d = dither(photo(w, h), look({ palette, grayscale: true }))
    const stamped = stampQr(d.indices, w, h, [q], inkMap(d.palette).indexOf)
    const inks = unpackPanelNative(packPanelNative(stamped, d.palette, o, panel), o, panel)
    const at = placeQr(q, w, h)!
    const inside = new Set<number>(), outside = new Set<number>()
    for (let i = 0; i < inks.length; i++) {
      const x = i % w, y = Math.floor(i / w)
      ;(x >= at.x && x < at.x + at.side && y >= at.y && y < at.y + at.side ? inside : outside).add(inks[i])
    }
    n++
    const got = [[...inside].sort(), [...outside].sort()]
    if (JSON.stringify(got) !== JSON.stringify([[INK.YELLOW, INK.RED], [INK.BLACK, INK.WHITE]])) wrong.push(`${panel.key} ${o} ${palette}: ${JSON.stringify(got)}`)
  }
  check(`every panel x palette x orientation (${n}): the code red and yellow on the tag, the picture around it black and white`, wrong, [])
}

console.log('\n5. The background keeps its ink where no image covers it')
{
  // The left half has no image. The right half is covered, the column at its edge only partly.
  const EDGE = W / 2
  const l = layer((x) => (x < EDGE ? 0 : x === EDGE ? 90 : 255))
  const cols = (ix: Uint8Array, x0: number, x1: number) => {
    const s = new Set<number>()
    for (let y = 0; y < H; y++) for (let x = x0; x < x1; x++) s.add(ix[y * W + x])
    return [...s].sort()
  }
  for (const palette of KEYS) for (const bg of ['red', 'yellow', 'white', 'black'] as const) {
    const d = dither(over(l, bg), look({ palette, grayscale: true, mode: DITHER_MODES[0].mode }), { ink: INK_CODE[bg], photos: l })
    const { indexOf } = inkMap(d.palette)
    const inks = unpackPanelNative(packPanelNative(d.indices, d.palette, 'portrait', PANELS[0]), 'portrait', PANELS[0])
    check(`${palette}, ${bg} background: exactly ${bg} where uncovered`, cols(d.indices, 0, EDGE), [indexOf(INK_CODE[bg])])
    check(`${palette}, ${bg} background: ...on the tag too`, cols(inks, 0, EDGE), [INK_CODE[bg]])
    check(`${palette}, ${bg} background: the image black and white`, cols(inks, EDGE + 1, W), [INK.BLACK, INK.WHITE])
    check(`${palette}, ${bg} background: the edge, partly covered, black, white or ${bg}`,
          cols(inks, EDGE, EDGE + 1).every((k) => k === INK.BLACK || k === INK.WHITE || k === INK_CODE[bg]), true)
  }
  const a = look({ grayscale: true })
  check('all covered: the same as no backdrop, on any background', (['red', 'yellow', 'white', 'black'] as const).map((bg) =>
    same(dither(PHOTO, a, { ink: INK_CODE[bg], photos: layer(() => 255) }).indices, dither(PHOTO, a).indices)), [true, true, true, true])
}

console.log('\nIn colour, the background keeps its ink where a frame leaves it')
{
  const EDGE = 120, frame = layer((x) => (x < EDGE ? 0 : 255))
  for (const palette of KEYS) for (const m of DITHER_MODES) for (const bg of ['black', 'white', 'yellow', 'red'] as const) {
    for (const [name, extra] of [['default', {}], ['Colour boost 0.2', { saturation: 0.2 }], ['Brightness 0.65', { exposure: 0.65 }], ['busy', BUSY]] as [string, Partial<Adjust>][]) {
      const a = look({ palette, mode: m.mode, ...extra }), d = dither(PHOTO, a, { ink: INK_CODE[bg], photos: frame })
      const { indexOf } = inkMap(d.palette), plain = dither(PHOTO, a)
      let off = 0, moved = 0
      for (let i = 0; i < d.indices.length; i++) {
        if (i % W < EDGE) { if (d.indices[i] !== indexOf(INK_CODE[bg])) off++ } else if (d.indices[i] !== plain.indices[i]) moved++
      }
      if (off || moved) check(`${palette}, ${m.key}, ${bg}, ${name}: background exact, picture as ever`, [off, moved], [0, 0])
    }
  }
  check('every palette, mode, background and look: the background exact, the picture as ever', true, true)
  const partly = dither(PHOTO, look({ saturation: 0.2 }), { ink: INK.RED, photos: layer(() => 1) })
  check('a pixel covered at all stays the picture\'s: only 0 leaves it', same(partly.indices, dither(PHOTO, look({ saturation: 0.2 })).indices), true)
}

console.log('\n6. Partly covered: soft edges, shadows, see-through PNGs')
{
  // A dark blue glow fading out across the screen: covered 0 on the left to 255 on the right.
  const ramp = (x: number) => Math.round((255 * x) / (W - 1))
  const glow = layer(ramp, () => [20, 30, 90])
  const BANDS = 8, bw = W / BANDS
  for (const bg of ['yellow', 'red'] as const) {
    const off: string[] = [], tint: string[] = []
    for (const palette of KEYS) for (const m of DITHER_MODES) {
      const a = look({ palette, mode: m.mode, grayscale: true })
      const d = dither(over(glow, bg), a, { ink: INK_CODE[bg], photos: glow })
      const { indexOf } = inkMap(d.palette), k = indexOf(INK_CODE[bg]), white = indexOf(INK.WHITE)
      for (let b = 0; b < BANDS; b++) {
        let ink = 0, cover = 0
        for (let y = 0; y < H; y++) for (let x = b * bw; x < (b + 1) * bw; x++) { ink += d.indices[y * W + x] === k ? 1 : 0; cover += ramp(x) }
        const want = 1 - cover / 255 / (bw * H), got = ink / (bw * H)
        if (Math.abs(got - want) > 0.03) off.push(`${palette} ${m.key} band ${b}: ${got.toFixed(3)} ${bg}, want ${want.toFixed(3)}`)
      }
      // The rest is the glow's own grey: as much white as the dark blue alone gives, not the paler mix with the background.
      const alone = count(dither(layer(() => 255, () => [20, 30, 90]), a).indices, white) / (W * H)
      const rest = count(d.indices, white) / (W * H - count(d.indices, k))
      if (Math.abs(rest - alone) > 0.03) tint.push(`${palette} ${m.key}: ${rest.toFixed(3)} of the rest white, ${alone.toFixed(3)} alone`)
    }
    check(`on ${bg}: it fades out, ${bg} in step with how little is covered, every palette x mode`, off, [])
    check(`on ${bg}: ...the rest the glow's own grey, not mixed with ${bg} first`, tint, [])
  }
  {
    // The halo: mixed with the yellow first, and every pixel even 1/255 covered taken as image.
    const a = look({ grayscale: true })
    const was = dither(over(glow, 'yellow'), a, { ink: INK.YELLOW, photos: layer((x) => (ramp(x) ? 255 : 0), () => [0, 0, 0]) })
    const now = dither(over(glow, 'yellow'), a, { ink: INK.YELLOW, photos: glow })
    const white = (d: typeof now) => count(d.indices, inkMap(d.palette).indexOf(INK.WHITE)) / (W * H)
    check(`white in the glow: ${(white(was) * 100).toFixed(0)}% before, ${(white(now) * 100).toFixed(0)}% now`, white(now) < white(was) / 3, true)
  }

  // A mid grey half over yellow: half yellow, the other half the grey's own dots -- the pixels kept
  // for the image mustn't line up with the dithering's dots, picking out only black or only white.
  const half = layer(() => 128, () => [128, 128, 128])
  const lined: string[] = []
  for (const m of DITHER_MODES) {
    const alone = dither(layer(() => 255, () => [128, 128, 128]), look({ mode: m.mode, grayscale: true }))
    const d = dither(over(half, 'yellow'), look({ mode: m.mode, grayscale: true }), { ink: INK.YELLOW, photos: half })
    const { indexOf } = inkMap(d.palette)
    const yellow = count(d.indices, indexOf(INK.YELLOW)) / (W * H)
    const blackOfRest = count(d.indices, indexOf(INK.BLACK)) / (W * H - count(d.indices, indexOf(INK.YELLOW)))
    const blackAlone = count(alone.indices, indexOf(INK.BLACK)) / (W * H)
    if (Math.abs(yellow - 128 / 255) > 0.02 || Math.abs(blackOfRest - blackAlone) > 0.03)
      lined.push(`${m.key}: ${yellow.toFixed(3)} yellow, ${blackOfRest.toFixed(3)} of the rest black, ${blackAlone.toFixed(3)} alone`)
  }
  check('a mid grey half over yellow, every mode: half yellow, the rest black and white as the grey alone', lined, [])

  // On white or black, the dithering mixes the background into the grey dots itself: a partly covered pixel is left to it.
  for (const [bg, own] of [['white', [0, 0, 0]], ['black', [255, 255, 255]]] as const) {
    const l = layer(ramp, () => [...own])
    const a = look({ grayscale: true })
    const d = dither(over(l, bg), a, { ink: INK_CODE[bg], photos: l }), plain = dither(over(l, bg), a)
    const k = inkMap(d.palette).indexOf(INK_CODE[bg])
    let same = true
    for (let i = 0; i < d.indices.length; i++) same &&= l.data[i * 4 + 3] ? d.indices[i] === plain.indices[i] : d.indices[i] === k
    check(`on ${bg}: as the dithering has it wherever an image reaches; ${bg} where none does`, same, true)
  }

  const y = (photos: ReturnType<typeof layer>) => dither(over(photos, 'yellow'), look({ grayscale: true }), { ink: INK.YELLOW, photos }).indices
  check('the same every time (the preview, the file\'s picture and the tag agree)', same(y(glow), y(layer(ramp, () => [20, 30, 90]))), true)
}

console.log('\n7. The grey: the library\'s own at Colour boost 0, made here in half the time (lib/image.ts greyOf)')
{
  /** The library's own greyscale: its two inks at Colour boost 0, told in the whole palette. */
  const lib = (img: { width: number; height: number; data: Uint8ClampedArray }, a: Adjust) => {
    const two = blackWhite(PALETTES[a.palette].value)
    const names = Object.keys(colorsOf(a.palette)), twoNames = Object.keys((typeof two === 'number' ? getPalette(two) : two).colors)
    return ditherImage(img, two, {
      mode: a.mode, serpentine: a.serpentine, exposure: a.exposure, saturation: 0,
      shadows: a.shadows, highlights: a.highlights, tone: a.tone, gamut: 0,
    }).indices.map((i) => names.indexOf(twoNames[i]))
  }
  // Shadows, highlights and contrast at their defaults: dot for dot, at any Brightness (it's applied here too, as the
  // library does), whatever Scan pattern, Colour boost or Tame vivid colours.
  const NOISE = { width: W, height: H, data: PHOTO.data.map((_, i) => (i % 4 === 3 ? 255 : (Math.imul(i, 2654435761) >>> 24))) }
  const EXACT = [{}, { serpentine: false, saturation: 2, gamut: 1 }, { exposure: 0.4 }, { exposure: 0.75 }, { exposure: 1.3 }, { exposure: 2.2 }]
  const off: string[] = []
  let n = 0
  for (const img of [PHOTO, NOISE]) for (const palette of KEYS) for (const m of DITHER_MODES) for (const extra of EXACT) {
    const a = look({ palette, mode: m.mode, grayscale: true, ...extra })
    n++
    if (!same(dither(img, a).indices, lib(img, a))) off.push(`${img === PHOTO ? 'photo' : 'noise'} ${palette} ${m.key} ${JSON.stringify(extra)}`)
  }
  check(`a photo and noise, every palette x mode, Brightness and the knobs that don't count (${n}): the very dots of the library's own`, off, [])

  // Over red or yellow, where the image shows: the library's dots for the images' own colours, not mixed with the ink.
  const l = layer((x, y) => (x + 3 * y) % 256)
  for (const bg of ['red', 'yellow'] as const) {
    const own = over(l, bg)
    for (let i = 0; i < own.data.length; i += 4) if (l.data[i + 3] > 0 && l.data[i + 3] < 255) own.data.set(l.data.subarray(i, i + 3), i)
    const wrong: string[] = []
    for (const palette of KEYS) for (const m of DITHER_MODES) {
      const a = look({ palette, mode: m.mode, grayscale: true })
      const d = dither(over(l, bg), a, { ink: INK_CODE[bg], photos: l }), want = lib(own, a), k = inkMap(d.palette).indexOf(INK_CODE[bg])
      for (let i = 0; i < d.indices.length; i++) {
        const c = l.data[i * 4 + 3]
        if (c === 0 ? d.indices[i] !== k : c === 255 ? d.indices[i] !== want[i] : d.indices[i] !== k && d.indices[i] !== want[i]) {
          wrong.push(`${palette} ${m.key} px ${i}`)
          break
        }
      }
    }
    check(`on ${bg}, every palette x mode: the image's dots the library's, ${bg} only where it's partly or not covered`, wrong, [])
  }

  // Lift shadows, Soften highlights or Even out contrast moved: those come after the grey here, and the library has
  // them before, so a dot here and there falls the other way -- black within 1% of the library's, and Ordered's
  // and None's dots (no error carried on, so no knock-on) within 1%.
  const KNOBS = [{ shadows: 0.3, highlights: 0.4 }, { shadows: 1 }, { highlights: 1 }, { tone: 0.5 }, { tone: 1 },
    { exposure: 1.8, shadows: 1, highlights: 1, tone: 1, serpentine: false }]
  let tone = 0, dots = 0
  for (const palette of KEYS) for (const m of DITHER_MODES) for (const k of KNOBS) {
    const a = look({ palette, mode: m.mode, grayscale: true, ...k })
    const d = dither(PHOTO, a), want = lib(PHOTO, a), black = inkMap(d.palette).indexOf(INK.BLACK)
    tone = Math.max(tone, Math.abs(count(d.indices, black) - count(want, black)) / want.length)
    if (m.key === 'ordered' || m.key === 'none') dots = Math.max(dots, d.indices.reduce((s, v, i) => s + (v !== want[i] ? 1 : 0), 0) / want.length)
  }
  check('Fine-tune moved, every palette x mode: black within 1% of the library\'s, Ordered\'s and None\'s dots within 1%',
        [tone <= 0.01, dots <= 0.01], [true, true])
  console.log(`         (black at most ${(tone * 100).toFixed(2)}% off, dots ${(dots * 100).toFixed(2)}%)`)
}

console.log('\n8. An image\'s cover, for stacking it over what\'s stamped')
{
  const rgba = (...alphas: number[]) => Uint8ClampedArray.from(alphas.flatMap((a) => [200, 100, 50, a]))
  check('half cover or more counts, as for stamps', Array.from(coverMask(rgba(0, 1, 127, 128, 200, 255))), [0, 0, 0, 1, 1, 1])
  check('one byte a pixel', coverMask(rgba(255, 255)).length, 2)
}

console.log('\n9. White see-through (Overlay): what a keyed copy draws')
{
  const px = (r: number, g: number, b: number, a = 255) => Uint8ClampedArray.from([r, g, b, a])
  const alpha = (d: Uint8ClampedArray) => Array.from(d.filter((_, i) => i % 4 === 3))
  const grey = (v: number, a = 255) => px(v, v, v, a)
  check('white goes', alpha(keyWhite(grey(255))), [0])
  check('as white as the key goes too', alpha(keyWhite(grey(WHITE_KEY))), [0])
  check('one level under, only just comes back', alpha(keyWhite(grey(WHITE_KEY - 1))), [Math.round(255 / WHITE_RAMP)])
  check('halfway down the ramp, about half there', alpha(keyWhite(grey(WHITE_KEY - WHITE_RAMP / 2))), [128])
  check('the foot of the ramp is whole', alpha(keyWhite(grey(WHITE_KEY - WHITE_RAMP))), [255])
  const ramp = Array.from({ length: WHITE_RAMP + 2 }, (_, i) => alpha(keyWhite(grey(WHITE_KEY - i)))[0])
  check('the ramp only climbs', ramp.every((a, i) => !i || a >= ramp[i - 1]), true)
  check('pure black, red and yellow stay', alpha(keyWhite(Uint8ClampedArray.from([...px(0, 0, 0), ...px(255, 0, 0), ...px(255, 255, 0)]))), [255, 255, 255])
  check('by the darkest channel: a cream stays, however bright', alpha(keyWhite(px(255, 245, 190))), [255])
  check('colours are left as they are', Array.from(keyWhite(px(220, 225, 222)).subarray(0, 3)), [220, 225, 222])
  check('see-through in the file stays so', alpha(keyWhite(Uint8ClampedArray.from([...grey(0, 90), ...grey(0, 0)]))), [90, 0])
  check('alpha only ever falls, a soft pixel on the ramp too', alpha(keyWhite(grey(WHITE_KEY - WHITE_RAMP / 2, 100))), [50])
  const input = grey(255)
  keyWhite(input)
  check('the input is left alone', Array.from(input), [255, 255, 255, 255])
  const big = new Uint8ClampedArray(W * H * 4).fill(255)
  check('a whole screen of white: all gone, same size', [keyWhite(big).length, alpha(keyWhite(big)).every((a) => a === 0)], [big.length, true])
}

console.log('\nA frame as the canvas\'s path')
{
  const calls: unknown[][] = []
  const ctx = {
    beginPath: () => calls.push(['begin']),
    rect: (...a: number[]) => calls.push(['rect', ...a]),
    ellipse: (...a: number[]) => calls.push(['ellipse', ...a]),
  } as unknown as CanvasRenderingContext2D
  framePath(ctx, { round: false, x: 10, y: 20, w: 30, h: 40 })
  framePath(ctx, { round: true, x: 10, y: 20, w: 30, h: 40 })
  check('a square frame is its box, a round one the ellipse in it, each a new path',
        calls, [['begin'], ['rect', 10, 20, 30, 40], ['begin'], ['ellipse', 25, 40, 15, 20, 0, 0, 2 * Math.PI]])
  calls.length = 0
  framePath(ctx, { round: false, x: 10, y: 20, w: 30, h: 40 }, true)
  check('in whole pixels, a square frame is its box still', calls, [['begin'], ['rect', 10, 20, 30, 40]])
  calls.length = 0
  framePath(ctx, { round: true, x: 10, y: 20, w: 6, h: 6 }, true)
  check('...a round one a whole row at a time, whole pixels all', calls,
        [['begin'], ['rect', 11, 20, 4, 1], ['rect', 10, 21, 6, 1], ['rect', 10, 22, 6, 1], ['rect', 10, 23, 6, 1], ['rect', 10, 24, 6, 1], ['rect', 11, 25, 4, 1]])
}

console.log('\nA template\'s placeholder is drawn in whole pixels, whatever its frame')
{
  // Only what drawPhotos says to the canvas: Node has none to draw on.
  const drawn: { smooth: boolean; path: string[]; clipped: boolean }[] = []
  let path: string[] = [], clipped = false
  const ctx = {
    imageSmoothingEnabled: true, imageSmoothingQuality: 'low',
    setTransform() {}, clearRect() {}, fillRect() {}, beginPath() { path = [] },
    rect() { path.push('rect') }, ellipse() { path.push('ellipse') }, clip() { clipped = true }, save() {}, restore() { clipped = false },
    drawImage() { drawn.push({ smooth: ctx.imageSmoothingEnabled, path, clipped }) },
    getImageData: () => ({ width: 1, height: 1, data: new Uint8ClampedArray(4) }),
  }
  const stub = globalThis as unknown as { document?: unknown }
  stub.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) }
  const bitmap = { width: 8, height: 8 } as ImageBitmap, t = { zoom: 1, rotate: 0, x: 0, y: 0 }, frame = { round: true, x: 10, y: 20, w: 8, h: 8 }
  const images: Placed[] = [{ bitmap, t, frame, blank: true }, { bitmap, t, frame }, { bitmap, t, frame: { ...frame, round: false }, blank: true }, { bitmap, t }]
  photoLayer(images, { width: 184, height: 360 })
  delete stub.document
  check('a placeholder: nothing blended, and a round frame row by row', [drawn[0].smooth, drawn[0].clipped, drawn[0].path.every((p) => p === 'rect'), drawn[0].path.length], [false, true, true, 8])
  check('a picture in the same frame: smoothed, and its soft curve', [drawn[1].smooth, drawn[1].clipped, drawn[1].path], [true, true, ['ellipse']])
  check('a placeholder in a square frame: its box', [drawn[2].smooth, drawn[2].path], [false, ['rect']])
  check('a picture with no frame, after them: smoothed, not clipped', [drawn[3].smooth, drawn[3].clipped], [true, false])
}

{
  // Look profiles: each sets every knob but Colours, is told apart, and comes back from its own settings.
  const all = LOOK_PROFILES.map((p) => ({ ...DEFAULT_ADJUST, palette: 'm42' as PaletteKey, ...p.adjust }))
  check('profiles: none sets Colours', LOOK_PROFILES.every((p) => !('palette' in p.adjust)), true)
  check('profiles: each sets every other knob', LOOK_PROFILES.every((p) => Object.keys(p.adjust).length === Object.keys(DEFAULT_ADJUST).length - 1), true)
  check('profiles: each is itself, whatever the Colours', all.map(profileOf), LOOK_PROFILES.map((p) => p.key))
  check('profiles: Default is the usual settings', profileOf(DEFAULT_ADJUST), 'default')
  check('profiles: a slider moved, none', profileOf({ ...all[1], saturation: 1.25 }), null)
  check('profiles: tone and gamut off (nothing on the idealised Colours)', LOOK_PROFILES.every((p) => p.adjust.tone === 0 && p.adjust.gamut === 0), true)
}

console.log('\nTag inks: each screen its own measured inks')
{
  check('Idealised is the default; Tag inks a choice', [DEFAULT_ADJUST.palette, 'tag' in PALETTES], ['ideal', true])
  check('each screen has its own', PANELS.map((p) => paletteOf('tag', p) === TAG_INKS[p.key]), PANELS.map(() => true))
  check('no screen given: the 2.9"\'s', paletteOf('tag'), TAG_INKS['2.9'])
  check('the other choices ignore the screen', (['ideal', 'm42', 'm397'] as PaletteKey[]).every((k) => PANELS.every((p) => paletteOf(k, p) === PALETTES[k].value)), true)
  check('dither takes the screen\'s', PANELS.map((p) => JSON.stringify(dither(PHOTO, look({ palette: 'tag' }), undefined, p).palette) === JSON.stringify(Object.values(TAG_INKS[p.key].colors))),
        PANELS.map(() => true))
  check('every one ranks to black, white, yellow, red', PANELS.map((p) => inkMap(Object.values(TAG_INKS[p.key].colors)).inkOf),
        PANELS.map(() => [INK.BLACK, INK.WHITE, INK.YELLOW, INK.RED]))
  check('every one is BWRY, white at 255', PANELS.map((p) => [TAG_INKS[p.key].scheme, TAG_INKS[p.key].colors.white]),
        PANELS.map(() => [ColorScheme.BWRY, { r: 255, g: 255, b: 255 }]))
  // Pure inks in the picture (flat art, a red or yellow block) stay exactly that ink: no dots of the others.
  const flat = { width: W, height: H, data: new Uint8ClampedArray(W * H * 4) }
  const PURE: [Ink, number[]][] = [[INK.BLACK, [0, 0, 0]], [INK.WHITE, [255, 255, 255]], [INK.YELLOW, [255, 255, 0]], [INK.RED, [255, 0, 0]]]
  for (let i = 0; i < W * H; i++) flat.data.set([...PURE[Math.floor((i % W) / (W / 4))][1], 255], i * 4)
  for (const p of PANELS) {
    for (const m of [DITHER_MODES[0], DITHER_MODES.find((d) => d.key === 'atkinson')!]) {
      const d = dither(flat, look({ mode: m.mode, palette: 'tag' }), undefined, p), { inkOf } = inkMap(d.palette)
      let off = 0
      for (let i = 0; i < W * H; i++) if (inkOf[d.indices[i]] !== PURE[Math.floor((i % W) / (W / 4))][0]) off++
      check(`${p.key}", ${m.key}: flat pure inks come out exact`, off, 0)
    }
    const d = dither(PHOTO, look({ palette: 'tag' }), undefined, p), { inkOf } = inkMap(d.palette)
    let off = 0
    for (let y = Math.floor(H / 3) + 1; y < Math.ceil(H / 2); y++) for (let x = 0; x < W; x++) {
      if (inkOf[d.indices[y * W + x]] !== (x < W / 2 ? INK.RED : INK.YELLOW)) off++
    }
    check(`${p.key}": a pure red and yellow block in a photo stays solid`, off, 0)
  }
}

console.log(fail ? `\n${fail} FAILURE(S)` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
