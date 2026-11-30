/**
 * What the dev server (vite.config.ts) refuses to other devices on the LAN.
 *
 * `npm run dev` listens on the LAN so phones can test, but the project folder
 * can hold things for this computer only: *.local.json and other *.local
 * files (git-ignored), CSV logs (Bluetooth addresses), .env files, dotfiles,
 * keys and certificates, the dev TLS key (basic-ssl) and passphrase files.
 * A request from anywhere but loopback gets a 404 when its URL, decoded until
 * it stops changing:
 *   - has any non-ASCII or control character (macOS file names fold case and
 *     Unicode, so "ſ" can stand for "s"), or can't be decoded;
 *   - after NFKC and lower case, names any of the things above, in the path,
 *     the query or an /@fs/ path, with / or \ and with or without dot segments.
 *
 * Not covered: Vite's HMR websocket. It sends LAN clients error overlays (with
 * absolute paths) and update paths, but no file contents: the client
 * environment refuses `vite:invoke` fetchModule. An SSR environment, or a
 * plugin that serves modules over the websocket, would open a way around this
 * guard: close non-loopback upgrades then (server.httpServer 'upgrade').
 *
 * Outside src, so it never reaches the app bundle.
 * Tests: node --experimental-strip-types tools/dev-guard.test.ts
 */
import { posix } from 'node:path'

/** True for this computer: 127.0.0.0/8, ::1, and IPv4-mapped 127.x. */
export function isLoopback(addr: string | undefined): boolean {
  const a = (addr ?? '').toLowerCase()
  return a === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a) || /^::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a)
}

/** Lower-case needles: refused anywhere in the decoded URL. */
const NEEDLES = [
  'passphrase',                                // passphrase files of any name
  '.local.json',                               // *.local.json (git-ignored secrets)
  'birb-beacon',                               // the event beacon's logs (Bluetooth addresses)
  'basic-ssl',                                 // node_modules/.vite/basic-ssl: the dev TLS key
  '__open-in-editor',                          // Vite's "open this file on the host" endpoint
]
/** Refused file endings (path only). CSV: Bluetooth logs hold addresses. */
const ENDINGS = /\.(pem|crt|cer|key|p12|pfx|der|local|csv)$/
/** Dot segments allowed to the LAN: Vite's own dependency cache. */
const DOT_OK = new Set(['.vite'])

/** The URL decoded until it stops changing, or null if it can't be. */
function decodeFully(url: string): string | null {
  let s = url
  for (let i = 0; i < 16; i++) {
    let next: string
    try { next = decodeURIComponent(s) } catch { return null }
    if (next === s) return s
    s = next
  }
  return null                                  // still changing: refuse
}

/** True when a client that is not this computer must get a 404 for `url`. */
export function refusedToLan(url: string): boolean {
  const decoded = decodeFully(url)
  if (decoded === null) return true
  // Non-ASCII or control (incl. DEL): a file-system fold could reach anything.
  if (/[^\x20-\x7e]/.test(decoded)) return true
  const base = decoded.normalize('NFKC').toLowerCase().replace(/\\/g, '/')
  for (const t of [base, base.replace(/\+/g, ' ')]) {
    const path = posix.normalize(`/${t.split(/[?#]/)[0]}`)
    const segs = path.split('/').filter(Boolean)
    if (NEEDLES.some((n) => t.includes(n) || path.includes(n))) return true
    if (segs.some((s) => s.startsWith('.') && !DOT_OK.has(s))) return true
    if (segs.some((s) => ENDINGS.test(s) || /\.local\./.test(s) || s.startsWith('.env'))) return true
  }
  return false
}

/** The middleware's whole decision: may this client have this URL? */
export function devRequestAllowed(remoteAddress: string | undefined, url: string | undefined): boolean {
  return isLoopback(remoteAddress) || !refusedToLan(url ?? '')
}
