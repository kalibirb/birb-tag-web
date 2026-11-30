/**
 * When "New version ready" may offer a reload (appupdate.ts).
 * node --experimental-strip-types src/lib/appupdate.test.ts
 */
import { reloadSafe, showUpdatePrompt, type ReloadGuard } from './appupdate.ts'
import type { LinkPhase } from './transport.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}

const idle: ReloadGuard = { phase: 'idle', transferring: false, updating: false, painting: false }
const phases: LinkPhase[] = ['idle', 'connecting', 'ready', 'busy', 'lost']
check('safe with no tag, or a link that dropped; never connecting, connected or busy',
  phases.map((phase) => reloadSafe({ ...idle, phase })), [true, false, false, false, true])
check('never mid-transfer', reloadSafe({ ...idle, transferring: true }), false)
check('never during a firmware update (the link is down then)', reloadSafe({ ...idle, phase: 'lost', updating: true }), false)
check('never while a slot repaints', reloadSafe({ ...idle, phase: 'lost', painting: true }), false)
check('the prompt: ready, not closed, safe', showUpdatePrompt(true, false, idle), true)
check('not before a version is ready', showUpdatePrompt(false, false, idle), false)
check('not once closed (Later)', showUpdatePrompt(true, true, idle), false)
check('not while connected: it shows again after', [showUpdatePrompt(true, false, { ...idle, phase: 'ready' }), showUpdatePrompt(true, false, idle)], [false, true])

console.log(fail ? `\n${fail} FAILED` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
