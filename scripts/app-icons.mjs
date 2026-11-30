// The home-screen icons from public/favicon.svg's pixel grid, nearest-neighbour
// so the bird stays crisp.
//   icon-192.png, icon-512.png   full bleed ("any")
//   icon-maskable-512.png        the bird in the middle 66%, for Android's masks
//   apple-touch-icon.png         180 x 180, iOS's "Add to Home Screen"
// Run it after changing favicon.svg: npm run icons
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'public')

/** The favicon's grid: size, and each pixel's colour ('#rrggbb'). */
export function readGrid(svg) {
  const vb = /viewBox="0 0 (\d+) (\d+)"/.exec(svg)
  if (!vb || vb[1] !== vb[2]) throw new Error('favicon.svg: expected a square viewBox')
  const n = Number(vb[1])
  const px = Array.from({ length: n }, () => Array(n).fill(null))
  for (const m of svg.matchAll(/<rect\b([^>]*)\/>/g)) {
    const a = Object.fromEntries([...m[1].matchAll(/(\w+)="([^"]*)"/g)].map((x) => [x[1], x[2]]))
    const x0 = Number(a.x ?? 0), y0 = Number(a.y ?? 0), w = Number(a.width), h = Number(a.height)
    if (!/^#[0-9a-f]{6}$/i.test(a.fill ?? '')) throw new Error(`favicon.svg: fill ${a.fill} is not #rrggbb`)
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) px[y][x] = a.fill.toLowerCase()
  }
  if (px.some((row) => row.includes(null))) throw new Error('favicon.svg: the grid has gaps')
  return { n, px, bg: px[0][0] }
}

/** The art, `scale` px a grid pixel, centred on a `size` square of its background. */
export function render(grid, size, scale) {
  const art = grid.n * scale, off = Math.floor((size - art) / 2)
  if (off < 0) throw new Error(`${grid.n} x ${scale} doesn't fit in ${size}`)
  const img = Array.from({ length: size }, () => Array(size).fill(grid.bg))
  for (let y = 0; y < art; y++) for (let x = 0; x < art; x++) img[off + y][off + x] = grid.px[Math.floor(y / scale)][Math.floor(x / scale)]
  return img
}

function chunk(type, data) {
  const len = Buffer.alloc(4), crc = Buffer.alloc(4), td = Buffer.concat([Buffer.from(type, 'latin1'), data])
  len.writeUInt32BE(data.length)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}

/** An 8-bit palette PNG of rows of '#rrggbb'. */
export function encodePng(img) {
  const h = img.length, w = img[0].length
  const colours = [...new Set(img.flat())]
  if (colours.length > 256) throw new Error('more than 256 colours')
  const index = new Map(colours.map((c, i) => [c, i]))
  const raw = Buffer.alloc(h * (w + 1))
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw[y * (w + 1) + 1 + x] = index.get(img[y][x])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 3
  const plte = Buffer.from(colours.flatMap((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('PLTE', plte), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ])
}

/** [file, size, grid px per art px]: the largest whole scale that fits (maskable: in 66%). */
export const ICONS = [
  ['icon-192.png', 192, 1], ['icon-512.png', 512, 1], ['icon-maskable-512.png', 512, 0.66], ['apple-touch-icon.png', 180, 1],
]

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const grid = readGrid(await readFile(join(PUBLIC, 'favicon.svg'), 'utf8'))
  for (const [file, size, fill] of ICONS) {
    const png = encodePng(render(grid, size, Math.floor((size * fill) / grid.n)))
    await writeFile(join(PUBLIC, file), png)
    console.log(`public/${file}: ${size} x ${size}, ${png.length} bytes`)
  }
}
