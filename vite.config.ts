import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import basicSsl from '@vitejs/plugin-basic-ssl'
import tailwindcss from '@tailwindcss/vite'
import { devRequestAllowed } from './tools/dev-guard.ts'
import { devFirmware } from './tools/dev-firmware.ts'
import { wikiPage } from './tools/wiki.ts'
import { swBuild } from './tools/sw-build.ts'
import { catalogueGroup, iconCatalogue } from './tools/icon-catalogue.ts'
import { precompress } from './tools/precompress.ts'

/* The dev server listens on the LAN (below, for phones), but .env and other
 * dotfiles, *.local.json files, keys, the dev TLS key and the like are for
 * this computer only: anything else asking gets a 404, however the path is
 * spelled. The rules are in tools/dev-guard.ts, with tests. Vite's own
 * server.fs.deny would refuse this computer's ?import too. The middleware goes
 * in straight from configureServer, so it runs before Vite's own; `vite
 * preview` gets it too. */
function lanGuard(): Plugin {
  const guard = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (devRequestAllowed(req.socket.remoteAddress, req.url)) return next()
    res.statusCode = 404
    res.end()
  }
  return {
    name: 'birb-lan-guard',
    apply: 'serve',
    configureServer(server) { server.middlewares.use(guard) },
    configurePreviewServer(server) { server.middlewares.use(guard) },
  }
}

/* Release builds: the commit they were built from, in dist/.build-rev
 * ("<sha>", or "<sha>-dirty" with uncommitted work). None without git (a
 * Docker build has no .git). Caddy hides dot files (docker/Caddyfile). */
function buildRev(): Plugin {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  return {
    name: 'birb-build-rev',
    apply: 'build',
    generateBundle() {
      let rev: string
      try { rev = git('rev-parse', 'HEAD') + (git('status', '--porcelain') ? '-dirty' : '') } catch { return }
      this.emitFile({ type: 'asset', fileName: '.build-rev', source: `${rev}\n` })
    },
  }
}

/* Vite gives every page its modulepreload polyfill; with more than one page
 * it would be a chunk of its own, one more request on the app's first load.
 * The leaderboard's and the wiki's pages preload nothing, so they go without. */
function noPreloadPolyfill(...pages: string[]): Plugin {
  return {
    name: 'birb-no-preload-polyfill',
    apply: 'build',
    enforce: 'post',
    transform(code, id) {
      if (pages.includes(id)) return code.replace(/^import "vite\/modulepreload-polyfill";\n/, '')
    },
  }
}

/* The simulated tag in a normal build is the public demo only: its Met has
 * no real keys or signing (src/sim/met-demo.ts in place of met.ts), so
 * nothing of the issuer's kind is in the site. Dev and VITE_BIRB_SIM=1
 * builds keep the full simulator (src/sim/flag.ts SIM_FULL). */
function simDemoMet(): Plugin {
  let full = true
  const demo = fileURLToPath(new URL('src/sim/met-demo.ts', import.meta.url))
  return {
    name: 'birb-sim-demo-met',
    enforce: 'pre',
    configResolved(c) { full = c.env.DEV === true || c.env.VITE_BIRB_SIM === '1' },
    resolveId(source, importer) {
      if (!full && source === './met.ts' && importer && /[\\/]src[\\/]sim[\\/][^\\/]+$/.test(importer)) return demo
    },
  }
}

const pages = {
  index: fileURLToPath(new URL('index.html', import.meta.url)),
  leaderboard: fileURLToPath(new URL('leaderboard/index.html', import.meta.url)),
  wiki: fileURLToPath(new URL('wiki/index.html', import.meta.url)),
}

// Web Bluetooth needs a secure context: http://localhost is one, but a phone
// reaching this box by LAN IP isn't. basicSsl's self-signed cert lets the phone
// reach https://<lan-ip>:5173 (accept the warning once).
export default defineConfig({
  // Relative asset paths: the app is served from https://birbtag.com/, and works
  // from any folder too. It has no client-side routes: the '#' names a tag.
  base: './',
  // BIRB_HTTP=1 skips the self-signed cert: fine for desktop work on localhost,
  // but phones need https.
  // devFirmware: <app>/firmware/ in dev, as on the server.
  // Release builds only: the service worker and font preloads (swBuild), then
  // .br/.gz/.zst copies of the text files (precompress); docs/offline-and-caching.md.
  plugins: [
    simDemoMet(), lanGuard(), devFirmware(), wikiPage(), iconCatalogue(), react(), tailwindcss(), ...(process.env.BIRB_HTTP ? [] : [basicSsl()]),
    swBuild(), precompress(), buildRev(), noPreloadPolyfill(pages.leaderboard, pages.wiki),
  ],
  // The bundled packages' licence texts, served next to the app (LICENSE.txt and
  // THIRD-PARTY-NOTICES.txt come from public/).
  build: {
    license: { fileName: 'licenses.md' },
    rolldownOptions: {
      input: pages,
      // React in a chunk of its own: it changes far less often than the app, so it
      // stays cached across app updates, and the app's entry stays under Vite's
      // 500 kB warning. The icon catalogue's sets go in chunks by names of their own,
      // which tools/sw-build.ts keeps out of the precache, without what they import:
      // Vite's preload helper, which would otherwise move into a catalogue chunk for
      // the app's entry to load at once.
      output: {
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/ },
            { name: catalogueGroup, debugName: 'icon-catalogue', includeDependenciesRecursively: false },
            // The simulated tag (the demo) in one lazy chunk, its advanced
            // controls in another; flag.ts stays in the first load, which reads
            // it. Both kept out of the precache (tools/sw-build.ts).
            { name: 'sim-advanced', test: /[\\/]src[\\/]sim[\\/]SimAdvanced\.tsx$/, includeDependenciesRecursively: false },
            { name: 'sim', test: /[\\/]src[\\/]sim[\\/](?!flag\.ts$|SimAdvanced\.tsx$)[^\\/]+$/, includeDependenciesRecursively: false },
          ],
        },
      },
    },
  },
  server: {
    host: true,   // bind 0.0.0.0 so the phone can reach it
    port: 5173,
  },
  // The dithering package ships WebAssembly; keep it out of dep pre-bundling so
  // Vite does not mangle the wasm loader.
  optimizeDeps: { exclude: ['@opendisplay/epaper-dithering'] },
})
