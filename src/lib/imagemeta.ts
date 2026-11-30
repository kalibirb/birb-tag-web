/**
 * What a photo carries besides its picture: EXIF (where, when, on what), XMP,
 * IPTC, comments. A design file keeps an image's own bytes and is made to be
 * shared, so stripImageMetadata() takes all that out and leaves the picture
 * exactly as it was: the coded image data, its colour profile, and a minimal
 * EXIF with only its orientation, so it still opens the right way up.
 *
 * JPEG, PNG, WebP and GIF. Anything it can't read all the way through gives
 * null: the caller then redraws the picture, which carries nothing.
 */
import { crc32 } from './protocol.ts'

/** `bytes` without metadata, or null when `type` isn't one this reads or the
 *  bytes aren't a whole file of it. */
export function stripImageMetadata(bytes: Uint8Array, type: string): Uint8Array | null {
  switch (type) {
    case 'image/jpeg': return stripJpeg(bytes)
    case 'image/png': return stripPng(bytes)
    case 'image/webp': return stripWebp(bytes)
    case 'image/gif': return stripGif(bytes)
    default: return null
  }
}

/* ------------------------------------------------------------ EXIF */
const EXIF_ID = Uint8Array.of(0x45, 0x78, 0x69, 0x66, 0, 0)    // "Exif\0\0"

const startsWith = (b: Uint8Array, p: Uint8Array | string) => {
  const q = typeof p === 'string' ? Uint8Array.from(p, (c) => c.charCodeAt(0)) : p
  return b.length >= q.length && q.every((v, i) => b[i] === v)
}
const join = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}

/** The Orientation (1..8) in a TIFF block (EXIF's body), or 1. */
export function exifOrientation(t: Uint8Array): number {
  if (startsWith(t, EXIF_ID)) t = t.subarray(EXIF_ID.length)
  if (t.length < 8) return 1
  const le = t[0] === 0x49 && t[1] === 0x49
  if (!le && !(t[0] === 0x4d && t[1] === 0x4d)) return 1
  const u16 = (o: number) => (le ? t[o] | (t[o + 1] << 8) : (t[o] << 8) | t[o + 1])
  const u32 = (o: number) => (le ? u16(o) + u16(o + 2) * 65536 : u16(o) * 65536 + u16(o + 2))
  if (u16(2) !== 42) return 1
  const ifd = u32(4)
  if (ifd + 2 > t.length) return 1
  for (let k = 0, n = u16(ifd); k < n; k++) {
    const e = ifd + 2 + 12 * k
    if (e + 12 > t.length) break
    if (u16(e) !== 0x0112) continue
    const v = u16(e + 2) === 3 ? u16(e + 8) : 1                // SHORT
    return v >= 1 && v <= 8 ? v : 1
  }
  return 1
}

/** A TIFF block with only the Orientation: big-endian, IFD0 of one entry. */
function orientationTiff(o: number): Uint8Array {
  return Uint8Array.of(0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0)
}

/* ------------------------------------------------------------ JPEG */
/** Header segments kept: the JFIF header, the colour profile and Adobe's
 *  colour transform (CMYK/YCCK files need it). Every other APPn and COM goes;
 *  the rest (tables, frame, scan) is the picture. */
function keepJpegSegment(m: number, data: Uint8Array): boolean {
  if (m === 0xfe) return false
  if (m < 0xe0 || m > 0xef) return true
  if (m === 0xe0) return startsWith(data, 'JFIF\0')
  if (m === 0xe2) return startsWith(data, 'ICC_PROFILE\0')
  if (m === 0xee) return startsWith(data, 'Adobe')
  return false
}

function stripJpeg(b: Uint8Array): Uint8Array | null {
  const n = b.length
  if (n < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null
  const out: Uint8Array[] = [b.subarray(0, 2)]
  let i = 2, scan = false, scanned = false, exif = false
  for (;;) {
    if (scan) {
      // Entropy-coded data runs to the next marker that isn't a stuffed 00,
      // a restart (D0-D7) or a fill byte.
      let j = i
      while (j + 1 < n && !(b[j] === 0xff && b[j + 1] !== 0 && b[j + 1] !== 0xff && (b[j + 1] < 0xd0 || b[j + 1] > 0xd7))) j++
      if (j + 1 >= n) return null
      out.push(b.subarray(i, j))
      i = j
      scan = false
    }
    if (i + 2 > n || b[i] !== 0xff) return null
    const m = b[i + 1]
    if (m === 0xff) { i++; continue }                           // a fill byte
    // The end of the picture: anything after it (a second picture, a gain map) is left out.
    if (m === 0xd9 && scanned) { out.push(b.subarray(i, i + 2)); break }
    if (m === 0xd9) return null
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) return null
    if (i + 4 > n) return null
    const end = i + 2 + ((b[i + 2] << 8) | b[i + 3])
    if (end < i + 4 || end > n) return null
    const data = b.subarray(i + 4, end)
    if (m === 0xe1 && !exif && startsWith(data, EXIF_ID)) {
      exif = true
      const o = exifOrientation(data)
      if (o !== 1) {
        const body = join([EXIF_ID, orientationTiff(o)])
        out.push(Uint8Array.of(0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 0xff), body)
      }
    } else if (keepJpegSegment(m, data)) out.push(b.subarray(i, end))
    i = end
    scan = m === 0xda
    scanned ||= scan
  }
  return join(out)
}

/* ------------------------------------------------------------- PNG */
const PNG_SIG = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)
/** Chunks that make the picture (APNG's too); text, time, EXIF and anything
 *  else optional go. */
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'cHRM', 'gAMA', 'iCCP', 'sBIT', 'sRGB', 'cICP', 'mDCV', 'cLLI',
  'bKGD', 'hIST', 'pHYs', 'acTL', 'fcTL', 'fdAT'])

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const c = new Uint8Array(12 + data.length)
  const v = new DataView(c.buffer)
  v.setUint32(0, data.length)
  for (let k = 0; k < 4; k++) c[4 + k] = type.charCodeAt(k)
  c.set(data, 8)
  v.setUint32(8 + data.length, crc32(c.subarray(4, 8 + data.length)))
  return c
}

function stripPng(b: Uint8Array): Uint8Array | null {
  if (!startsWith(b, PNG_SIG)) return null
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const out: Uint8Array[] = [b.subarray(0, 8)]
  let i = 8, exif = false
  for (;;) {
    if (i + 12 > b.length) return null
    const len = v.getUint32(i)
    const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7])
    const end = i + 12 + len
    if (!/^[A-Za-z]{4}$/.test(type) || end > b.length) return null
    if (type === 'eXIf' && !exif) {
      exif = true
      const o = exifOrientation(b.subarray(i + 8, i + 8 + len))
      if (o !== 1) out.push(pngChunk('eXIf', orientationTiff(o)))
    } else if (PNG_KEEP.has(type)) out.push(b.subarray(i, end))
    else if (type.charCodeAt(0) < 0x61) return null             // a critical chunk this doesn't know
    i = end
    if (type === 'IEND') break
  }
  return join(out)
}

/* ------------------------------------------------------------ WebP */
const WEBP_KEEP = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP'])
const VP8X_EXIF = 0x08, VP8X_XMP = 0x04

function stripWebp(b: Uint8Array): Uint8Array | null {
  if (b.length < 20 || !startsWith(b, 'RIFF') || !startsWith(b.subarray(8), 'WEBP')) return null
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const total = 8 + v.getUint32(4, true)
  if (total > b.length) return null
  const out: Uint8Array[] = []
  let i = 12, exif = false, vp8x: Uint8Array | null = null
  while (i < total) {
    if (i + 8 > total) return null
    const tag = String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3])
    const len = v.getUint32(i + 4, true)
    const end = i + 8 + len + (len & 1)
    if (end > total) return null
    if (tag === 'EXIF' && !exif) {
      exif = true
      const o = exifOrientation(b.subarray(i + 8, i + 8 + len))
      if (o !== 1) {
        const t = orientationTiff(o)
        const c = new Uint8Array(8 + t.length)
        c.set(b.subarray(i, i + 4)); new DataView(c.buffer).setUint32(4, t.length, true); c.set(t, 8)
        out.push(c)
      }
    } else if (WEBP_KEEP.has(tag)) {
      const c = b.slice(i, end)
      if (tag === 'VP8X' && !vp8x) vp8x = c
      out.push(c)
    }
    i = end
  }
  // VP8X says which extras follow: no XMP now, EXIF only if one was kept.
  if (vp8x && vp8x.length > 8) vp8x[8] &= ~(VP8X_XMP | (out.some((c) => startsWith(c, 'EXIF')) ? 0 : VP8X_EXIF))
  const body = join(out)
  const head = new Uint8Array(12)
  head.set(b.subarray(0, 12)); new DataView(head.buffer).setUint32(4, 4 + body.length, true)
  return join([head, body])
}

/* ------------------------------------------------------------- GIF */
/** Application extensions that are about the picture: the loop count. */
const GIF_APPS = ['NETSCAPE2.0', 'ANIMEXTS1.0']

function stripGif(b: Uint8Array): Uint8Array | null {
  if (b.length < 13 || !(startsWith(b, 'GIF87a') || startsWith(b, 'GIF89a'))) return null
  const table = (packed: number) => (packed & 0x80 ? 3 << ((packed & 7) + 1) : 0)
  /** Past a run of data sub-blocks at `i`: the index after its 0 terminator, or -1. */
  const blocks = (i: number) => {
    while (i < b.length && b[i] !== 0) i += 1 + b[i]
    return i < b.length ? i + 1 : -1
  }
  let i = 13 + table(b[10])
  if (i > b.length) return null
  const out: Uint8Array[] = [b.subarray(0, i)]
  for (;;) {
    if (i >= b.length) return null
    const k = b[i]
    if (k === 0x3b) { out.push(b.subarray(i, i + 1)); break }   // the trailer: nothing after it is kept
    if (k === 0x2c) {                                           // an image: descriptor, table, LZW data
      if (i + 11 > b.length) return null
      const end = blocks(i + 10 + table(b[i + 9]) + 1)
      if (end < 0) return null
      out.push(b.subarray(i, end))
      i = end
    } else if (k === 0x21) {                                    // an extension
      if (i + 2 > b.length) return null
      const label = b[i + 1], end = blocks(i + 2)
      if (end < 0) return null
      const app = label === 0xff && b[i + 2] === 11 && i + 14 <= b.length
        ? String.fromCharCode(...b.subarray(i + 3, i + 14)) : ''
      // Graphic control and plain text draw; comments and other applications (XMP) go.
      if (label === 0xf9 || label === 0x01 || GIF_APPS.includes(app)) out.push(b.subarray(i, end))
      i = end
    } else return null
  }
  return join(out)
}
