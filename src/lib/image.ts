/**
 * Images -> panel frame. Everything here is synchronous once the bitmaps are
 * decoded: the dithering package inlines its WASM and instantiates it eagerly,
 * so there is no ready() step to await.
 */
import { ditherImage, getPalette, ColorScheme, DitherMode, BWRY_4_2, BWRY_3_97,
         type ColorPalette, type DitherOptions, type ImageBuffer, type PaletteImageBuffer } from '@opendisplay/epaper-dithering'
import { INK, inksByRank, nearestInk, packPanelNative, type Ink, type Orientation, type Panel, type PanelKey, type Size } from './panel.ts'
import { frameRows, photoMatrix, type AlphaMask, type PhotoFrame, type PhotoTransform } from './photofit.ts'

export type { ImageBuffer }

/** The inks of the three screens as their glass shows them, measured with a spectrophotometer (X-Rite i1Pro,
 *  D50; OpenDisplay/Firmware_Unified panels/palettes/i1pro_fleet_20261117.json), relative to each screen's own
 *  white, in sRGB. Every yellow is stronger than sRGB can show, so it's clipped channel by channel: a little
 *  darker than the real ink, still a full yellow. Tags of a size can differ by a few dE. */
export const TAG_INKS: Record<PanelKey, ColorPalette> = {
  '2.6': { scheme: ColorScheme.BWRY, accent: 'red', colors: {
    black: { r: 61, g: 50, b: 57 }, white: { r: 255, g: 255, b: 255 }, yellow: { r: 255, g: 207, b: 17 }, red: { r: 189, g: 49, b: 48 } } },
  '2.9': { scheme: ColorScheme.BWRY, accent: 'red', colors: {
    black: { r: 63, g: 50, b: 56 }, white: { r: 255, g: 255, b: 255 }, yellow: { r: 255, g: 214, b: 0 }, red: { r: 194, g: 45, b: 42 } } },
  '4.2': { scheme: ColorScheme.BWRY, accent: 'red', colors: {
    black: { r: 58, g: 46, b: 53 }, white: { r: 255, g: 255, b: 255 }, yellow: { r: 255, g: 208, b: 78 }, red: { r: 179, g: 51, b: 53 } } },
}

export const PALETTES = {
  /** Idealised sRGB: pure inks, the default. It keeps the detail in dark parts, where the tag's own black
   *  ink (Tag inks) is about as dark as the dots and fills them solid. */
  ideal: { label: 'Idealised (default)', value: ColorScheme.BWRY as ColorScheme | ColorPalette },
  /** Measured on a 4.2" BWRY panel, perhaps not the tag's glass. Sometimes
   *  better on the small ones, sometimes drops red entirely - judge by eye. */
  m42: { label: 'Measured 4.2"', value: BWRY_4_2 as ColorScheme | ColorPalette },
  m397: { label: 'Measured 3.97"', value: BWRY_3_97 as ColorScheme | ColorPalette },
  /** The tag's own inks, by screen (paletteOf). Truer darkness, but dark art and photos lose their
   *  detail to solid black. */
  tag: { label: 'Tag inks (darker)', value: TAG_INKS['2.9'] as ColorScheme | ColorPalette },
} as const
export type PaletteKey = keyof typeof PALETTES

/** What a Colours choice dithers with on this screen: Tag inks are its own size's. */
export function paletteOf(key: PaletteKey, panel?: Pick<Panel, 'key'>): ColorScheme | ColorPalette {
  return key === 'tag' && panel ? TAG_INKS[panel.key] : PALETTES[key].value
}

/* All ten the library implements. NONE is last because on a four-colour palette
 * it maps large flat mid-tones to an unexpected ink -- the library's own docs
 * warn about it -- so it suits already-quantised graphics only. */
export const DITHER_MODES = [
  { key: 'burkes', label: 'Burkes (default)', mode: DitherMode.BURKES },
  { key: 'fs', label: 'Floyd-Steinberg', mode: DitherMode.FLOYD_STEINBERG },
  { key: 'stucki', label: 'Stucki', mode: DitherMode.STUCKI },
  { key: 'jjn', label: 'Jarvis-Judice-Ninke', mode: DitherMode.JARVIS_JUDICE_NINKE },
  { key: 'sierra', label: 'Sierra', mode: DitherMode.SIERRA },
  { key: 'sierralite', label: 'Sierra Lite', mode: DitherMode.SIERRA_LITE },
  { key: 'atkinson', label: 'Atkinson (softer)', mode: DitherMode.ATKINSON },
  { key: 'dizzy', label: 'Dizzy (no banding)', mode: DitherMode.DIZZY },
  { key: 'ordered', label: 'Ordered (halftone)', mode: DitherMode.ORDERED },
  { key: 'none', label: 'None (flat art only)', mode: DitherMode.NONE },
] as const

export interface Adjust {
  mode: DitherMode
  palette: PaletteKey
  serpentine: boolean
  exposure: number
  saturation: number
  shadows: number
  highlights: number
  /** Dynamic-range compression. 0 = off. */
  tone: number
  /** Gamut compression, which helps a lot on a four-ink palette. 0 = off. */
  gamut: number
  /** The images in grey, with only black and white ink (dither). */
  grayscale: boolean
}

export const DEFAULT_ADJUST: Adjust = {
  mode: DitherMode.BURKES,
  palette: 'ideal',
  serpentine: true,
  exposure: 1,
  saturation: 1,
  shadows: 0,
  highlights: 0,
  tone: 0,
  gamut: 0,
  grayscale: false,
}

/** The images' look in one tap: everything but Colours. Atkinson keeps white clean and flat colour solid;
 *  less colour and Stucki's wide spread calm soft tones; greyscale keeps grey lines free of red edges.
 *  Brightness up or shadows lifted made every sample photo worse, and tone and gamut do nothing on the
 *  idealised Colours, so they stay off. */
export const LOOK_PROFILES: readonly { key: string; label: string; hint: string; adjust: Omit<Adjust, 'palette'> }[] = [
  { key: 'default', label: 'Default', hint: 'The usual settings', adjust: { ...DEFAULT_ADJUST } },
  { key: 'photo', label: 'Photo', hint: 'Truer colour on the tag',
    adjust: { ...DEFAULT_ADJUST, mode: DitherMode.ATKINSON, saturation: 1.2 } },
  { key: 'art', label: 'Art', hint: 'Bold colour for cartoons and flat art',
    adjust: { ...DEFAULT_ADJUST, mode: DitherMode.ATKINSON, saturation: 1.6 } },
  { key: 'soft', label: 'Soft', hint: 'Fewer colour dots on skin and fur',
    adjust: { ...DEFAULT_ADJUST, mode: DitherMode.STUCKI, saturation: 0.75, highlights: 0.2 } },
  { key: 'bw', label: 'B&W', hint: 'Grey only, for sketches and B&W photos',
    adjust: { ...DEFAULT_ADJUST, mode: DitherMode.ATKINSON, grayscale: true } },
].map((p) => { const { palette: _p, ...adjust } = p.adjust as Adjust; return { ...p, adjust } })

/** The profile these settings are, if any (a slider moved since: none). */
export function profileOf(a: Adjust): string | null {
  const same = (x: unknown, y: unknown) => (typeof x === 'number' && typeof y === 'number' ? Math.abs(x - y) < 1e-6 : x === y)
  return LOOK_PROFILES.find((p) => (Object.keys(p.adjust) as (keyof typeof p.adjust)[]).every((k) => same(a[k], p.adjust[k])))?.key ?? null
}

/** One scratch canvas for placing the images: it's redrawn on every drag frame. */
let placeCanvas: HTMLCanvasElement | null = null

/** A decoded image, where it sits, the frame it shows through, if any (lib/photofit.ts), and whether it's a template's placeholder (lib/photoslot.ts). */
export interface Placed { bitmap: ImageBitmap; t: PhotoTransform; frame?: PhotoFrame; blank?: true }

/**
 * The images on a screen this size (display px), bottom to top, each zoomed,
 * turned and moved by its own transform, over `fill`: the fill shows wherever no image reaches and
 * through see-through parts. With no images, it's the fill alone.
 */
export function placePhotos(images: readonly Placed[], { width: w, height: h }: Size, fill = '#fff'): ImageData {
  return drawPhotos(images, w, h, fill).getImageData(0, 0, w, h)
}

/**
 * The images as placePhotos lays them, over nothing: each pixel in the
 * images' own colour, its alpha how much of it they cover (0: the background
 * shows). Greyscale keeps the background's own ink by it (dither), and lays
 * the picture from it (overColour).
 */
export function photoLayer(images: readonly Placed[], { width: w, height: h }: Size): ImageData {
  return drawPhotos(images, w, h, null).getImageData(0, 0, w, h)
}

/** Where a picture covers a pixel at least half (alpha 128 or more): one byte
 *  a pixel, 1 where it does, the half-cover rule stamps go by (lib/compose.ts). */
export function coverMask(data: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array(data.length >> 2)
  for (let i = 0; i < out.length; i++) out[i] = data[i * 4 + 3] >= 128 ? 1 : 0
  return out
}

/**
 * Where one image shows on a screen this size, for stacking it over what's
 * stamped (stampStack) and over a QR code: its rectangle, its turn and its own
 * see-through parts, drawn as photoLayer draws them.
 */
export const coverOf = (image: Placed, size: Size): Uint8Array => coverMask(photoLayer([image], size).data)

/** An image's overlay, where it isn't Normal (its own alpha): white goes see-through (keyWhite). */
export type ImageBlend = 'white'

/** A pixel whose darkest channel is this or more is white enough to go altogether: set by eye so a
 *  scan's paper goes (grain and all: 234 leaves it speckled) and a cream or pale grey stays ... */
export const WHITE_KEY = 230
/** ... and it comes back over this many levels below that, so a soft edge doesn't stop dead. */
export const WHITE_RAMP = 16

/**
 * White see-through: a copy of an image's pixels with white gone. Only by
 * alpha, and only ever less of it, so the file's own see-through parts stay.
 * Colours are left as they are: this is what's drawn, never what's saved.
 */
export function keyWhite(src: Uint8ClampedArray): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(src)
  for (let i = 0; i < out.length; i += 4) {
    const low = Math.min(out[i], out[i + 1], out[i + 2])
    if (low >= WHITE_KEY) out[i + 3] = 0
    else if (low > WHITE_KEY - WHITE_RAMP) out[i + 3] = out[i + 3] * (WHITE_KEY - low) / WHITE_RAMP
  }
  return out
}

/**
 * photoLayer's images over one colour: placePhotos's picture (to within a
 * level where they only partly cover) without drawing the images a second
 * time, which greyscale would otherwise do on every drag frame.
 */
export function overColour(photos: ImageBuffer, [r, g, b]: readonly [number, number, number]): ImageBuffer {
  const src = photos.data, data = new Uint8ClampedArray(src.length)
  for (let i = 0; i < src.length; i += 4) {
    const k = src[i + 3] / 255, u = 1 - k
    data[i] = src[i] * k + r * u
    data[i + 1] = src[i + 1] * k + g * u
    data[i + 2] = src[i + 2] * k + b * u
    data[i + 3] = 255
  }
  return { width: photos.width, height: photos.height, data }
}

/** A frame as the canvas's path, to clip an image to, in whatever scale the canvas is set to for display px. `whole`: in whole pixels, so its edge is never soft. */
export function framePath(ctx: CanvasRenderingContext2D, f: PhotoFrame, whole = false): void {
  ctx.beginPath()
  if (!f.round) ctx.rect(f.x, f.y, f.w, f.h)
  else if (whole) for (const [y, x0, x1] of frameRows(f)) ctx.rect(x0, y, x1 - x0, 1)
  else ctx.ellipse(f.x + f.w / 2, f.y + f.h / 2, f.w / 2, f.h / 2, 0, 0, 2 * Math.PI)
}

/** The images on the scratch canvas, over `fill`, or over nothing when it's null. */
function drawPhotos(images: readonly Placed[], w: number, h: number, fill: string | null): CanvasRenderingContext2D {
  const c = placeCanvas ??= document.createElement('canvas')
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h }
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  if (fill === null) ctx.clearRect(0, 0, w, h)
  else {
    ctx.fillStyle = fill
    ctx.fillRect(0, 0, w, h)
  }
  ctx.imageSmoothingQuality = 'high'
  for (const { bitmap: b, t, frame, blank } of images) {
    if (!b.width || !b.height) continue
    // A placeholder stays in its exact inks whatever becomes of its frame: nothing soft, nothing blended.
    ctx.imageSmoothingEnabled = !blank
    if (frame) {
      ctx.save()
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      framePath(ctx, frame, blank)
      ctx.clip()
    }
    ctx.setTransform(...photoMatrix(b.width, b.height, w, h, t))
    ctx.drawImage(b, 0, 0)
    if (frame) ctx.restore()
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  return ctx
}

export interface Processed {
  dithered: PaletteImageBuffer
  frame: Uint8Array
  ms: number
}

/** Dither a display-size picture and pack it for the panel, turned for `orientation`. */
export function process(img: ImageBuffer, a: Adjust, orientation: Orientation, panel: Panel): Processed {
  const t0 = performance.now()
  const dithered = dither(img, a, undefined, panel)
  const frame = packPanelNative(dithered.indices, dithered.palette, orientation, panel)
  return { dithered, frame, ms: performance.now() - t0 }
}

/** What's left out of the dithering: the background, in its own ink wherever
 *  no image covers it. `photos` is the images over nothing (photoLayer). */
export interface Backdrop { ink: Ink; photos: ImageBuffer }

/**
 * Dither only (no packing): the editor caches this and re-stamps text on top.
 * With a `backdrop` the Look is for the images, and the background stays one
 * exact ink where none covers it.
 *
 * Greyscale dithers the picture in grey with only the palette's own black and
 * white, and gives it back in the whole palette's indices, so red and yellow
 * drawing, QR codes and text still go on over it. Where an image only partly
 * covers a red or yellow background, the pixel is either that ink or a dot of
 * the image's own grey, by how much it's covered (speckle), so a glow fades
 * into a yellow background rather than cutting a white hole in it.
 *
 * `panel` picks Tag inks' palette (paletteOf); without it, the 2.9"'s.
 */
export function dither(img: ImageBuffer, a: Adjust, backdrop?: Backdrop, panel?: Pick<Panel, 'key'>): PaletteImageBuffer {
  const source = paletteOf(a.palette, panel)
  const buf = { width: img.width, height: img.height, data: img.data }
  const opts: DitherOptions = {
    mode: a.mode, serpentine: a.serpentine,
    exposure: a.exposure, saturation: a.saturation,
    shadows: a.shadows, highlights: a.highlights,
    tone: a.tone, gamut: a.gamut,
  }
  if (!a.grayscale) {
    const out = ditherImage(buf, source, opts)
    if (backdrop) {
      const k = inkMap(out.palette).indexOf(backdrop.ink), cover = backdrop.photos.data
      for (let i = 0; i < out.indices.length; i++) if (cover[i * 4 + 3] === 0) out.indices[i] = k
    }
    return out
  }

  const colors = colorsOf(source)
  const two = blackWhite(source)
  // Red or yellow: what the images cover, and how much, without that ink mixed in.
  const apart = backdrop && backdrop.ink !== INK.BLACK && backdrop.ink !== INK.WHITE ? backdrop.photos.data : null
  // Brightened and grey already, so neither again: Colour boost 1 skips the library's slow colour step.
  const gray = ditherImage(greyOf(buf, apart, a.exposure), two, { ...opts, exposure: 1, saturation: 1, gamut: 0 })
  // Each of the two by name, as an index into the whole palette, in the order ditherImage gives it.
  const names = Object.keys(colors)
  const to = Uint8Array.from(Object.keys(colorsOf(two)), (n) => names.indexOf(n))
  const palette = Object.values(colors)
  const from = gray.indices, indices = new Uint8Array(from.length)
  for (let i = 0; i < from.length; i++) indices[i] = to[from[i]]
  if (backdrop) {
    const k = inkMap(palette).indexOf(backdrop.ink)
    const cover = backdrop.photos.data
    for (let i = 0; i < indices.length; i++) {
      const c = cover[i * 4 + 3]
      // Red or yellow: a pixel covered c is the image about c / 255 of the time (0 never, 255 always).
      // White or black: whenever it's covered at all.
      if (apart ? c <= speckle(i) : c === 0) indices[i] = k
    }
  }
  return { width: gray.width, height: gray.height, indices, palette }
}

/* The library's grey at Colour boost 0 is OKLab's lightness, back to an
 * sRGB level. greyOf makes the same, level for level (image.test.ts), in
 * half the time. */
const LINEAR = Float64Array.from({ length: 256 }, (_, v) => {
  const s = v / 255
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
})
const levelOf = (L: number) => {
  const y = Math.min(1, L * L * L)
  return Math.round(255 * (y <= 0.0031308 ? 12.92 * y : 1.055 * y ** (1 / 2.4) - 0.055))
}
/** STEPS[k]: the least lightness that's level k or more, so each pixel takes a
 *  binary search rather than a power. Worked out once, on first use. */
let STEPS: Float64Array | null = null
function steps(): Float64Array {
  if (STEPS) return STEPS
  const t = new Float64Array(256)
  t[0] = -Infinity
  for (let k = 1; k < 256; k++) {
    let lo = 0, hi = 2                      // levelOf(0) is 0, levelOf(2) 255
    for (;;) {
      const mid = (lo + hi) / 2
      if (mid === lo || mid === hi) break
      if (levelOf(mid) >= k) hi = mid
      else lo = mid
    }
    t[k] = hi
  }
  return STEPS = t
}

/**
 * The picture in grey, brightened first as the library does it (each colour's
 * linear light times `exposure`, at most full), so a strong red or yellow
 * lightens no more than it would there. With `apart` (photoLayer's, over red
 * or yellow), each partly covered pixel is the images' own colour's grey, not
 * mixed with what's under them.
 */
function greyOf(img: ImageBuffer, apart: Uint8ClampedArray | null, exposure: number): ImageBuffer {
  const t = steps(), src = img.data, data = new Uint8ClampedArray(src.length)
  for (let i = 0; i < src.length; i += 4) {
    const c = apart ? apart[i + 3] : 255
    const p = c > 0 && c < 255 ? apart! : src
    const R = Math.min(1, LINEAR[p[i]] * exposure), G = Math.min(1, LINEAR[p[i + 1]] * exposure), B = Math.min(1, LINEAR[p[i + 2]] * exposure)
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B)
    const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B)
    const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B)
    const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s
    let k = 0
    for (let step = 128; step; step >>= 1) if (L >= t[k + step]) k += step
    data[i] = data[i + 1] = data[i + 2] = k
    data[i + 3] = src[i + 3]
  }
  return { width: img.width, height: img.height, data }
}

/**
 * A fixed 0-254 for each pixel, without a pattern: a regular (Bayer) one
 * lines up with Ordered's dots, and with Floyd-Steinberg's in a mid grey,
 * and then picks out only the black ones, or only the white.
 */
function speckle(i: number): number {
  let h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return ((h ^ (h >>> 16)) >>> 0) % 255
}

type Source = ColorScheme | ColorPalette
const colorsOf = (p: Source) => (typeof p === 'number' ? getPalette(p) : p).colors

/** A palette's black and white alone: for the idealised scheme MONO, the
 *  same two; for a measured palette its own two, marked MONO as the
 *  library's measured MONO_4_26 is. */
export function blackWhite(p: Source): Source {
  if (typeof p === 'number') return ColorScheme.MONO
  return { scheme: ColorScheme.MONO, colors: { black: p.colors.black, white: p.colors.white }, accent: 'black' }
}

type Rgb = { r: number; g: number; b: number }

/** Ink code -> palette index meaning that ink (and back), matching how
 *  packPanelNative will read it. */
export function inkMap(palette: Rgb[]): { indexOf: (ink: Ink) => number; inkOf: Ink[] } {
  const inkOf = palette.length === 4 ? inksByRank(palette) : palette.map((c) => nearestInk(c.r, c.g, c.b))
  const idx: number[] = [0, 1, 2, 3].map((ink) => {
    const i = inkOf.indexOf(ink as Ink)
    return i >= 0 ? i : inkOf.indexOf(1 as Ink)
  })
  return { indexOf: (ink) => idx[ink] ?? 0, inkOf }
}

/** Palette indices -> ImageData in the palette's own colours. */
export function indicesToImageData(indices: Uint8Array, palette: Rgb[], w: number, h: number): ImageData {
  const out = new ImageData(w, h)
  for (let i = 0; i < indices.length; i++) {
    const c = palette[indices[i]] ?? { r: 255, g: 255, b: 255 }
    out.data[i * 4] = c.r; out.data[i * 4 + 1] = c.g; out.data[i * 4 + 2] = c.b; out.data[i * 4 + 3] = 255
  }
  return out
}

/** Paint the dither result so the user sees the four inks before committing to
 *  a refresh they will wait 20-60 s for. */
export function paintPreview(canvas: HTMLCanvasElement, d: PaletteImageBuffer): void {
  canvas.width = d.width; canvas.height = d.height
  const ctx = canvas.getContext('2d')!
  const out = ctx.createImageData(d.width, d.height)
  for (let i = 0; i < d.indices.length; i++) {
    const c = d.palette[d.indices[i]] ?? { r: 255, g: 255, b: 255 }
    out.data[i * 4] = c.r; out.data[i * 4 + 1] = c.g; out.data[i * 4 + 2] = c.b; out.data[i * 4 + 3] = 255
  }
  ctx.putImageData(out, 0, 0)
}

/**
 * The longest side an image is kept at. A phone photo is often 4000 px or
 * more across; the screen is 360, so this is plenty even zoomed right in, and
 * a design's eight images stay within what a phone can hold in memory.
 */
export const MAX_IMAGE_SIDE = 2048

/** A canvas's memory back now: Safari counts every live canvas against a small budget. */
const release = (c: HTMLCanvasElement) => { c.width = 0; c.height = 0 }

/** Decode a picture, at most MAX_IMAGE_SIDE px on its long side. */
export async function decodeFile(file: Blob): Promise<ImageBitmap> {
  const full = await createImageBitmap(file)
  const k = MAX_IMAGE_SIDE / Math.max(full.width, full.height)
  if (k >= 1) return full
  // Shrunk on a canvas: createImageBitmap's own resize options aren't in every browser.
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(full.width * k)); c.height = Math.max(1, Math.round(full.height * k))
  try {
    const ctx = c.getContext('2d')!
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(full, 0, 0, c.width, c.height)
    return await createImageBitmap(c)
  } finally {
    full.close()
    release(c)
  }
}

/** A copy of a decoded image with its white see-through (keyWhite), the same size: it takes as much memory again. */
export async function keyedBitmap(b: ImageBitmap): Promise<ImageBitmap> {
  const c = document.createElement('canvas')
  c.width = b.width; c.height = b.height
  try {
    const ctx = c.getContext('2d', { willReadFrequently: true })!
    ctx.drawImage(b, 0, 0)
    ctx.putImageData(new ImageData(keyWhite(ctx.getImageData(0, 0, c.width, c.height).data), c.width, c.height), 0, 0)
    return await createImageBitmap(c)
  } finally { release(c) }
}

/** An alpha mask's longer side: fine enough to find a sticker's see-through corners, small enough to keep for each image. */
const MASK_SIDE = 128

/**
 * Where a decoded image is see-through, for picking the image under a finger
 * (lib/photofit.ts), or null when none of it is.
 */
export function alphaMask(b: ImageBitmap): AlphaMask | null {
  const k = Math.min(1, MASK_SIDE / Math.max(b.width, b.height))
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(b.width * k)); c.height = Math.max(1, Math.round(b.height * k))
  try {
    const ctx = c.getContext('2d', { willReadFrequently: true })!
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'           // averages, so a thin line still shows in its cell
    ctx.drawImage(b, 0, 0, c.width, c.height)
    const px = ctx.getImageData(0, 0, c.width, c.height).data
    const a = new Uint8Array(c.width * c.height)
    let clear = false
    for (let i = 0; i < a.length; i++) { a[i] = px[i * 4 + 3]; clear ||= a[i] < 255 }
    return clear ? { w: c.width, h: c.height, a } : null
  } finally { release(c) }
}

/**
 * A decoded image as a file again, at most `maxSide` px across: a PNG where
 * any of it is see-through, so what's under it still shows, otherwise a JPEG.
 */
export async function encodeImage(b: ImageBitmap, maxSide: number, quality: number): Promise<{ type: string; bytes: Uint8Array<ArrayBuffer> }> {
  const k = Math.min(1, maxSide / Math.max(b.width, b.height))
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(b.width * k)); c.height = Math.max(1, Math.round(b.height * k))
  try {
    const ctx = c.getContext('2d', { willReadFrequently: true })!
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(b, 0, 0, c.width, c.height)
    const px = ctx.getImageData(0, 0, c.width, c.height).data
    let clear = false
    for (let i = 3; i < px.length && !clear; i += 4) clear = px[i] < 255
    const type = clear ? 'image/png' : 'image/jpeg'
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, type, quality))
    if (!blob) throw new Error("An image couldn't be prepared for saving.")
    return { type: blob.type || type, bytes: new Uint8Array(await blob.arrayBuffer()) }
  } finally { release(c) }
}

/** 12-byte LED pattern payload. Same wire language as OpenEPaperLink:
 *  byte0 low nibble = mode (1 = flash), high nibble = on-time;
 *  then per-group colour (RGB332), count|speed, delay. */
export function ledPattern(rgb332: number, count = 3, speedTenths = 5, delayTenths = 10,
                           repeats = 2, onTime = 2): Uint8Array {
  const p = new Uint8Array(12)
  p[0] = ((onTime & 0x0f) << 4) | 0x01
  p[1] = rgb332
  p[2] = ((speedTenths & 0x0f) << 4) | (count & 0x0f)
  p[3] = delayTenths
  p[10] = repeats
  return p
}

/** Pack an 8-bit RGB332 value the way the pattern payload wants it. */
export const rgb332 = (r: number, g: number, b: number) =>
  ((r & 0x07) << 5) | ((g & 0x07) << 2) | (b & 0x03)

export const LED_COLOURS = [
  { label: 'Red', value: rgb332(7, 0, 0) },
  { label: 'Green', value: rgb332(0, 7, 0) },
  { label: 'Blue', value: rgb332(0, 0, 3) },
  { label: 'Yellow', value: rgb332(7, 7, 0) },
  { label: 'White', value: rgb332(7, 7, 3) },
] as const
