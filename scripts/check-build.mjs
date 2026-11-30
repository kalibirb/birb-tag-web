// Checks a finished build before it is served (CI runs it after the build):
//   npm run check:build [-- dist]       VERBOSE=1 lists every check, --table the caching
//
//  - Nothing that must not ship: source maps, the simulator, issuer or
//    leaderboard-builder code, dotfiles (.build-rev aside), *.local.json and
//    other *.local files, keys, .env, .birb design files, PEM private keys,
//    device configs, beacon logs, firmware files.
//  - Every assets/ file has a content hash (it is cached for a year); every
//    .br/.zst/.gz belongs to a file; every local file each page loads is there.
//  - docker/Caddyfile against the build: braces, tab indents, no access logs;
//    the Cache-Control for every file (and the firmware folder), worked out
//    from its matchers: exactly one, and the right one; hidden files are 404s;
//    the security headers reach error pages; the CSP allows every page. The
//    Dockerfile copies the build where the Caddyfile serves it.
//  - The licence files in the build are the repo's.
//  - The event leaderboard: its page, and a leaderboard.json (in public/ and in
//    the build) that is well formed, with no default names and nothing like a
//    Bluetooth address in it (src/lib/leaderboard.ts).
//  - The Tag Wiki: its page whole (its articles in it, every link going
//    somewhere in the build or on the page, nothing loaded from elsewhere)
//    and its downloads (tools/wiki.ts).
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { boardTextProblems } from '../src/lib/leaderboard.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dist = process.argv[2] && !process.argv[2].startsWith('--') ? resolve(process.argv[2]) : join(root, 'dist')
const read = (p) => readFileSync(join(root, p), 'utf8')
const CADDYFILE = 'docker/Caddyfile'

let fails = 0
const check = (label, ok, detail = '') => {
  if (!ok) fails++
  if (!ok || process.env.VERBOSE) console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok || !detail ? '' : ` -- ${detail}`}`)
}
/** A check whose parsing may throw: a throw is a FAIL, not a crash. */
const attempt = (label, fn) => { try { return fn() } catch (e) { check(label, false, e.message) } }

if (!existsSync(join(dist, 'index.html'))) {
  console.log(`  [FAIL] no build at ${dist} (npm run build first)`)
  process.exit(1)
}
console.log(`check ${relative(process.cwd(), dist) || '.'}`)

function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) yield* walk(p)
    else yield relative(dist, p).split('\\').join('/')
  }
}
const all = [...walk(dist)]
const COMPRESSED = /\.(br|zst|gz)$/
const built = all.filter((f) => !COMPRESSED.test(f))
const files = built.filter((f) => f !== '.build-rev')

// ------------------------------------------------------------- what must not ship

/** Text files only: compressed copies, images and fonts aside. */
const textFiles = all.filter((f) => !/\.(br|zst|gz|png|webp|jpg|avif|ico|woff2?)$/i.test(f))
const texts = new Map(textFiles.map((f) => [f, readFileSync(join(dist, f), 'latin1')]))
const found = (re) => [...texts].filter(([, t]) => re.test(t)).map(([f]) => f)
const none = (label, re) => { const hit = found(re); check(label, hit.length === 0, hit.slice(0, 5).join(' ')) }
none('no issuer code', /birb-issuer|IssuerCard|pkcs8|BIRB-CERT1|PBKDF2|Issue a certificate/i)
none('no leaderboard-builder code', /birb-leaderboard|LeaderboardCard|birb_beacon|first_seen|first_unix/i)
// The demo tag is in it (src/sim, met-demo.ts), in chunks of its own; the full simulator never.
none('no full simulator', /BIRB-SP1|bg22-sim|birb\.sim\.v1|birb\.sim\.issuer|BIRB-KEYTEST|Test firmware \(\.gbl\)|Pass issuer built in|Certify with the sim|Replace with a brand-new tag/)
check('the demo tag is in it', found(/Try a demo tag/).length > 0)
const SIM_FILE = /^assets\/sim(-advanced)?-[A-Za-z0-9_-]{8}\.js$/
const strays = found(/A Pass tag walks by|Pull batteries|End demo|RTT log/).filter((f) => !SIM_FILE.test(f))
check('the simulator only in its own chunks', strays.length === 0 && files.some((f) => SIM_FILE.test(f)), strays.slice(0, 5).join(' '))
none('no source map links', /sourceMappingURL=/)
none('no PEM private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/)
// As .gitignore: device configs (Wi-Fi keys), beacon logs (Bluetooth addresses), firmware.
const PRIVATE_NAME = /\.(map|local|pem|key|p12|pfx|env|birb|gbl)$|\.local\.|(^|\/)(birb-issuer|id_(rsa|ed25519))|passphrase|(^|\/)birb-config-[^/]*\.bin$|(^|\/)birb-beacon-log[^/]*\.csv$|^firmware\//i
const unexpected = all.filter((f) => f !== '.build-rev' && (f.split('/').some((p) => p.startsWith('.'))
  || PRIVATE_NAME.test(f.replace(COMPRESSED, ''))))
check('no source maps, dotfiles (but .build-rev), *.local*, keys, .env, .birb, device configs, beacon logs or firmware', unexpected.length === 0, unexpected.slice(0, 8).join(' '))
if (all.includes('.build-rev')) check('.build-rev is a commit', /^[0-9a-f]{40}(-dirty)?\n$/.test(readFileSync(join(dist, '.build-rev'), 'utf8')))

// Everything in assets/ is cached for a year: it must carry a content hash.
const unhashed = all.filter((f) => f.startsWith('assets/') && !/-[A-Za-z0-9_-]{8}\.[a-z0-9]+(\.(br|zst|gz))?$/.test(f))
check('every assets/ file has a content hash', unhashed.length === 0, unhashed.slice(0, 5).join(' '))
const orphans = all.filter((f) => COMPRESSED.test(f) && !all.includes(f.replace(COMPRESSED, '')))
check('every .br/.zst/.gz belongs to a file', orphans.length === 0, orphans.slice(0, 5).join(' '))

const PAGES = ['index.html', 'leaderboard/index.html', 'wiki/index.html']
for (const page of PAGES) {
  if (!existsSync(join(dist, page))) { check(`${page} is there`, false); continue }
  const html = readFileSync(join(dist, page), 'utf8')
  const missing = [...html.matchAll(/(?:src|href)="(\.\.?\/[^"]+)"/g)].map((m) => m[1])
    .filter((u) => !existsSync(join(dist, dirname(page), decodeURIComponent(u.split(/[?#]/)[0]))))
  check(`${page}: every local file it loads is there`, missing.length === 0, missing.join(' '))
}
for (const name of ['sw.js', 'manifest.webmanifest', 'favicon.svg', 'og.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png',
  'apple-touch-icon.png', 'LICENSE.txt', 'THIRD-PARTY-NOTICES.txt', 'licenses.md', 'leaderboard.json', 'examples/index.json'])
  check(`build has ${name}`, files.includes(name))

// ------------------------------------------------------------- licences

const same = (a, b) => existsSync(a) && existsSync(b) && readFileSync(a, 'utf8') === readFileSync(b, 'utf8')
check('public/LICENSE.txt = LICENSE', same(join(root, 'public/LICENSE.txt'), join(root, 'LICENSE')))
check('public/THIRD-PARTY-NOTICES.txt = THIRD-PARTY-NOTICES.md', same(join(root, 'public/THIRD-PARTY-NOTICES.txt'), join(root, 'THIRD-PARTY-NOTICES.md')))
check('build: LICENSE.txt = LICENSE', same(join(dist, 'LICENSE.txt'), join(root, 'LICENSE')))
check('build: THIRD-PARTY-NOTICES.txt = THIRD-PARTY-NOTICES.md', same(join(dist, 'THIRD-PARTY-NOTICES.txt'), join(root, 'THIRD-PARTY-NOTICES.md')))

// ------------------------------------------------------------- docker/Caddyfile

const IMMUTABLE = 'public, max-age=31536000, immutable'
const NO_CACHE = 'no-cache'
/** The page, sw.js and the lists: revalidated, and never rewritten on the way. */
const FRESH = 'no-cache, no-transform'
const SHORT = 'public, max-age=3600, stale-while-revalidate=86400, stale-if-error=604800'
const SRC_ARCHIVE = /^birb-tag-firmware-v[^/]+-src\.tar\.gz$/

/** A name the Caddyfile's hide lines cover, in any folder (the firmware's: all but .map, .birb, .gbl and the device files). */
const HIDDEN_ANYWHERE = /^\.|\.(local|pem|key|p12|pfx)$|\.local\./
const HIDDEN_IN_APP = /\.(map|birb|gbl)$|^birb-config-|^birb-beacon-log/

/** What each path should get. `rel` has no leading slash ('' = the page). */
function expected(rel) {
  const segs = rel.split('/')
  if (segs.some((p) => HIDDEN_ANYWHERE.test(p))) return '404'
  if (rel.startsWith('firmware/')) {
    const name = rel.slice('firmware/'.length)
    if (name === 'manifest.json') return NO_CACHE
    if (/^[^/]+\.gbl$/.test(name) || SRC_ARCHIVE.test(name)) return IMMUTABLE
    return '404'
  }
  if (segs.some((p) => HIDDEN_IN_APP.test(p))) return '404'
  if (rel.startsWith('assets/')) return IMMUTABLE
  if (['', 'index.html', 'sw.js', 'manifest.webmanifest', 'examples/index.json'].includes(rel)) return FRESH
  if (/\.(png|webp|svg|ico|jpg|avif)$/.test(rel)) return SHORT
  return NO_CACHE
}
/** The Content-Type Caddy must set itself (Go and a bare image may not know these). */
function expectedType(rel) {
  if (rel.startsWith('firmware/')) return /\.gbl$/.test(rel) ? 'application/octet-stream' : SRC_ARCHIVE.test(rel.slice(9)) ? 'application/gzip' : null
  if (rel.endsWith('.webmanifest')) return 'application/manifest+json'
  if (rel.endsWith('.woff2')) return 'font/woff2'
  if (rel.endsWith('.woff')) return 'font/woff'
  if (/\.(txt|md)$/.test(rel)) return 'text/plain; charset=utf-8'
  return null
}

const braceDelta = (line) => {
  let d = 0, q = false
  for (const ch of line) {
    if (ch === '"') q = !q
    else if (!q && ch === '{') d++
    else if (!q && ch === '}') d--
  }
  return d
}
/** The file as a tree: { text, children } (children null for a plain line). Comments dropped. */
function tree(src, name) {
  const top = { text: '', children: [] }, stack = [top]
  for (const raw of src.split('\n')) {
    const t = raw.trim()
    if (!t || t.startsWith('#')) continue
    if (t === '}') {
      if (stack.length < 2) throw new Error(`${name}: a } too many`)
      stack.pop()
      continue
    }
    if (t.endsWith('{') && braceDelta(t) === 1) {
      const n = { text: t.slice(0, -1).trim(), children: [] }
      stack.at(-1).children.push(n)
      stack.push(n)
      continue
    }
    if (braceDelta(t) !== 0) throw new Error(`${name}: braces not simulated: ${t}`)
    stack.at(-1).children.push({ text: t, children: null })
  }
  if (stack.length !== 1) throw new Error(`${name}: ${stack.length - 1} block(s) not closed`)
  return top.children
}
/** Every node, at any depth. */
const every = (nodes) => nodes.flatMap((n) => [n, ...(n.children ? every(n.children) : [])])

const caddySrc = read(CADDYFILE)
{
  let depth = 0, ok = true, inQuote = false
  for (const line of caddySrc.split('\n')) {
    if (/^ +\S/.test(line)) check(`${CADDYFILE}: tabs, not spaces, indent`, false, JSON.stringify(line))
    if (line.trimStart().startsWith('#')) continue
    for (const ch of line) {
      if (ch === '"') inQuote = !inQuote
      else if (!inQuote && ch === '{') depth++
      else if (!inQuote && ch === '}') { depth--; if (depth < 0) ok = false }
    }
    if (inQuote) { check(`${CADDYFILE}: quotes close on their line`, false, line); inQuote = false }
  }
  check(`${CADDYFILE}: braces balance`, ok && depth === 0, `depth ${depth}`)
}
const top = attempt(`${CADDYFILE}: parses`, () => tree(caddySrc, CADDYFILE)) ?? []
const logs = every(top).filter((n) => /^log(\s|$)/.test(n.text))
check(`${CADDYFILE}: no access logs (no log directive)`, logs.length === 0, logs.map((n) => n.text).join('; '))
const sites = top.filter((n) => n.children && n.text !== '')
check(`${CADDYFILE}: one site, at {$SITE_ADDRESS::80}`, sites.length === 1 && sites[0].text === '{$SITE_ADDRESS::80}', sites.map((n) => n.text).join(', '))
const appCf = sites[0]?.children ?? []
check(`${CADDYFILE}: no imports (one file)`, !every(appCf).some((n) => n.text.startsWith('import ')))

/** Caddy's path matcher: exact, prefix*, *suffix, *contains*, else a glob (* stays within a segment); case-insensitive. */
function pathMatch(pattern, p) {
  const pat = pattern.toLowerCase(), s = p.toLowerCase()
  if (pat.startsWith('*') && pat.endsWith('*') && pat.length > 1) return s.includes(pat.slice(1, -1))
  if (pat.startsWith('*')) return s.endsWith(pat.slice(1))
  if (pat.endsWith('*')) return s.startsWith(pat.slice(0, -1))
  return glob(pat).test(s)
}
/** path.Match / filepath.Match: * and ? never cross a slash. */
function glob(pattern) {
  if (/[[\]\\]/.test(pattern)) throw new Error(`glob not simulated: ${pattern}`)
  return new RegExp('^' + pattern.split('').map((c) => c === '*' ? '[^/]*' : c === '?' ? '[^/]' : c.replace(/[.+^${}()|]/g, '\\$&')).join('') + '$')
}

/** The matchers, header ops, `error` lines, roots and hidden names of one handle block. */
function routeOf(node) {
  if (!node) throw new Error('route block missing')
  const matchers = {}, ops = [], errors = [], hide = [], fileServer = [], roots = []
  const cond = (t) => {
    const m = /^(not )?path (.+)$/.exec(t)
    if (!m) throw new Error(`matcher not simulated: ${t}`)
    return { not: !!m[1], paths: m[2].split(/\s+/) }
  }
  const op = (matcher, l) => {
    const h = /^([?>-]?)([\w-]+)(?: "([^"]*)")?$/.exec(l)
    if (!h) throw new Error(`header line not simulated: ${l}`)
    ops.push({ matcher, mode: h[1], field: h[2], value: h[3] })
  }
  for (const n of node.children) {
    let m
    if ((m = /^@(\w+)$/.exec(n.text)) && n.children) matchers[m[1]] = n.children.map((c) => cond(c.text))
    else if ((m = /^@(\w+) (.+)$/.exec(n.text))) matchers[m[1]] = [cond(m[2])]
    else if ((m = /^header(?: @(\w+))?$/.exec(n.text)) && n.children) for (const c of n.children) op(m[1] ?? null, c.text)
    else if ((m = /^header(?: @(\w+))? (.+)$/.exec(n.text))) op(m[1] ?? null, m[2])
    else if ((m = /^error @(\w+) (\d+)$/.exec(n.text))) errors.push({ matcher: m[1], status: m[2] })
    else if (n.text.startsWith('root ')) roots.push(n.text)
    else if (n.text === 'file_server' && n.children) for (const c of n.children) {
      fileServer.push(c.text)
      if (c.text.startsWith('hide ')) hide.push(...c.text.slice(5).split(/\s+/))
    }
  }
  const matches = (name, p) => {
    if (name === null) return true
    const conds = matchers[name]
    if (!conds) throw new Error(`unknown matcher @${name}`)
    return conds.every((c) => c.paths.some((x) => pathMatch(x, p)) !== c.not)
  }
  // file_server's hide: a name without a slash hides every path segment it matches.
  const hidden = (p) => hide.some((h) => {
    if (h.includes('/')) throw new Error(`hide not simulated: ${h}`)
    return p.split('/').some((seg) => seg && glob(h).test(seg))
  })
  return { matches, ops, errors, hidden, fileServer, roots }
}

const app = attempt(`${CADDYFILE}: handle blocks parse`, () => ({
  fw: routeOf(appCf.find((n) => n.text === 'handle /firmware/*')),
  main: routeOf(appCf.find((n) => n.text === 'handle')),
}))
// Plain handle blocks only: Caddy sorts those by path, the catch-all last, as
// simulated here. How a handle_path sorts among them isn't simulated.
check(`${CADDYFILE}: handle blocks only (no handle_path)`, !every(appCf).some((n) => n.text.startsWith('handle_path')))
const errorsBlock = appCf.find((n) => n.text === 'handle_errors')?.children.map((n) => n.text) ?? []
check(`${CADDYFILE}: errors are no-store`, errorsBlock.includes('header Cache-Control "no-store"'))
check(`${CADDYFILE}: precompressed br zstd gzip`, !!app?.main.fileServer.includes('precompressed br zstd gzip'))
// /firmware/x is <root>/firmware/x: the firmware folder's parent, not the folder.
check(`${CADDYFILE}: firmware from /srv/birb (its firmware/ folder)`, JSON.stringify(app?.fw.roots) === JSON.stringify(['root * /srv/birb']), app?.fw.roots.join('; '))
check(`${CADDYFILE}: the app from /srv/birb/app`, JSON.stringify(app?.main.roots) === JSON.stringify(['root * /srv/birb/app']), app?.main.roots.join('; '))
const dockerfile = read('Dockerfile')
check('Dockerfile: the build to /srv/birb/app, the Caddyfile to /etc/caddy/', /^COPY --from=build \/app\/dist \/srv\/birb\/app$/m.test(dockerfile)
  && /^COPY docker\/Caddyfile \/etc\/caddy\/Caddyfile$/m.test(dockerfile))

/** Cache-Control (and Content-Type, if set) Caddy sends for /<rel>. */
function caddyHeaders(rel) {
  const block = rel.startsWith('firmware/') ? app.fw : app.main
  const p = '/' + rel
  if (block.hidden(p) || block.errors.some((e) => block.matches(e.matcher, p))) return { cc: ['404'], ct: [] }
  const cc = [], ct = []
  for (const op of block.ops.filter((o) => o.mode === '')) {
    if (!block.matches(op.matcher, p)) continue
    if (op.field === 'Cache-Control') cc.push(op.value)
    if (op.field === 'Content-Type') ct.push(op.value)
  }
  if (!cc.length) for (const op of block.ops.filter((o) => o.mode === '?' && o.field === 'Cache-Control')) {
    if (block.matches(op.matcher, p)) { cc.push(op.value); break }
  }
  return { cc, ct }
}

// The firmware folder is not in the build: try the names it may have. And a
// few that could appear later, or must stay hidden.
const extra = ['', 'firmware/manifest.json', 'firmware/birb-tag-v0.50.gbl', 'firmware/birb-tag-v0.50.1.gbl',
  'firmware/birb-tag-firmware-v0.50-src.tar.gz', 'firmware/birb-tag-firmware-v0.50.1-src.tar.gz',
  'firmware/notes.txt', 'firmware/.env', 'firmware/source.tar.gz', 'firmware/old/birb-tag-firmware-v0.46-src.tar.gz', 'firmware/old/birb-tag-v0.46.gbl',
  'firmware/birb-tag-firmware-v0.50-src.tar.gz.part', 'firmware/foo-src.tar.gz', 'firmware/', 'assets/hero-AbCd_-12.png', 'assets/logo-AbCd_-12.svg',
  'robots.txt', '.build-rev', '.env', '.git/config', 'assets/index-AbCd_-12.js.map', 'secret.local.json', 'leaderboard/', 'wiki/',
  'notes.local', 'notes.local.md', 'cert.p12', 'a.birb', 'birb-tag-v0.50.gbl', 'birb-config-2.9.bin', 'birb-beacon-log-1.csv',
  'firmware/secret.local.json', 'firmware/x.local.gbl', 'firmware/cert.p12.gbl']
const summary = new Map()
if (app) {
  for (const rel of [...new Set([...files, ...extra])]) {
    const want = expected(rel)
    const c = attempt(`${CADDYFILE}: /${rel} simulated`, () => caddyHeaders(rel))
    if (!c) continue
    check(`Caddy /${rel}: ${want}`, c.cc.length === 1 && c.cc[0] === want, c.cc.join(' | ') || 'none')
    const type = want === '404' ? null : expectedType(rel)
    if (type) check(`Caddy /${rel}: ${type}`, c.ct.length === 1 && c.ct[0] === type, c.ct.join(' | ') || 'none')
    const key = rel.startsWith('assets/') ? `assets/*${rel.slice(rel.lastIndexOf('.'))}`
      : rel.startsWith('firmware/') ? rel.replace(/v0\.50(\.1)?/, 'vX.Y') : rel || '(the page)'
    summary.set(key, want)
  }
}

// ------------------------------------------------------------- security headers and CSP

/** The site's own header block (no matcher): its fields, and whether Caddy would defer it. */
const secBlocks = appCf.filter((n) => n.text === 'header' && n.children)
const sec = Object.fromEntries(secBlocks.flatMap((b) => b.children.map((c) => /^([\w-]+) "([^"]*)"$/.exec(c.text)).filter(Boolean).map((m) => [m[1].toLowerCase(), m[2]])))
check(`${CADDYFILE}: one security header block`, secBlocks.length === 1, `${secBlocks.length}`)
check(`${CADDYFILE}: security headers reach 404s (no - ? > or defer in their block)`, !secBlocks.some((b) => b.children.some((c) => /^[?>-]|^defer$/.test(c.text))))
check(`${CADDYFILE}: Server removed on its own line`, appCf.some((n) => n.text === 'header -Server') && errorsBlock.includes('header -Server'))
for (const k of ['strict-transport-security', 'content-security-policy', 'permissions-policy', 'x-content-type-options', 'referrer-policy', 'x-frame-options', 'cross-origin-opener-policy'])
  check(`${CADDYFILE}: sends ${k}`, typeof sec[k] === 'string' && sec[k].length > 0)
const cspText = sec['content-security-policy'] ?? ''
const csp = Object.fromEntries(cspText.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]))
check('CSP: worker-src self', !!csp['worker-src']?.includes("'self'"))
check('CSP: manifest-src self', !!csp['manifest-src']?.includes("'self'"))
check('CSP: no unsafe-inline / unsafe-eval', !/'unsafe-inline'|'unsafe-eval'/.test(cspText))
const sha = (s) => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`
for (const page of files.filter((f) => f.endsWith('.html'))) {
  const html = readFileSync(join(dist, page), 'utf8')
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/\bsrc=/.test(m[1])) continue
    check(`${page}: inline <script> allowed by script-src`, !!csp['script-src']?.includes(sha(m[2])), `needs ${sha(m[2])}`)
  }
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g))
    check(`${page}: <style> allowed by style-src`, !!csp['style-src']?.includes(sha(m[1])), `needs ${sha(m[1])}`)
  for (const m of html.matchAll(/\sstyle="([^"]*)"/g))
    check(`${page}: style="" hashed in style-src`, !!csp['style-src']?.includes("'unsafe-hashes'") && csp['style-src'].includes(sha(m[1])), `needs ${sha(m[1])}`)
  // A link out (<a href>, the wiki's) loads nothing; anything else would.
  for (const m of html.matchAll(/<(\w+)\b[^>]*?\s(?:src|href)="(?:https?:)?\/\/([^/"]+)/g))
    if (m[1].toLowerCase() !== 'a' && m[2] !== 'birbtag.com') check(`${page}: loads nothing from another origin (${m[2]})`, false)   // its own: rel=canonical
  check(`${page}: no inline event handlers`, !/\son[a-z]+=/i.test(html))
}

// ------------------------------------------------------------- the leaderboard

// Its page shares the app's one stylesheet (src/styles.ts) and no script, so
// the app's first load is what it was (vite.config.ts noPreloadPolyfill).
const links = (page, rel) => existsSync(join(dist, page))
  ? [...readFileSync(join(dist, page), 'utf8').matchAll(new RegExp(`<link rel="${rel}"[^>]*\\shref="(?:\\.\\.?/)?([^"]+)"`, 'g'))].map((m) => m[1]) : []
check('index.html: one stylesheet', links('index.html', 'stylesheet').length === 1, links('index.html', 'stylesheet').join(' '))
check('leaderboard/index.html: the app\'s stylesheet', links('leaderboard/index.html', 'stylesheet').join(' ') === links('index.html', 'stylesheet').join(' '))
check('leaderboard/index.html: no chunk of the app\'s', links('leaderboard/index.html', 'modulepreload').length === 0, links('leaderboard/index.html', 'modulepreload').join(' '))
for (const [label, p] of [['public/leaderboard.json', join(root, 'public/leaderboard.json')], ['build: leaderboard.json', join(dist, 'leaderboard.json')]]) {
  if (!existsSync(p)) continue
  const bad = attempt(`${label}: parses`, () => boardTextProblems(readFileSync(p, 'utf8')))
  if (bad) check(`${label}: a leaderboard, with no default name and nothing like an address`, bad.length === 0, bad.slice(0, 3).join('; '))
}

// ------------------------------------------------------------- the Tag Wiki

// As the leaderboard's: the app's stylesheet and its own small script, no
// chunk of the app's. Its articles are in its HTML (tools/wiki.ts), so it is
// whole without the script.
const WIKI = 'wiki/index.html'
check(`${WIKI}: the app's stylesheet`, links(WIKI, 'stylesheet').join(' ') === links('index.html', 'stylesheet').join(' '))
check(`${WIKI}: no chunk of the app's`, links(WIKI, 'modulepreload').length === 0, links(WIKI, 'modulepreload').join(' '))
if (existsSync(join(dist, WIKI))) {
  const html = readFileSync(join(dist, WIKI), 'utf8')
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))
  const articles = [...html.matchAll(/<article id="([^"]+)"/g)].map((m) => m[1])
  check(`${WIKI}: its articles are in it`, articles.length > 0 && !html.includes('<!-- wiki:'), `${articles.length} articles`)
  check(`${WIKI}: one script, its own`, [...html.matchAll(/<script\b[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1]).every((s) => /^\.\.\/assets\/wiki-[\w-]{8}\.js$/.test(s))
    && (html.match(/<script\b/g) ?? []).length === 1)
  const bad = []
  for (const m of html.matchAll(/\s(href|src)="([^"]*)"/g)) {
    const [, attr, url] = m
    // Links out (an article's https:// or http://, mailto:) go elsewhere by design.
    if (/^https?:\/\//.test(url) ? attr === 'href' || url.startsWith('https://birbtag.com/') : /^mailto:/.test(url) && attr === 'href') continue
    if (url.startsWith('#')) { if (!ids.has(url.slice(1))) bad.push(url); continue }
    const u = new URL(url, 'https://birbtag.invalid/wiki/')
    let path = u.pathname.slice(1)
    try { path = decodeURIComponent(path) } catch { /* as written: then no such file */ }
    const file = path === '' || path.endsWith('/') ? `${path}index.html` : path
    if (u.host !== 'birbtag.invalid' || !existsSync(join(dist, file))) bad.push(url)
  }
  check(`${WIKI}: every link and file it names is in the build or on the page`, bad.length === 0, bad.join(' '))
  check(`${WIKI}: its downloads are there`, ['wiki/files/birb-tag-inks.gpl', 'wiki/files/birb-tag-canvas-184x360.png'].every((f) => files.includes(f)))
}

// ------------------------------------------------------------- report

if (process.env.VERBOSE || process.argv.includes('--table')) {
  console.log('\n  path                                          Cache-Control')
  for (const [k, v] of [...summary].sort()) console.log(`  ${k.padEnd(45)} ${v}`)
}
const size = files.reduce((n, f) => n + statSync(join(dist, f)).size, 0)
console.log(`  ${fails ? `${fails} FAILED` : 'all checks passed'} (${files.length} files, ${(size / 1024).toFixed(0)} KB)`)
process.exit(fails ? 1 : 0)
