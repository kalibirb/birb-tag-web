/**
 * The dev server's LAN guard (tools/dev-guard.ts): this computer gets
 * everything; another device gets the app but never a *.local.json file, a
 * CSV, .env or dotfiles, keys, the TLS key, or a passphrase file, however the
 * URL is spelled.
 * node --experimental-strip-types tools/dev-guard.test.ts
 */
import { devRequestAllowed, isLoopback, refusedToLan } from './dev-guard.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}

const ROOT = '/home/dev/birb-tag-web'
const LOOP = ['127.0.0.1', '::1', '::ffff:127.0.0.1', '127.1.2.3', '::FFFF:127.0.0.1']
const LAN = ['10.20.30.40', '192.168.1.20', 'fe80::1', '::ffff:192.168.1.20', '::ffff:10.0.0.1', '', undefined,
  '127.example', '1127.0.0.1', '::ffff:127.0.0.1.evil', '::2']

console.log('Loopback')
for (const a of LOOP) check(`${a} is loopback`, isLoopback(a), true)
for (const a of LAN) check(`${JSON.stringify(a)} is not`, isLoopback(a), false)

/** URLs the app needs from a phone: allowed to everyone. */
const OK = [
  '/', '/index.html', '/?sim=1', '/?sim=0#x', '/src/main.tsx', '/src/main.tsx?t=1712345678',
  '/src/App.tsx', '/src/index.css', '/src/index.css?direct', '/src/lib/protocol.ts', '/src/lib/gbl.ts?import',
  '/src/panes/Device.tsx', '/src/components/Firmware.tsx', '/src/sim/flag.ts', '/src/devices/x.ts',
  '/src/developer.ts', '/assets/index-abc.js', '/assets', '/@vite/client', '/@vite/env', '/@react-refresh',
  '/@id/__x00__react/jsx-runtime', '/node_modules/.vite/deps/react.js?v=1a2b3c4d',
  '/node_modules/.vite/deps/react-dom_client.js?v=1a2b3c4d', '/node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2',
  '/@fs/' + ROOT.slice(1) + '/node_modules/@opendisplay/epaper-dithering/dist/index.js?v=1',
  '/@fs' + ROOT + '/node_modules/@opendisplay/epaper-dithering/pkg/x_bg.wasm?import',
  '/examples/bird.png', '/favicon.svg', '/og.png', '/icon-192.png', '/src/assets/logo.svg?import',
  '/src/lib/live.ts?import&t=1', '/a+b.js', '/x/../src/main.tsx',
  // the public leaderboard: its page, its code and its file
  '/leaderboard/', '/leaderboard/index.html', '/leaderboard.json', '/src/leaderboard/main.tsx', '/src/lib/leaderboard.ts?import',
]
/** URLs that must be refused to the LAN. */
const SECRET = [
  // a git-ignored secret file, plain and every spelling
  '/secret.local.json', '/secret.local.json?import', '/secret.local.json?raw', '/secret.local.json?url',
  '/SECRET.LOCAL.JSON', '/Secret.Local.Json?import', '/secret.local.json#x',
  '/%C5%BFecret.local.json', '/%C5%BFecret.local.json?import', '/ſecret.local.json',
  '/secret.local.j%C5%BFon', '/%C5%BFECRET.LOCAL.JSON', '/%c5%bfecret.local.json',
  '/%25C5%25BFecret.local.json', '/%2525C5%2525BFecret.local.json',
  '/@fs' + ROOT + '/%C5%BFecret.local.json', '/@fs' + ROOT + '/%C5%BFecret.local.json?import',
  '/@fs' + ROOT + '/secret.local.json', '/@fs' + ROOT.toUpperCase() + '/SECRET.LOCAL.JSON?import',
  '/%73ecret.local.json', '/%2573ecret.local.json', '/secret%2Elocal.json', '/secret%2elocal%2ejson',
  '/./secret.local.json', '//secret.local.json', '/x/../secret.local.json', '\\secret.local.json',
  '/%5Csecret.local.json', '/x%5C..%5Csecret.local.json', '/secret.local.json%00', '/secret.local.json%20',
  '/ｓｅｃｒｅｔ.local.json', '/%EF%BD%93ecret.local.json', '/secret.ｌｏｃａｌ.json',
  '/se%E2%80%8Bcret.local.json', '/secret.local.json%E2%80%8B',
  '/@id/secret.local.json', '/@id/__x00__/secret.local.json',
  '/x?file=secret.local.json', '/?f=x.local.json',
  // undecodable or never settling
  '/se%ZZcret.local.json', '/%', '/%E2%82', `/${'%25'.repeat(1)}${'25'.repeat(20)}41`,
  // .env, dotfiles, *.local, keys, passphrase files, editor launch
  '/.env.development', '/.ENV.development', '/.env', '/.env.local', '/.env.development.local', '/@fs' + ROOT + '/.env.development',
  '/.git/config', '/.git/HEAD', '/.gitignore', '/.DS_Store', '/.oxlintrc.json', '/.ssh/id_rsa', '/.npmrc', '/.well-known/x',
  '/node_modules/.vite/basic-ssl/_cert.pem', '/node_modules/.vite/basic-ssl/_CERT.PEM', '/node_modules/.vite/basic-ssl/',
  '/key.pem', '/server.KEY', '/cert.crt', '/x.p12', '/settings.local', '/notes.local.md', '/x.local.json',
  '/@fs/home/dev/.my-passphrase', '/@fs/home/dev/.my-pa%C5%BF%C5%BFphrase', '/~/.my-passphrase',
  '/passphrase.txt', '/__open-in-editor?file=src/main.tsx', '/__OPEN-IN-EDITOR?file=x',
  // CSV logs (the event beacon's hold Bluetooth addresses)
  '/birb-beacon-log-20261011-201500.csv', '/birb-beacon-log.txt', '/log.CSV', '/@fs/home/dev/x.csv?raw',
  // control characters
  '/src/main.tsx%0A', '/src/main.tsx%09', '/src/main.tsx%7F', '/src/main\u0000.tsx', '/src/main.tsx\r\n',
  // any non-ASCII at all
  '/caf%C3%A9.png', '/src/main.tsx?x=%C3%A9', '/%E2%80%AE',
]

console.log('\nThe app: allowed to this computer and to the LAN')
for (const u of OK) {
  check(`LAN gets ${u}`, devRequestAllowed('192.168.1.20', u), true)
  check(`  ...and ::ffff:10.0.0.1 too`, devRequestAllowed('::ffff:10.0.0.1', u), true)
  check(`  ...and loopback`, LOOP.every((a) => devRequestAllowed(a, u)), true)
}

console.log('\nSecrets: refused to the LAN, never to this computer')
for (const u of SECRET) {
  check(`LAN refused ${JSON.stringify(u)}`, refusedToLan(u), true)
  check('  ...for every non-loopback address', LAN.every((a) => !devRequestAllowed(a, u)), true)
  check('  ...loopback still gets it', LOOP.every((a) => devRequestAllowed(a, u)), true)
}

console.log('\nNo URL at all')
check('LAN with no URL: "" is the root', devRequestAllowed('10.0.0.2', undefined), true)
check('no address at all counts as LAN', devRequestAllowed(undefined, '/secret.local.json'), false)

console.log(fail ? `\n${fail} FAILED` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
