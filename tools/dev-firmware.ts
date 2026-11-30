/**
 * Dev and preview only: a firmware folder served at <app>/firmware/, the way
 * the Docker image serves its firmware folder (docker/Caddyfile), so the
 * update offer (src/lib/fwmanifest.ts) can be tried locally.
 *
 * The folder is BIRB_FIRMWARE_DIR (relative to where `npm run dev` runs), else
 * firmware/ in the repo (git-ignored; compose.yaml mounts the same folder):
 * the firmware's release files, manifest.json and the .gbl beside it.
 * `npm run firmware:sim` writes a test one for the simulated tag:
 *
 *   npm run firmware:sim && BIRB_FIRMWARE_DIR=dev-firmware npm run dev
 *
 * Only manifest.json, .gbl files and the source archives
 * (birb-tag-firmware-v*-src.tar.gz) are served, by plain name; anything else
 * under /firmware/ is a 404 rather than the app's index.html, as is a missing
 * folder (the app then offers no update). Not cached. Only vite.config.ts
 * imports this: it never reaches a build.
 */
import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'

export const DEFAULT_FIRMWARE_DIR = 'firmware'

/** The file a /firmware/... path asks for, or null for anything not served. */
export function firmwareFileOf(url: string | undefined): string | null {
  const path = (url ?? '').split(/[?#]/)[0]
  const name = /^\/firmware\/([A-Za-z0-9][A-Za-z0-9._-]*\.(?:json|gbl|tar\.gz))$/.exec(path)?.[1]
  if (!name || (name.endsWith('.json') && name !== 'manifest.json')) return null
  if (name.endsWith('.tar.gz') && !/^birb-tag-firmware-v[0-9.]+-src\.tar\.gz$/.test(name)) return null
  return name
}

const TYPES: [string, string][] = [['.json', 'application/json'], ['.tar.gz', 'application/gzip'], ['.gbl', 'application/octet-stream']]

export function devFirmware(dir = resolve(process.cwd(), process.env.BIRB_FIRMWARE_DIR || DEFAULT_FIRMWARE_DIR)): Plugin {
  const serve = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (!(req.url ?? '').startsWith('/firmware/')) return next()
    const name = firmwareFileOf(req.url)
    const done = (code: number, body?: Buffer, type?: string) => {
      res.statusCode = code
      if (body && type) {
        res.setHeader('Content-Type', type)
        res.setHeader('Content-Length', body.length)
        res.setHeader('Cache-Control', 'no-cache')
      }
      res.end(req.method === 'HEAD' ? undefined : body)
    }
    if (!name || (req.method !== 'GET' && req.method !== 'HEAD')) return done(404)
    readFile(resolve(dir, name)).then(
      (b) => done(200, b, TYPES.find(([ext]) => name.endsWith(ext))![1]),
      () => done(404),
    )
  }
  return {
    name: 'birb-dev-firmware',
    apply: 'serve',
    configureServer(server) { server.middlewares.use(serve) },
    configurePreviewServer(server) { server.middlewares.use(serve) },
  }
}
