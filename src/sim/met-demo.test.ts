/**
 * met-demo.ts: met.ts's API for the public demo tag, with toy keys
 * (vite.config.ts swaps one for the other). It must carry none of the words
 * the release checks look for (scripts/check-build.mjs).
 *   node --experimental-strip-types src/sim/met-demo.test.ts
 */
import { readFileSync } from 'node:fs'
import * as full from './met.ts'
import * as demo from './met-demo.ts'

/* Type-level: met-demo.ts has every met.ts export, of the same type. */
const same: typeof full = demo
void same

let fail = 0
const check = (label: string, ok: boolean) => { if (!ok) fail++; console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`) }

check('the same exports as met.ts', JSON.stringify(Object.keys(full).sort()) === JSON.stringify(Object.keys(demo).sort()))
const issuer = await demo.simIssuer()
check('one issuer per page, 65 bytes', issuer === await demo.simIssuer() && issuer.pub.length === 65)
const robin = await demo.simNeighbour(issuer, { name: 'Robin', message: 'Hi' })
const a = demo.parseMetAdvert(robin.advert!)!
check('a tag that walks by: its advert parses', a.name === 'Robin' && a.message === 'Hi' && a.pub.length === 33 && a.cert.length === 64 && a.sig.length === 64)
check('...its certificate and signature check out', await demo.metCertOk(issuer.pub, 0, robin.addr, a) && await demo.metSigOk(0, robin.addr, a))
const fake = demo.parseMetAdvert(demo.simForgery(robin).advert!)!
check('a forgery: certificate fine, signature not', await demo.metCertOk(issuer.pub, 0, robin.addr, fake) && !await demo.metSigOk(0, robin.addr, fake))
check('another issuer refuses the certificate', !await demo.metCertOk((await demo.makeSimIssuer()).pub, 0, robin.addr, a))
const k = await demo.p256Generate()
check('a key pair works, as the tag checks it', await demo.p256PairWorks(k) && k.priv.length > 32)
check('its firmware build id is the demo\'s', demo.SIM_SHA === 'demo' && full.SIM_SHA === 'bg22-sim')
const src = readFileSync(new URL('./met-demo.ts', import.meta.url), 'utf8')
const words = ['BIRB-SP1', 'BIRB-CERT1', 'pkcs8', 'PKCS8', 'PBKDF2', 'birb-issuer', 'Issue a certificate', 'BIRB-KEYTEST', 'birb.sim', 'localStorage', 'HMAC']
check('none of the release checks\' words in it', words.every((w) => !src.includes(w)))

console.log(fail ? `\n${fail} FAILED` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
