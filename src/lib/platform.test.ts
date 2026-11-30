/**
 * Which device the page is on (lib/platform.ts): isIOS over real browsers'
 * user agents, the Bluefy pop-up's name for the device, and the link it copies.
 * node --experimental-strip-types src/lib/platform.test.ts
 */
import { bluefyLink, iosDevice, isIOS, type NavLike } from './platform.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}

/* navigator.userAgent, .platform and .maxTouchPoints as each browser reports them. */
const AGENTS: Record<string, NavLike & { ios: boolean; device: string | null }> = {
  'iPhone Safari': {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
    platform: 'iPhone', maxTouchPoints: 5, ios: true, device: 'iPhone',
  },
  'iPad Safari, the desktop site (iPadOS default: says Mac)': {
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15',
    platform: 'MacIntel', maxTouchPoints: 5, ios: true, device: 'iPad',
  },
  'iPad Safari, the mobile site': {
    userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
    platform: 'iPad', maxTouchPoints: 5, ios: true, device: 'iPad',
  },
  'Chrome on iPhone (CriOS)': {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/141.0.7390.96 Mobile/15E148 Safari/604.1',
    platform: 'iPhone', maxTouchPoints: 5, ios: true, device: 'iPhone',
  },
  'Firefox on iPhone (FxiOS)': {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/143.0 Mobile/15E148 Safari/605.1.15',
    platform: 'iPhone', maxTouchPoints: 5, ios: true, device: 'iPhone',
  },
  'Bluefy on iPhone': {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Bluefy',
    platform: 'iPhone', maxTouchPoints: 5, ios: true, device: 'iPhone',
  },
  'Chrome on Android': {
    userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
    platform: 'Linux armv81', maxTouchPoints: 5, ios: false, device: null,
  },
  'Safari on a Mac': {
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
    platform: 'MacIntel', maxTouchPoints: 0, ios: false, device: null,
  },
  'Chrome on a Mac': {
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
    platform: 'MacIntel', maxTouchPoints: 0, ios: false, device: null,
  },
  'Edge on Windows, a touch screen': {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0',
    platform: 'Win32', maxTouchPoints: 10, ios: false, device: null,
  },
}

console.log('1. isIOS: an iPhone or iPad, whatever the browser')
for (const [name, a] of Object.entries(AGENTS)) check(name, isIOS(a), a.ios)
{ // No navigator at all (an older Node, some workers): hide Node's own.
  const own = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { value: undefined, configurable: true })
  try {
    check('no navigator (an older Node, a worker): not iOS', isIOS(), false)
    check('no navigator: no device name', iosDevice(), null)
  } finally {
    if (own) Object.defineProperty(globalThis, 'navigator', own)
    else delete (globalThis as { navigator?: unknown }).navigator
  }
}
check('nothing known about it: not iOS', isIOS({}), false)
check("Node's own navigator (platform MacIntel on a Mac, no touch): not iOS", isIOS(), false)
check('an iPod touch', isIOS({ userAgent: 'Mozilla/5.0 (iPod touch; CPU iPhone OS 15_8 like Mac OS X) AppleWebKit/605.1.15' }), true)

console.log('\n2. iosDevice: what the Bluefy pop-up calls it')
for (const [name, a] of Object.entries(AGENTS)) check(name, iosDevice(a), a.device)

console.log('\n3. bluefyLink: the page as it is, its #tag too')
check('a tag link keeps its tag', bluefyLink('https://birbtag.com/#BirBTag0B24D7'), 'https://birbtag.com/#BirBTag0B24D7')
check('a name its owner chose', bluefyLink('https://birbtag.com/#Kitchen'), 'https://birbtag.com/#Kitchen')
check('%-encoding left as it is', bluefyLink('https://birbtag.com/#Front%2Ddoor'), 'https://birbtag.com/#Front%2Ddoor')
check('no tag: the page alone', bluefyLink('https://birbtag.com/'), 'https://birbtag.com/')
check('a bare # names nothing: dropped', bluefyLink('https://birbtag.com/#'), 'https://birbtag.com/')
check('another folder and index.html stay', bluefyLink('https://example.org/birb/index.html#Kitchen'), 'https://example.org/birb/index.html#Kitchen')
check('dev: ?ios dropped, other flags and the tag kept',
  bluefyLink('https://192.168.1.20:5173/?sim=1&ios=1#Kitchen', ['ios']), 'https://192.168.1.20:5173/?sim=1#Kitchen')
check('dev: ?ios alone dropped, no stray ?', bluefyLink('https://localhost:5173/?ios=1#Kitchen', ['ios']), 'https://localhost:5173/#Kitchen')
check('a query untouched when nothing is dropped', bluefyLink('https://birbtag.com/?a=b%20c#Kitchen', ['ios']), 'https://birbtag.com/?a=b%20c#Kitchen')
check('release builds drop nothing', bluefyLink('https://birbtag.com/?ios=1#Kitchen'), 'https://birbtag.com/?ios=1#Kitchen')
check('not a URL: as it was', bluefyLink('not a url'), 'not a url')

console.log(fail ? `\n${fail} FAILED` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
