/**
 * Firmware from the site: a small manifest next to the app says which
 * firmware is the latest, and the Tag Settings tab offers it in one tap.
 *
 *   <app>/firmware/manifest.json
 *   { "version": "0.42.0", "file": "birb-tag-v0.42.gbl", "size": 245000,
 *     "sha256": "<64 hex>", "source": "birb-tag-firmware-v0.42-src.tar.gz",
 *     "date": "2026-10-05", "notes": "short" }
 *
 * Written by the firmware repo's scripts/publish-firmware.py. No signature:
 * size and sha256 only catch a broken or stale download, and parseGbl
 * (lib/gbl.ts) does the same checks as for a file picked by hand.
 */
import { parseGbl, type GblInfo } from './gbl.ts'

/** Relative to the app's own URL (vite base './'). */
export const MANIFEST_PATH = 'firmware/manifest.json'
/** Larger than any image the tag's app area could take (0x12000..0x50000, ~248 KiB). */
const MAX_SIZE = 512 * 1024

export interface FirmwareManifest {
  /** "0.42.0" */
  version: string
  major: number
  minor: number
  patch: number
  /** A plain file name in the manifest's folder. */
  file: string
  size: number
  /** Lower-case hex. */
  sha256: string
  date: string | null
  notes: string | null
  /** Made by the web repo's dev script for the simulated tag: never offered to a real one. */
  sim: boolean
  /** Where the .gbl is: `file` resolved against the manifest's URL. */
  url: string
  /** The firmware's source archive: a plain file name beside the .gbl; null
   *  when the manifest names none (or not this version's). */
  source: string | null
}

/** What the update flow takes (components/Firmware.tsx PickedFirmware). */
export interface DownloadedFirmware {
  name: string
  bytes: Uint8Array
  info: GblInfo
  modified: number
  /** The manifest's release date (YYYY-MM-DD), shown in place of a build time. */
  released?: string
  /** From a sim manifest: for the simulated tag only. */
  sim?: boolean
}

export interface Version { major: number; minor: number; patch: number }

/** "0.42.0" or "0.42" (patch 0); an optional leading v. Null if it isn't one. */
export function parseVersion(s: unknown): Version | null {
  if (typeof s !== 'string') return null
  const m = /^v?(\d{1,3})\.(\d{1,3})(?:\.(\d{1,3}))?$/.exec(s.trim())
  if (!m) return null
  const [major, minor, patch] = [m[1], m[2], m[3] ?? '0'].map(Number)
  if (major > 255 || minor > 255 || patch > 255) return null
  return { major, minor, patch }
}

/** Negative if a is older than b, 0 if the same, positive if newer. */
export function compareVersions(a: Version, b: Version): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch
}

export const versionText = (v: Version) => `${v.major}.${v.minor}.${v.patch}`

/** The manifest offers something newer than the tag runs. */
export function isNewer(m: Version, installed: Version | null): boolean {
  return !!installed && compareVersions(m, installed) > 0
}

/** What the firmware card offers. `fw`: the tag's version reply (null while
 *  unread); `birb`: the tag answered BirB's gallery INFO. Nothing is offered
 *  unless the tag is BirB's and its version is known (a reply under 2 bytes
 *  parses as 0.0.0), and a sim manifest only to the simulated tag. */
export function updateOffer(latest: FirmwareManifest | null, tag: {
  fw: (Version & { raw?: Uint8Array }) | null; birb: boolean; sim?: boolean
}): { offer: FirmwareManifest | null; newer: boolean; upToDate: boolean } {
  const offer = latest && (!latest.sim || tag.sim) ? latest : null
  const fw = tag.fw
  const known = !!fw && (fw.raw === undefined || fw.raw.length >= 2) && (fw.major > 0 || fw.minor > 0)
  const installed = known && tag.birb ? { major: fw!.major, minor: fw!.minor, patch: fw!.patch } : null
  const newer = !!offer && isNewer(offer, installed)
  return { offer: installed ? offer : null, newer, upToDate: !!offer && !!installed && !newer }
}

const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}\.gbl$/
/** As publish-firmware.py names it: birb-tag-firmware-v0.42-src.tar.gz, v0.42.1 with a patch. */
export const sourceName = (v: Version) => `birb-tag-firmware-v${v.major}.${v.minor}${v.patch ? `.${v.patch}` : ''}-src.tar.gz`

/** Check a manifest's JSON. `manifestUrl` resolves the file. Null if anything is off. */
export function parseManifest(json: unknown, manifestUrl: string): FirmwareManifest | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null
  const o = json as Record<string, unknown>
  const v = parseVersion(o.version)
  if (!v) return null
  // A plain name only: the file stays in the manifest's folder.
  if (typeof o.file !== 'string' || !FILE_RE.test(o.file)) return null
  if (typeof o.size !== 'number' || !Number.isInteger(o.size) || o.size < 64 || o.size > MAX_SIZE) return null
  if (typeof o.sha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(o.sha256)) return null
  let url: string
  try { url = new URL(o.file, manifestUrl).href } catch { return null }
  const source = o.source === sourceName(v) ? sourceName(v) : null
  const text = (x: unknown, n: number) => (typeof x === 'string' && x.trim() ? x.trim().slice(0, n) : null)
  return {
    version: versionText(v), ...v,
    file: o.file, size: o.size, sha256: o.sha256.toLowerCase(),
    date: text(o.date, 32), notes: text(o.notes, 280), sim: o.sim === true, url,
    source,
  }
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

/** The manifest's URL for an app at `base` (the page's own URL by default). */
export function manifestUrl(base?: string): string {
  return new URL(MANIFEST_PATH, base ?? (typeof document !== 'undefined' ? document.baseURI : 'http://localhost/')).href
}

/** The latest firmware the site offers, or null (none, offline, invalid).
 *  Never throws. Not cached: a new release shows on the next visit. */
export async function fetchManifest(opts: { base?: string; fetch?: Fetch; signal?: AbortSignal } = {}): Promise<FirmwareManifest | null> {
  try {
    const url = manifestUrl(opts.base)
    const res = await (opts.fetch ?? fetch)(url, { cache: 'no-cache', signal: opts.signal })
    if (!res.ok) return null
    return parseManifest(await res.json(), res.url || url)
  } catch {
    return null
  }
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', bytes as BufferSource)
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** Why a download was refused; the message is short, for the card. */
export class DownloadError extends Error {
  constructor(m: string) { super(m); this.name = 'DownloadError' }
}

/** Check downloaded bytes against the manifest: size, sha256, then parseGbl,
 *  BirB product id, and the version it carries (major.minor: a GBL holds no
 *  patch). Returns the parsed file; throws DownloadError. */
export async function checkDownload(m: FirmwareManifest, bytes: Uint8Array): Promise<GblInfo> {
  if (bytes.length !== m.size) throw new DownloadError(`Download is the wrong size (${bytes.length} B, expected ${m.size} B).`)
  if ((await sha256Hex(bytes)) !== m.sha256) throw new DownloadError('Download is damaged (checksum).')
  const info = parseGbl(bytes)
  if (info.errors.length) throw new DownloadError(info.errors[0])
  if (info.isSim && !m.sim) throw new DownloadError('Test firmware, not for a real tag.')
  if (!info.isBirbTag && !info.isSim) throw new DownloadError('Not BirB Tag firmware.')
  const want = (m.major << 8) | m.minor
  if (info.version !== want) throw new DownloadError(`The file is ${info.versionText}, not ${m.major}.${m.minor}.`)
  return info
}

const OFFLINE = "Couldn't download it. Check the connection."
/** The whole download, both tries: a stalled server ends as a short error. */
export const DOWNLOAD_TIMEOUT_MS = 90_000

/** Fetch the manifest's .gbl and check it. A wrong size or hash is fetched
 *  once more past the browser's cache: a file republished under the same name
 *  may still be cached. `signal` rejects with its AbortError; a timeout or a
 *  dropped connection with a DownloadError. */
export async function downloadFirmware(m: FirmwareManifest, opts: { fetch?: Fetch; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<DownloadedFirmware> {
  const ac = new AbortController()
  const stop = () => ac.abort()
  if (opts.signal?.aborted) ac.abort()
  opts.signal?.addEventListener('abort', stop)
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; ac.abort() }, opts.timeoutMs ?? DOWNLOAD_TIMEOUT_MS)
  const get = async (cache: RequestCache) => {
    try {
      if (ac.signal.aborted) throw new DOMException('Aborted', 'AbortError')
      const res = await (opts.fetch ?? fetch)(m.url, { cache, signal: ac.signal })
      if (!res.ok) throw new DownloadError(`Couldn't download it (HTTP ${res.status}).`)
      // Inside the try: the body can fail half way (connection dropped).
      return new Uint8Array(await res.arrayBuffer())
    } catch (e) {
      if (e instanceof DownloadError) throw e
      if (timedOut) throw new DownloadError(OFFLINE)
      if ((e as Error).name === 'AbortError' && opts.signal?.aborted) throw e
      throw new DownloadError(OFFLINE)
    }
  }
  let bytes: Uint8Array
  let info: GblInfo
  try {
    bytes = await get('default')
    try {
      info = await checkDownload(m, bytes)
    } catch (e) {
      if (!(e instanceof DownloadError) || !/wrong size|checksum/.test(e.message)) throw e
      bytes = await get('reload')
      info = await checkDownload(m, bytes)
    }
  } finally {
    clearTimeout(timer)
    opts.signal?.removeEventListener('abort', stop)
  }
  return { name: m.file, bytes, info, modified: Date.now(), ...(m.date ? { released: m.date } : {}), ...(m.sim ? { sim: true } : {}) }
}
