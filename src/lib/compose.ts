/**
 * The drawing surface: a background ink with any images over it (dithered
 * together, lib/image.ts), then drawing, icons, QR codes and text boxes,
 * stamped after dithering in exact inks so they stay crisp even over a photo.
 * A design can stack them in any order (Layers, below), except that the tag
 * paints live text last, over all of it.
 *
 * Text boxes come in two kinds, decided by their text:
 *  - STATIC: any font the browser has, with an optional outline in another ink.
 *  - LIVE: contains a {token} (temperature, time...). Never baked into the
 *    picture: the tag draws it itself, in its own pixel font, every time it
 *    repaints (lib/live.ts). That font has no outline, so a live box never has one.
 *
 * Text may run off any edge of the screen (the tag clips live boxes itself,
 * live-spec section 4), as long as some of it stays on (keepTextOn); a QR code
 * never does, since a cropped code doesn't scan.
 */
import { encode } from 'uqr'
import { PANELS, nearestInk, type Ink, type Panel, type Size } from './panel.ts'
import { LIVE, compileTemplate, hasTokens, maxChars, textWidthPx } from './live.ts'

export const INK_CSS = {
  white: '#ffffff',
  black: '#000000',
  red: '#ff0000',
  yellow: '#ffff00',
} as const
export type InkName = keyof typeof INK_CSS

/** Ink name -> the panel's wire code. */
export const INK_CODE: Record<InkName, Ink> = { black: 0, white: 1, yellow: 2, red: 3 }

export type Tool = 'move' | 'text' | 'pen' | 'line' | 'rect' | 'fillRect' | 'ellipse'

/**
 * Fonts for static text. The web fonts are bundled (Latin only), so text looks
 * the same on every device; 'Comic Sans' uses the system's own where there is
 * one, else Comic Neue. `bold`: the font has a real bold (single-weight fonts
 * are never faux-bolded). `grid`: a pixel font's grid, px, sharp only at
 * multiples of it. Design files keep a font by its label, so labels never change.
 */
export const FONTS = [
  { label: 'System', css: 'system-ui, -apple-system, sans-serif', group: 'Basic', bold: true },
  { label: 'Display', css: '"Urbanist Variable", system-ui, sans-serif', group: 'Basic', bold: true },
  { label: 'Serif', css: 'Georgia, Times, serif', group: 'Basic', bold: true },
  { label: 'Mono', css: 'ui-monospace, Menlo, monospace', group: 'Basic', bold: true },
  { label: 'Condensed', css: '"Arial Narrow", Haettenschweiler, sans-serif', group: 'Basic', bold: true },
  { label: 'Press Start 2P', css: '"Press Start 2P", monospace', group: 'Pixel & retro', bold: false, grid: 8 },
  { label: 'VT323', css: 'VT323, monospace', group: 'Pixel & retro', bold: false },
  { label: 'Silkscreen', css: 'Silkscreen, monospace', group: 'Pixel & retro', bold: true, grid: 8 },
  { label: 'Tiny5', css: '"Tiny5", monospace', group: 'Pixel & retro', bold: false, grid: 8 },
  { label: 'Micro 5', css: '"Micro 5", monospace', group: 'Pixel & retro', bold: false, grid: 11 },
  { label: 'Pixelify Sans', css: '"Pixelify Sans Variable", monospace', group: 'Pixel & retro', bold: true },
  { label: 'Bebas Neue', css: '"Bebas Neue", Impact, sans-serif', group: 'Bold display', bold: false },
  { label: 'Anton', css: 'Anton, Impact, sans-serif', group: 'Bold display', bold: false },
  { label: 'Archivo Black', css: '"Archivo Black", "Arial Black", sans-serif', group: 'Bold display', bold: false },
  { label: 'Oswald', css: '"Oswald Variable", "Arial Narrow", sans-serif', group: 'Bold display', bold: true },
  { label: 'Bungee', css: 'Bungee, Impact, sans-serif', group: 'Bold display', bold: false },
  { label: 'Lilita One', css: '"Lilita One", system-ui, sans-serif', group: 'Bold display', bold: false },
  { label: 'Black Ops One', css: '"Black Ops One", Impact, sans-serif', group: 'Bold display', bold: false },
  { label: 'Fredoka', css: '"Fredoka Variable", system-ui, sans-serif', group: 'Rounded', bold: true },
  { label: 'Nunito', css: '"Nunito Variable", system-ui, sans-serif', group: 'Rounded', bold: true },
  { label: 'Playfair Display', css: '"Playfair Display Variable", Georgia, serif', group: 'Classic', bold: true },
  { label: 'Space Grotesk', css: '"Space Grotesk Variable", system-ui, sans-serif', group: 'Classic', bold: true },
  { label: 'Roboto Slab', css: '"Roboto Slab Variable", Georgia, serif', group: 'Classic', bold: true },
  { label: 'Abril Fatface', css: '"Abril Fatface", Georgia, serif', group: 'Classic', bold: false },
  { label: 'Space Mono', css: '"Space Mono", ui-monospace, monospace', group: 'Classic', bold: true },
  { label: 'Permanent Marker', css: '"Permanent Marker", cursive', group: 'Handwriting', bold: false },
  { label: 'Caveat', css: '"Caveat Variable", cursive', group: 'Handwriting', bold: true },
  { label: 'Pacifico', css: 'Pacifico, cursive', group: 'Handwriting', bold: false },
  { label: 'Comic Sans', css: '"Comic Sans MS", "Comic Neue", cursive', group: 'Fun', bold: true },
] as const satisfies readonly { label: string; css: string; group: string; bold: boolean; grid?: number }[]

export type FontDef = (typeof FONTS)[number]
/** The groups, in order, for a grouped font list. */
export const FONT_GROUPS = [...new Set(FONTS.map((f) => f.group))]
/** The font a box uses (by its CSS), or undefined for one not in the list. */
export const fontFor = (css: string): FontDef | undefined => FONTS.find((f) => f.css === css)
/** A pixel font's grid, or 0. */
export const fontGrid = (css: string): number => { const f = fontFor(css); return f && 'grid' in f ? f.grid : 0 }

export interface Stroke {
  tool: Exclude<Tool, 'move' | 'text'>; ink: InkName; w: number; pts: [number, number][]
  /** The drawing layer it's on; none is layer 0 (Layers, below). */
  layer?: number
}

export interface TextBox {
  id: string
  text: string
  /** Display px, top-left corner of the box. */
  x: number
  y: number
  ink: InkName
  /** Colour behind the text; null = see-through. */
  fill: InkName | null
  /* static styling */
  size: number
  bold: boolean
  font: string
  /** An outline around each letter, in this ink; null = none. Drawn under
   *  the letters, so `outlineW` px of it shows outside them. */
  outline: InkName | null
  /** The outline's width outside the letters, px (OUTLINE_W); kept while there's no outline. */
  outlineW: number
  /* live styling: the tag's 5x7 font at scale x scale pixels per dot */
  scale: number
  align: 0 | 1 | 2
}

export const isLive = (b: TextBox) => hasTokens(b.text)

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto
  ? crypto.randomUUID() : `b${Math.random().toString(36).slice(2)}`)

/** An outline's width in px: 1 is a hairline, and past 6 the letters' insides fill up. */
export const OUTLINE_W = [1, 6] as const
/** What an outline starts at when an ink is first picked. */
export const OUTLINE_W_DEFAULT = 2

/**
 * How far a design's text, drawing, icons and QR codes move from a `from` screen
 * to a `to` one of the same shape (lib/panel.ts sameView): half the difference
 * each way, so each keeps its place about the middle. Images stay centred by
 * themselves, scaled to cover, so what's over a detail near an edge can drift
 * a few pixels from it.
 */
export function centreShift(from: Size, to: Size): { dx: number; dy: number } {
  return { dx: Math.trunc((to.width - from.width) / 2), dy: Math.trunc((to.height - from.height) / 2) }
}

/** Text, drawing, QR codes and icons (if it has a list of them) moved by (dx, dy) px; the same arrays when that's nothing. */
export function shiftDesign<T extends { boxes: TextBox[]; strokes: Stroke[]; qrs: QrItem[]; icons?: IconItem[] }>(d: T, dx: number, dy: number): T {
  if (!dx && !dy) return d
  return {
    ...d,
    boxes: d.boxes.map((b) => ({ ...b, x: b.x + dx, y: b.y + dy })),
    strokes: d.strokes.map((st) => ({ ...st, pts: st.pts.map(([x, y]) => [x + dx, y + dy] as [number, number]) })),
    qrs: d.qrs.map((q) => ({ ...q, x: q.x + dx, y: q.y + dy })),
    ...(d.icons ? { icons: d.icons.map((it) => ({ ...it, x: it.x + dx, y: it.y + dy })) } : {}),
  }
}

/** A new text box on a screen this size (display px). */
export function newTextBox({ width, height }: Size, text = 'Hello', patch: Partial<TextBox> = {}): TextBox {
  return {
    id: newId(), text, x: Math.round(width * 0.1), y: Math.round(height * 0.35), ink: 'black', fill: null,
    size: 44, bold: true, font: FONTS[1].css, outline: null, outlineW: OUTLINE_W_DEFAULT, scale: 3, align: 0, ...patch,
  }
}

/* --------------------------------------------------------------- drawing */
export function drawStroke(ctx: CanvasRenderingContext2D, s: Stroke, css: string = INK_CSS[s.ink]) {
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.strokeStyle = css
  ctx.fillStyle = css
  ctx.lineWidth = s.w
  const [a, b] = [s.pts[0], s.pts[s.pts.length - 1]]
  if (!a) return
  switch (s.tool) {
    case 'pen':
      ctx.beginPath()
      ctx.moveTo(a[0], a[1])
      for (const [x, y] of s.pts.slice(1)) ctx.lineTo(x, y)
      if (s.pts.length === 1) ctx.lineTo(a[0] + 0.01, a[1])
      ctx.stroke()
      break
    case 'line':
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); break
    case 'rect':
      ctx.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1]); break
    case 'fillRect':
      ctx.fillRect(a[0], a[1], b[0] - a[0], b[1] - a[1]); break
    case 'ellipse': {
      const rx = Math.abs(b[0] - a[0]) / 2, ry = Math.abs(b[1] - a[1]) / 2
      ctx.beginPath()
      ctx.ellipse(a[0] + (b[0] - a[0]) / 2, a[1] + (b[1] - a[1]) / 2, rx, ry, 0, 0, Math.PI * 2)
      ctx.stroke()
      break
    }
  }
}

/**
 * Stamp drawing onto palette indices, in exact inks, over whatever is there.
 * Drawn antialiased on a scratch canvas and kept where it covers at least half
 * a pixel, like text; where inks overlap, the later one wins and edges go to
 * the nearest ink.
 */
export function stampStrokes(indices: Uint8Array, width: number, height: number, strokes: Stroke[],
                             inkIndex: (ink: Ink) => number): Uint8Array {
  if (!strokes.length) return indices
  const out = indices.slice()
  const c = document.createElement('canvas')
  c.width = width; c.height = height
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  for (const s of strokes) drawStroke(ctx, s)
  const px = ctx.getImageData(0, 0, width, height).data
  const lut = ([0, 1, 2, 3] as Ink[]).map((k) => inkIndex(k))
  for (let i = 0, k = 0; i < out.length; i++, k += 4) {
    if (px[k + 3] >= 128) out[i] = lut[nearestInk(px[k], px[k + 1], px[k + 2])]
  }
  return out
}

/* -------------------------------------------------------------- geometry */
/** A rectangle on the screen, display px. */
export interface Rect { x: number; y: number; w: number; h: number }
/** Whether two rectangles share any pixel (touching edges don't). */
export const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/**
 * The top-left nearest `at` where a w x h rectangle sits wholly on a W x H
 * screen clear of `avoid`, or null. The nearest clear place is `at` itself or
 * lies against an edge of the screen or of something to avoid, so only those
 * lines are tried (`gap` px off, so nothing touches).
 */
export function clearSpot(w: number, h: number, W: number, H: number, at: { x: number; y: number },
                          avoid: Rect[], gap = 2): { x: number; y: number } | null {
  const along = (p: number, size: number, max: number, lo: (r: Rect) => number, len: (r: Rect) => number) =>
    [Math.max(0, Math.min(max - size, Math.round(p))), 0, max - size,
     ...avoid.flatMap((r) => [lo(r) - size - gap, lo(r) + len(r) + gap])].filter((v) => v >= 0 && v <= max - size)
  const xs = along(at.x, w, W, (r) => r.x, (r) => r.w), ys = along(at.y, h, H, (r) => r.y, (r) => r.h)
  let best: { x: number; y: number } | null = null, bestD = Infinity
  for (const x of xs) for (const y of ys) {
    const d = (x - at.x) ** 2 + (y - at.y) ** 2
    if (d < bestD && !avoid.some((r) => overlaps({ x, y, w, h }, r))) { best = { x, y }; bestD = d }
  }
  return best
}

/* -------------------------------------------------------------- QR codes */
/*
 * Stamped as whole pixels in two exact inks, never dithered or smoothed, since
 * speckled or blurred edges stop a code scanning. Nor is a code ever cropped:
 * it's moved onto the screen, with smaller modules if it can't fit as it is.
 */
export type QrEcc = 'L' | 'M' | 'Q' | 'H'
/** Error correction levels, lowest first: what the letter stands for, and how much of a code (%) can be damaged and still scan. */
export const QR_LEVELS: readonly { ecc: QrEcc; name: string; damage: number }[] = [
  { ecc: 'L', name: 'Low', damage: 7 }, { ecc: 'M', name: 'Medium', damage: 15 },
  { ecc: 'Q', name: 'Quartile', damage: 25 }, { ecc: 'H', name: 'High', damage: 30 },
]
const QR_ECCS = QR_LEVELS.map((l) => l.ecc)
/** A camera needs dark modules on light: so a dark ink for one, a light ink for the other. */
export const QR_DARK = ['black', 'red'] as const
export const QR_LIGHT = ['white', 'yellow'] as const
export type QrDark = (typeof QR_DARK)[number]
export type QrLight = (typeof QR_LIGHT)[number]

export interface QrItem {
  id: string
  /** What a phone reads: a link or any text, 1..QR_MAX_BYTES bytes of UTF-8. */
  text: string
  ecc: QrEcc
  /** Module size, whole display px (QR_SCALE). */
  scale: number
  /** The light quiet zone around the code, in modules (QR_MARGIN). */
  margin: number
  dark: QrDark
  light: QrLight
  /** Display px, top-left corner of the quiet zone. */
  x: number
  y: number
}

/** The most QR codes a design holds. */
export const MAX_QR = 4
/** The most a code holds, in bytes: more would need modules too small to scan here. */
export const QR_MAX_BYTES = 300
/** Module size in px, and the quiet zone in modules: 4 is the standard, 2 still
 *  scans with most phones, 1 wants white or yellow around it. Never 0: over
 *  anything dark the code's corners run into what's beside them. */
export const QR_SCALE = [1, 12] as const
export const QR_MARGIN = [1, 4] as const
/** What a code starts with, and what a file's odd values fall back to. */
export const QR_DEFAULTS = { ecc: 'M', scale: 4, margin: 2, dark: 'black', light: 'white' } as const satisfies Partial<QrItem>
/**
 * The biggest code (version) a screen with this short side (px) has room for
 * at 2 px a module (0.33 mm, about the smallest a phone reads off these
 * panels) inside the standard 4-module margin: 16 on the 2.6" (184), 14 on the
 * 2.9" (168), 31 on the 4.2" (300). At most 40, the biggest there is.
 */
export const qrMaxVersion = (short: number): number => Math.min(40, Math.floor((short / 2 - 2 * QR_MARGIN[1] - 17) / 4))
/** A panel's short side, px: what its biggest code is sized by (the native
 *  width on the 2.6" and the 2.9", the height on the landscape 4.2"). */
export const shortSide = (p: Panel): number => Math.min(p.nativeWidth, p.nativeHeight)
/** The biggest on any screen (31, the 4.2"'s): what a design file's code may
 *  be. placeQr still draws one past a smaller screen's limit, under 2 px a
 *  module; qrProblem with the screen's own limit says it's too big to scan. */
export const QR_MAX_VERSION = Math.max(...PANELS.map((p) => qrMaxVersion(shortSide(p))))
/** A pixel's size on a panel, mm: about 0.17 on the 2.66", 0.18 on the 2.9", 0.21 on the 4.2". */
export const mmPerPx = (p: Panel): number => (p.diagonalIn * 25.4) / Math.hypot(p.nativeWidth, p.nativeHeight)

/** A code that can't be made, with a message for the person typing it. */
export class QrError extends Error {}

const utf8 = new TextEncoder()
export const utf8Length = (s: string) => utf8.encode(s).length

export interface QrMatrix {
  version: number
  /** Rows of modules, true = dark, without a quiet zone. Shared: never changed. */
  modules: boolean[][]
}

function makeQr(text: string, ecc: QrEcc, maxVersion: number): QrMatrix | QrError {
  if (!text.trim()) return new QrError('Type a link or some text for the code to hold.')
  const bytes = utf8Length(text)
  if (bytes > QR_MAX_BYTES) return new QrError(`Too long: ${bytes} bytes, and a code here holds ${QR_MAX_BYTES} at most.`)
  try {
    // At exactly the level chosen (never boosted, so the level shown is the
    // level made), with no quiet zone: stampQr draws the margin.
    const r = encode(text, { ecc, maxVersion, border: 0, boostEcc: false })
    return { version: r.version, modules: r.data }
  } catch (e) {
    // uqr's UTF-8 goes through encodeURI, which throws on a lone half of a surrogate pair.
    if (!(e instanceof RangeError)) return new QrError("It has a character a QR code can't hold.")
    const lower = QR_ECCS.slice(0, QR_ECCS.indexOf(ecc)).reverse().find((l) => !(lookupQr(text, l, maxVersion) instanceof QrError))
    return new QrError(`Too long for level ${ecc} on this screen: ${lower ? `level ${lower} would fit, or shorten it` : 'shorten it'}.`)
  }
}

/** Codes made already, most recently used last: the editor asks for each one on every redraw. */
const qrCache = new Map<string, QrMatrix | QrError>()
const QR_CACHE_SIZE = 32
function lookupQr(text: string, ecc: QrEcc, maxVersion: number): QrMatrix | QrError {
  const key = `${maxVersion}${ecc}${text}`
  let r = qrCache.get(key)
  if (r) qrCache.delete(key)
  else r = makeQr(text, ecc, maxVersion)
  qrCache.set(key, r)
  if (qrCache.size > QR_CACHE_SIZE) qrCache.delete(qrCache.keys().next().value!)
  return r
}

/** The code for this text at this level, at most version `maxVersion`
 *  (qrMaxVersion of the screen). Throws QrError when there's none. */
export function encodeQr(text: string, ecc: QrEcc, maxVersion = QR_MAX_VERSION): QrMatrix {
  const r = lookupQr(text, ecc, maxVersion)
  if (r instanceof QrError) throw r
  return r
}

/** Why this text can't be a code at this level (and which lower level would
 *  fit) on a screen whose codes go up to `maxVersion`, or null when it can. */
export function qrProblem(text: string, ecc: QrEcc, maxVersion = QR_MAX_VERSION): string | null {
  const r = lookupQr(text, ecc, maxVersion)
  return r instanceof QrError ? r.message : null
}

export interface QrPlace extends QrMatrix {
  /** Top-left of the quiet zone, px: on the screen. */
  x: number
  y: number
  /** Module size as drawn, px: the item's, or less while that doesn't fit. */
  scale: number
  /** The largest module size that fits this screen, px (at most QR_SCALE's top). */
  maxScale: number
  /** Width and height, quiet zone included, px. */
  side: number
}

/**
 * Where a code goes on a W x H screen, quiet zone and all: smaller modules if
 * it doesn't fit as it is, then moved onto the screen. Worked out on each draw,
 * never saved, so a code that shrank grows back once it fits again. Null when
 * there's no code for its text (qrProblem says why) or it can't fit even at 1 px a module.
 */
export function placeQr(q: QrItem, W: number, H: number): QrPlace | null {
  const m = lookupQr(q.text, q.ecc, QR_MAX_VERSION)
  if (m instanceof QrError) return null
  const n = m.modules.length + 2 * q.margin
  const maxScale = Math.min(QR_SCALE[1], Math.floor(Math.min(W, H) / n))
  if (maxScale < 1) return null
  const scale = Math.max(1, Math.min(maxScale, Math.round(q.scale)))
  const side = n * scale
  return {
    ...m, scale, maxScale, side,
    x: Math.max(0, Math.min(W - side, Math.round(q.x))),
    y: Math.max(0, Math.min(H - side, Math.round(q.y))),
  }
}

/**
 * The item at the place placeQr draws it, so a drag or a nudge starts from
 * where it shows; the same object when it's there already.
 */
export function fitQr(q: QrItem, W: number, H: number): QrItem {
  const p = placeQr(q, W, H)
  return !p || (p.x === q.x && p.y === q.y) ? q : { ...q, x: p.x, y: p.y }
}

/**
 * A code with a change made, kept whole on the screen (fitQr). One drawn a
 * different size now grows or shrinks about its centre, unless the change
 * places it itself.
 */
export function changeQr(q: QrItem, p: Partial<QrItem>, W: number, H: number): QrItem {
  const next = { ...q, ...p }
  const was = placeQr(q, W, H), now = placeQr(next, W, H)
  if (was && now && now.side !== was.side && p.x === undefined && p.y === undefined) {
    // trunc, not round: growing and then shrinking back lands where it started.
    const d = Math.trunc((was.side - now.side) / 2)
    next.x = was.x + d
    next.y = was.y + d
  }
  return fitQr(next, W, H)
}

/** A new code holding `text`, centred on a screen this size: its modules QR_DEFAULTS.scale px, or drawn as large as fits. */
export function newQr({ width, height }: Size, text: string): QrItem {
  const q: QrItem = { id: newId(), text, ...QR_DEFAULTS, x: 0, y: 0 }
  const p = placeQr(q, width, height)
  return p ? { ...q, x: Math.floor((width - p.side) / 2), y: Math.floor((height - p.side) / 2) } : q
}

/** A code's square on the screen, quiet zone included: what must stay clear for it to scan. */
export const qrRect = (p: QrPlace): Rect => ({ x: p.x, y: p.y, w: p.side, h: p.side })

/**
 * Stamp QR codes onto palette indices, in list order: each one's quiet zone
 * and light modules in its light ink, each dark module a scale x scale block
 * of its dark ink. A code with no place (placeQr) isn't drawn.
 */
export function stampQr(indices: Uint8Array, width: number, height: number, qrs: QrItem[],
                        inkIndex: (ink: Ink) => number): Uint8Array {
  if (!qrs.length) return indices
  const out = indices.slice()
  for (const q of qrs) {
    const p = placeQr(q, width, height)
    if (!p) continue
    const dark = inkIndex(INK_CODE[q.dark]), light = inkIndex(INK_CODE[q.light])
    const quiet = q.margin * p.scale
    for (let y = 0; y < p.side; y++) {
      // Out of range in the quiet zone: undefined, so light.
      const row = p.modules[Math.floor((y - quiet) / p.scale)]
      const at = (p.y + y) * width + p.x
      for (let x = 0; x < p.side; x++) out[at + x] = row?.[Math.floor((x - quiet) / p.scale)] ? dark : light
    }
  }
  return out
}

/* ----------------------------------------------------------------- icons */
/*
 * An icon from Font Awesome Free. It carries its own drawing (viewBox size and
 * SVG path), so a design draws without the catalogue, looks the same after
 * Font Awesome redraws an icon, and a design file holds all it needs. Stamped
 * like text, in one exact ink, and like text may run off an edge (fitIcon).
 */
/** Font Awesome Free's three sets, as a design names them. */
export const ICON_SETS = ['solid', 'regular', 'brands'] as const
export type IconSet = (typeof ICON_SETS)[number]

export interface IconItem {
  id: string
  /** Which icon: its set and its name in Font Awesome ('solid', 'paw'). */
  set: IconSet
  name: string
  /** Its drawing: the viewBox's width and height, and the SVG path in it. */
  w: number
  h: number
  path: string
  /** Display px, top-left corner of its box. */
  x: number
  y: number
  /** The square it fits in, px: its longer side is this long, the other in proportion. */
  size: number
  ink: InkName
}

/** An icon without its place: what the catalogue holds of each, and what a template names. */
export type IconDrawing = Pick<IconItem, 'set' | 'name' | 'w' | 'h' | 'path'>

/** The most icons a design holds: each is a pass over its box when stamped, and a file carries every one's path. */
export const MAX_ICONS = 16
/** The size range, px: smaller is a smudge, and 400 is the widest screen. */
export const ICON_SIZE = [8, 400] as const
/** What a file's odd values fall back to. */
export const ICON_DEFAULTS = { size: 64, ink: 'black' } as const satisfies Partial<IconItem>
/** The longest drawing an icon may have, in characters. Font Awesome Free's longest is about 8,900 (brands, old-republic). */
export const ICON_PATH_MAX = 16_384
/** A viewBox's sides go up to this: Font Awesome draws hers 512 high. */
export const ICON_VIEWBOX_MAX = 4096
/** A name, as Font Awesome spells them: 'paw', 'volume-xmark', '42-group'. */
export const ICON_NAME_MAX = 64
const ICON_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
/** SVG path data and nothing else: commands, numbers, spaces and commas, starting with a move. */
const ICON_PATH = /^[Mm][0-9MmZzLlHhVvCcSsQqTtAaEe.,+\- ]*$/

/**
 * Whether this is an icon's drawing the editor can draw: a known set, a name
 * as Font Awesome spells them, a sane viewBox and a not too long path of SVG
 * path characters only. A design file's are checked with it, being somebody's
 * file, and so is the catalogue.
 */
export function isIconDrawing(d: Partial<Record<keyof IconDrawing, unknown>>): d is IconDrawing {
  const side = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= ICON_VIEWBOX_MAX
  return typeof d.set === 'string' && (ICON_SETS as readonly string[]).includes(d.set)
    && typeof d.name === 'string' && d.name.length <= ICON_NAME_MAX && ICON_NAME.test(d.name)
    && side(d.w) && side(d.h)
    && typeof d.path === 'string' && d.path.length <= ICON_PATH_MAX && ICON_PATH.test(d.path)
}

/** An icon's box, px: `size` along its longer side. */
export function iconBox(it: Pick<IconItem, 'w' | 'h' | 'size'>): { w: number; h: number } {
  const k = it.size / Math.max(it.w, it.h)
  return { w: it.w * k, h: it.h * k }
}
/** Where an icon is on the screen, display px: what it's placed, sized and picked by. */
export const iconRect = (it: IconItem): Rect => ({ x: it.x, y: it.y, ...iconBox(it) })

/**
 * How far past its box an icon is drawn, as a part of its size, each side.
 * Font Awesome draws some past their viewBox (every *-slash icon's slash: up
 * to an eighth in Free 7) and shows that with overflow: visible, so the editor
 * does too. Nothing is drawn past this, as a design file's path could reach
 * any distance.
 */
export const ICON_BLEED = 1 / 6
/**
 * All an icon can draw on, display px: its box grown by ICON_BLEED each side,
 * out to whole px, so the clip's edges lie on px edges (one that cuts a px
 * makes the canvas round half-covered px the other way, even far from it).
 */
export function iconBleedRect(it: IconItem): Rect {
  const { w, h } = iconBox(it), g = Math.ceil(it.size * ICON_BLEED)
  return { x: it.x - g, y: it.y - g, w: Math.ceil(w) + 2 * g, h: Math.ceil(h) + 2 * g }
}

/**
 * An icon kept on a W x H screen as text is (keepTextOn), in whole px: the
 * same object when it's there already. Whole, since an icon that isn't square
 * is a fraction across, and its design file would open rounded, as if changed.
 */
export function fitIcon(it: IconItem, W: number, H: number): IconItem {
  const { w, h } = iconBox(it)
  const at = keepTextOn(Math.round(it.x), Math.round(it.y), Math.ceil(w), Math.ceil(h), W, H)
  return at.x === it.x && at.y === it.y ? it : { ...it, ...at }
}

/**
 * An icon with a change made, kept on the screen (fitIcon). One that's a
 * different size grows or shrinks about its centre, as changeQr.
 */
export function changeIcon(it: IconItem, p: Partial<IconItem>, W: number, H: number): IconItem {
  const next = { ...it, ...p }
  const was = iconBox(it), now = iconBox(next)
  if ((was.w !== now.w || was.h !== now.h) && p.x === undefined && p.y === undefined) {
    // trunc, not round, as changeQr.
    next.x = it.x + Math.trunc((was.w - now.w) / 2)
    next.y = it.y + Math.trunc((was.h - now.h) / 2)
  }
  return fitIcon(next, W, H)
}

/** A new icon of this drawing, centred on a screen this size, half its short side across (in ICON_SIZE). */
export function newIcon({ width, height }: Size, d: IconDrawing, patch: Partial<IconItem> = {}): IconItem {
  const size = Math.max(ICON_SIZE[0], Math.min(ICON_SIZE[1], Math.round(Math.min(width, height) / 2)))
  const box = iconBox({ ...d, size })
  return {
    id: newId(), set: d.set, name: d.name, w: d.w, h: d.h, path: d.path,
    x: Math.floor((width - box.w) / 2), y: Math.floor((height - box.h) / 2), size, ink: ICON_DEFAULTS.ink, ...patch,
  }
}

/** Paths made already, most recently used last: the editor draws each icon on every redraw. */
const pathCache = new Map<string, Path2D>()
const PATH_CACHE_SIZE = 64
function iconPath(d: string): Path2D {
  let p = pathCache.get(d)
  if (p) pathCache.delete(d)
  else p = new Path2D(d)
  pathCache.set(d, p)
  if (pathCache.size > PATH_CACHE_SIZE) pathCache.delete(pathCache.keys().next().value!)
  return p
}

/** Draw an icon on a canvas at display px (over whatever transform it has),
 *  filled with `css`, as far past its box as ICON_BLEED and no further. */
export function drawIcon(ctx: CanvasRenderingContext2D, it: IconItem, css: string = INK_CSS[it.ink]) {
  const r = iconBleedRect(it), k = it.size / Math.max(it.w, it.h)
  ctx.save()
  // A path of its own, not the context's: that one isn't saved and restored.
  const bleed = new Path2D()
  bleed.rect(r.x, r.y, r.w, r.h)
  ctx.clip(bleed)
  ctx.translate(it.x, it.y)
  ctx.scale(k, k)
  ctx.fillStyle = css
  ctx.fill(iconPath(it.path))
  ctx.restore()
}

/** Where each drawing's ink is, as parts of its size from its box's corner (null: it draws nothing), by viewBox and path. */
const inkCache = new Map<string, Rect | null>()
/** How finely iconInkRect finds it: drawn with its bleed this many px across. */
const INK_RES = 256
/**
 * Where an icon's drawing is on the screen, display px (in iconBleedRect), or
 * null when it draws nothing: what covers a QR code goes by this, so ink past
 * the box counts and a box's empty corners don't. Found once per drawing, by
 * drawing it. Browser only.
 */
export function iconInkRect(it: IconItem): Rect | null {
  const key = `${it.w} ${it.h} ${it.path}`
  let u = inkCache.get(key)
  if (u === undefined) {
    const size = Math.floor(INK_RES / (1 + 2 * ICON_BLEED)), probe = { ...it, x: 0, y: 0, size }, r = iconBleedRect(probe)
    const c = document.createElement('canvas')
    c.width = r.w; c.height = r.h
    const ctx = c.getContext('2d', { willReadFrequently: true })!
    ctx.translate(-r.x, -r.y)
    drawIcon(ctx, probe)
    const px = ctx.getImageData(0, 0, r.w, r.h).data
    let x0 = r.w, y0 = r.h, x1 = -1, y1 = -1
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
      if (!px[(y * r.w + x) * 4 + 3]) continue
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      y1 = y
    }
    // A px more each way: a curve's tip can cover less of a px than shows.
    x0 = Math.max(0, x0 - 1); y0 = Math.max(0, y0 - 1); x1 = Math.min(r.w - 1, x1 + 1); y1 = Math.min(r.h - 1, y1 + 1)
    u = x1 < x0 ? null : { x: (x0 + r.x) / size, y: (y0 + r.y) / size, w: (x1 + 1 - x0) / size, h: (y1 + 1 - y0) / size }
    inkCache.set(key, u)
    if (inkCache.size > PATH_CACHE_SIZE) inkCache.delete(inkCache.keys().next().value!)
  }
  return u && { x: it.x + u.x * it.size, y: it.y + u.y * it.size, w: u.w * it.size, h: u.h * it.size }
}

/**
 * Stamp icons onto palette indices, each in its exact ink, in list order. Each
 * is drawn alone and kept where it covers at least half a pixel, so where two
 * overlap the later one wins whole, and a run stamped at once gives what one
 * at a time does. Its bleed counts too (iconBleedRect).
 */
export function stampIcons(indices: Uint8Array, width: number, height: number, icons: IconItem[],
                           inkIndex: (ink: Ink) => number): Uint8Array {
  if (!icons.length) return indices
  const out = indices.slice()
  const c = document.createElement('canvas')
  c.width = width; c.height = height
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  for (const it of icons) {
    const r = iconBleedRect(it)
    const x0 = Math.max(0, Math.floor(r.x)), y0 = Math.max(0, Math.floor(r.y))
    const x1 = Math.min(width, Math.ceil(r.x + r.w)), y1 = Math.min(height, Math.ceil(r.y + r.h))
    if (x1 <= x0 || y1 <= y0) continue
    ctx.clearRect(x0, y0, x1 - x0, y1 - y0)
    drawIcon(ctx, it)
    const px = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data
    const ink = inkIndex(INK_CODE[it.ink])
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      if (px[((y - y0) * (x1 - x0) + (x - x0)) * 4 + 3] >= 128) out[y * width + x] = ink
    }
  }
  return out
}

/* ----------------------------------------------------------- static text */
const PAD = 3
/** How far below a line's top its letters start, in ems (textBaseline 'top'). */
const LETTER_DROP = 0.08
let measurer: CanvasRenderingContext2D | null = null
/** The canvas font for a box: bold only where the font really has a bold. */
export const fontCss = (b: Pick<TextBox, 'bold' | 'size' | 'font'>) =>
  `${b.bold && (fontFor(b.font)?.bold ?? true) ? '700' : '400'} ${b.size}px ${b.font}`

/** Box of a static text: its lines, laid out from the top-left, `pad` px in
 *  from each edge -- more with an outline, which then fits inside the box. */
export function staticBounds(b: TextBox): { w: number; h: number; lines: string[]; lh: number; pad: number } {
  if (!measurer) measurer = document.createElement('canvas').getContext('2d')!
  measurer.font = fontCss(b)
  const lines = (b.text || ' ').split('\n')
  const lh = Math.round(b.size * 1.15)
  const pad = PAD + (b.outline ? b.outlineW : 0)
  const w = Math.ceil(Math.max(...lines.map((l) => measurer!.measureText(l).width))) + 2 * pad
  return { w: Math.max(8, w), h: lines.length * lh + 2 * pad, lines, lh, pad }
}

/** A static box's size and where its first line's letters sit, px from its
 *  top: the top of a capital, the baseline and the bottom of a descender. */
export interface TextFit { w: number; h: number; pad: number; capTop: number; baseline: number; descent: number }
/** What lays text out by its letters needs of a font (lib/templates.ts). */
export type Measure = (b: TextBox) => TextFit

/** The font's real numbers, read from the browser each time: so a font that lands later, or another browser, is measured as it is. */
export const canvasMeasure: Measure = (b) => {
  const { w, h, pad } = staticBounds(b)
  const top = pad + b.size * LETTER_DROP
  measurer!.textBaseline = 'top'
  const cap = measurer!.measureText('H'), low = measurer!.measureText('g')
  return { w, h, pad, capTop: top - cap.actualBoundingBoxAscent, baseline: top + cap.actualBoundingBoxDescent, descent: top + low.actualBoundingBoxDescent }
}

/** Box size in display px, for hit-testing, placing and the selection frame:
 *  a live box is as wide as its longest possible text in the tag's font, up
 *  to the widest box the tag takes (live-spec section 3: `maxW`, 360 unless
 *  said, 400 on the 4.2"). Capped here too, as keepTextOn keeps some of this
 *  width on the screen, and the tag paints nothing past it. */
export function boxSize(b: TextBox, maxW: number = LIVE.maxWidth): { w: number; h: number } {
  if (isLive(b)) {
    const w = textWidthPx(maxChars(compileTemplate(b.text).bytes), b.scale)
    return { w: Math.min(maxW, Math.max(b.scale * 5, w)), h: 7 * b.scale }
  }
  const s = staticBounds(b)
  return { w: s.w, h: s.h }
}
/** Where a box is on the screen, display px (`maxW` as boxSize's). */
export const boxRect = (b: TextBox, maxW: number = LIVE.maxWidth): Rect => ({ x: b.x, y: b.y, ...boxSize(b, maxW) })

/** How much of a text box stays on the screen however it's moved, px: enough to see it's there and grab it again. */
export const TEXT_ON_SCREEN = 16

/**
 * Where a w x h box can go on a W x H screen, nearest (x, y): off any edge, as
 * long as TEXT_ON_SCREEN px of it (all of a smaller one) stays on each way, so
 * text bigger than the screen can slide to show the part wanted.
 */
export function keepTextOn(x: number, y: number, w: number, h: number, W: number, H: number): { x: number; y: number } {
  const kx = Math.min(TEXT_ON_SCREEN, w), ky = Math.min(TEXT_ON_SCREEN, h)
  return { x: Math.max(kx - w, Math.min(W - kx, x)), y: Math.max(ky - h, Math.min(H - ky, y)) }
}

/** A box kept on a W x H screen (keepTextOn): the same object when it's there already, so nothing downstream sees an edit.
 *  `maxW` as boxSize's. */
export function fitTextBox(b: TextBox, W: number, H: number, maxW: number = LIVE.maxWidth): TextBox {
  const { w, h } = boxSize(b, maxW)
  const at = keepTextOn(b.x, b.y, w, h, W, H)
  return at.x === b.x && at.y === b.y ? b : { ...b, ...at }
}

/**
 * Draw a static box on a canvas at display px: its fill, then its outline
 * (round joins), then the letters over the outline's inner half. `css` gives
 * each part's colour: plain ones to tell the parts apart (stampStatic), or the
 * inks for the full-colour picture (lib/render.ts).
 */
export function drawStaticBox(ctx: CanvasRenderingContext2D, b: TextBox, css: { fill: string; outline: string; text: string }) {
  const { w, h, lines, lh, pad } = staticBounds(b)
  if (b.fill) { ctx.fillStyle = css.fill; ctx.fillRect(Math.round(b.x), Math.round(b.y), w, h) }
  ctx.font = fontCss(b)
  ctx.textBaseline = 'top'
  const top = (i: number) => b.y + pad + i * lh + b.size * LETTER_DROP
  if (b.outline) {
    ctx.strokeStyle = css.outline
    ctx.lineWidth = 2 * b.outlineW            // centred on the letters' edge: half of it shows outside
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    lines.forEach((ln, i) => ctx.strokeText(ln, b.x + pad, top(i)))
  }
  ctx.fillStyle = css.text
  lines.forEach((ln, i) => ctx.fillText(ln, b.x + pad, top(i)))
}

/** The plain colours stampStatic draws each part in: one channel each, so a pixel's strongest channel says which part it is. */
const PART_CSS = { fill: '#0000ff', outline: '#00ff00', text: '#ff0000' }

/**
 * Stamp static boxes onto palette indices, in exact inks. `inkIndex` maps an
 * ink code to its palette index. Drawn antialiased on a scratch canvas and
 * thresholded at half cover, so edges are crisp and never scatter stray yellow
 * into red; where two parts meet, the one covering more of the pixel wins.
 */
export function stampStatic(indices: Uint8Array, width: number, height: number, boxes: TextBox[],
                            inkIndex: (ink: Ink) => number): Uint8Array {
  const out = indices.slice()
  const list = boxes.filter((b) => !isLive(b) && b.text.trim())
  if (!list.length) return out
  const c = document.createElement('canvas')
  c.width = width; c.height = height
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  for (const b of list) {
    const { w, h } = staticBounds(b)
    ctx.clearRect(0, 0, width, height)
    drawStaticBox(ctx, b, PART_CSS)
    const x0 = Math.max(0, Math.floor(b.x)), y0 = Math.max(0, Math.floor(b.y))
    const x1 = Math.min(width, Math.ceil(b.x + w)), y1 = Math.min(height, Math.ceil(b.y + h))
    if (x1 <= x0 || y1 <= y0) continue
    const px = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data
    const text = inkIndex(INK_CODE[b.ink])
    const outline = b.outline ? inkIndex(INK_CODE[b.outline]) : -1
    const fill = b.fill ? inkIndex(INK_CODE[b.fill]) : -1
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const k = ((y - y0) * (x1 - x0) + (x - x0)) * 4
      if (px[k + 3] < 128) continue
      const r = px[k], g = px[k + 1], bl = px[k + 2]
      const ink = r >= g && r >= bl ? text : g >= bl ? outline : fill
      if (ink >= 0) out[y * width + x] = ink
    }
  }
  return out
}

/* ---------------------------------------------------------------- layers */
/*
 * How a design stacks up. Everything stays in its own list, bottom to top
 * within its kind; a design's `order` says only how the kinds interleave, and
 * null is the usual order: images, drawing, icons, QR codes, text. So adding,
 * removing and Undo needn't touch it (stackOf makes sense of what it finds).
 *
 * A stack holds no pixels or sizes, so it fits any screen. The images are
 * still dithered in one pass, below everything; an image with a stamp under it
 * puts its own dithered pixels back wherever it covers (stampStack). Live text
 * is pinned on top whatever `order` says: the tag paints it over the finished
 * picture, in firmware with no idea of layers.
 */
export type LayerKind = 'image' | 'drawing' | 'icon' | 'qr' | 'text'
/** A layer: an image, icon, QR code or text box by its id, a drawing layer by its number. */
export interface LayerRef { kind: LayerKind; id: string }
/** Each kind's ids, bottom to top (drawing: layerIds gives them). */
export type LayerIds = Record<LayerKind, readonly string[]>
/** A stack as a design file keeps it, bottom to top: ids aren't saved, so each
 *  by its place in its list (a drawing layer by its number). */
export type FileStack = [LayerKind, number][]

/** The most drawing layers a design holds. Strokes must be stamped a layer at
 *  a time (stampStrokes), so each is a pass over the screen. */
export const MAX_DRAWING_LAYERS = 8
/** The usual order, which is also where a new thing goes among the others. */
const KINDS: readonly LayerKind[] = ['image', 'drawing', 'icon', 'qr', 'text']
const band = (k: LayerKind) => KINDS.indexOf(k)

/** The drawing layer a stroke is on, as a LayerRef's id. */
export const strokeLayerId = (s: Stroke) => String(s.layer ?? 0)
/** What's on a design's layers, for stackOf: its drawing layers lowest number first. No list of icons: none. */
export const layerIds = (d: {
  images: readonly { id: string }[]; strokes: readonly Stroke[]; qrs: readonly QrItem[]; boxes: readonly TextBox[]; icons?: readonly IconItem[]
}): LayerIds => ({
  image: d.images.map((im) => im.id),
  drawing: [...new Set(d.strokes.map((s) => s.layer ?? 0))].sort((a, b) => a - b).map(String),
  icon: (d.icons ?? []).map((it) => it.id),
  qr: d.qrs.map((q) => q.id),
  text: d.boxes.map((b) => b.id),
})

/**
 * The design's layers, bottom to top. With no order, the usual one. Otherwise
 * the order, less anything gone or said twice, with what it doesn't know put
 * just above the highest layer of its own kind or an earlier one in the usual
 * order (so a new drawing layer lands over the images, not out of sight). Then
 * each kind's places go to its list in order, so the lists have the last word
 * within a kind -- all but drawing, whose layers have no list.
 */
export function stackOf(order: readonly LayerRef[] | null, ids: LayerIds): LayerRef[] {
  if (!order) return KINDS.flatMap((kind) => ids[kind].map((id) => ({ kind, id })))
  const stack: LayerRef[] = []
  const seen = new Set<string>()
  const key = (kind: LayerKind, id: string) => `${kind} ${id}`
  for (const r of order) {
    if (!ids[r.kind].includes(r.id) || seen.has(key(r.kind, r.id))) continue
    seen.add(key(r.kind, r.id))
    stack.push(r)
  }
  for (const kind of KINDS) for (const id of ids[kind]) {
    if (seen.has(key(kind, id))) continue
    let at = stack.length
    while (at > 0 && band(stack[at - 1].kind) > band(kind)) at--
    stack.splice(at, 0, { kind, id })
  }
  const next = { image: 0, icon: 0, qr: 0, text: 0 }
  return stack.map((r) => (r.kind === 'drawing' ? r : { kind: r.kind, id: ids[r.kind][next[r.kind]++] }))
}

/** Whether a stack is in the usual order, with one drawing layer at most: a
 *  design that needn't save an order. */
export const isDefaultStack = (stack: readonly { kind: LayerKind }[]) =>
  stack.filter((r) => r.kind === 'drawing').length <= 1 && stack.every((r, i) => !i || band(stack[i - 1].kind) <= band(r.kind))

/** A stack with the layer at `from` moved to `to`. */
export function moveLayer<T>(stack: readonly T[], from: number, to: number): T[] {
  const next = [...stack]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

/**
 * A list in the stack's order for its kind, as stackOf expects it after a
 * move. The same list when it's so already, so that moving text isn't an edit
 * to the images, and they aren't dithered again.
 */
export function inStackOrder<T extends { id: string }>(list: T[], stack: readonly LayerRef[], kind: LayerKind): T[] {
  const byId = new Map(list.map((x) => [x.id, x]))
  const next = stack.flatMap((r) => { const x = r.kind === kind ? byId.get(r.id) : undefined; return x ? [x] : [] })
  return next.length !== list.length || next.every((x, i) => x === list[i]) ? list : next
}

/**
 * The stack as the Layers card lists it and as a tap finds what's on top: top
 * first, with live text ahead of the rest (`pinned` rows of it), as the tag
 * paints that over everything. The rows are the stack's own refs (moveRow).
 */
export function layerRows(stack: readonly LayerRef[], live: (id: string) => boolean): { rows: LayerRef[]; pinned: number } {
  const isPinned = (r: LayerRef) => r.kind === 'text' && live(r.id)
  const top = [...stack].reverse()
  const pins = top.filter(isPinned)
  return { rows: [...pins, ...top.filter((r) => !isPinned(r))], pinned: pins.length }
}

/** Whether row `from` can go to row `to`: live text only moves among live text, and the rest among the rest. */
export const canMoveRow = (rows: readonly LayerRef[], pinned: number, from: number, to: number) =>
  from !== to && to >= 0 && to < rows.length && (from < pinned) === (to < pinned)

/** The stack with row `from` moved to where row `to` is. */
export const moveRow = (stack: readonly LayerRef[], rows: readonly LayerRef[], from: number, to: number) =>
  moveLayer(stack, stack.indexOf(rows[from]), stack.indexOf(rows[to]))

/** The row a dragged row would land on, by the rows' middles (px, top first) and
 *  the pointer: the nearest one it can go to, or where it is. */
export function dropRow(mids: readonly number[], y: number, rows: readonly LayerRef[], pinned: number, from: number): number {
  let best = from, gap = Math.abs(y - mids[from])
  mids.forEach((m, i) => {
    if (canMoveRow(rows, pinned, from, i) && Math.abs(y - m) < gap) { best = i; gap = Math.abs(y - m) }
  })
  return best
}

/**
 * The drawing layer a new stroke goes on: the one selected, or else the
 * topmost, unless an image sits above that: the line would vanish under it
 * when the pen lifts, so it starts a new layer (stackOf puts that over the
 * images). With no room for another, the topmost after all.
 */
export function strokeLayerFor(stack: readonly LayerRef[], selected: string | null): number {
  const drawn = stack.filter((r) => r.kind === 'drawing')
  if (selected !== null && drawn.some((r) => r.id === selected)) return Number(selected)
  const top = drawn.at(-1)
  if (!top) return 0
  if (drawn.length >= MAX_DRAWING_LAYERS || !stack.slice(stack.indexOf(top) + 1).some((r) => r.kind === 'image')) return Number(top.id)
  let n = 0
  while (drawn.some((r) => r.id === String(n))) n++
  return n
}

/**
 * The order with something taken out: all that's left, where it is now, or null
 * for the usual order. Not the old order less what went: what's come since
 * isn't in that and would move, and a drawing layer's number would come back
 * into its old place.
 */
export function orderWithout(stack: readonly LayerRef[], gone: (r: LayerRef) => boolean): LayerRef[] | null {
  const next = stack.filter((r) => !gone(r))
  return isDefaultStack(next) ? null : next
}

/** A stack as a design file keeps it; null for the usual order, which isn't saved. */
export const stackToFile = (stack: readonly LayerRef[], ids: LayerIds): FileStack | null =>
  isDefaultStack(stack) ? null : stack.map((r) => [r.kind, r.kind === 'drawing' ? Number(r.id) : ids[r.kind].indexOf(r.id)])

/** A design file's stack as an order for these ids, each by its place in its
 *  list (one that didn't open: anything that isn't an id; no list of icons:
 *  none). stackOf sees to the rest. */
export function stackFromFile(stack: FileStack | null | undefined, ids: Pick<LayerIds, 'image' | 'qr' | 'text'> & { icon?: readonly string[] }): LayerRef[] | null {
  if (!stack) return null
  return stack.flatMap(([kind, n]) => {
    const id = kind === 'drawing' ? String(n) : ids[kind]?.[n]
    return id === undefined ? [] : [{ kind, id }]
  })
}

/** One step of the walk: a drawing layer, a run of icons, QR codes or static
 *  text, or an image over what's been stamped so far. */
export type StampRun =
  | { kind: 'drawing'; strokes: Stroke[] }
  | { kind: 'icon'; icons: IconItem[] }
  | { kind: 'qr'; qrs: QrItem[] }
  | { kind: 'text'; boxes: TextBox[] }
  | { kind: 'image'; id: string }

/**
 * The stack as steps to stamp, bottom to top. Neighbouring icons, QR codes or
 * static text are one step, as stamping them together or apart gives the same
 * pixels; drawing never is, as a layer's strokes must be thresholded together.
 * Live text isn't stamped, and an image below every stamp needs nothing doing.
 * No list of icons: none.
 */
export function stampRuns(stack: readonly LayerRef[], d: { strokes: Stroke[]; qrs: QrItem[]; boxes: TextBox[]; icons?: IconItem[] }): StampRun[] {
  const runs: StampRun[] = []
  for (const r of stack) {
    const last = runs.at(-1)
    if (r.kind === 'image') {
      if (last) runs.push({ kind: 'image', id: r.id })
    } else if (r.kind === 'drawing') {
      runs.push({ kind: 'drawing', strokes: d.strokes.filter((s) => strokeLayerId(s) === r.id) })
    } else if (r.kind === 'icon') {
      const it = d.icons?.find((x) => x.id === r.id)
      if (!it) continue
      if (last?.kind === 'icon') last.icons.push(it)
      else runs.push({ kind: 'icon', icons: [it] })
    } else if (r.kind === 'qr') {
      const q = d.qrs.find((x) => x.id === r.id)
      if (!q) continue
      if (last?.kind === 'qr') last.qrs.push(q)
      else runs.push({ kind: 'qr', qrs: [q] })
    } else {
      const b = d.boxes.find((x) => x.id === r.id)
      if (!b || isLive(b) || !b.text.trim()) continue
      if (last?.kind === 'text') last.boxes.push(b)
      else runs.push({ kind: 'text', boxes: [b] })
    }
  }
  return runs
}

/** What each step of the last walk took and made, so the next can reuse it (stampStack). */
export type StampCache = { run: StampRun; from: Uint8Array; cover?: Uint8Array; to: Uint8Array }[]

const STAMPERS = { strokes: stampStrokes, icon: stampIcons, qr: stampQr, text: stampStatic }

const sameItems = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x, i) => x === b[i])
function sameRun(a: StampRun, b: StampRun): boolean {
  if (a.kind === 'drawing') return b.kind === 'drawing' && sameItems(a.strokes, b.strokes)
  if (a.kind === 'icon') return b.kind === 'icon' && sameItems(a.icons, b.icons)
  if (a.kind === 'qr') return b.kind === 'qr' && sameItems(a.qrs, b.qrs)
  if (a.kind === 'text') return b.kind === 'text' && sameItems(a.boxes, b.boxes)
  return b.kind === 'image' && a.id === b.id
}

/**
 * Walk the steps over the dithered picture's palette indices. An image's step
 * puts `indices` back wherever `covers` has that image (image.ts coverOf), as
 * the dithering library has no mask of its own.
 *
 * With a `cache` (the editor's, kept from walk to walk) a step given the same
 * things as last time is not done again, so dragging text doesn't re-stamp a
 * big drawing under it. Drop it when a step's result would change with nothing
 * here changing: when a font lands, say. `stamp` is for the tests (no canvas).
 */
export function stampStack(indices: Uint8Array, width: number, height: number, runs: readonly StampRun[],
                           inkIndex: (ink: Ink) => number, covers: ReadonlyMap<string, Uint8Array>,
                           cache: StampCache = [], stamp: typeof STAMPERS = STAMPERS): Uint8Array {
  let at = indices
  runs.forEach((run, i) => {
    const cover = run.kind === 'image' ? covers.get(run.id) : undefined
    const kept = cache[i]
    if (kept && kept.from === at && kept.cover === cover && sameRun(kept.run, run)) { at = kept.to; return }
    let to = at
    if (run.kind === 'drawing') to = stamp.strokes(at, width, height, run.strokes, inkIndex)
    else if (run.kind === 'icon') to = stamp.icon(at, width, height, run.icons, inkIndex)
    else if (run.kind === 'qr') to = stamp.qr(at, width, height, run.qrs, inkIndex)
    else if (run.kind === 'text') to = stamp.text(at, width, height, run.boxes, inkIndex)
    else if (cover) {
      to = at.slice()
      for (let k = 0; k < to.length; k++) if (cover[k]) to[k] = indices[k]
    }
    cache[i] = { run, from: at, cover, to }
    at = to
  })
  cache.length = runs.length
  return at
}

/** The rectangle a stroke can touch, display px. */
export function strokeBounds(s: Stroke): Rect {
  const xs = s.pts.map((p) => p[0]), ys = s.pts.map((p) => p[1])
  const pad = s.tool === 'fillRect' ? 0 : s.w / 2
  const x = Math.min(...xs) - pad, y = Math.min(...ys) - pad
  return { x, y, w: Math.max(...xs) + pad - x, h: Math.max(...ys) + pad - y }
}

/** Whether a mask (image.ts coverOf, `width` px across) has any of it in a rectangle. */
export function coverTouches(cover: Uint8Array, width: number, r: Rect): boolean {
  const height = cover.length / width
  const x0 = Math.max(0, Math.floor(r.x)), x1 = Math.min(width, Math.ceil(r.x + r.w))
  const y0 = Math.max(0, Math.floor(r.y)), y1 = Math.min(height, Math.ceil(r.y + r.h))
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (cover[y * width + x]) return true
  return false
}

/**
 * What lies over each QR code, where it can stop the code scanning: by the
 * code's id, every layer above it in the stack that `touches` its rectangle,
 * and live text wherever it's stacked, as the tag paints that over everything.
 * A code `rectOf` has no place for isn't drawn, so nothing covers it.
 */
export function qrCovers(stack: readonly LayerRef[], live: (id: string) => boolean, rectOf: (id: string) => Rect | null,
                         touches: (r: LayerRef, code: Rect) => boolean): Map<string, LayerRef[]> {
  const out = new Map<string, LayerRef[]>()
  stack.forEach((r, i) => {
    const code = r.kind === 'qr' ? rectOf(r.id) : null
    if (!code) return
    const over = stack.filter((o, j) => (j > i || (j < i && o.kind === 'text' && live(o.id))) && touches(o, code))
    if (over.length) out.set(r.id, over)
  })
  return out
}
