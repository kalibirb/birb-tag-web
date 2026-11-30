// The page's link preview (index.html og:image): public/og.png, 1200 x 630,
// on the page's yellow band. With front page examples (npm run examples), up
// to five of the portrait tag pictures in public/examples/index.json, pixel
// for pixel, each in a tag's shell; with none, the app's bird
// (public/favicon.svg) and the BirB Tag wordmark (src/lib/bootscreen.ts).
//
//   npm run og-image
// Reads palette PNGs (scripts/examples.mjs) and 8-bit RGB(A); writes a palette PNG.
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync, inflateSync } from 'node:zlib'
import { readGrid } from './app-icons.mjs'
import { WORDMARK } from '../src/lib/bootscreen.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const PUBLIC = join(root, 'public')
const OUT = join(PUBLIC, 'og.png')
const W = 1200, H = 630
/* The page's own colours (src/index.css, light): paper, ink, sun, the shell. */
const PAPER = '#f1eee6', INK = '#141311', SUN = '#f0bd2b', SHELL = '#f7f5f0'
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** A PNG as RGBA: palette (1/2/4/8 bits) or 8-bit RGB / RGBA, not interlaced. */
function decodePng(buf) {
  if (!buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG')
  let p = 8, w = 0, h = 0, depth = 0, type = 0, plte = null, trns = null
  const idat = []
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), kind = buf.toString('latin1', p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len)
    if (kind === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; type = data[9]
      if (data[12]) throw new Error('interlaced PNGs are not read')
    } else if (kind === 'PLTE') plte = data
    else if (kind === 'tRNS') trns = data
    else if (kind === 'IDAT') idat.push(data)
    p += 12 + len
  }
  const ch = type === 3 ? 1 : type === 2 ? 3 : type === 6 ? 4 : 0
  if (!ch || (type !== 3 && depth !== 8)) throw new Error(`PNG colour type ${type}, depth ${depth} is not read`)
  const raw = inflateSync(Buffer.concat(idat))
  const bpp = Math.max(1, (ch * depth) >> 3), stride = Math.ceil((w * ch * depth) / 8)
  const px = Buffer.alloc(h * stride)
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1)
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp] : 0, b = y ? px[(y - 1) * stride + x] : 0
      const c = x >= bpp && y ? px[(y - 1) * stride + x - bpp] : 0
      let v = line[x]
      if (f === 1) v += a
      else if (f === 2) v += b
      else if (f === 3) v += (a + b) >> 1
      else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c }
      px[y * stride + x] = v & 255
    }
  }
  const rgba = Buffer.alloc(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4
      if (type === 3) {
        const bit = x * depth, i = (px[y * stride + (bit >> 3)] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1)
        rgba[o] = plte[i * 3]; rgba[o + 1] = plte[i * 3 + 1]; rgba[o + 2] = plte[i * 3 + 2]
        rgba[o + 3] = trns && i < trns.length ? trns[i] : 255
      } else {
        const s = y * stride + x * ch
        rgba[o] = px[s]; rgba[o + 1] = px[s + 1]; rgba[o + 2] = px[s + 2]; rgba[o + 3] = ch === 4 ? px[s + 3] : 255
      }
    }
  }
  return { w, h, rgba }
}

function chunk(kind, data) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(kind, 4, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0)
  return Buffer.concat([head, data, crc])
}

/** RGBA as a palette PNG with the fewest bits a pixel that fit, and whichever
 *  single row filter packs smallest. */
function encodePalette(w, h, rgba) {
  const colours = new Map(), idx = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i++) {
    const k = rgba.readUInt32BE(i * 4) >>> 8          // RGB; everything here is opaque
    let n = colours.get(k)
    if (n === undefined) { n = colours.size; colours.set(k, n); if (n > 255) throw new Error('more than 256 colours') }
    idx[i] = n
  }
  const depth = colours.size <= 2 ? 1 : colours.size <= 4 ? 2 : colours.size <= 16 ? 4 : 8
  const stride = Math.ceil((w * depth) / 8)
  const packed = Buffer.alloc(h * stride)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) { const bit = x * depth; packed[y * stride + (bit >> 3)] |= idx[y * w + x] << (8 - depth - (bit & 7)) }
  }
  let best = null
  for (let f = 0; f < 5; f++) {
    const raw = Buffer.alloc(h * (stride + 1))
    for (let y = 0; y < h; y++) {
      raw[y * (stride + 1)] = f
      for (let x = 0; x < stride; x++) {
        const v = packed[y * stride + x], a = x ? packed[y * stride + x - 1] : 0, b = y ? packed[(y - 1) * stride + x] : 0
        const c = x && y ? packed[(y - 1) * stride + x - 1] : 0
        let d = v
        if (f === 1) d = v - a
        else if (f === 2) d = v - b
        else if (f === 3) d = v - ((a + b) >> 1)
        else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); d = v - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c) }
        raw[y * (stride + 1) + 1 + x] = d & 255
      }
    }
    const z = deflateSync(raw, { level: 9 })
    if (!best || z.length < best.length) best = z
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = depth; ihdr[9] = 3
  const plte = Buffer.alloc(colours.size * 3)
  let i = 0
  for (const k of colours.keys()) { plte[i++] = (k >>> 16) & 255; plte[i++] = (k >>> 8) & 255; plte[i++] = k & 255 }
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), chunk('PLTE', plte), chunk('IDAT', best), chunk('IEND', Buffer.alloc(0))])
}

const img = Buffer.alloc(W * H * 4)
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
function fill(x0, y0, w, h, colour) {
  const [r, g, b] = rgb(colour)
  for (let y = Math.max(0, y0); y < Math.min(H, y0 + h); y++) {
    for (let x = Math.max(0, x0); x < Math.min(W, x0 + w); x++) {
      const o = (y * W + x) * 4
      img[o] = r; img[o + 1] = g; img[o + 2] = b; img[o + 3] = 255
    }
  }
}

let list = []
try { list = JSON.parse(await readFile(join(PUBLIC, 'examples', 'index.json'), 'utf8')) } catch { /* no examples */ }
const pictures = []
for (const e of Array.isArray(list) ? list : []) {
  if (pictures.length === 5 || e?.orientation !== 'portrait' || typeof e.tag !== 'string') continue
  const pic = decodePng(await readFile(join(PUBLIC, e.tag)))
  if (pic.w !== 184 || pic.h !== 360) { console.warn(`${e.tag}: ${pic.w} x ${pic.h}, not the screen's 184 x 360: left out`); continue }
  pictures.push(pic)
}

// The band, edged in ink, and the tags on it: a shell (3 px ink, 8 px of
// shell) round a window (2 px ink) with the picture, and a hard shadow.
fill(0, 0, W, H, PAPER)
const EDGE = 3, PAD = 8, FRAME = 2, SHADOW = 6, GAP = 25
if (pictures.length) {
  fill(0, 176, W, 278, INK)
  fill(0, 179, W, 272, SUN)
  const shellW = 184 + 2 * (FRAME + PAD + EDGE), shellH = 360 + 2 * (FRAME + PAD + EDGE)
  const left = Math.round((W - (pictures.length * shellW + (pictures.length - 1) * GAP)) / 2)
  const top = Math.round((H - shellH) / 2)
  pictures.forEach((pic, n) => {
    const x = left + n * (shellW + GAP), y = top
    fill(x + SHADOW, y + SHADOW, shellW, shellH, INK)
    fill(x, y, shellW, shellH, INK)
    fill(x + EDGE, y + EDGE, shellW - 2 * EDGE, shellH - 2 * EDGE, SHELL)
    const wx = x + EDGE + PAD, wy = y + EDGE + PAD
    fill(wx, wy, pic.w + 2 * FRAME, pic.h + 2 * FRAME, INK)
    for (let yy = 0; yy < pic.h; yy++) {
      pic.rgba.copy(img, ((wy + FRAME + yy) * W + wx + FRAME) * 4, yy * pic.w * 4, (yy + 1) * pic.w * 4)
    }
  })
} else {
  fill(0, 150, W, 330, INK)
  fill(0, 153, W, 324, SUN)
  const grid = readGrid(await readFile(join(PUBLIC, 'favicon.svg'), 'utf8'))
  const MARK = 16, WORD = 4, INSET = 34, BETWEEN = 44
  const markW = grid.n * MARK, wordW = WORDMARK[0].length * WORD, wordH = WORDMARK.length * WORD
  const shellW = 2 * (EDGE + INSET) + markW + BETWEEN + wordW, shellH = 2 * (EDGE + INSET) + markW
  const x = Math.round((W - shellW) / 2), y = Math.round((H - shellH) / 2)
  fill(x + SHADOW, y + SHADOW, shellW, shellH, INK)
  fill(x, y, shellW, shellH, INK)
  fill(x + EDGE, y + EDGE, shellW - 2 * EDGE, shellH - 2 * EDGE, SHELL)
  const mx = x + EDGE + INSET, my = y + EDGE + INSET
  for (let gy = 0; gy < grid.n; gy++) for (let gx = 0; gx < grid.n; gx++) fill(mx + gx * MARK, my + gy * MARK, MARK, MARK, grid.px[gy][gx])
  const wx = mx + markW + BETWEEN, wy = my + Math.round((markW - wordH) / 2)
  const ink = { k: INK, y: SUN }
  WORDMARK.forEach((row, ry) => [...row].forEach((c, rx) => { if (ink[c]) fill(wx + rx * WORD, wy + ry * WORD, WORD, WORD, ink[c]) }))
}

const png = encodePalette(W, H, img)
await writeFile(OUT, png)
console.log(`public/og.png: ${W} x ${H}, ${pictures.length ? `${pictures.length} example${pictures.length === 1 ? '' : 's'}` : 'the wordmark (no examples)'}, ${(png.length / 1024).toFixed(1)} KB`)
