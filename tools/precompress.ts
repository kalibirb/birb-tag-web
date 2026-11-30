/**
 * Release builds: a .br, .gz and (where Node has it) .zst copy next to each
 * text file in the build, so the server sends them as they are (Caddy's
 * `file_server { precompressed br zstd gzip }`) instead of compressing on
 * every request, and at levels too slow to do live.
 * A copy that doesn't save at least 5% isn't written; files under 1 KB are left alone.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import zlib from 'node:zlib'
import type { Logger, Plugin } from 'vite'

/** Text worth compressing (fonts, PNG and WebP are compressed already). */
export const COMPRESSIBLE = /\.(?:html|js|mjs|css|json|webmanifest|svg|txt|xml|wasm)$/i
export const MIN_SIZE = 1024
/** A copy must be at most this fraction of the original. */
export const MAX_RATIO = 0.95

export type Encoding = 'br' | 'gz' | 'zst'

/** Never sw.js: the emergency off switch (tools/sw-kill.js put in its place on the
 *  server) replaces only that one file, and a stale sw.js.br beside it would be served instead. */
export const NEVER = /(?:^|[\\/])sw\.js$/
export const shouldCompress = (name: string, size: number) => COMPRESSIBLE.test(name) && size >= MIN_SIZE && !NEVER.test(name)

type Zstd = (buf: Uint8Array, opts?: object) => Buffer
const zstd = (zlib as unknown as { zstdCompressSync?: Zstd }).zstdCompressSync
const ZSTD_LEVEL = (zlib.constants as Record<string, number>).ZSTD_c_compressionLevel

/** Each encoding's bytes, best levels. zst only where node:zlib has it (Node 22.15+). */
export function compressAll(buf: Uint8Array): Partial<Record<Encoding, Buffer>> {
  const out: Partial<Record<Encoding, Buffer>> = {
    br: zlib.brotliCompressSync(buf, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length,
      },
    }),
    gz: zlib.gzipSync(buf, { level: 9 }),
  }
  if (zstd && ZSTD_LEVEL !== undefined) out.zst = zstd(buf, { params: { [ZSTD_LEVEL]: 19 } })
  return out
}

function* walk(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) yield* walk(p)
    else if (e.isFile()) yield p
  }
}

export interface CompressStats { files: number; bytes: number; br: number; gz: number; zst: number }

/** Write the copies for every file under `dir`; old copies are overwritten. */
export function precompressDir(dir: string): CompressStats {
  const stats: CompressStats = { files: 0, bytes: 0, br: 0, gz: 0, zst: 0 }
  for (const p of walk(dir)) {
    if (!shouldCompress(p, statSync(p).size)) continue
    const buf = readFileSync(p)
    stats.files++
    stats.bytes += buf.length
    for (const [enc, data] of Object.entries(compressAll(buf)) as [Encoding, Buffer][]) {
      if (data.length > buf.length * MAX_RATIO) continue
      writeFileSync(`${p}.${enc}`, data)
      stats[enc] += data.length
    }
  }
  return stats
}

export function precompress(): Plugin {
  let outDir = ''
  let root = ''
  let logger: Logger | null = null
  return {
    name: 'birb-precompress',
    apply: 'build',
    enforce: 'post',
    configResolved(c) { root = c.root; outDir = resolve(c.root, c.build.outDir); logger = c.logger },
    closeBundle: {
      order: 'post',
      sequential: true,
      handler(error) {
        if (error) return                                  // a failed build: nothing to compress
        const t0 = Date.now()
        const s = precompressDir(outDir)
        const kb = (n: number) => `${(n / 1024).toFixed(0)} KB`
        logger?.info(`precompressed ${s.files} files in ${relative(root, outDir) || '.'} (${kb(s.bytes)}): `
          + `br ${kb(s.br)}, gzip ${kb(s.gz)}${s.zst ? `, zstd ${kb(s.zst)}` : ''} in ${Date.now() - t0} ms`)
      },
    },
  }
}
