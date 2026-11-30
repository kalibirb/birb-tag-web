/**
 * The leaderboard opt-out (lib/optout.ts): the tag ID the Pass tab shows, in
 * the order the event beacon and the Pass log write an address, and the
 * email it goes in.
 * node --experimental-strip-types src/lib/optout.test.ts
 */
import { readFileSync } from 'node:fs'
import { OPT_OUT_EMAIL, OPT_OUT_SUBJECT, optOutMailto, tagIdText } from './optout.ts'
import { crc32, parseMetEntry, parseMetKeyReply } from './protocol.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}
const throws = (label: string, fn: () => unknown, re: RegExp) => {
  let msg = ''
  try { fn() } catch (e) { msg = (e as Error).message }
  check(label, re.test(msg), true)
  if (!re.test(msg)) console.log(`         threw: ${msg || '(nothing)'}`)
}

/** A made-up tag's address, least significant byte first, as the radio holds it. */
const held = [0xd7, 0x24, 0x0b, 0x14, 0x2e, 0x84]
const ID = '84:2E:14:0B:24:D7'

console.log('the tag ID')
const pub = [0x02, ...Array.from({ length: 32 }, (_, k) => k + 1)]
const key = parseMetKeyReply(Uint8Array.from([0x12, 1, 0, ...held, ...pub, 0]))
check('from MET_KEY: most significant first, colons, upper case', tagIdText(key.addr), ID)
check('...MET_KEY\'s bytes left as they were', Array.from(key.addr), held)
/** A Pass log entry (live-spec 2.20) heard from that address. */
const entry = (() => {
  const n = new TextEncoder().encode('Robin'), len = 32 + n.length
  const b = new Uint8Array(len), v = new DataView(b.buffer)
  b[0] = 0xa5; b[1] = len; b.set(held, 12); b[26] = n.length; b.set(n, 27)
  v.setUint32(len - 4, crc32(b.subarray(0, len - 4)), true)
  return b
})()
check('...the order a Pass log shows another tag\'s address in', parseMetEntry(entry).entry.addr, ID)
check('small bytes keep their 0', tagIdText(Uint8Array.of(0, 1, 2, 0x0a, 0xb0, 0xff)), 'FF:B0:0A:02:01:00')
throws('six bytes only', () => tagIdText(new Uint8Array(5)), /6 bytes/)

console.log('the email')
const mail = optOutMailto(ID, 'Robin')
const params = (m: string) => new URLSearchParams(m.slice(m.indexOf('?') + 1))
check('to, subject, then body', mail.startsWith(`mailto:${OPT_OUT_EMAIL}?subject=Leaderboard%20opt-out&body=`), true)
check('encoded: no space, line break or # as they are, one &, CRLFs as %0D%0A',
  [/[\s#]/.test(mail), mail.split('&').length, mail.includes('%0D%0A')], [false, 2, true])
check('its subject and body', [params(mail).get('subject'), params(mail).get('body')],
  [OPT_OUT_SUBJECT, `Please take my tag off the leaderboard.\r\n\r\nTag ID: ${ID}\r\nName: Robin`])
check('no name: no Name line', params(optOutMailto(ID, null)).get('body'), `Please take my tag off the leaderboard.\r\n\r\nTag ID: ${ID}`)
check('a name that could break the link stays in the body', [params(optOutMailto(ID, 'a&b=c#d?e')).get('body')?.endsWith('Name: a&b=c#d?e'),
  optOutMailto(ID, 'a&b=c#d?e').split('&').length], [true, 2])

console.log('the leaderboard\'s page')
const page = readFileSync(new URL('../../leaderboard/index.html', import.meta.url), 'utf8')
check('the same address and subject', page.includes(`href="mailto:${OPT_OUT_EMAIL}?subject=${encodeURIComponent(OPT_OUT_SUBJECT)}"`), true)

console.log(fail ? `\n${fail} FAILED` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
