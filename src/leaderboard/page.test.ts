/**
 * The birb mark on the leaderboard and Tag Wiki pages is in their HTML, not
 * from a shared module, so each page's script stays its own (scripts/check-build.mjs):
 * this keeps it the same as the app's (src/components/icons.tsx BirbMark).
 *
 * Run: node --experimental-strip-types src/leaderboard/page.test.ts
 */
import { readFileSync } from 'node:fs'
import { BIRB_MARK } from '../lib/bootscreen.ts'

let fail = 0
const check = (label: string, ok: boolean, detail = '') => {
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok || !detail ? '' : ` -- ${detail}`}`)
}

const PX: Record<string, string> = { w: 'var(--paper)', k: 'var(--ink)', r: 'var(--accent)', y: 'var(--sun)' }
const want = ['<rect width="12" height="12" fill="var(--ink)"/>',
  ...BIRB_MARK.flatMap((row, y) => [...row].flatMap((c, x) =>
    PX[c] ? [`<rect x="${x}" y="${y}" width="1" height="1" fill="${PX[c]}"/>`] : []))].join('')

for (const [name, path] of [['leaderboard', '../../leaderboard/index.html'], ['wiki', '../../wiki/index.html']]) {
  const html = readFileSync(new URL(path, import.meta.url), 'utf8')
  const svg = html.match(/<svg viewBox="0 0 12 12"[^>]*>([\s\S]*?)<\/svg>/)
  console.log(`The ${name} page's birb mark`)
  check('the page has the mark as an inline svg', svg !== null)
  if (svg) {
    check('its pixels are BIRB_MARK\'s, in the theme\'s inks', svg[1] === want, 'regenerate it from src/lib/bootscreen.ts')
    check('it is sized and shadowed as the app header\'s', /class="h-8 w-8 shrink-0 shadow-red sm:h-9 sm:w-9"/.test(svg[0]))
  }
  check('no favicon image stands in for it', !/<img[^>]+favicon\.svg/.test(html))
}

console.log(fail ? `${fail} FAILED` : 'ALL TESTS PASSED')
process.exit(fail ? 1 : 0)
