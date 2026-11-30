/**
 * A design as pictures, outside the editor's own canvas: the TAG picture (the
 * four inks exactly as the preview shows them, at display size) and the
 * FULL-COLOUR picture (before it's turned into inks, at COLOR_SCALE times the
 * display size). The editor draws its preview with the same functions from
 * here, so the two can't drift apart. Design files carry both
 * (lib/designfile.ts): a PNG, and a WebP (or JPEG) that is only for showing.
 */
import {
  DEFAULT_ADJUST, DITHER_MODES, coverOf, decodeFile, dither, framePath, indicesToImageData, inkMap, keyedBitmap, overColour, photoLayer, placePhotos,
  type Adjust, type Backdrop, type ImageBuffer, type Placed,
} from './image.ts'
import { DEFAULT_PANEL, displaySize, packPanelNative, panelByKey, type Ink, type Orientation, type Panel, type Size } from './panel.ts'
import {
  INK_CODE, INK_CSS, boxSize, drawIcon, drawStaticBox, drawStroke, fitIcon, fitQr, fitTextBox, fontCss, isLive, layerIds, placeQr, stackFromFile, stackOf,
  stampRuns, stampStack, strokeLayerId, type IconItem, type InkName, type LayerRef, type QrItem, type StampRun, type Stroke, type TextBox,
} from './compose.ts'
import { LIVE, liveMaxWidth, paintLiveDisplay, readingsNow, rotOf, type LiveBox, type LiveLayout, type Readings, type TagClock } from './live.ts'
import { clampFramed, clampTransform, photoMatrix } from './photofit.ts'
import { parseDesign, toBase64, type DesignDoc, type DesignRender, type RenderImage } from './designfile.ts'

/** How many times the display's size the full-colour picture is: 552 x 1080 for a portrait design on the 2.6". */
export const COLOR_SCALE = 3

export const NO_DITHER = DITHER_MODES.find((m) => m.key === 'none')!.mode

/** What the dithering is given. Dithering is for images: without any, the
 *  background is one exact ink and goes on as it is. */
export const lookOf = (adjust: Adjust, hasImages: boolean): Adjust =>
  hasImages ? adjust : { ...DEFAULT_ADJUST, palette: adjust.palette, mode: NO_DITHER }

/** In greyscale or with a frame in the design, the images over nothing
 *  (photoLayer), drawn once for both what follows; null otherwise. */
export const photosOf = (grayscale: boolean, images: readonly Placed[], size: Size): ImageBuffer | null =>
  images.length && (grayscale || images.some((im) => im.frame)) ? photoLayer(images, size) : null

/** The images over the background ink, for dithering: laid from photosOf's if
 *  there are any, so they aren't drawn twice; else placePhotos. */
export const overBackground = (photos: ImageBuffer | null, images: readonly Placed[], size: Size, bg: InkName): ImageBuffer =>
  photos ? overColour(photos, hexRgb(INK_CSS[bg])) : placePhotos(images, size, INK_CSS[bg])

/** What dither leaves be with photosOf's: the background ink, wherever no image covers it. */
export const backdropOf = (photos: ImageBuffer | null, bg: InkName): Backdrop | undefined =>
  photos ? { ink: INK_CODE[bg], photos } : undefined

/** What live values show when the tag's own readings aren't to hand. */
export const SAMPLE_READINGS: Readings = readingsNow(22.5, 2950)

/** This phone's time, for live values that show the time or date. */
export const phoneClock = (): TagClock => ({ utc: Math.floor(Date.now() / 1000), tzMin: -new Date().getTimezoneOffset() })

/** A live text box as the tag's layout has it (lib/live.ts), at most 360 px
 *  wide (the 2.6" and the 2.9"); one argument, so it can go to map().
 *  liveBoxFor gives a panel's. */
export function toLiveBox(b: TextBox): LiveBox {
  return liveBox(b, LIVE.maxWidth)
}

function liveBox(b: TextBox, maxW: number): LiveBox {
  const { w } = boxSize(b, maxW)
  return {
    x: Math.round(b.x), y: Math.round(b.y), w: Math.max(1, Math.min(maxW, w)), scale: b.scale,
    ink: INK_CODE[b.ink], fill: b.fill ? INK_CODE[b.fill] : null, align: b.align, tpl: b.text,
  }
}

/** toLiveBox for a panel: boxes as wide as its tag takes (400 px on the 4.2"). */
export const liveBoxFor = (panel: Panel) => (b: TextBox): LiveBox => liveBox(b, liveMaxWidth(panel))

/** The tag's layout for a design's live boxes (the static ones are left out),
 *  on `panel` (the 2.6"'s limits when not said). */
export const liveLayoutOf = (o: Orientation, periodMin: number, boxes: TextBox[], panel: Panel = DEFAULT_PANEL): LiveLayout =>
  ({ rot: rotOf(o), periodMin, boxes: boxes.filter(isLive).map(liveBoxFor(panel)) })

type Rgb = { r: number; g: number; b: number }

/** The stamped picture as the tag shows it: in the palette's colours, with the
 *  live values painted over it the way the tag paints them. */
export function paintTag(stamped: Uint8Array, palette: Rgb[], indexOf: (ink: Ink) => number, layout: LiveLayout,
                         readings: Readings, clock: TagClock | null, W: number, H: number): ImageData {
  const img = indicesToImageData(stamped, palette, W, H)
  const rgb = (ink: number): [number, number, number] => {
    const c = palette[indexOf(ink as Ink)] ?? { r: 255, g: 255, b: 255 }
    return [c.r, c.g, c.b]
  }
  paintLiveDisplay(img, layout, readings, clock, rgb)
  return img
}

/** An image in a scene: `id` is what a stack calls it. */
export type SceneImage = Placed & { id: string }

/** Everything a picture is made from: the editor's design, or an opened file's. */
export interface Scene {
  panel: Panel
  orientation: Orientation
  /** Decoded images, bottom to top, each where it sits. */
  images: readonly SceneImage[]
  background: InkName
  strokes: Stroke[]
  boxes: TextBox[]
  qrs: QrItem[]
  icons?: IconItem[]
  /** How it all stacks up (lib/compose.ts stackOf); none is the usual order. */
  order?: readonly LayerRef[] | null
  adjust: Adjust
  periodMin: number
  /** What the live values show: the tag's readings, or SAMPLE_READINGS. */
  readings: Readings
  clock: TagClock | null
}

const sceneStack = (s: Scene) => stackOf(s.order ?? null, layerIds(s))

/** Where each image with a stamp under it covers, for stampStack. `mask` works
 *  one out: coverOf, or the editor's, which keeps them. */
export function coversOf<I extends SceneImage>(runs: readonly StampRun[], images: readonly I[], mask: (im: I) => Uint8Array): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>()
  for (const r of runs) {
    const im = r.kind === 'image' ? images.find((x) => x.id === r.id) : undefined
    if (im) out.set(im.id, mask(im))
  }
  return out
}

/** The picture before live values: the palette indices at display size, and the palette. */
function stampedOf(s: Scene) {
  const size = displaySize(s.orientation, s.panel), { width: W, height: H } = size
  const look = lookOf(s.adjust, s.images.length > 0)
  const photos = photosOf(look.grayscale, s.images, size)
  const d = dither(overBackground(photos, s.images, size, s.background), look, backdropOf(photos, s.background), s.panel)
  const { indexOf } = inkMap(d.palette)
  const runs = stampRuns(sceneStack(s), s)
  const stamped = stampStack(d.indices, W, H, runs, indexOf, coversOf(runs, s.images, (im) => coverOf(im, size)))
  return { stamped, palette: d.palette, indexOf, W, H }
}

export function tagPicture(s: Scene): ImageData {
  const { stamped, palette, indexOf, W, H } = stampedOf(s)
  return paintTag(stamped, palette, indexOf, liveLayoutOf(s.orientation, s.periodMin, s.boxes, s.panel), s.readings, s.clock, W, H)
}

/** The frame the tag stores, packed as Create packs it: live values aren't in it (the tag paints them). */
export function tagFrame(s: Scene): Uint8Array {
  const { stamped, palette } = stampedOf(s)
  return packPanelNative(stamped, palette, s.orientation, s.panel)
}

const INK_NAME: Record<Ink, InkName> = { 0: 'black', 1: 'white', 2: 'yellow', 3: 'red' }
const hexRgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]

/** A canvas's memory back now: Safari counts every live canvas against a small budget. */
const release = (c: HTMLCanvasElement) => { c.width = 0; c.height = 0 }

/** The full-colour picture, `k` times the display's size, on a canvas of its own. */
export function colorPicture(s: Scene, k = COLOR_SCALE): HTMLCanvasElement {
  const { width: W, height: H } = displaySize(s.orientation, s.panel)
  const c = document.createElement('canvas')
  c.width = W * k; c.height = H * k
  const ctx = c.getContext('2d')!
  ctx.fillStyle = INK_CSS[s.background]
  ctx.fillRect(0, 0, c.width, c.height)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  for (const r of sceneStack(s)) {
    if (r.kind === 'image') {
      // As placePhotos places it, only k times bigger.
      const im = s.images.find((x) => x.id === r.id)
      const b = im?.bitmap
      if (!im || !b?.width || !b.height) continue
      if (im.frame) {
        ctx.save()
        ctx.setTransform(k, 0, 0, k, 0, 0)
        framePath(ctx, im.frame)
        ctx.clip()
      }
      const m = photoMatrix(b.width, b.height, W, H, im.t)
      ctx.setTransform(m[0] * k, m[1] * k, m[2] * k, m[3] * k, m[4] * k, m[5] * k)
      ctx.drawImage(b, 0, 0)
      if (im.frame) ctx.restore()
      continue
    }
    // The rest in display px, k device px each.
    ctx.setTransform(k, 0, 0, k, 0, 0)
    if (r.kind === 'drawing') {
      for (const st of s.strokes) if (strokeLayerId(st) === r.id) drawStroke(ctx, st)
    } else if (r.kind === 'icon') {
      const it = s.icons?.find((x) => x.id === r.id)
      if (it) drawIcon(ctx, it)
    } else if (r.kind === 'qr') {
      const q = s.qrs.find((x) => x.id === r.id)
      const p = q && placeQr(q, W, H)
      if (!q || !p) continue
      // Whole modules, as stampQr puts them on the tag: a blurred edge is what stops a code scanning.
      ctx.fillStyle = INK_CSS[q.light]
      ctx.fillRect(p.x, p.y, p.side, p.side)
      ctx.fillStyle = INK_CSS[q.dark]
      const quiet = q.margin * p.scale
      p.modules.forEach((row, my) => row.forEach((on, mx) => {
        if (on) ctx.fillRect(p.x + quiet + mx * p.scale, p.y + quiet + my * p.scale, p.scale, p.scale)
      }))
    } else {
      const b = s.boxes.find((x) => x.id === r.id)
      if (!b || isLive(b) || !b.text.trim()) continue
      drawStaticBox(ctx, b, { fill: INK_CSS[b.fill ?? 'white'], outline: INK_CSS[b.outline ?? 'black'], text: INK_CSS[b.ink] })
    }
  }
  // Live values in the tag's own pixel font, as it paints them, each pixel k x k.
  const live = liveLayoutOf(s.orientation, s.periodMin, s.boxes, s.panel)
  if (live.boxes.length) {
    const img = new ImageData(W, H)                   // see-through where no box paints
    paintLiveDisplay(img, live, s.readings, s.clock, (ink) => hexRgb(INK_CSS[INK_NAME[(ink & 3) as Ink]]))
    const t = document.createElement('canvas')
    t.width = W; t.height = H
    try {
      t.getContext('2d')!.putImageData(img, 0, 0)
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(t, 0, 0, W * k, H * k)
    } finally { release(t) }
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  return c
}

/** A canvas as a picture of `type`, and its size; null when this browser
 *  can't make that type (it then makes a PNG, which is told by its type). */
async function encodeAs(c: HTMLCanvasElement, type: string, quality?: number): Promise<RenderImage | null> {
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, type, quality))
  if (!blob) throw new Error("A picture of the design couldn't be made in this browser.")
  if (blob.type !== type) return null
  return { type, bytes: new Uint8Array(await blob.arrayBuffer()), width: c.width, height: c.height }
}

/** A canvas as a PNG: every browser makes one. */
async function png(c: HTMLCanvasElement): Promise<RenderImage> {
  const im = await encodeAs(c, 'image/png')
  if (!im) throw new Error("A picture of the design couldn't be made in this browser.")
  return im
}

/** The full-colour picture's quality in a design file: photos and text alike
 *  look right at 3x, 25-160 KB against 0.3-1.5 MB as PNGs. */
const COMPACT_QUALITY = 0.85

export async function tagPng(s: Scene): Promise<RenderImage> {
  const img = tagPicture(s)
  const c = document.createElement('canvas')
  c.width = img.width; c.height = img.height
  try {
    c.getContext('2d')!.putImageData(img, 0, 0)
    return await png(c)
  } finally { release(c) }
}

export async function colorPng(s: Scene): Promise<RenderImage> {
  const c = colorPicture(s)
  try { return await png(c) } finally { release(c) }
}

/** The full-colour picture as a design file carries it: a WebP, or a JPEG
 *  (the picture is opaque, so JPEG's lack of transparency costs nothing), or a PNG. */
export async function colorCompact(s: Scene): Promise<RenderImage> {
  const c = colorPicture(s)
  try {
    return (await encodeAs(c, 'image/webp', COMPACT_QUALITY)) ?? (await encodeAs(c, 'image/jpeg', COMPACT_QUALITY)) ?? await png(c)
  } finally { release(c) }
}

/** Both pictures, as a design file carries them. One at a time: a phone holds one big canvas at once. */
export async function renderScene(s: Scene): Promise<DesignRender> {
  const tag = await tagPng(s)
  return { tag, color: await colorCompact(s) }
}

/**
 * Both pictures of a design, as the editor would show it opened on the screen
 * and in the orientation it was made for (an image that won't open is left
 * out, as the editor leaves it out). Live values show `readings` (samples by
 * default) at `clock` (this phone's).
 */
export const renderDesign = (doc: DesignDoc, live: { readings?: Readings; clock?: TagClock | null } = {}): Promise<DesignRender> =>
  withScene(doc, live, renderScene)

/** The frame a design makes, as Create would send it (the demo tag's slots). */
export const designFrame = (doc: DesignDoc): Promise<Uint8Array> => withScene(doc, {}, tagFrame)

/** A design as a Scene, for `make`: renderDesign says how. */
async function withScene<T>(doc: DesignDoc, live: { readings?: Readings; clock?: TagClock | null }, make: (s: Scene) => T | Promise<T>): Promise<T> {
  const panel = panelByKey(doc.panel) ?? DEFAULT_PANEL
  const { width: W, height: H } = displaySize(doc.orientation, panel)
  const images: SceneImage[] = []
  try {
    // Each by its place in the file, which is what doc.stack calls it, so one left out takes nothing else's place.
    for (const [i, im] of doc.images.entries()) {
      try {
        const plain = await decodeFile(new Blob([im.bytes], { type: im.type }))
        // Nothing here saves it, so only the copy that's drawn stays.
        const bitmap = im.blend === 'white' ? await keyedBitmap(plain).finally(() => plain.close()) : plain
        const t = im.frame ? clampFramed(im.fit, im.frame, bitmap.width, bitmap.height, W, H) : clampTransform(im.fit, bitmap.width, bitmap.height, W, H)
        images.push({ id: String(i), bitmap, t, frame: im.frame, blank: im.blank })
      } catch { /* left out */ }
    }
    await Promise.all(doc.boxes.map((b) => document.fonts?.load(fontCss(b), b.text || ' ').catch(() => [])))
    const icons = doc.icons ?? []
    return await make({
      panel, orientation: doc.orientation, images, background: doc.background, strokes: doc.strokes,
      boxes: doc.boxes.map((b) => fitTextBox(b, W, H, liveMaxWidth(panel))), qrs: doc.qrs.map((q) => fitQr(q, W, H)),
      icons: icons.map((it) => fitIcon(it, W, H)),
      order: stackFromFile(doc.stack, {
        image: doc.images.map((_, i) => String(i)), icon: icons.map((it) => it.id), qr: doc.qrs.map((q) => q.id), text: doc.boxes.map((b) => b.id),
      }),
      adjust: doc.adjust, periodMin: doc.periodMin ?? 0,
      readings: live.readings ?? SAMPLE_READINGS, clock: live.clock === undefined ? phoneClock() : live.clock,
    })
  } finally {
    for (const { bitmap } of images) bitmap.close()
  }
}

/* For tooling, in development builds only (the bundler drops it from a real
 * build): a design file's text in, both pictures out as data: URLs. */
declare global {
  interface Window { __birbRender?: (text: string) => Promise<{ tag: string; color: string }> }
}
if (import.meta.env.DEV && typeof window !== 'undefined') {
  window.__birbRender = async (text: string) => {
    const r = await renderDesign(parseDesign(text).doc)
    const url = (im: RenderImage) => `data:${im.type};base64,${toBase64(im.bytes)}`
    return { tag: url(r.tag), color: url(r.color) }
  }
}
