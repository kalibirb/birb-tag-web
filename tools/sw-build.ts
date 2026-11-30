/**
 * Release builds: the service worker (src/sw/sw.ts) as <app>/sw.js, with
 * this build's precache list in it, and a preload for the default fonts in
 * index.html.
 *
 * Hand-written rather than vite-plugin-pwa (Workbox): no new packages, a
 * worker of a few KB, and full control of the rules this app needs: firmware
 * never cached, no reload by itself, an off switch (docs/offline-and-caching.md).
 *
 * The worker is one more entry of the app's own build; the build fails if it
 * ever imports a shared chunk, since a service worker script loads on its own.
 *
 * VITE_BIRB_SW=off, or a simulator build, builds tools/sw-kill.js as sw.js
 * instead, and the page unregisters (src/lib/swclient.ts).
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin, ResolvedConfig } from 'vite'
import { CATALOGUE_CHUNK } from './icon-catalogue.ts'

export const SW_FILE = 'sw.js'
/** The demo tag's chunks (vite.config.ts codeSplitting: sim, sim-advanced). */
export const SIM_CHUNK = /^assets\/sim(?:-advanced)?-[\w-]{8}\.js$/
export const PLACEHOLDER = '__BIRB_SW_MANIFEST__'

/** The off switch. main.tsx asks the same. */
export const swOff = (env: Record<string, unknown>) => env.VITE_BIRB_SW === 'off' || env.VITE_BIRB_SIM === '1'

export interface SwBuildOptions {
  /** Fonts precached (paths in the build, e.g. assets/inter-latin-wght-normal-ab12CD34.woff2). The rest are cached when first used. */
  precacheFonts: RegExp[]
  /** Fonts index.html preloads: those the front page uses at once. */
  preloadFonts: RegExp[]
  /** Files from public/ that are precached. */
  precachePublic: string[]
  /** Chunks that aren't: big, and wanted by few. Cached when first used, as any hashed file. */
  lazyChunks: RegExp[]
}

export const DEFAULT_OPTIONS: SwBuildOptions = {
  // The UI's three faces (src/index.css), Latin only; Urbanist is also the editor's default text font.
  precacheFonts: [/^assets\/(?:urbanist|inter|jetbrains-mono)-latin-wght-normal-[\w-]{8}\.woff2$/],
  preloadFonts: [/^assets\/(?:urbanist|inter)-latin-wght-normal-[\w-]{8}\.woff2$/],
  precachePublic: ['favicon.svg', 'manifest.webmanifest'],
  // The Icon picker's catalogue, about 1.4 MB: only for those who open it.
  // The simulated tag (the demo) and its advanced controls: only for those who try it.
  lazyChunks: [CATALOGUE_CHUNK, SIM_CHUNK],
}

export interface PrecacheEntry { url: string; integrity: string }
export interface SwManifest { version: string; precache: PrecacheEntry[] }

export const integrityOf = (data: string | Uint8Array) => `sha256-${createHash('sha256').update(data).digest('base64')}`

/** Which built files are precached, as paths in the build ('' for index.html). */
export function precacheList(files: readonly string[], opts: SwBuildOptions = DEFAULT_OPTIONS): string[] {
  const out: string[] = []
  for (const f of files) {
    if (f === 'index.html') out.push('')
    else if (f === SW_FILE) continue
    else if (/^assets\/[^/]+\.(?:js|css)$/.test(f)) { if (!opts.lazyChunks.some((re) => re.test(f))) out.push(f) }
    else if (opts.precacheFonts.some((re) => re.test(f))) out.push(f)
    else if (opts.precachePublic.includes(f)) out.push(f)
  }
  return out.sort()
}

/** The manifest: entries in a stable order, and a version that changes when any file does. */
export function swManifest(entries: PrecacheEntry[]): SwManifest {
  const precache = [...entries].sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0))
  const version = createHash('sha256').update(precache.map((e) => `${e.url} ${e.integrity}\n`).join('')).digest('hex').slice(0, 16)
  return { version, precache }
}

/** The worker's code with the manifest in place of its placeholder (exactly once). */
export function injectManifest(code: string, m: SwManifest): string {
  const re = new RegExp(`(["'\`])${PLACEHOLDER}\\1`, 'g')
  const n = code.match(re)?.length ?? 0
  if (n !== 1) throw new Error(`sw.js: expected the manifest placeholder once, found it ${n} times`)
  return code.replace(re, () => `(${JSON.stringify(m)})`)
}

/** <link rel=preload> tags for the fonts the front page needs at once.
 *  `base`: from the page to the build's root ('../' for leaderboard/index.html). */
export function fontPreloads(files: readonly string[], patterns: RegExp[], base = './'): string[] {
  return files.filter((f) => patterns.some((re) => re.test(f))).sort()
    .map((f) => `<link rel="preload" href="${base}${f}" as="font" type="font/woff2" crossorigin>`)
}

/** From a page (its path in the build, '/leaderboard/index.html') to the build's root. */
export const pageBase = (path: string) => '../'.repeat(Math.max(0, path.split('/').filter(Boolean).length - 1)) || './'

export function swBuild(opts: SwBuildOptions = DEFAULT_OPTIONS): Plugin {
  let config: ResolvedConfig
  let off = false
  const entry = fileURLToPath(new URL('../src/sw/sw.ts', import.meta.url))
  return {
    name: 'birb-sw-build',
    apply: 'build',
    enforce: 'post',
    configResolved(c) {
      config = c
      off = swOff(c.env)
    },
    buildStart() {
      if (!off) this.emitFile({ type: 'chunk', id: entry, fileName: SW_FILE })
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        if (!ctx.bundle) return html
        const tags = fontPreloads(Object.keys(ctx.bundle), opts.preloadFonts, pageBase(ctx.path))
        return tags.length ? html.replace('</title>', `</title>\n    ${tags.join('\n    ')}`) : html
      },
    },
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        if (off) {
          this.emitFile({ type: 'asset', fileName: SW_FILE, source: readFileSync(new URL('sw-kill.js', import.meta.url), 'utf8') })
          return
        }
        const sw = bundle[SW_FILE]
        if (!sw || sw.type !== 'chunk') throw new Error('sw.js was not built')
        if (sw.imports.length || sw.dynamicImports.length) throw new Error(`sw.js imports other chunks (${[...sw.imports, ...sw.dynamicImports].join(', ')})`)
        const content = new Map<string, string | Uint8Array>()
        for (const [name, f] of Object.entries(bundle)) if (name !== SW_FILE) content.set(name, f.type === 'chunk' ? f.code : f.source)
        const pub = config.publicDir
        for (const name of opts.precachePublic) {
          const p = pub && join(pub, name)
          if (!p || !existsSync(p)) throw new Error(`precache: public/${name} is missing`)
          content.set(name, readFileSync(p))
        }
        const urls = precacheList([...content.keys()], opts)
        const m = swManifest(urls.map((url) => ({ url, integrity: integrityOf(content.get(url === '' ? 'index.html' : url)!) })))
        sw.code = injectManifest(sw.code, m)
      },
    },
  }
}
