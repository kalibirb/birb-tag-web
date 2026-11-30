import {
  INK, PANEL_26, PANEL_29, PANEL_42, PANELS, DEFAULT_PANEL, ORIENTATIONS, DEFAULT_ORIENTATION, displaySize, packPanelNative,
  unpackPanelNative, nearestInk, inksByRank, panelByKey, panelFor, panelOfFrame, panelPixels, type Orientation,
  isFlipped, nativeShape, orientationFor, orientationLabel, orientationsFor, sameView, shapeOf, buttonSpot,
} from './panel.ts'
import { ditherImage, ColorScheme, DitherMode, BWRY_4_2, BWRY_3_97 } from '@opendisplay/epaper-dithering'
import { testPatternPixels } from './testpattern.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}

const PANEL = PANEL_26
const { width: W, height: H } = displaySize('landscape', PANEL)
const PAL = [
  { r: 0, g: 0, b: 0 },       // 0 black
  { r: 255, g: 255, b: 255 }, // 1 white
  { r: 255, g: 0, b: 0 },     // 2 red
  { r: 255, g: 255, b: 0 },   // 3 yellow
]

console.log('1. Ink resolution is palette-order independent')
check('black  -> INK.BLACK',  nearestInk(0, 0, 0), INK.BLACK)
check('white  -> INK.WHITE',  nearestInk(255, 255, 255), INK.WHITE)
check('yellow -> INK.YELLOW', nearestInk(255, 255, 0), INK.YELLOW)
check('red    -> INK.RED',    nearestInk(255, 0, 0), INK.RED)
check('duller yellow still yellow', nearestInk(200, 200, 0), INK.YELLOW)
check('dark grey -> black',   nearestInk(40, 40, 40), INK.BLACK)

console.log('\n1b. Measured palettes keep their red (ranked, not nearest)')
for (const [name, pal] of [['BWRY_4_2', BWRY_4_2], ['BWRY_3_97', BWRY_3_97]] as const) {
  const c = pal.colors
  const inks = inksByRank([c.black, c.white, c.yellow, c.red])
  check(`${name}: black/white/yellow/red -> 0/1/2/3`, inks.join(), [INK.BLACK, INK.WHITE, INK.YELLOW, INK.RED].join())
  const shuffled = inksByRank([c.red, c.yellow, c.white, c.black])
  check(`${name}: order-independent`, shuffled.join(), [INK.RED, INK.YELLOW, INK.WHITE, INK.BLACK].join())
}
check('ideal palette unchanged by ranking',
      inksByRank([{ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 }, { r: 255, g: 255, b: 0 }, { r: 255, g: 0, b: 0 }]).join(),
      [INK.BLACK, INK.WHITE, INK.YELLOW, INK.RED].join())

console.log('\n2. Frame size and solid fills, on both screens')
for (const P of PANELS) {
  const L = displaySize('landscape', P)
  for (const [name, palIdx, ink] of [['black', 0, INK.BLACK], ['white', 1, INK.WHITE], ['red', 2, INK.RED], ['yellow', 3, INK.YELLOW]] as const) {
    const idx = new Uint8Array(L.width * L.height).fill(palIdx)
    const frame = packPanelNative(idx, PAL, 'landscape', P)
    const expectByte = (ink << 6) | (ink << 4) | (ink << 2) | ink
    check(`${P.name} solid ${name}: ${P.frameBytes} bytes`, frame.length, P.frameBytes)
    check(`${P.name} solid ${name}: every byte 0x${expectByte.toString(16).padStart(2, '0')}`,
          frame.every(b => b === expectByte), true)
  }
}
check('2.6": 184 x 360, 46 B a row, 16,560 B', [PANEL_26.nativeWidth, PANEL_26.nativeHeight, PANEL_26.rowBytes, PANEL_26.frameBytes], [184, 360, 46, 16_560])
check('2.9": 168 x 384, 42 B a row, 16,128 B', [PANEL_29.nativeWidth, PANEL_29.nativeHeight, PANEL_29.rowBytes, PANEL_29.frameBytes], [168, 384, 42, 16_128])
check('all three take the inks as they are (identity wire codes)', PANELS.map((p) => p.wire.join()), ['0,1,2,3', '0,1,2,3', '0,1,2,3'])
check('the default is the 2.6"', DEFAULT_PANEL.key, '2.6')

console.log('\n2b. Which panel: by key, by the raster INFO reports, by frame length')
check('by key', [panelByKey('2.6')?.nativeWidth, panelByKey('2.9')?.nativeWidth, panelByKey('3.0'), panelByKey(undefined)], [184, 168, null, null])
check('raster 168 x 384 is the 2.9"', panelFor(168, 384)?.key, '2.9')
check('raster 184 x 360 is the 2.6"', panelFor(184, 360)?.key, '2.6')
check('a raster turned the other way, or unknown, is no panel', [panelFor(384, 168), panelFor(128, 296), panelFor(0, 0)], [null, null, null])
check('frame 16,560 B: the 2.6"; 16,128 B: the 2.9"; else none',
      [panelOfFrame(16_560)?.key, panelOfFrame(16_128)?.key, panelOfFrame(9_472)], ['2.6', '2.9', null])
{
  const sw = panelFor(168, 384, true)!
  check('ink order 1: red and yellow swapped on the wire, the rest as it is',
        [sw.key, sw.wire.join(), sw.frameBytes, PANEL_29.wire.join()], ['2.9', '0,1,3,2', 16_128, '0,1,2,3'])
  const P = displaySize('portrait', sw)
  const idx = new Uint8Array(P.width * P.height).fill(1)
  idx[0] = 0; idx[1] = 1; idx[2] = 2; idx[3] = 3              // PAL: black, white, red, yellow
  const f = packPanelNative(idx, PAL, 'portrait', sw)
  // black 0, white 1, red -> 2 (not 3), yellow -> 3 (not 2)
  check('swapped: the first byte is black, white, red=2, yellow=3', f[0], 0b00_01_10_11)
  const back = unpackPanelNative(f, 'portrait', sw)
  check('and unpacks back to the inks', Array.from(back.subarray(0, 4)), [INK.BLACK, INK.WHITE, INK.RED, INK.YELLOW])
  const plain = packPanelNative(idx, PAL, 'portrait', PANEL_29)
  check('unswapped 2.9": red=3, yellow=2', plain[0], 0b00_01_11_10)
}

console.log('\n3. Pack/unpack round-trip preserves every pixel, both screens')
for (const P of PANELS) {
  for (const { key: o } of ORIENTATIONS) {
    const { width: w, height: h } = displaySize(o, P)
    const idx = new Uint8Array(w * h)
    for (let i = 0; i < idx.length; i++) idx[i] = i % 4          // all four inks, every position
    const back = unpackPanelNative(packPanelNative(idx, PAL, o, P), o, P)
    const expectInks = Array.from(idx, i => nearestInk(PAL[i].r, PAL[i].g, PAL[i].b))
    check(`${P.name} ${o}: round-trip exact (${w}x${h})`, Array.from(back).join(), expectInks.join())
  }
}

console.log('\n4. All four orientations produce distinct frames from one asymmetric image')
for (const P of PANELS) {
  const frames = ORIENTATIONS.map(({ key }) => {
    const { width: w, height: h } = displaySize(key, P)
    const idx = new Uint8Array(w * h).fill(1)
    idx[0] = 0                                                 // single black pixel, top-left
    return [key, packPanelNative(idx, PAL, key, P).join()] as [Orientation, string]
  })
  const distinct = new Set(frames.map(([, f]) => f)).size
  check(`${P.name}: 4 distinct frames`, distinct, 4)
}

console.log('\n4b. The default is rot 0: native order, no turning (portrait on the 2.6" and 2.9", landscape on the 4.2")')
for (const P of PANELS) {
  const { width: w, height: h } = displaySize(DEFAULT_ORIENTATION, P)
  check(`${P.name}: default orientation`, [DEFAULT_ORIENTATION, w, h], ['portrait', P.nativeWidth, P.nativeHeight])
  const idx = new Uint8Array(w * h).fill(1)
  idx[3] = 0                                                 // display (3, 0) = native (3, 0)
  const f = packPanelNative(idx, PAL, DEFAULT_ORIENTATION, P)
  check(`${P.name}: display (x, y) is native (x, y)`, [f[0], f.subarray(1).every((b) => b === 0x55)], [0x54, true])
  check(`${P.name}: unpacks the same way`, unpackPanelNative(f, DEFAULT_ORIENTATION, P)[3], INK.BLACK)
}

console.log('\n5. Guards')
try { packPanelNative(new Uint8Array(10), PAL, 'portrait', PANEL); console.log('  [FAIL] short buffer accepted'); fail++ }
catch (e) { console.log(`  [PASS] short buffer rejected: ${(e as Error).message}`) }
try {
  packPanelNative(new Uint8Array(184 * 360), PAL, 'portrait', PANEL_29); console.log('  [FAIL] a 2.6" picture packed for the 2.9"'); fail++
} catch (e) { console.log(`  [PASS] a 2.6" picture for the 2.9" is refused: ${(e as Error).message}`) }

console.log('\n6. End-to-end through the real MIT ditherer')
{
  const data = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = (y * W + x) * 4
    data[o] = (x / W) * 255; data[o + 1] = (y / H) * 255; data[o + 2] = 128; data[o + 3] = 255
  }
  for (const [label, pal] of [['idealised BWRY', ColorScheme.BWRY], ['measured BWRY_4_2', BWRY_4_2]] as const) {
    const t0 = performance.now()
    const out = ditherImage({ width: W, height: H, data }, pal, { mode: DitherMode.BURKES, serpentine: true })
    const frame = packPanelNative(out.indices, out.palette, 'landscape', PANEL)
    const ms = (performance.now() - t0).toFixed(1)
    const used = new Set(Array.from(frame).flatMap(b => [b >> 6 & 3, b >> 4 & 3, b >> 2 & 3, b & 3]))
    check(`${label}: ${PANEL.frameBytes} bytes (${ms} ms, inks used: ${[...used].sort().join(',')})`,
          frame.length, PANEL.frameBytes)
  }
}


console.log('\n7. Bit-order / ink-order vector (solid fills cannot catch a transposition)')
{
  // Native (nx,ny) <- display (dx,dy). For landscape: dx = ny, dy = H-1-nx.
  // So native row 0, nx = 0..3 comes from display (0,H-1)..(0,H-4).
  // Setting those to black,white,yellow,red must give byte 0 = 0b00_01_10_11 = 0x1B.
  const idx = new Uint8Array(W * H).fill(1)            // white everywhere
  const want: number[] = [0, 1, 3, 2]                   // PAL order: black, white, yellow, red
  for (let nx = 0; nx < 4; nx++) idx[(H - 1 - nx) * W + 0] = want[nx]
  const frame = packPanelNative(idx, PAL, 'landscape', PANEL)
  check('byte 0 == 0x1B', frame[0], 0x1b)
  check('byte 1 is still all-white 0x55', frame[1], 0x55)

  // And the pitch/transposition check: a lone pixel must land where the
  // formula says, not merely somewhere.
  const solo = new Uint8Array(W * H).fill(1)
  solo[(H - 1) * W + 7] = 0                            // display (7, H-1) -> native (0, 7)
  const f2 = packPanelNative(solo, PAL, 'landscape', PANEL)
  const byteIdx = 7 * PANEL.rowBytes + 0               // ny=7, nx=0
  check('lone pixel lands at ny*46 + nx>>2', [byteIdx, f2[byteIdx]], [7 * 46, 0x15])
  check('nothing else disturbed',
        f2.every((b, i) => i === byteIdx ? true : b === 0x55), true)
}
{
  // The same on the 2.9": 384 x 168 landscape, 42 bytes a native row.
  const L = displaySize('landscape', PANEL_29)
  const solo = new Uint8Array(L.width * L.height).fill(1)
  solo[(L.height - 1) * L.width + 7] = 0                  // display (7, 167) -> native (0, 7)
  const f = packPanelNative(solo, PAL, 'landscape', PANEL_29)
  const at = 7 * PANEL_29.rowBytes
  check('2.9": a lone pixel lands at ny*42 + nx>>2', [at, f[at], f.every((b, i) => i === at || b === 0x55)], [7 * 42, 0x15, true])
}

console.log('\nColour test pattern')
for (const o of ORIENTATIONS.map((x) => x.key)) {
  const d = displaySize(o, PANEL)
  const t = testPatternPixels(d)
  check(`${o}: fills the ${d.width}x${d.height} screen`, [t.width, t.height, t.data.length], [d.width, d.height, d.width * d.height * 4])
  const at = (x: number, y: number) => Array.from(t.data.subarray((y * t.width + x) * 4, (y * t.width + x) * 4 + 4))
  const y = t.height - 1, q = t.width / 4
  check(`${o}: bottom strip is black, white, yellow, red`,
        [at(0, y), at(Math.floor(q * 1.5), y), at(Math.floor(q * 2.5), y), at(t.width - 1, y)],
        [[0, 0, 0, 255], [255, 255, 255, 255], [255, 255, 0, 255], [255, 0, 0, 255]])
  check(`${o}: opaque everywhere`, t.data.every((v, i) => i % 4 !== 3 || v === 255), true)
  const out = ditherImage({ width: t.width, height: t.height, data: t.data }, ColorScheme.BWRY, { mode: DitherMode.BURKES })
  check(`${o}: dithered, it uses all four inks`, new Set(out.indices).size, 4)
}

console.log('\nThe 4.2" screen (firmware 0.42): 400 x 300, landscape its own way up')
{
  const P = PANEL_42
  check('400 x 300, 100 B a row, 30,000 B, panel 0x3A, 85 x 64 mm, live boxes to 400 px',
        [P.key, P.nativeWidth, P.nativeHeight, P.rowBytes, P.frameBytes, P.panelId, P.sizeMm, P.liveMaxWidth],
        ['4.2', 400, 300, 100, 30_000, 0x3a, [85, 64], 400])
  check('the small panels: panels 0x1C and 0x1E, live boxes to 360 px', [PANEL_26.panelId, PANEL_29.panelId, PANEL_26.liveMaxWidth, PANEL_29.liveMaxWidth],
        [0x1c, 0x1e, 360, 360])
  check('found by key, by its raster (not turned) and by its frame', [panelByKey('4.2')?.key, panelFor(400, 300)?.key, panelFor(300, 400), panelOfFrame(30_000)?.key],
        ['4.2', '4.2', null, '4.2'])
  check('as people read it', panelPixels(P), '400\u00a0×\u00a0300')
  check('rot 0 (the default) is landscape, 400 x 300; rot 1 portrait, 300 x 400',
        [displaySize(DEFAULT_ORIENTATION, P), displaySize('landscape', P)], [{ width: 400, height: 300 }, { width: 300, height: 400 }])
  check('its own shape: landscape; the small panels\' portrait', [nativeShape(P), nativeShape(PANEL_26), nativeShape(PANEL_29)], ['landscape', 'portrait', 'portrait'])
  check('views named by shape, not by key', ORIENTATIONS.map((o) => [orientationLabel(o.key, P), orientationLabel(o.key, PANEL_26)]),
        [['Landscape', 'Portrait'], ['Landscape, flipped', 'Portrait, flipped'], ['Portrait', 'Landscape'], ['Portrait, flipped', 'Landscape, flipped']])
  check('orientationsFor: the same four keys, native first, its own labels', orientationsFor(P).map((o) => `${o.key}:${o.label}`),
        ['portrait:Landscape', 'portrait-flipped:Landscape, flipped', 'landscape:Portrait', 'landscape-flipped:Portrait, flipped'])
  check('shapeOf, isFlipped', [shapeOf('portrait', P), shapeOf('landscape-flipped', P), isFlipped('portrait-flipped'), isFlipped('landscape')],
        ['landscape', 'portrait', true, false])
  check('orientationFor: a shape on a panel', [orientationFor('portrait', P), orientationFor('landscape', P), orientationFor('portrait', P, true),
    orientationFor('portrait', PANEL_26), orientationFor('landscape', PANEL_26, true)], ['landscape', 'portrait', 'landscape-flipped', 'portrait', 'landscape-flipped'])
  check('sameView: a 2.6" portrait design is a 4.2" rot 1, and back; 2.6" to 2.9" keeps the key',
        [sameView('portrait', PANEL_26, P), sameView('landscape', P, PANEL_26), sameView('portrait-flipped', PANEL_26, P),
          sameView('landscape', PANEL_26, PANEL_29), sameView('portrait', P, P)], ['landscape', 'portrait', 'landscape-flipped', 'landscape', 'portrait'])
  // Rot 0: display (x, y) is native (x, y), 100 bytes a row.
  const idx = new Uint8Array(400 * 300).fill(1)
  idx[299 * 400 + 399] = 0                                  // bottom-right corner
  const f = packPanelNative(idx, PAL, 'portrait', P)
  check('rot 0: the bottom-right pixel is the frame\'s last', [f[29_999], f.subarray(0, 29_999).every((b) => b === 0x55)], [0x54, true])
  // Rot 1 (portrait, 300 x 400): display (dx, dy) = (ny, 399 - nx).
  const L = displaySize('landscape', P)
  const solo = new Uint8Array(L.width * L.height).fill(1)
  solo[(L.height - 1) * L.width + 7] = 0                    // display (7, 399) -> native (0, 7)
  const g = packPanelNative(solo, PAL, 'landscape', P)
  check('rot 1: a lone pixel lands at ny*100 + nx>>2', [g[700], g.every((b, i) => i === 700 || b === 0x55)], [0x15, true])
  check('...and unpacks back', unpackPanelNative(g, 'landscape', P)[(L.height - 1) * L.width + 7], INK.BLACK)
}

console.log("\nThe tag's button: on the edge of each view where it is on the case")
for (const p of [PANEL_26, PANEL_29]) {
  const b = p.button!.y   // on the right edge, this far down
  const SPOTS: Record<Orientation, [string, number]> = {
    'portrait': ['right', b], 'landscape': ['top', b], 'portrait-flipped': ['left', 1 - b], 'landscape-flipped': ['bottom', 1 - b],
  }
  check(`${p.key}": on the right edge, a tenth up from the bottom`, p.button, { x: 1, y: 0.9 })
  for (const { key: o } of ORIENTATIONS) {
    const s = buttonSpot(o, p)!
    check(`${p.key}" ${o}: the ${SPOTS[o][0]} edge, ${SPOTS[o][1].toFixed(3)} along`, [s.edge, s.at.toFixed(6)], [SPOTS[o][0], SPOTS[o][1].toFixed(6)])
    // A dot drawn there in the view lands beside the button, on the native screen's right edge.
    const { width: DW, height: DH } = displaySize(o, p)
    const fx = s.edge === 'right' ? 1 : s.edge === 'left' ? 0 : s.at
    const fy = s.edge === 'bottom' ? 1 : s.edge === 'top' ? 0 : s.at
    const idx = new Uint8Array(DW * DH).fill(1)
    idx[Math.round(fy * (DH - 1)) * DW + Math.round(fx * (DW - 1))] = 0
    const f = packPanelNative(idx, PAL, o, p)
    const nx = p.nativeWidth - 1, ny = Math.round(b * (p.nativeHeight - 1))
    check(`${p.key}" ${o}: that dot is native (${nx}, ${ny})`, (f[ny * p.rowBytes + (nx >> 2)] >> (6 - 2 * (nx & 3))) & 3, p.wire[INK.BLACK])
  }
}
check('4.2": its button not known yet', ORIENTATIONS.map(({ key }) => buttonSpot(key, PANEL_42)), [null, null, null, null])

console.log(fail ? `\n${fail} FAILURE(S)` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
