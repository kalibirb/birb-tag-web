/**
 * Panel geometry and wire-format packing for the BirB Tag, which comes with
 * one of three Solum M3 Newton Pro B/W/Y/R screens on the same EFR32BG22
 * board:
 *
 *   2.6" (EL026F6W4A)  184 x 360  OpenDisplay panel 0x1C (EP266YR_184x360)
 *   2.9" (EL029F...)   168 x 384  OpenDisplay panel 0x1E (EP29YR_168x384)
 *   4.2" (EL042F6W4A)  400 x 300  OpenDisplay panel 0x3A (EP42YR_400x300), landscape-native
 *
 * The tag says which (gallery INFO rev 7: the native raster and the ink order).
 * From the firmware:
 *
 * - Byte count: opendisplay_display_color.c:56-63 -> BWRY is 2 bpp and the
 *   direct-write total is (w*h + 3) / 4.
 * - Ink codes: third_party/bb_epaper/src/bb_epaper.h:300-303
 *       BBEP_BLACK 0, BBEP_WHITE 1, BBEP_YELLOW 2, BBEP_RED 3
 * - Wire mapping: the Solum panels get `u8Colors_4clr_v2`, which is [0,1,2,3],
 *   the identity. (Its comment says "red and yellow are swapped", relative to
 *   `u8Colors_4clr` = [0,1,3,2], not to identity. Upstream bb_epaper swaps its
 *   EP29YR_168x384; the BirB firmware follows OpenEPaperLink's driver instead.)
 *   The tag reports the order it uses, so a panel that turns out swapped is
 *   packed swapped: `Panel.wire`.
 * - Rot 0 is always the native raster: portrait on the small panels, landscape
 *   on the 4.2". The `Orientation` keys are the rot codes' names; what people
 *   see is named by shape (`orientationLabel`, `shapeOf`), never by key.
 * - Direct write streams raw bytes straight to the controller
 *   (opendisplay_display.cpp dw_stream_raw_bytes), bypassing bb_epaper's
 *   per-pixel lookup, so the client must emit panel-native values.
 */

/** The four inks, by the codes the firmware draws in (bb_epaper's).
 *  `Panel.wire` says what a panel takes. */
export const INK = { BLACK: 0, WHITE: 1, YELLOW: 2, RED: 3 } as const
export type Ink = (typeof INK)[keyof typeof INK]

/** Nominal sRGB for each ink. */
export const INK_RGB: Record<Ink, [number, number, number]> = {
  [INK.BLACK]: [0, 0, 0],
  [INK.WHITE]: [255, 255, 255],
  [INK.YELLOW]: [255, 255, 0],
  [INK.RED]: [255, 0, 0],
}

/** One of the screens a BirB Tag has. */
export interface Panel {
  /** '2.6', '2.9' or '4.2': what a design file records it by. */
  key: PanelKey
  /** For people: '2.6-inch'. */
  name: string
  /** Nominal diagonal, inches: physical sizes (a QR code's) from pixels. */
  diagonalIn: number
  /** Controller raster order, the panel's own way up (rot 0). */
  nativeWidth: number
  nativeHeight: number
  bitsPerPixel: 2
  /** nativeWidth / 4 bytes per native row, exactly - no row padding. */
  rowBytes: number
  /** nativeWidth * nativeHeight / 4 */
  frameBytes: number
  /** The code each ink (by INK value) goes to the controller as. */
  wire: readonly [number, number, number, number]
  /** OpenDisplay panel_ic_type the toolbox writes for it (config 0x20 bytes 2-3). */
  panelId: number
  /** The config's active area, mm, native way round (config 0x20 bytes 8-11). */
  sizeMm: readonly [number, number]
  /** The widest live-text box to send its tag, px (live-spec section 3):
   *  360 on the small panels, which every firmware takes; 400 on the 4.2". */
  liveMaxWidth: number
  /** A full refresh, seconds: what the simulator scales its paint by. 21 is
   *  measured on the 2.66"; the 2.9" is taken to be the same; the 4.2"'s is an estimate. */
  refreshS: number
  /** Where the tag's button is on its case, the screen's native way up (rot
   *  0): fractions of its width and height from the top left, on an edge (an
   *  x or y of 0 or 1). null: not known. */
  button: { x: number; y: number } | null
}

export type PanelKey = '2.6' | '2.9' | '4.2'

/** Ink code -> wire code. */
const WIRE_IDENTITY = [0, 1, 2, 3] as const
/** A panel that wants red at 2 and yellow at 3 (INFO rev 7 ink order 1). */
const WIRE_SWAP_RY = [0, 1, 3, 2] as const

const solum = (key: PanelKey, diagonalIn: number, nativeWidth: number, nativeHeight: number,
  o: Pick<Panel, 'panelId' | 'sizeMm' | 'liveMaxWidth' | 'refreshS' | 'button'>): Panel => ({
  key, name: `${key}-inch`, diagonalIn, nativeWidth, nativeHeight, bitsPerPixel: 2,
  rowBytes: nativeWidth / 4, frameBytes: (nativeWidth * nativeHeight) / 4, wire: WIRE_IDENTITY, ...o,
})

/** The small tags' button: the right edge, a tenth up from the bottom. */
const SIDE_BUTTON = { x: 1, y: 9 / 10 }

/** The 2.6" (2.66") screen. */
export const PANEL_26: Panel = solum('2.6', 2.66, 184, 360, { panelId: 0x1c, sizeMm: [23, 61], liveMaxWidth: 360, refreshS: 21, button: SIDE_BUTTON })
export const PANEL_29: Panel = solum('2.9', 2.9, 168, 384, { panelId: 0x1e, sizeMm: [29, 62], liveMaxWidth: 360, refreshS: 21, button: SIDE_BUTTON })
export const PANEL_42: Panel = solum('4.2', 4.2, 400, 300, { panelId: 0x3a, sizeMm: [85, 64], liveMaxWidth: 400, refreshS: 25, button: null })
export const PANELS: readonly Panel[] = [PANEL_26, PANEL_29, PANEL_42]
/** Until a tag says otherwise. */
export const DEFAULT_PANEL = PANEL_26

export const panelByKey = (key: unknown): Panel | null => PANELS.find((p) => p.key === key) ?? null

/** The panel for a native raster the tag reports (INFO rev 7), with its ink
 *  order: null for one this page doesn't know. */
export function panelFor(width: number, height: number, swapRedYellow = false): Panel | null {
  const p = PANELS.find((q) => q.nativeWidth === width && q.nativeHeight === height)
  if (!p) return null
  return swapRedYellow ? { ...p, wire: WIRE_SWAP_RY } : p
}

/** The panel whose frame is this long (INFO's frame bytes, before rev 7). */
export const panelOfFrame = (bytes: number): Panel | null => PANELS.find((p) => p.frameBytes === bytes) ?? null

/** Its width x height as people read it, the native way round: '168 × 384', '400 × 300'. */
export const panelPixels = (p: Panel): string => `${p.nativeWidth}\u00a0×\u00a0${p.nativeHeight}`

/**
 * How the tag is mounted: which way the person looks at the native raster.
 * The keys are the rot codes' names (live-spec section 3), which take the
 * small panels' view: on the 4.2" 'portrait' (rot 0) is its native landscape.
 *
 *   portrait            0    the native raster, no turning (the default)
 *   landscape           90   turned clockwise
 *   portrait-flipped    180  the native raster upside down
 *   landscape-flipped   270  turned anticlockwise
 *
 * Which view is right way up depends on how the label is mounted and the
 * controller's undocumented scan origin, so it is a setting. The tag keeps it
 * (gallery INFO rev 3, ORIENT); this browser keeps a copy per tag.
 */
export type Orientation = 'portrait' | 'landscape' | 'portrait-flipped' | 'landscape-flipped'

/** The four, native first. `label` is the small panels';
 *  orientationLabel / orientationsFor give any panel's. */
export const ORIENTATIONS: { key: Orientation; label: string; deg: 0 | 90 | 180 | 270 }[] = [
  { key: 'portrait',          label: 'Portrait',             deg: 0 },
  { key: 'portrait-flipped',  label: 'Portrait, flipped',    deg: 180 },
  { key: 'landscape',         label: 'Landscape',            deg: 90 },
  { key: 'landscape-flipped', label: 'Landscape, flipped',   deg: 270 },
]

/** Until the tag or this browser says otherwise: the panel's native way up
 *  (rot 0), so the boot screen (drawn native) reads the same way as everything
 *  sent afterwards. */
export const DEFAULT_ORIENTATION: Orientation = 'portrait'

/** A screen's size as the viewer sees it, px. */
export interface Size { width: number; height: number }

/** Display (viewer-facing) dimensions for an orientation of a panel. */
export function displaySize(o: Orientation, panel: Panel): Size {
  return o === 'portrait' || o === 'portrait-flipped'
    ? { width: panel.nativeWidth, height: panel.nativeHeight }
    : { width: panel.nativeHeight, height: panel.nativeWidth }
}

/** What a view looks like: taller than wide, or not. */
export type Shape = 'portrait' | 'landscape'

/** The shape of an orientation on a panel, by the size the viewer sees. */
export function shapeOf(o: Orientation, panel: Panel): Shape {
  const { width, height } = displaySize(o, panel)
  return height > width ? 'portrait' : 'landscape'
}

/** The panel's own shape (rot 0). */
export const nativeShape = (panel: Panel): Shape => shapeOf('portrait', panel)

/** Rot 2 or rot 3: the native view, or the turned one, upside down. */
export const isFlipped = (o: Orientation): boolean => o === 'portrait-flipped' || o === 'landscape-flipped'

/** The orientation that shows a panel in this shape: the native raster when
 *  that is the shape, else the clockwise turn; `flipped` the one upside down. */
export function orientationFor(shape: Shape, panel: Panel, flipped = false): Orientation {
  const native = nativeShape(panel) === shape
  return native ? (flipped ? 'portrait-flipped' : 'portrait') : (flipped ? 'landscape-flipped' : 'landscape')
}

/** The same view on another panel, by its shape and whether it is flipped
 *  ('portrait' on the 2.6" is 'landscape' on the 4.2"). */
export const sameView = (o: Orientation, from: Panel, to: Panel): Orientation => orientationFor(shapeOf(o, from), to, isFlipped(o))

/** For people: 'Portrait', 'Landscape, flipped' -- by the shape the panel
 *  shows, so rot 0 is 'Landscape' on the 4.2". */
export function orientationLabel(o: Orientation, panel: Panel = DEFAULT_PANEL): string {
  const s = shapeOf(o, panel) === 'portrait' ? 'Portrait' : 'Landscape'
  return isFlipped(o) ? `${s}, flipped` : s
}

/** ORIENTATIONS with this panel's labels: the native view and its flip
 *  first, then the turned ones. */
export const orientationsFor = (panel: Panel): { key: Orientation; label: string; deg: 0 | 90 | 180 | 270 }[] =>
  ORIENTATIONS.map((o) => ({ ...o, label: orientationLabel(o.key, panel) }))

/** The edge of the view the tag's button is on, and how far along it: from
 *  the top on a side, from the left on the top or bottom. */
export interface ButtonSpot { edge: 'top' | 'right' | 'bottom' | 'left'; at: number }

/** Where the tag's button is in this view (displayCoord's turn, for a point
 *  of the case), or null when the panel's isn't known. */
export function buttonSpot(o: Orientation, panel: Panel): ButtonSpot | null {
  if (!panel.button) return null
  const { x, y } = panel.button
  const [dx, dy] = o === 'portrait' ? [x, y] : o === 'landscape' ? [y, 1 - x]
    : o === 'portrait-flipped' ? [1 - x, 1 - y] : [1 - y, x]
  return dx === 1 ? { edge: 'right', at: dy } : dx === 0 ? { edge: 'left', at: dy }
    : dy === 0 ? { edge: 'top', at: dx } : { edge: 'bottom', at: dx }
}

/** For a native (nx, ny), which display pixel does it read from? */
function displayCoord(o: Orientation, nx: number, ny: number, DW: number, DH: number): [number, number] {
  switch (o) {
    case 'portrait':          return [nx, ny]
    case 'landscape':         return [ny, DH - 1 - nx]
    case 'portrait-flipped':  return [DW - 1 - nx, DH - 1 - ny]
    case 'landscape-flipped': return [DW - 1 - ny, nx]
  }
}

/** Map an arbitrary RGB to the nearest ink, so we never depend on a library's index order. */
export function nearestInk(r: number, g: number, b: number): Ink {
  let best: Ink = INK.WHITE
  let bestD = Infinity
  for (const k of [INK.BLACK, INK.WHITE, INK.YELLOW, INK.RED] as Ink[]) {
    const [ir, ig, ib] = INK_RGB[k]
    // Weighted squared distance; the green term dominates perceived luminance.
    const d = 3 * (r - ir) ** 2 + 5.47 * (g - ig) ** 2 + 1.53 * (b - ib) ** 2
    if (d < bestD) { bestD = d; best = k }
  }
  return best
}

/**
 * Ink codes for a four-colour palette, by rank rather than by distance to pure
 * sRGB inks: measured palettes are dim (the 4.2" one's red is (120,15,5)), and
 * nearest-ink would take that red for black. Darkest is black, lightest is
 * white, and of the two left the greener one is yellow.
 */
export function inksByRank(palette: { r: number; g: number; b: number }[]): Ink[] {
  const lum = (c: { r: number; g: number; b: number }) => 0.299 * c.r + 0.587 * c.g + 0.114 * c.b
  const order = palette.map((c, i) => ({ i, l: lum(c) })).sort((a, b) => a.l - b.l).map((x) => x.i)
  const out: Ink[] = new Array(palette.length).fill(INK.WHITE)
  out[order[0]] = INK.BLACK
  out[order[order.length - 1]] = INK.WHITE
  const [a, b] = [order[1], order[2]]
  const yellowFirst = palette[a].g - palette[a].r * 0.5 >= palette[b].g - palette[b].r * 0.5
  out[yellowFirst ? a : b] = INK.YELLOW
  out[yellowFirst ? b : a] = INK.RED
  return out
}

/**
 * Pack palette-indexed dither output into the panel's wire frame (16,560
 * bytes on the 2.6", 16,128 on the 2.9", 30,000 on the 4.2").
 *
 * @param indices  Row-major palette indices at displaySize(orientation, panel).
 * @param palette  The palette that `indices` refer to (from `ditherImage`).
 * @param orientation How the tag is mounted: which way the display pixels
 *                    turn to reach native raster order.
 * @param panel    The tag's screen: its raster, and the code each ink goes as.
 */
export function packPanelNative(
  indices: Uint8Array,
  palette: { r: number; g: number; b: number }[],
  orientation: Orientation,
  panel: Panel,
): Uint8Array {
  const { nativeWidth: NW, nativeHeight: NH, rowBytes, frameBytes, wire } = panel
  const { width: W, height: H } = displaySize(orientation, panel)

  if (indices.length !== W * H) {
    throw new Error(`expected ${W * H} indices for ${W}x${H} (${orientation}), got ${indices.length}`)
  }

  // Resolve the palette to wire codes once, rather than per pixel.
  const inkOf = palette.length === 4 ? inksByRank(palette) : palette.map((c) => nearestInk(c.r, c.g, c.b))
  const codeOf = inkOf.map((ink) => wire[ink])

  const out = new Uint8Array(frameBytes)

  for (let ny = 0; ny < NH; ny++) {
    for (let nx = 0; nx < NW; nx++) {
      const [dx, dy] = displayCoord(orientation, nx, ny, W, H)

      const code = codeOf[indices[dy * W + dx]] ?? wire[INK.WHITE]

      // 4 px per byte, leftmost pixel in the high bits.
      const byteIdx = ny * rowBytes + (nx >> 2)
      const shift = 6 - 2 * (nx & 3)
      out[byteIdx] |= (code & 0b11) << shift
    }
  }

  return out
}

/** Inverse of packPanelNative, for tests and for previewing what the tag
 *  holds: the ink (INK value) of every display pixel. */
export function unpackPanelNative(frame: Uint8Array, orientation: Orientation, panel: Panel): Uint8Array {
  const { nativeWidth: NW, nativeHeight: NH, rowBytes, wire } = panel
  const { width: W, height: H } = displaySize(orientation, panel)
  const inkOfCode = [0, 1, 2, 3].map((c) => wire.indexOf(c))
  const inks = new Uint8Array(W * H)
  for (let ny = 0; ny < NH; ny++) {
    for (let nx = 0; nx < NW; nx++) {
      const byteIdx = ny * rowBytes + (nx >> 2)
      const shift = 6 - 2 * (nx & 3)
      const ink = inkOfCode[(frame[byteIdx] >> shift) & 0b11]
      const [dx, dy] = displayCoord(orientation, nx, ny, W, H)
      inks[dy * W + dx] = ink
    }
  }
  return inks
}
