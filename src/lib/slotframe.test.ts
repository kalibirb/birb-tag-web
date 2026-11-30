/**
 * A slot's frame made back from its preview (lib/slotframe.ts): every panel,
 * every orientation, the preview palettes Create offers and the demo's glass
 * colours -- and never a frame when the preview isn't one.
 * node --experimental-strip-types src/lib/slotframe.test.ts
 */
import { frameFromPreview, viewsOfSize, type Pixels } from './slotframe.ts'
import { DEFAULT_ADJUST, PALETTES, dither, type PaletteKey } from './image.ts'
import { ORIENTATIONS, PANEL_26, PANEL_29, PANEL_42, displaySize, packPanelNative, panelFor, type Orientation, type Panel } from './panel.ts'
import { paintLiveDisplay, readingsNow, rotOf, type LiveLayout } from './live.ts'
import { crc32 } from './protocol.ts'
import { frameToImageData } from '../sim/render.ts'
import { bands, checker, sunset } from '../sim/samples.ts'

/* image.ts's indicesToImageData and the sim's frameToImageData make one. */
;(globalThis as { ImageData?: unknown }).ImageData ??= class {
  width: number; height: number; data: Uint8ClampedArray
  constructor(w: number, h: number) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4) }
}

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}
const same = (a: Uint8Array | null, b: Uint8Array) => !!a && a.length === b.length && a.every((v, i) => v === b[i])
const want = (f: Uint8Array) => ({ crc32: crc32(f), frameBytes: f.length })

type Rgb = { r: number; g: number; b: number }
/** A colourful "photo" with flat blocks, at w x h: what Create dithers. */
function photo(w: number, h: number) {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, t = x / w, l = 1 - y / h
    const block = y > h / 3 && y < h / 2 ? (x < w / 2 ? [255, 0, 0] : [255, 255, 0]) : null
    const [r, g, b] = block ?? [255 * t * l, 255 * (1 - t) * l, 128 * l + 60 * Math.sin(x / 9)]
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255
  }
  return { width: w, height: h, data }
}
/** Create's preview with nothing live (render.ts paintTag): each index in its palette colour. */
function preview(indices: Uint8Array, palette: Rgb[], w: number, h: number): Pixels & { data: Uint8ClampedArray } {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let i = 0; i < indices.length; i++) {
    const c = palette[indices[i]]
    data[i * 4] = c.r; data[i * 4 + 1] = c.g; data[i * 4 + 2] = c.b; data[i * 4 + 3] = 255
  }
  return { width: w, height: h, data }
}

const SWAPPED = panelFor(184, 360, true)!
const PANELS: [string, Panel][] = [['2.66"', PANEL_26], ['2.9"', PANEL_29], ['4.2"', PANEL_42], ['2.66" red/yellow swapped', SWAPPED]]
const KEYS = Object.keys(PALETTES) as PaletteKey[]

console.log('1. Views of a size')
check('2.66": 184 x 360 is portrait and its flip', viewsOfSize(184, 360, PANEL_26), ['portrait', 'portrait-flipped'])
check('2.66": 360 x 184 the turned ones', viewsOfSize(360, 184, PANEL_26), ['landscape', 'landscape-flipped'])
check('4.2": 400 x 300 is rot 0 (its own way up)', viewsOfSize(400, 300, PANEL_42), ['portrait', 'portrait-flipped'])
check('a size the panel has no view of: none', viewsOfSize(184, 360, PANEL_29), [])

console.log('\n2. Create\'s pictures come back exactly: every panel, orientation and preview palette')
{
  /** One design per panel and orientation, dithered in each palette as Create does. */
  const cache = new Map<string, ReturnType<typeof dither>>()
  for (const [name, P] of PANELS) {
    for (const { key: o } of ORIENTATIONS) {
      const { width: W, height: H } = displaySize(o, P)
      const img = photo(W, H)
      const got: boolean[] = []
      for (const k of KEYS) {
        const ck = `${P.nativeWidth}x${P.nativeHeight}/${o}/${k}`
        const d = cache.get(ck) ?? dither(img, { ...DEFAULT_ADJUST, palette: k })
        cache.set(ck, d)
        const frame = packPanelNative(d.indices, d.palette, o, P)
        got.push(same(frameFromPreview(preview(d.indices, d.palette, W, H), want(frame), P), frame))
      }
      check(`${name}, ${o}: ${KEYS.join(', ')}`, got, KEYS.map(() => true))
    }
  }
}

console.log('\n3. The demo\'s previews (sim/render.ts, the glass colours), and pictures of fewer inks')
for (const [name, P] of PANELS) {
  for (const [what, f] of [['sunset', sunset(P)], ['bands', bands(P)], ['checker', checker(P)]] as const) {
    const ok = ORIENTATIONS.map(({ key: o }) => same(frameFromPreview(frameToImageData(f, o, P), want(f), P), f))
    check(`${name} ${what}: every orientation`, ok, [true, true, true, true])
  }
}
{
  const P = PANEL_26, o: Orientation = 'landscape', { width: W, height: H } = displaySize(o, P)
  const pal = [{ r: 20, g: 20, b: 60 }, { r: 250, g: 240, b: 230 }, { r: 230, g: 60, b: 60 }, { r: 120, g: 110, b: 0 }]
  for (const k of [1, 2, 3]) {
    const idx = new Uint8Array(W * H).map((_, i) => ((i * 7) >> 4) % k)
    const frame = packPanelNative(idx, pal.slice(0, Math.max(2, k)), o, P)
    check(`${k} colour${k > 1 ? 's' : ''}`,
          same(frameFromPreview(preview(idx, pal, W, H), want(frame), P), frame), true)
  }
  // A palette whose names don't match its ranks (the yellow darker than the red): any assignment is found.
  const idx = new Uint8Array(W * H).map((_, i) => (i ^ (i >> 5)) & 3)
  const frame = packPanelNative(idx, pal, o, P)
  check('a palette whose yellow is darker than its red', same(frameFromPreview(preview(idx, pal, W, H), want(frame), P), frame), true)
}

console.log('\n4. Never a frame that isn\'t the slot\'s')
{
  const P = PANEL_26, o: Orientation = 'portrait', { width: W, height: H } = displaySize(o, P)
  const d = dither(photo(W, H), { ...DEFAULT_ADJUST, palette: 'ideal' })
  const frame = packPanelNative(d.indices, d.palette, o, P)
  const px = preview(d.indices, d.palette, W, H)
  check('the plain preview: its frame', same(frameFromPreview(px, want(frame), P), frame), true)

  // Live values painted over it, as Create's preview and the demo's live slot show them: no CRC matches.
  const layout: LiveLayout = {
    rot: rotOf(o), periodMin: 5,
    boxes: [{ x: 0, y: 40, w: W, scale: 4, ink: 0, fill: 1, align: 1, tpl: '{tempC}°C' }],
  }
  const live = { ...px, data: px.data.slice() }
  // In the palette's own colours, as paintTag paints them (the ideal palette's index is the ink).
  paintLiveDisplay(live as unknown as ImageData, layout, readingsNow(23.5, 2960), null, (k) => [d.palette[k].r, d.palette[k].g, d.palette[k].b])
  check('...with live boxes painted in: null', frameFromPreview(live, want(frame), P), null)

  const five = { ...px, data: px.data.slice() }
  five.data.set([12, 34, 56, 255], 4 * 1000)
  check('a fifth colour: null', frameFromPreview(five, want(frame), P), null)
  const seeThrough = { ...px, data: px.data.slice() }
  seeThrough.data[4 * 1000 + 3] = 128
  check('a pixel not opaque is a colour of its own: null', frameFromPreview(seeThrough, want(frame), P), null)
  check('the right picture, another CRC: null', frameFromPreview(px, { crc32: (crc32(frame) ^ 1) >>> 0, frameBytes: frame.length }, P), null)
  check('another frame length (the 2.9"\'s): null', frameFromPreview(px, { crc32: crc32(frame), frameBytes: PANEL_29.frameBytes }, P), null)
  check('the 2.66"\'s preview for a 2.9" slot: null', frameFromPreview(px, { crc32: crc32(frame), frameBytes: PANEL_29.frameBytes }, PANEL_29), null)
  const small = { width: 92, height: 180, data: new Uint8ClampedArray(92 * 180 * 4).fill(255) }
  check('a thumbnail of another size: null', frameFromPreview(small, want(frame), P), null)
  check('data that isn\'t width x height pixels: null', frameFromPreview({ width: W, height: H, data: px.data.subarray(4) }, want(frame), P), null)
  // The tag's ink order: a frame packed for the swapped panel isn't the identity panel's.
  const swapped = packPanelNative(d.indices, d.palette, o, SWAPPED)
  check('packed for red/yellow swapped: found on that panel', same(frameFromPreview(px, want(swapped), SWAPPED), swapped), true)
}

console.log(fail ? `\n${fail} FAILED` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
