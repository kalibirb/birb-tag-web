// Example designs for the front page, from exampleimages/*.birb: each file's
// saved pictures (`render`, src/lib/render.ts) go to public/examples, listed in
// public/examples/index.json in file-name order:
//   [{ "name", "title", "orientation", "width", "height", "tag", "color" }]
//  - <name>-tag.png: the tag picture packed again as a palette PNG, about a
//    fifth of the bytes;
//  - <name>-color.webp (or .jpg): the full-colour design, copied as it is
//    (Node can't make a WebP without a library).
// title is the design's own name unless that's a placeholder like "Image1",
// then the one index.json already had (written by hand).
//
// A design file without pictures, or one that can't be read, keeps the
// pictures from an earlier run, with a warning; one with none here yet is left
// out and the run ends in an error.
//
// Usage: npm run examples [-- <folder of .birb files, default exampleimages>]
import { access, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync, inflateSync } from 'node:zlib'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = process.argv[2] ? resolve(process.argv[2]) : join(root, 'exampleimages')
const OUT = join(root, 'public', 'examples')
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
/** Colour pictures' extensions, in the order an earlier run's is looked for. */
const COLOR_EXTS = ['webp', 'jpg', 'png']
/** What this script writes to public/examples, and so may remove. */
const OURS = /-(tag|color)\.(png|webp|jpg)$/

/** A file name's part for the web: lower case, letters, digits and dashes. */
const slug = (s) => s.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'design'

/** A picture's type by its bytes: its extension, or null. */
function kindOf(b) {
  if (b.length >= 24 && b.subarray(0, 8).equals(PNG_SIGNATURE)) return 'png'
  if (b.length >= 16 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp'
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg'
  return null
}

/** A PNG's width and height, from its header; null when it isn't one. */
function pngSize(b) {
  return kindOf(b) === 'png' ? { width: b.readUInt32BE(16), height: b.readUInt32BE(20) } : null
}

/** One of a design file's pictures as bytes, or null when it hasn't got it. */
function picture(p) {
  if (!p || typeof p !== 'object' || typeof p.data !== 'string') return null
  const bytes = Buffer.from(p.data, 'base64')
  return kindOf(bytes) ? bytes : null
}

/* ------------------------------------------------------------ PNG, by hand
 * A browser's canvas only makes 8-bit RGBA PNGs, five times the size of the
 * same four inks with a palette. */

function chunks(b) {
  const out = []
  for (let o = 8; o + 12 <= b.length;) {
    const n = b.readUInt32BE(o), type = b.toString('latin1', o + 4, o + 8)
    if (o + 12 + n > b.length) break
    out.push({ type, data: b.subarray(o + 8, o + 8 + n) })
    o += 12 + n
    if (type === 'IEND') break
  }
  return out
}

/** A PNG's pixels as RGBA, or null for one this doesn't read (interlaced, 16-bit). */
function decodePng(b) {
  const cs = chunks(b)
  const ihdr = cs.find((c) => c.type === 'IHDR')?.data
  if (!ihdr || ihdr.length < 13) return null
  const width = ihdr.readUInt32BE(0), height = ihdr.readUInt32BE(4), depth = ihdr[8], type = ihdr[9]
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type]
  if (!channels || ihdr[12] !== 0 || !width || !height || width * height > 1 << 24) return null
  if (type === 3 ? ![1, 2, 4, 8].includes(depth) : depth !== 8) return null
  const plte = cs.find((c) => c.type === 'PLTE')?.data, trns = cs.find((c) => c.type === 'tRNS')?.data
  if (type === 3 && !plte) return null
  let raw
  try { raw = inflateSync(Buffer.concat(cs.filter((c) => c.type === 'IDAT').map((c) => c.data))) } catch { return null }
  const stride = Math.ceil((width * channels * depth) / 8), bpp = Math.max(1, (channels * depth) / 8)
  if (raw.length < height * (stride + 1)) return null
  // A colour that tRNS makes see-through (grey or RGB): 16 bits a sample, of which 8 are used.
  const key = trns && (type === 0 || type === 2) ? [...Array(type === 0 ? 1 : 3).keys()].map((i) => trns.readUInt16BE(i * 2)) : null
  const rgba = Buffer.alloc(width * height * 4)
  let prev = Buffer.alloc(stride)
  for (let y = 0; y < height; y++) {
    const at = y * (stride + 1), filter = raw[at], line = Buffer.from(raw.subarray(at + 1, at + 1 + stride))
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0, u = prev[i], c = i >= bpp ? prev[i - bpp] : 0
      let v
      if (filter === 0) v = 0
      else if (filter === 1) v = a
      else if (filter === 2) v = u
      else if (filter === 3) v = (a + u) >> 1
      else if (filter === 4) {
        const p = a + u - c, pa = Math.abs(p - a), pb = Math.abs(p - u), pc = Math.abs(p - c)
        v = pa <= pb && pa <= pc ? a : pb <= pc ? u : c
      } else return null
      line[i] = (line[i] + v) & 255
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4
      if (type === 3) {
        const k = (line[(x * depth) >> 3] >> (8 - depth - ((x * depth) & 7))) & ((1 << depth) - 1)
        if (k * 3 + 2 >= plte.length) return null
        rgba[o] = plte[k * 3]; rgba[o + 1] = plte[k * 3 + 1]; rgba[o + 2] = plte[k * 3 + 2]
        rgba[o + 3] = trns && k < trns.length ? trns[k] : 255
      } else {
        const p = x * channels, grey = type === 0 || type === 4
        const s = grey ? [line[p], line[p], line[p]] : [line[p], line[p + 1], line[p + 2]]
        rgba[o] = s[0]; rgba[o + 1] = s[1]; rgba[o + 2] = s[2]
        rgba[o + 3] = type === 4 ? line[p + 1] : type === 6 ? line[p + 3]
          : key && key.every((k, i) => k === (grey ? line[p] : line[p + i])) ? 0 : 255
      }
    }
    prev = line
  }
  return { width, height, rgba }
}

function pngChunk(type, data) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(data, crc32(head.subarray(4))))
  return Buffer.concat([head, data, crc])
}

/** The same pixels as a palette PNG at the fewest bits a pixel; null past
 *  256 colours. Keeps whichever row filter packs smallest. */
function palettePng({ width, height, rgba }) {
  const index = new Map(), colours = []
  const px = new Uint8Array(width * height)
  for (let i = 0; i < px.length; i++) {
    const c = rgba.readUInt32BE(i * 4)
    let k = index.get(c)
    if (k === undefined) {
      if (colours.length === 256) return null
      k = colours.length
      index.set(c, k)
      colours.push(c)
    }
    px[i] = k
  }
  const depth = colours.length <= 2 ? 1 : colours.length <= 4 ? 2 : colours.length <= 16 ? 4 : 8
  const stride = Math.ceil((width * depth) / 8)
  const rows = Array.from({ length: height }, (_, y) => {
    const row = Buffer.alloc(stride)
    for (let x = 0; x < width; x++) row[(x * depth) >> 3] |= px[y * width + x] << (8 - depth - ((x * depth) & 7))
    return row
  })
  let idat = null
  for (const filter of [0, 1, 2, 3, 4]) {
    const raw = Buffer.alloc(height * (stride + 1))
    rows.forEach((row, y) => {
      const prev = y ? rows[y - 1] : Buffer.alloc(stride), at = y * (stride + 1)
      raw[at] = filter
      for (let i = 0; i < stride; i++) {
        const a = i ? row[i - 1] : 0, u = prev[i], c = i ? prev[i - 1] : 0
        let v = 0
        if (filter === 1) v = a
        else if (filter === 2) v = u
        else if (filter === 3) v = (a + u) >> 1
        else if (filter === 4) {
          const p = a + u - c, pa = Math.abs(p - a), pb = Math.abs(p - u), pc = Math.abs(p - c)
          v = pa <= pb && pa <= pc ? a : pb <= pc ? u : c
        }
        raw[at + 1 + i] = (row[i] - v) & 255
      }
    })
    const packed = deflateSync(raw, { level: 9, memLevel: 9 })
    if (!idat || packed.length < idat.length) idat = packed
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = depth
  ihdr[9] = 3                                              // palette; deflate, filter method 0, not interlaced
  const plte = Buffer.from(colours.flatMap((c) => [c >>> 24, (c >>> 16) & 255, (c >>> 8) & 255]))
  const alpha = colours.map((c) => c & 255)
  while (alpha.length && alpha.at(-1) === 255) alpha.pop()  // tRNS leaves off the trailing opaque ones
  return Buffer.concat([
    PNG_SIGNATURE, pngChunk('IHDR', ihdr), pngChunk('PLTE', plte),
    ...(alpha.length ? [pngChunk('tRNS', Buffer.from(alpha))] : []),
    pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0)),
  ])
}

/** The tag picture as the page uses it: packed with a palette, or as it is where that isn't smaller. */
function tagForWeb(png) {
  const img = decodePng(png)
  const small = img && palettePng(img)
  return small && small.length < png.length ? small : png
}

/* ------------------------------------------------------------------- run */
const exists = (p) => access(p).then(() => true, () => false)
const kb = (n) => `${(n / 1024).toFixed(1)} KB`

const files = (await readdir(SRC).catch(() => []))
  .filter((f) => /\.birb$/i.test(f))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
if (!files.length) {
  console.log(`No design files (.birb) in ${SRC}.`)
  process.exit(0)
}
await mkdir(OUT, { recursive: true })

/** A title worth keeping: not empty, and not a placeholder like "Image1" (src/lib/examples.ts exampleLabel). */
const named = (t) => (typeof t === 'string' && t.trim() && !/^image\s*\d*$/i.test(t.trim()) ? t.trim() : null)

/** The list as it was, for a kept entry's colour picture type and title. */
const before = new Map()
try {
  const old = JSON.parse(await readFile(join(OUT, 'index.json'), 'utf8'))
  if (Array.isArray(old)) for (const e of old) if (e && typeof e.name === 'string') before.set(e.name, e)
} catch { /* none yet, or not a list: nothing to keep from it */ }

const list = [], written = [], kept = [], without = [], broken = [], colourPngs = []
const used = new Set()
for (const f of files) {
  let j
  try { j = JSON.parse(await readFile(join(SRC, f), 'utf8')) } catch { j = null }
  if (!j || j.format !== 'birb-tag-design') j = null
  let name = slug(basename(f).replace(/\.birb$/i, ''))
  while (used.has(`${name}-tag.png`)) name += '-2'           // two files that differ only in case or punctuation
  const old = before.get(name)
  const tagFile = `${name}-tag.png`
  used.add(tagFile)

  const tag = picture(j?.render?.tag), color = picture(j?.render?.color)
  let colorFile, size
  if (tag && kindOf(tag) === 'png' && color) {
    const small = tagForWeb(tag)
    colorFile = `${name}-color.${kindOf(color)}`
    await writeFile(join(OUT, tagFile), small)
    await writeFile(join(OUT, colorFile), color)
    size = pngSize(small)
    written.push(`${f} (tag ${kb(small.length)}, colour ${kb(color.length)} ${kindOf(color).toUpperCase()})`)
    if (kindOf(color) === 'png') colourPngs.push(f)
  } else if (await exists(join(OUT, tagFile))) {
    // No pictures to take: keep the ones here. The colour one as the list had
    // it, else whichever there is (the tag's, if none).
    const was = typeof old?.color === 'string' ? old.color.match(/-color\.(png|webp|jpg)$/)?.[1] : undefined
    const found = []
    for (const ext of [was, ...COLOR_EXTS]) if (ext && await exists(join(OUT, `${name}-color.${ext}`))) found.push(`${name}-color.${ext}`)
    colorFile = found[0] ?? tagFile
    size = pngSize(await readFile(join(OUT, tagFile)))
    if (j) kept.push(f)
    else broken.push(`${f} (its pictures from before are kept)`)
  } else {
    if (j) without.push(f)
    else broken.push(f)
    continue
  }
  used.add(colorFile)
  list.push({
    name,
    title: named(j?.name) ?? named(old?.title) ?? (typeof j?.name === 'string' && j.name.trim() ? j.name.trim() : basename(f).replace(/\.birb$/i, '')),
    orientation: (j ? j.orientation === 'landscape' : old?.orientation === 'landscape') || (size && size.width > size.height)
      ? 'landscape' : 'portrait',
    width: size?.width ?? null,
    height: size?.height ?? null,
    tag: `examples/${tagFile}`,
    color: `examples/${colorFile}`,
  })
}

// Pictures of designs no longer there, and a design's colour picture of another type from before.
const removed = []
for (const f of await readdir(OUT)) {
  if (OURS.test(f) && !used.has(f)) { await rm(join(OUT, f)); removed.push(f) }
}
await writeFile(join(OUT, 'index.json'), `${JSON.stringify(list, null, 2)}\n`)

console.log(`public/examples/index.json lists ${list.length} of ${files.length} design${files.length === 1 ? '' : 's'}.`)
if (written.length) console.log(`  Pictures written: ${written.join(', ')}`)
if (kept.length) console.log(`  No pictures in ${kept.join(', ')}, so the ones already here are kept: open ${kept.length > 1 ? 'each' : 'it'} in the editor and save it again to update them.`)
if (colourPngs.length) console.log(`  The colour picture in ${colourPngs.join(', ')} is a PNG, many times a WebP's size: save it again from the editor in a browser that makes WebP.`)
if (removed.length) console.log(`  Removed: ${removed.join(', ')}`)
if (without.length) console.log(`  Left out, with no pictures in the file or here: ${without.join(', ')} -- open it in the editor and save it again, then run this again.`)
if (broken.length) console.log(`  Not a BirB Tag design file: ${broken.join(', ')}`)
if (without.length || broken.length) process.exitCode = 1
