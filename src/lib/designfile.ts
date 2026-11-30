/**
 * Design files (.birb): what's in the editor -- its images, background ink,
 * text boxes (live ones too), drawing, icons, QR codes and look -- as one JSON
 * file, to open again later or on another computer. Nothing here touches the tag.
 *
 * A design is saved at the lowest version that holds it, to the byte; a build
 * refuses a newer version rather than quietly show another picture.
 *  - 5: `icons`, bottom to top, each with its set, name and own drawing
 *    (`width` and `height`, the viewBox, and `path`), so a file needs no
 *    catalogue; `stack` names them as ["icon", 0].
 *  - 4: layers. `stack`, the order the kinds pile up in, bottom to top, each
 *    by its place in its list ([["image", 0], ["text", 0], ["image", 1]]; a
 *    drawing layer by its number); a stroke's `layer`; an image's `blend`
 *    ("white": its white is see-through), `frame` ({ round, x, y, w, h },
 *    whole px on the design's screen) and `blank: true` (a template's placeholder).
 *  - 3: QR codes. 2: a list of images, each with where it sits. 1: one photo,
 *    the whole background or not shown at all; it still opens as it looked.
 *
 * `display` is the screen it was made for: 184 x 360 for the 2.6", 168 x 384
 * for the 2.9", 400 x 300 for the 4.2", either way round. Any other is taken
 * as the 2.6", with a warning when it gave a size.
 *
 * Needing no new version, as an older build just leaves them out: a text box's
 * `outline` ({ ink, width }), the look's `grayscale` (only when on), and
 * `render`, the design as pictures (lib/render.ts) for showing it without the
 * editor (scripts/examples.mjs). Opening a file never looks at `render`.
 *
 * The editor's draft (lib/draft.ts) is the same text, except that each image
 * names a record kept beside it instead of carrying its bytes, so an edit
 * doesn't rewrite every image.
 *
 * Pure (no DOM), so the tests run it in Node. A file is still just a file:
 * everything read from it is checked and clamped to what the editor can make,
 * and anything it can't use is dropped with a warning.
 */
import { DEFAULT_ORIENTATION, DEFAULT_PANEL, ORIENTATIONS, PANELS, displaySize, orientationFor, orientationLabel, panelByKey, type Orientation, type PanelKey } from './panel.ts'
import { DEFAULT_ADJUST, DITHER_MODES, PALETTES, type Adjust, type ImageBlend, type PaletteKey } from './image.ts'
import {
  FONTS, ICON_DEFAULTS, ICON_SIZE, INK_CSS, MAX_DRAWING_LAYERS, MAX_ICONS, MAX_QR, OUTLINE_W, OUTLINE_W_DEFAULT, QR_DARK, QR_DEFAULTS, QR_LEVELS, QR_LIGHT,
  QR_MARGIN, QR_SCALE, isDefaultStack, isIconDrawing, qrProblem, type FileStack, type IconItem, type InkName, type LayerKind, type QrItem, type Stroke, type TextBox,
} from './compose.ts'
import { PHOTO_IDENTITY, ZOOM_LEAST, ZOOM_MAX, ZOOM_MIN, clampFrame, isIdentity, normalizeDeg, type PhotoFrame, type PhotoTransform } from './photofit.ts'

export const DESIGN_FORMAT = 'birb-tag-design'
/** The newest version this reads, and writes for a design with icons. */
export const DESIGN_VERSION = 5
/** What a design without icons but with layers out of the usual order (or blends, frames, blanks) is saved as. */
export const DESIGN_VERSION_LAYERS = 4
/** What a design with QR codes and the usual order is saved as. */
export const DESIGN_VERSION_QR = 3
/** What a design without QR codes is saved as. */
export const DESIGN_VERSION_NO_QR = 2
export const DESIGN_EXT = '.birb'
/** Images bigger than this are shrunk before saving, so files stay easy to share. */
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024
/** Nothing bigger is read, or saved: images that would make a design bigger are saved smaller. */
export const MAX_DESIGN_FILE_BYTES = 16 * 1024 * 1024
/** Image types every browser opens; others are converted when saving. */
export const PORTABLE_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']
/** The most images a design holds: the editor keeps each one decoded, and a phone's memory runs out. */
export const MAX_IMAGES = 8

const MAX_BOXES = 64
const MAX_STROKES = 5000
const MAX_POINTS = 200_000
const MAX_TEXT = 2000
/** Coordinates beyond this are nonsense on a 360 px screen. */
const MAX_COORD = 4000
/** The editor's own control ranges. */
const RANGE = {
  penW: [1, 24], size: [10, 140], scale: [1, 8], outlineW: OUTLINE_W,
  exposure: [0.4, 2.2], saturation: [0, 2], unit: [0, 1],
} as const
const TOOLS: Stroke['tool'][] = ['pen', 'line', 'rect', 'fillRect', 'ellipse']
const INKS = Object.keys(INK_CSS) as InkName[]

export interface DesignImage {
  type: string
  name: string
  bytes: Uint8Array<ArrayBuffer>
  /** Where it sits: zoom, rotation, position (lib/photofit.ts). */
  fit: PhotoTransform
  /** How it lies over what's under it (version 4). None: Normal. */
  blend?: ImageBlend
  /** The window it shows through, on the design's screen (version 4). None: all of it shows. */
  frame?: PhotoFrame
  /** Still a template's placeholder (version 4). */
  blank?: true
  /** Read from a draft: the record its bytes came from (encodeDraft). */
  key?: string
}

/** An image in the editor's draft: its bytes are in a record of their own, named `key`. */
export type DraftImage = Omit<DesignImage, 'bytes' | 'key'> & { key: string }

/** A picture of the design, as a file carries it: its type (lib/render.ts says which), bytes and size in px. */
export interface RenderImage {
  type: string
  bytes: Uint8Array<ArrayBuffer>
  width: number
  height: number
}
/** The design as pictures (lib/render.ts): as the tag shows it, and in full colour before that. */
export interface DesignRender { tag: RenderImage; color: RenderImage }

export interface DesignDoc {
  name: string
  /** The screen it was made for (panel.ts PANELS) ... */
  panel: PanelKey
  /** ... and the orientation: positions are in that screen's pixels. */
  orientation: Orientation
  /** Bottom to top: each one covers those before it. */
  images: DesignImage[]
  /** The ink that shows wherever no image covers the screen. */
  background: InkName
  strokes: Stroke[]
  boxes: TextBox[]
  /** QR codes, stamped in this order (version 3). */
  qrs: QrItem[]
  /** Icons, stamped in this order (version 5). None: none. */
  icons?: IconItem[]
  /** How it all stacks up, bottom to top (version 4). None: the usual order. */
  stack?: FileStack | null
  adjust: Adjust
  /** How often live values redraw, in minutes (0 = only when shown); null = not saved. */
  periodMin: number | null
  /** Pictures of it, for a design file to carry (never read back: parseDesign leaves it out). */
  render?: DesignRender | null
}

/** A file that can't be opened, with a message for the person who chose it. */
export class DesignFileError extends Error {}
/** One that isn't damaged: a newer app made it, and can open it. */
export class NewerDesignError extends DesignFileError {}

/* ------------------------------------------------------------- base64 */
export function toBase64(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return btoa(s)
}

export function fromBase64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/* ------------------------------------------------------------- saving */
const fitJson = (f: PhotoTransform) => ({ zoom: f.zoom, rotate: f.rotate, x: f.x, y: f.y })
const frameJson = (f: PhotoFrame) => ({ round: f.round, x: f.x, y: f.y, w: f.w, h: f.h })
/** An image in a file, `bytes` saying how it carries them: `data`, or a draft's `key`. A blend, a frame or blank only when it has one. */
const imageJson = (im: Omit<DraftImage, 'key'>, bytes: Json): Json => ({
  type: im.type, name: im.name, ...bytes, fit: fitJson(im.fit), ...(im.blend ? { blend: im.blend } : {}),
  ...(im.frame ? { frame: frameJson(im.frame) } : {}), ...(im.blank ? { blank: true } : {}),
})

/** A design file's text, with its images (and pictures of it, if any) as `images` and `render` give them. */
function designJson(d: Omit<DesignDoc, 'images' | 'render'>, images: Json[], savedAt: Date, render?: Json): string {
  const { width, height } = displaySize(d.orientation, panelByKey(d.panel) ?? DEFAULT_PANEL)
  const a = d.adjust
  // Only a design that needs them: one drawing layer in the usual order is just its drawing, whatever its number.
  const stack = d.stack?.length && !isDefaultStack(d.stack.map(([kind]) => ({ kind }))) ? d.stack : undefined
  const layered = !!stack || new Set(d.strokes.map((s) => s.layer ?? 0)).size > 1 || images.some((im) => im.blend || im.frame || im.blank)
  const icons = d.icons ?? []
  return JSON.stringify({
    format: DESIGN_FORMAT,
    version: icons.length ? DESIGN_VERSION : layered ? DESIGN_VERSION_LAYERS : d.qrs.length ? DESIGN_VERSION_QR : DESIGN_VERSION_NO_QR,
    app: 'BirB Tag',
    savedAt: savedAt.toISOString(),
    name: d.name,
    orientation: d.orientation,
    display: { width, height },
    background: d.background,
    images,
    strokes: d.strokes.map((s) => ({ tool: s.tool, ink: s.ink, width: s.w, points: s.pts, ...(layered && s.layer ? { layer: s.layer } : {}) })),
    text: d.boxes.map((b) => ({
      text: b.text, x: b.x, y: b.y, ink: b.ink, fill: b.fill,
      font: FONTS.find((f) => f.css === b.font)?.label ?? b.font, size: b.size, bold: b.bold,
      ...(b.outline ? { outline: { ink: b.outline, width: b.outlineW } } : {}),
      scale: b.scale, align: b.align,
    })),
    qr: d.qrs.length
      ? d.qrs.map((q) => ({ text: q.text, ecc: q.ecc, scale: q.scale, margin: q.margin, dark: q.dark, light: q.light, x: q.x, y: q.y }))
      : undefined,
    // The path last: it's long.
    icons: icons.length
      ? icons.map((it) => ({ set: it.set, name: it.name, x: it.x, y: it.y, size: it.size, ink: it.ink, width: it.w, height: it.h, path: it.path }))
      : undefined,
    stack,
    look: {
      dither: DITHER_MODES.find((m) => m.mode === a.mode)?.key ?? DITHER_MODES[0].key,
      palette: a.palette, serpentine: a.serpentine,
      exposure: a.exposure, saturation: a.saturation,
      shadows: a.shadows, highlights: a.highlights, tone: a.tone, gamut: a.gamut,
      ...(a.grayscale ? { grayscale: true } : {}),
    },
    live: d.periodMin === null ? null : { periodMin: d.periodMin },
    // Last, so the design itself reads first.
    render,
  })
}

const base64Length = (n: number) => Math.ceil(n / 3) * 4
const renderJson = (r: DesignRender, data: (im: RenderImage) => string): Json => {
  const one = (im: RenderImage) => ({ type: im.type, width: im.width, height: im.height, data: data(im) })
  return { tag: one(r.tag), color: one(r.color) }
}

export function encodeDesign(d: DesignDoc, savedAt: Date = new Date()): string {
  return designJson(d, d.images.map((im) => imageJson(im, { data: toBase64(im.bytes) })), savedAt,
    d.render ? renderJson(d.render, (im) => toBase64(im.bytes)) : undefined)
}

/**
 * How many bytes encodeDesign's text takes, without making it: base64 is plain
 * ASCII of a known length, so only the rest is measured. Saving tries smaller
 * images until this fits.
 */
export function designFileBytes(d: DesignDoc, savedAt: Date = new Date()): number {
  const rest = designJson(d, d.images.map((im) => imageJson(im, { data: '' })), savedAt,
    d.render ? renderJson(d.render, () => '') : undefined)
  const pictures = d.render ? base64Length(d.render.tag.bytes.length) + base64Length(d.render.color.bytes.length) : 0
  return new TextEncoder().encode(rest).length + d.images.reduce((n, im) => n + base64Length(im.bytes.length), 0) + pictures
}

/** The editor's draft: each image names its record instead of carrying its
 *  bytes. Never with pictures of it: only the editor opens it, and draws its own. */
export function encodeDraft(d: Omit<DesignDoc, 'images'>, images: DraftImage[], savedAt: Date): string {
  return designJson(d, images.map((im) => imageJson(im, { key: im.key })), savedAt)
}

/** A file's name without its design file ending. */
export const baseName = (name: string) => name.replace(/\.(birb|json)$/i, '')

/** A file name for a design: its name made safe, or a dated default. */
export function designFileName(name: string, at: Date = new Date()): string {
  // Letters with their marks (vowel signs, viramas, harakat), digits, space, _ and -.
  const safe = name.normalize('NFKC').replace(/[^\p{L}\p{M}\p{N} _-]+/gu, ' ').trim().replace(/\s+/g, '-').slice(0, 60)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${safe || `birb-design-${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`}${DESIGN_EXT}`
}

/* ------------------------------------------------------------ opening */
type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const clamp = (v: unknown, [lo, hi]: readonly [number, number], dflt: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt
const ink = (v: unknown): InkName | null => (typeof v === 'string' && (INKS as string[]).includes(v) ? v as InkName : null)
/** A name to show: without control characters or ones that change the writing direction. */
export const cleanName = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, max) : '')

/** Where an image sits; none is crop-to-fill. */
function readFit(f: unknown, least = ZOOM_MIN): PhotoTransform {
  if (!isObj(f)) return PHOTO_IDENTITY
  return {
    zoom: clamp(f.zoom, [least, ZOOM_MAX], 1),
    rotate: normalizeDeg(clamp(f.rotate, [-360, 360], 0)),
    x: clamp(f.x, [-MAX_COORD, MAX_COORD], 0),
    y: clamp(f.y, [-MAX_COORD, MAX_COORD], 0),
  }
}

/** A file's frame, whole on the design's screen; null when it isn't one. */
function readFrame(f: unknown, W: number, H: number): PhotoFrame | null {
  if (!isObj(f) || typeof f.round !== 'boolean') return null
  const { round, x, y, w, h } = f
  if (![x, y, w, h].every((v) => typeof v === 'number' && Number.isFinite(v))) return null
  return clampFrame({ round, x, y, w, h } as PhotoFrame, W, H)
}

export interface ParseOptions {
  /** Images bigger than this are left out (default MAX_DESIGN_FILE_BYTES). */
  maxPhotoBytes?: number
  /** A draft's images (encodeDraft): the bytes kept under a key, or null. */
  stored?: (key: string) => Uint8Array<ArrayBuffer> | null
  /** Hand back a version 1 photo that wasn't showing (Plain colour was chosen) as `setAside`, rather than drop it. */
  setAside?: boolean
}

/** One image, or null when it isn't a picture's bytes (or is too big). */
function readImage(p: Json, fit: unknown, o: ParseOptions): DesignImage | null {
  const maxBytes = o.maxPhotoBytes ?? MAX_DESIGN_FILE_BYTES
  const type = typeof p.type === 'string' && /^image\/[\w.+-]+$/.test(p.type) ? p.type : ''
  let bytes: Uint8Array<ArrayBuffer> | null = null
  let key: string | undefined
  if (typeof p.data === 'string') {
    if (p.data.length <= Math.ceil(maxBytes / 3) * 4) {
      try { bytes = fromBase64(p.data) } catch { bytes = null }
    }
  } else if (o.stored && typeof p.key === 'string') {
    key = p.key
    bytes = o.stored(key)
    if (bytes && bytes.length > maxBytes) bytes = null
  }
  if (!type || !bytes || !bytes.length) return null
  return { type, name: cleanName(p.name, 120), bytes, fit: readFit(fit), ...(key ? { key } : {}) }
}

/** What to say of `lost` of a design's `of` images that this browser couldn't open. */
export const imagesLost = (lost: number, of: number) =>
  `${lost > 1 ? `${lost} images` : of > 1 ? 'An image' : 'The image'} in it couldn't be opened in this browser, so ${lost > 1 ? 'they were' : 'it was'} left out.`

/** A background ink, or white with a warning when a file names one the tag hasn't got. */
function readBackground(v: unknown, warnings: string[]): InkName {
  const k = ink(v)
  if (!k && v !== undefined) warnings.push("Its background colour isn't one of the tag's inks, so it's white.")
  return k ?? 'white'
}

let seq = 0
const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto
  ? crypto.randomUUID() : `f${Date.now().toString(36)}${(seq++).toString(36)}`)

/**
 * One QR code, or null when there's no code for its text. Anything else odd
 * is set to what the editor can make, and `adjusted` says so.
 */
function readQr(r: Json): { q: QrItem; adjusted: boolean } | null {
  const ecc = QR_LEVELS.find((l) => l.ecc === r.ecc)?.ecc ?? QR_DEFAULTS.ecc
  if (typeof r.text !== 'string' || qrProblem(r.text, ecc)) return null
  const q: QrItem = {
    id: newId(),
    text: r.text,
    ecc,
    scale: Math.round(clamp(r.scale, QR_SCALE, QR_DEFAULTS.scale)),
    margin: Math.round(clamp(r.margin, QR_MARGIN, QR_DEFAULTS.margin)),
    dark: QR_DARK.find((k) => k === r.dark) ?? QR_DEFAULTS.dark,
    light: QR_LIGHT.find((k) => k === r.light) ?? QR_DEFAULTS.light,
    x: Math.round(clamp(r.x, [-MAX_COORD, MAX_COORD], 0)),
    y: Math.round(clamp(r.y, [-MAX_COORD, MAX_COORD], 0)),
  }
  const adjusted = (['ecc', 'scale', 'margin', 'dark', 'light', 'x', 'y'] as const).some((k) => q[k] !== r[k])
  return { q, adjusted }
}

/**
 * One icon, or null when its drawing isn't one the editor can draw
 * (compose.ts isIconDrawing). Its place, size and ink are set to what the
 * editor can make, and `adjusted` says so.
 */
function readIcon(r: Json): { it: IconItem; adjusted: boolean } | null {
  const drawing = { set: r.set, name: r.name, w: r.width, h: r.height, path: r.path }
  if (!isIconDrawing(drawing)) return null
  const it: IconItem = {
    id: newId(),
    ...drawing,
    x: Math.round(clamp(r.x, [-MAX_COORD, MAX_COORD], 0)),
    y: Math.round(clamp(r.y, [-MAX_COORD, MAX_COORD], 0)),
    size: Math.round(clamp(r.size, ICON_SIZE, ICON_DEFAULTS.size)),
    ink: ink(r.ink) ?? ICON_DEFAULTS.ink,
  }
  // A place goes to the nearest px quietly, as text's does: only one out of range or not a number was adjusted.
  const px = (v: unknown) => (typeof v === 'number' ? Math.round(v) : NaN)
  const adjusted = it.x !== px(r.x) || it.y !== px(r.y) || it.size !== r.size || it.ink !== r.ink
  return { it, adjusted }
}

/** Where each entry of a file's lists ended up in the design: by its place in the file, -1 for one left out. */
type Kept = Record<Exclude<LayerKind, 'drawing'>, number[]>
const LAYER_KINDS: LayerKind[] = ['image', 'drawing', 'icon', 'qr', 'text']

/**
 * A file's stack, in the design's own places (`kept`), or null for none or the
 * usual order. An entry for something left out of the design goes quietly (that
 * has its own note); one that makes no sense, or says a layer twice, goes with
 * one note. Either way what's missing takes its usual place (compose.ts stackOf).
 */
function readStack(raw: unknown, kept: Kept, drawn: ReadonlySet<number>, warnings: string[]): FileStack | null {
  if (raw === undefined) return null
  if (!Array.isArray(raw)) { warnings.push("Its layers couldn't be read, so they're in the usual order."); return null }
  const stack: FileStack = []
  const seen = new Set<string>()
  let odd = false
  for (const e of raw) {
    const [kind, n] = Array.isArray(e) && e.length === 2 ? e as [LayerKind, number] : []
    const inRange = !!kind && LAYER_KINDS.includes(kind) && Number.isInteger(n) && n! >= 0
      && n! < (kind === 'drawing' ? MAX_DRAWING_LAYERS : kept[kind].length)
    if (!inRange || seen.has(`${kind} ${n}`)) { odd = true; continue }
    seen.add(`${kind} ${n}`)
    const at = kind === 'drawing' ? (drawn.has(n!) ? n! : -1) : kept[kind][n!]
    if (at >= 0) stack.push([kind, at])
  }
  if (odd) warnings.push("Some of its layers couldn't be read, so they're where they usually go.")
  return stack.length && !isDefaultStack(stack.map(([kind]) => ({ kind }))) ? stack : null
}

/**
 * Read a design file's text. Throws DesignFileError when it isn't one (or is
 * from a newer app); otherwise returns the design and what was left out.
 */
export function parseDesign(text: string, o: ParseOptions = {}): { doc: DesignDoc; warnings: string[]; setAside: DesignImage | null } {
  let j: unknown
  try { j = JSON.parse(text) } catch { j = null }
  if (!isObj(j) || j.format !== DESIGN_FORMAT) throw new DesignFileError("That file isn't a BirB Tag design (.birb).")
  if (typeof j.version !== 'number' || !Number.isInteger(j.version) || j.version < 1) {
    throw new DesignFileError("That design file is damaged: it doesn't say which version it is.")
  }
  if (j.version > DESIGN_VERSION) {
    throw new NewerDesignError('That design was saved by a newer BirB Tag. Reload this page to update it, then try again.')
  }
  const warnings: string[] = []
  const kept: Kept = { image: [], icon: [], qr: [], text: [] }

  const name = cleanName(j.name, 80)

  // The screen, by its size as saved, either way round (the orientation may
  // be what's missing); the 2.6" when it's missing or odd.
  const shown = isObj(j.display) ? j.display : {}
  const sized = typeof shown.width === 'number' && typeof shown.height === 'number'
  const known = PANELS.find((p) => {
    const w = p.nativeWidth, h = p.nativeHeight
    return (shown.width === w && shown.height === h) || (shown.width === h && shown.height === w)
  })
  const madeFor = known ?? DEFAULT_PANEL
  const panel = madeFor.key
  if (!known && sized) {
    warnings.push(`It was made for a ${shown.width} × ${shown.height} screen, which this page doesn't know, so it's treated as for the ${madeFor.name} one.`)
  }

  let orientation = DEFAULT_ORIENTATION
  if (ORIENTATIONS.some((x) => x.key === j.orientation)) orientation = j.orientation as Orientation
  else {
    // Its size says which shape, on a screen this page knows.
    if (known) orientation = orientationFor(Number(shown.height) > Number(shown.width) ? 'portrait' : 'landscape', madeFor)
    warnings.push(`It didn't say which way up it was made, so it's treated as ${orientationLabel(orientation, madeFor).toLowerCase()}.`)
  }

  /* images, and the ink behind them */
  const images: DesignImage[] = []
  let background: InkName
  let setAside: DesignImage | null = null
  if (j.version === 1) {
    // One photo: the whole background ('photo'), or not shown at all ('plain'), so left out.
    background = readBackground(j.plainInk, warnings)
    if (j.background === 'photo') {
      if (j.photo === 'test') warnings.push('Its background was the colour test image, which is in Tools now, so it was left out.')
      else if (isObj(j.photo)) {
        const im = readImage(j.photo, j.photoFit, o)
        if (im) images.push(im)
        else warnings.push("The photo in it couldn't be read, so it was left out.")
        // Covering the screen, it had white behind it whatever the ink: see-through parts showed white.
        if (im && isIdentity(im.fit)) background = 'white'
      }
    } else if (o.setAside && isObj(j.photo)) setAside = readImage(j.photo, j.photoFit, o)
  } else {
    background = readBackground(j.background, warnings)
    const raw = j.images
    if (raw !== undefined && !Array.isArray(raw)) warnings.push("Its images couldn't be read, so they were left out.")
    // Every entry is looked at, so a broken one doesn't cost a good one its place under the cap.
    let bad = 0, over = 0, oddBlends = 0, oddFrames = 0
    const screen = displaySize(orientation, madeFor)
    for (const r of Array.isArray(raw) ? raw : []) {
      const im = isObj(r) ? readImage(r, r.fit, o) : null
      kept.image.push(im && images.length < MAX_IMAGES ? images.length : -1)
      if (!im) bad++
      else if (images.length >= MAX_IMAGES) over++
      else {
        // Version 4 on.
        const blend = j.version >= 4 ? (r as Json).blend : undefined
        if (blend === 'white') im.blend = blend
        else if (blend !== undefined) oddBlends++
        const shows = j.version >= 4 ? (r as Json).frame : undefined
        const frame = readFrame(shows, screen.width, screen.height)
        // A picture in a frame may go smaller than one on the screen: how much, its size says, once it's decoded.
        if (frame) { im.frame = frame; im.fit = readFit((r as Json).fit, ZOOM_LEAST) }
        else if (shows !== undefined) oddFrames++
        if (j.version >= 4 && (r as Json).blank === true) im.blank = true
        images.push(im)
      }
    }
    if (bad) warnings.push(`${bad === 1 ? 'An image' : `${bad} images`} in it couldn't be read, so ${bad === 1 ? 'it was' : 'they were'} left out.`)
    if (over) warnings.push(`A design holds ${MAX_IMAGES} images at most, so the top ${over === 1 ? 'one was' : `${over} were`} left out.`)
    if (oddBlends) warnings.push(`${oddBlends === 1 ? 'An image' : `${oddBlends} images`} had an overlay this editor can't make, so ${oddBlends === 1 ? "it's" : "they're"} Normal.`)
    if (oddFrames) warnings.push(`${oddFrames === 1 ? 'An image' : `${oddFrames} images`} had a frame that couldn't be read, so ${oddFrames === 1 ? 'all of it shows' : 'all of them show'}.`)
  }

  /* drawing */
  const strokes: Stroke[] = []
  let points = 0, badStrokes = 0, oddLayers = 0
  const rawStrokes = Array.isArray(j.strokes) ? j.strokes : []
  for (const s of rawStrokes) {
    if (strokes.length >= MAX_STROKES) { badStrokes++; continue }
    const tool = isObj(s) && TOOLS.includes(s.tool as Stroke['tool']) ? s.tool as Stroke['tool'] : null
    const sInk = isObj(s) ? ink(s.ink) : null
    const pts: [number, number][] = []
    if (isObj(s) && Array.isArray(s.points)) {
      for (const p of s.points) {
        if (Array.isArray(p) && p.length === 2 && p.every((v) => typeof v === 'number' && Number.isFinite(v))) {
          pts.push([clamp(p[0], [-MAX_COORD, MAX_COORD], 0), clamp(p[1], [-MAX_COORD, MAX_COORD], 0)])
        }
      }
    }
    if (!tool || !sInk || !pts.length || points + pts.length > MAX_POINTS) { badStrokes++; continue }
    points += pts.length
    // Version 4 on; none is layer 0.
    const raw = j.version >= 4 ? (s as Json).layer : undefined
    const layer = Number.isInteger(raw) && (raw as number) >= 0 && (raw as number) < MAX_DRAWING_LAYERS ? raw as number : 0
    if (raw !== undefined && raw !== layer) oddLayers++
    strokes.push({
      tool, ink: sInk, w: Math.round(clamp((s as Json).width, RANGE.penW, 6)), pts: tool === 'pen' ? pts : [pts[0], pts[pts.length - 1]],
      ...(layer ? { layer } : {}),
    })
  }
  if (oddLayers) warnings.push(`${oddLayers} drawn line${oddLayers === 1 ? '' : 's'} had a layer this editor can't make, so ${oddLayers === 1 ? "it's" : "they're"} on the first.`)
  if (badStrokes) warnings.push(`${badStrokes} drawn line${badStrokes === 1 ? '' : 's'} couldn't be read and ${badStrokes === 1 ? 'was' : 'were'} left out.`)

  /* text */
  const boxes: TextBox[] = []
  let badBoxes = 0, oddFonts = 0
  const rawBoxes = Array.isArray(j.text) ? j.text : []
  for (const b of rawBoxes) {
    if (boxes.length >= MAX_BOXES || !isObj(b) || typeof b.text !== 'string') { kept.text.push(-1); badBoxes++; continue }
    kept.text.push(boxes.length)
    const font = FONTS.find((f) => f.label === b.font || f.css === b.font)
    if (!font) oddFonts++
    // An outline in an ink the tag hasn't got is left off, like a fill.
    const outline = isObj(b.outline) ? b.outline : null
    boxes.push({
      id: newId(),
      text: b.text.slice(0, MAX_TEXT),
      x: Math.round(clamp(b.x, [-MAX_COORD, MAX_COORD], 0)),
      y: Math.round(clamp(b.y, [-MAX_COORD, MAX_COORD], 0)),
      ink: ink(b.ink) ?? 'black',
      fill: ink(b.fill),
      size: Math.round(clamp(b.size, RANGE.size, 44)),
      bold: typeof b.bold === 'boolean' ? b.bold : true,
      font: (font ?? FONTS[1]).css,
      outline: outline && ink(outline.ink),
      outlineW: Math.round(clamp(outline?.width, RANGE.outlineW, OUTLINE_W_DEFAULT)),
      scale: Math.round(clamp(b.scale, RANGE.scale, 3)),
      align: b.align === 1 || b.align === 2 ? b.align : 0,
    })
  }
  if (badBoxes) warnings.push(`${badBoxes} text box${badBoxes === 1 ? '' : 'es'} couldn't be read and ${badBoxes === 1 ? 'was' : 'were'} left out.`)
  if (oddFonts) warnings.push(`${oddFonts === 1 ? 'A font' : `${oddFonts} fonts`} in it ${oddFonts === 1 ? "isn't" : "aren't"} in this editor, so ${oddFonts === 1 ? 'it uses' : 'they use'} Display.`)

  /* QR codes: version 3 on; older files had none */
  const qrs: QrItem[] = []
  if (j.version >= 3) {
    const raw = j.qr
    if (raw !== undefined && !Array.isArray(raw)) warnings.push("Its QR codes couldn't be read, so they were left out.")
    // Every entry is looked at, so a broken one doesn't cost a good one its place under the cap.
    // Past the cap none can be kept, so no code is made: it takes a while, and a file can list a million.
    let bad = 0, over = 0, adjusted = 0
    for (const r of Array.isArray(raw) ? raw : []) {
      if (qrs.length >= MAX_QR) { kept.qr.push(-1); over++; continue }
      const got = isObj(r) ? readQr(r) : null
      kept.qr.push(got ? qrs.length : -1)
      if (!got) bad++
      else { qrs.push(got.q); if (got.adjusted) adjusted++ }
    }
    const codes = (n: number) => (n === 1 ? 'A QR code' : `${n} QR codes`)
    if (bad) warnings.push(`${codes(bad)} in it couldn't be read, so ${bad === 1 ? 'it was' : 'they were'} left out.`)
    if (over) warnings.push(`A design holds ${MAX_QR} QR codes at most, so the last ${over === 1 ? 'one was' : `${over} were`} left out.`)
    if (adjusted) warnings.push(`${codes(adjusted)} in it had settings this editor can't make, so ${adjusted === 1 ? 'it was' : 'they were'} adjusted.`)
  }

  /* icons: version 5 on; older files had none */
  const icons: IconItem[] = []
  if (j.version >= 5) {
    const raw = j.icons
    if (raw !== undefined && !Array.isArray(raw)) warnings.push("Its icons couldn't be read, so they were left out.")
    // As QR codes: every entry looked at, and none past the cap.
    let bad = 0, over = 0, adjusted = 0
    for (const r of Array.isArray(raw) ? raw : []) {
      if (icons.length >= MAX_ICONS) { kept.icon.push(-1); over++; continue }
      const got = isObj(r) ? readIcon(r) : null
      kept.icon.push(got ? icons.length : -1)
      if (!got) bad++
      else { icons.push(got.it); if (got.adjusted) adjusted++ }
    }
    const some = (n: number) => (n === 1 ? 'An icon' : `${n} icons`)
    if (bad) warnings.push(`${some(bad)} in it couldn't be read, so ${bad === 1 ? 'it was' : 'they were'} left out.`)
    if (over) warnings.push(`A design holds ${MAX_ICONS} icons at most, so the last ${over === 1 ? 'one was' : `${over} were`} left out.`)
    if (adjusted) warnings.push(`${some(adjusted)} in it had settings this editor can't make, so ${adjusted === 1 ? 'it was' : 'they were'} adjusted.`)
  }

  /* layers: version 4 on; older files have the usual order */
  const stack = j.version >= 4 ? readStack(j.stack, kept, new Set(strokes.map((s) => s.layer ?? 0)), warnings) : null

  /* look */
  const l = isObj(j.look) ? j.look : {}
  const mode = DITHER_MODES.find((m) => m.key === l.dither)
  // Own keys only: `in` would also accept 'constructor', '__proto__' and the like.
  const palette = typeof l.palette === 'string' && Object.hasOwn(PALETTES, l.palette) ? l.palette as PaletteKey : DEFAULT_ADJUST.palette
  if ((l.dither !== undefined && !mode) || (l.palette !== undefined && palette !== l.palette)) {
    warnings.push("Some of its look settings aren't in this editor, so the defaults are used for those.")
  }
  const adjust: Adjust = {
    mode: mode?.mode ?? DEFAULT_ADJUST.mode,
    palette,
    serpentine: typeof l.serpentine === 'boolean' ? l.serpentine : DEFAULT_ADJUST.serpentine,
    exposure: clamp(l.exposure, RANGE.exposure, DEFAULT_ADJUST.exposure),
    saturation: clamp(l.saturation, RANGE.saturation, DEFAULT_ADJUST.saturation),
    shadows: clamp(l.shadows, RANGE.unit, DEFAULT_ADJUST.shadows),
    highlights: clamp(l.highlights, RANGE.unit, DEFAULT_ADJUST.highlights),
    tone: clamp(l.tone, RANGE.unit, DEFAULT_ADJUST.tone),
    gamut: clamp(l.gamut, RANGE.unit, DEFAULT_ADJUST.gamut),
    // None: in colour.
    grayscale: typeof l.grayscale === 'boolean' ? l.grayscale : DEFAULT_ADJUST.grayscale,
  }

  const live = isObj(j.live) ? j.live : null
  const periodMin = live && typeof live.periodMin === 'number' && Number.isInteger(live.periodMin)
    && live.periodMin >= 0 && live.periodMin <= 1440 ? live.periodMin : null

  return {
    doc: { name, panel, orientation, images, background, strokes, boxes, qrs, ...(icons.length ? { icons } : {}), ...(stack ? { stack } : {}), adjust, periodMin },
    warnings, setAside,
  }
}
