/**
 * The PIN gate (lib/gate.ts): the standing rule that nothing from the tag
 * shows until its owner's PIN is in, through the moments that could leak it.
 * node --experimental-strip-types src/lib/gate.test.ts
 */
import { linkGate, type Gate, type GateInput } from './gate.ts'
import type { LinkState } from './transport.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}

type St = Pick<LinkState, 'phase' | 'unlocked' | 'mustChangePin' | 'tag' | 'reconnecting'>
const A = { id: 'dev-a', name: 'Kitchen' }
const B = { id: 'dev-b', name: 'Porch' }
const idle: St = { phase: 'idle', unlocked: false, mustChangePin: false, tag: null, reconnecting: false }

/** One step, carrying gatedTag forward as App keeps it in state. */
let kept: string | null = null
const step = (st: Partial<St>, ui: Partial<Omit<GateInput, 'gatedTag'>> = {}): Gate => {
  const g = linkGate({ ...idle, ...st }, { unlocking: false, updating: false, ...ui, gatedTag: kept })
  kept = g.gatedTag
  return g
}
/** What the page shows, in one line per check. */
const shown = (g: Gate) => ({ app: g.app, tagPanes: g.tagPanes, canAct: g.canAct, bar: g.bar, pinCard: g.pinCard })

console.log('1. Before any work with a tag: only the PIN card')
check('a fresh page: the connect screen', shown(step({})), { app: false, tagPanes: false, canAct: false, bar: null, pinCard: null })
check('connected, locked: the PIN card and nothing else',
  shown(step({ phase: 'ready' })), { app: false, tagPanes: false, canAct: false, bar: null, pinCard: 'unlock' })
check('on the random PIN: the new-PIN card and nothing else',
  shown(step({ phase: 'ready', unlocked: true, mustChangePin: true })), { app: false, tagPanes: false, canAct: false, bar: null, pinCard: 'newPin' })

console.log('\n2. The owner, and the link dropping')
check("the owner's PIN: everything", shown(step({ phase: 'ready', unlocked: true, tag: A })),
  { app: true, tagPanes: true, canAct: true, bar: null, pinCard: null })
check('the tag closed the link: the work stays, actions reconnect', shown(step({ phase: 'lost', tag: A })),
  { app: true, tagPanes: true, canAct: true, bar: 'down', pinCard: null })
check('reconnecting', shown(step({ phase: 'connecting', tag: A, reconnecting: true })),
  { app: true, tagPanes: true, canAct: true, bar: 'trying', pinCard: null })
check("the reconnect's locked moment before its own unlock: no PIN card, nothing hidden",
  shown(step({ phase: 'ready', tag: A, reconnecting: true })), { app: true, tagPanes: true, canAct: true, bar: 'trying', pinCard: null })
check('...and not gated afterwards', kept, null)

console.log('\n3. The automatic unlock failed (new batteries): hidden until the PIN is typed')
{
  const g = step({ phase: 'ready', tag: A })
  check('gated: the PIN card, the bar asks for it, no tag panes, no actions',
    [g.gated, shown(g)], [true, { app: true, tagPanes: false, canAct: false, bar: 'pin', pinCard: 'unlock' }])
  check('the link drops again: still hidden, nothing reconnects by itself',
    shown(step({ phase: 'lost', tag: A })), { app: true, tagPanes: false, canAct: false, bar: 'down', pinCard: null })
  check('Reconnect by hand: still hidden while it runs',
    shown(step({ phase: 'connecting', tag: A, reconnecting: true })), { app: true, tagPanes: false, canAct: false, bar: 'trying', pinCard: null })
  check("...and in its locked moment (it has no PIN to send): the PIN card, still hidden",
    shown(step({ phase: 'ready', tag: A, reconnecting: true })), { app: true, tagPanes: false, canAct: false, bar: 'trying', pinCard: 'unlock' })
  check('back up, locked', shown(step({ phase: 'ready', tag: A })), { app: true, tagPanes: false, canAct: false, bar: 'pin', pinCard: 'unlock' })
  check("the owner's PIN typed: everything again, the gate cleared",
    [shown(step({ phase: 'ready', unlocked: true, tag: A })), kept], [{ app: true, tagPanes: true, canAct: true, bar: null, pinCard: null }, null])
}

console.log('\n4. A different tag ends the session; a gate never carries over')
{
  step({ phase: 'ready', tag: A })
  check('tag A gated', kept, A.id)
  check('picking tag B drops A (LinkState.tag null): the PIN card for B, nothing of A',
    shown(step({ phase: 'ready' })), { app: false, tagPanes: false, canAct: false, bar: null, pinCard: 'unlock' })
  check("B unlocked on its owner's PIN: B's panes show", shown(step({ phase: 'ready', unlocked: true, tag: B })),
    { app: true, tagPanes: true, canAct: true, bar: null, pinCard: null })
  check("B's link drops: B is not gated by A's old gate", shown(step({ phase: 'lost', tag: B })),
    { app: true, tagPanes: true, canAct: true, bar: 'down', pinCard: null })
  check('End session: the connect screen', shown(step({})), { app: false, tagPanes: false, canAct: false, bar: null, pinCard: null })
}

console.log('\n5. The page unlocking by itself: a firmware update, the same tag picked again')
{
  kept = null
  step({ phase: 'ready', unlocked: true, tag: A })
  check('update dialog open, the tag back locked for a moment: not gated',
    [step({ phase: 'ready', tag: A }, { updating: true }).gated, kept], [false, null])
  check('...the dialog closed and the PIN from before failed: gated',
    [step({ phase: 'ready', tag: A }).gated, kept], [true, A.id])
  kept = null
  step({ phase: 'ready', unlocked: true, tag: A })
  check('the same tag picked again, before this page unlocks it: not gated, the bar says trying',
    [shown(step({ phase: 'ready', tag: A }, { unlocking: true })), kept],
    [{ app: true, tagPanes: true, canAct: true, bar: 'trying', pinCard: null }, null])
}

console.log('\n6. The browser forgot the tag (Chrome on a Mac): Reconnect opens the chooser, the same tag or another')
{
  kept = null
  step({ phase: 'ready', unlocked: true, tag: A })
  check('the tag let go, the browser forgot it: the work stays, the bar is down, actions still bring it back first',
    shown(step({ phase: 'lost', tag: A })), { app: true, tagPanes: true, canAct: true, bar: 'down', pinCard: null })
  check("Reconnect: the chooser up for it (a reconnect running): trying, nothing hidden",
    shown(step({ phase: 'connecting', tag: A, reconnecting: true })), { app: true, tagPanes: true, canAct: true, bar: 'trying', pinCard: null })
  check("the same tag picked, up before the page's own unlock: no PIN card", shown(step({ phase: 'ready', tag: A, reconnecting: true })),
    { app: true, tagPanes: true, canAct: true, bar: 'trying', pinCard: null })
  check('...unlocked with the PIN this page kept: the owner again, never gated',
    [shown(step({ phase: 'ready', unlocked: true, tag: A })), kept], [{ app: true, tagPanes: true, canAct: true, bar: null, pinCard: null }, null])
  step({ phase: 'lost', tag: A })
  check('another tag picked there: the session ends while it connects (the front page, no bar)',
    shown(step({ phase: 'connecting' })), { app: false, tagPanes: false, canAct: false, bar: null, pinCard: null })
  check("...then only its PIN card: nothing of the old tag's", shown(step({ phase: 'ready' })),
    { app: false, tagPanes: false, canAct: false, bar: null, pinCard: 'unlock' })
}

console.log(fail ? `\n${fail} FAILED` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
