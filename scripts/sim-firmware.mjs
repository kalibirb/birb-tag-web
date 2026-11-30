/**
 * A firmware folder for trying the one-tap update on the simulated tag:
 * dev-firmware/manifest.json, a test .gbl the simulated bootloader accepts
 * (src/sim/firmware.ts) and a stand-in source archive (the app offers nothing
 * without one). The manifest's "sim": true and the image's sim-only product id
 * (lib/gbl.ts SIM_PRODUCT_ID) keep it off a real tag.
 *
 *   npm run firmware:sim [-- 0.52]           (default 0.51; the sim runs 0.50)
 *   BIRB_FIRMWARE_DIR=dev-firmware npm run dev
 *
 * dev-firmware/ is git-ignored. For real firmware, put its release files in
 * firmware/ instead (the dev server's default, tools/dev-firmware.ts).
 */
import { createHash } from 'node:crypto'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { sampleGbl } from '../src/sim/firmware.ts'
import { SIM_PRODUCT_ID } from '../src/lib/gbl.ts'
import { sourceName } from '../src/lib/fwmanifest.ts'

/** A .tar.gz of one small file (ustar). */
function tarGz(name, text) {
  const body = Buffer.from(text)
  const h = Buffer.alloc(512)
  const field = (at, len, v) => h.write(v, at, len, 'ascii')
  const oct = (at, len, n) => field(at, len, `${n.toString(8).padStart(len - 1, '0')}\0`)
  field(0, 100, name); oct(100, 8, 0o644); oct(108, 8, 0); oct(116, 8, 0); oct(124, 12, body.length)
  oct(136, 12, Math.floor(Date.now() / 1000)); field(148, 8, ' '.repeat(8)); field(156, 1, '0'); field(257, 8, 'ustar\x0000')
  field(148, 8, `${h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0')}\0 `)
  const pad = Buffer.alloc((512 - (body.length % 512)) % 512)
  return gzipSync(Buffer.concat([h, body, pad, Buffer.alloc(1024)]))
}

const arg = process.argv[2] ?? '0.51'
const m = /^(\d{1,3})\.(\d{1,3})(?:\.(\d{1,3}))?$/.exec(arg)
if (!m) { console.error(`Not a version: ${arg} (e.g. 0.42 or 0.42.1)`); process.exit(2) }
const [major, minor, patch] = [m[1], m[2], m[3] ?? '0'].map(Number)
const version = (major << 8) | minor

const dir = fileURLToPath(new URL('../dev-firmware/', import.meta.url))
mkdirSync(dir, { recursive: true })
const gbl = sampleGbl({ version, size: 120 * 1024, seed: version, productId: SIM_PRODUCT_ID })
const rel = `v${major}.${minor}${patch ? `.${patch}` : ''}`
const file = `birb-sim-${rel}.gbl`
writeFileSync(join(dir, file), gbl)
// Named as publish-firmware.py names a release's (the app takes no other).
const source = sourceName({ major, minor, patch })
writeFileSync(join(dir, source), tarGz(`birb-tag-firmware-${rel}/README`, 'Stand-in source archive for the simulated tag (npm run firmware:sim).\n'))
const manifest = {
  version: `${major}.${minor}.${patch}`, file, size: gbl.length,
  sha256: createHash('sha256').update(gbl).digest('hex'), source,
  date: new Date().toLocaleDateString('sv-SE'),   // YYYY-MM-DD, local
  notes: 'Test firmware for the simulated tag.', sim: true,
}
writeFileSync(join(dir, 'manifest.json.tmp'), `${JSON.stringify(manifest, null, 2)}\n`)
renameSync(join(dir, 'manifest.json.tmp'), join(dir, 'manifest.json'))
console.log(`dev-firmware/${file} (${gbl.length} B), ${source} and manifest.json for ${manifest.version}`)
console.log('Serve it: BIRB_FIRMWARE_DIR=dev-firmware npm run dev')
