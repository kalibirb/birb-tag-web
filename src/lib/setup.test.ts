/**
 * Setting up a tag (lib/setup.ts), and the choices it shares with the Pass
 * and Tag Settings tabs (lib/met.ts, lib/power.ts): which steps a tag gets, where
 * they start, what each Next sends, the summary, and what this browser
 * remembers per tag.
 * node --experimental-strip-types src/lib/setup.test.ts
 */
import {
  passDraftFrom, passDraftSaved, passLedSave, passSave, passSummary, powerDraftFrom, powerSave, readSetupMark, setupKey, setupStart,
  setupStealth, setupSteps, setupTemplatesTip, writeSetupMark, type PassDraft,
} from './setup.ts'
import { MET_AUTO, MET_EVERY, MET_INTRO, MET_KEY_TEXT, MET_SWITCH, metKeyStateOf, metOnHint, withCurrent } from './met.ts'
import { POWER_DEFAULT, leftText, powerIntro, powerSummary, powerSwitchHint, sleepChoices, sleepText } from './power.ts'
import { MET_AUTO_FALLBACK, PASS_LED_DEFAULT, metPayload, metSetPayload, type MetState } from './protocol.ts'
import { installMemoryStorage } from './teststorage.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}

/** MET as a new tag answers it: off, every 10 minutes, the same room. */
const MET: MetState = {
  on: false, every: 10, rssiMin: -75, remeetH: 8, message: '', auto: false,
  ver: 3, once: true, issuer: true, certified: true, logAvailable: true, sending: false, cantMeet: false,
  cap: 1221, firstSeq: 0, nextSeq: 0, now: null, fp: '0011223344556677', gapNow: 10,
}
const caps = { canRename: true, canMet: true, canSmartPower: true }

console.log('1. The steps a tag gets')
check('0.41, after its first PIN: every step, the PIN done first', setupSteps(caps, true), ['pin', 'name', 'pass', 'power', 'done'])
check('run again: no PIN step', setupSteps(caps, false), ['name', 'pass', 'power', 'done'])
check('0.38-0.40: no Smart Power', setupSteps({ ...caps, canSmartPower: false }, false), ['name', 'pass', 'done'])
check('0.30-0.37: the name only', setupSteps({ canRename: true, canMet: false, canSmartPower: false }, true), ['pin', 'name', 'done'])
check('stealth (×5) from 0.32, by FIRMWARE_VERSION', [setupStealth({ major: 0, minor: 31 }, 6), setupStealth({ major: 0, minor: 32 }, 6), setupStealth({ major: 1, minor: 0 }, 9)], [false, true, true])
check('...until it is read: INFO rev 7 (0.34) has it', [setupStealth(null, 6), setupStealth(null, 7)], [false, true])
check('older: straight to the end', setupSteps({ canRename: false, canMet: false, canSmartPower: false }, false), ['done'])

console.log('\n2. Remembered per tag in this browser')
installMemoryStorage()
check('never set up here: nothing', readSetupMark('dev-a'), null)
writeSetupMark('dev-a', { state: 'open', fresh: true, passed: [] })
check('opened after its first PIN: open, fresh', readSetupMark('dev-a'), { state: 'open', fresh: true, passed: [] })
writeSetupMark('dev-a', { state: 'open', fresh: true, passed: ['name', 'pass'] })
check('the steps moved on from are kept', readSetupMark('dev-a')?.passed, ['name', 'pass'])
writeSetupMark('dev-a', { state: 'later', fresh: true, passed: ['name'] })
check('left for later', readSetupMark('dev-a')?.state, 'later')
check('another tag is its own', readSetupMark('dev-b'), null)
localStorage.setItem(setupKey('dev-c'), 'nonsense')
check('anything else read: as never', readSetupMark('dev-c'), null)
localStorage.setItem(setupKey('dev-c'), '{"state":"gone"}')
check('a state it doesn\'t know: as never', readSetupMark('dev-c'), null)
localStorage.setItem(setupKey('dev-c'), '{"state":"open","passed":["power","bogus","name"]}')
check('steps it doesn\'t know dropped, in order; fresh only when said', readSetupMark('dev-c'), { state: 'open', fresh: false, passed: ['name', 'power'] })
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true, get() { throw new Error('blocked') },
})
check('no storage (blocked): read gives nothing', readSetupMark('dev-a'), null)
let threw = false
try { writeSetupMark('dev-a', { state: 'finished', fresh: false, passed: [] }) } catch { threw = true }
check('no storage: write is quietly dropped', threw, false)
installMemoryStorage()
const all = setupSteps(caps, true)
check('a run starts at its first step after the PIN', setupStart(all, []), 'name')
check('...brought back, at the next one not moved on from', setupStart(all, ['name']), 'pass')
check('...a step skipped earlier is not gone back to', setupStart(all, ['pass', 'name']), 'power')
check('...all moved on from: the end', setupStart(all, ['name', 'pass', 'power']), 'done')
check('...on firmware without the step: the end', setupStart(setupSteps({ canRename: true, canMet: false, canSmartPower: false }, false), ['name']), 'done')
check('Templates suggested: the first setup finished', setupTemplatesTip({ fresh: true }, true), true)
check('...not when it was left (Finish later, a tab)', setupTemplatesTip({ fresh: true }, false), false)
check('...nor after Run setup again', [setupTemplatesTip({ fresh: false }, true), setupTemplatesTip({ fresh: false }, false)], [false, false])

console.log('\n3. BirB Pass: where it starts')
check('a new 0.41 tag: on, Auto, the same room, the flash off in green',
  passDraftFrom(MET, { on: true, colour: 0x03 }, true, true),
  { on: true, every: MET_AUTO, rssiMin: -75, message: '', led: PASS_LED_DEFAULT, everyFrom: null })
check('a new tag before 0.41: every 10 minutes', passDraftFrom(MET, null, true, false).every, 10)
const mine: MetState = { ...MET, on: true, every: 30, rssiMin: -65, message: 'Hi', auto: false }
check('run again: what the tag has', passDraftFrom(mine, { on: true, colour: 0xe0 }, false, true),
  { on: true, every: 30, rssiMin: -65, message: 'Hi', led: { on: true, colour: 0xe0 }, everyFrom: 30 })
check('run again on Auto: Auto', passDraftFrom({ ...mine, auto: true }, null, false, true).every, MET_AUTO)
check('run again, flash unread: the default', passDraftFrom(mine, null, false, false).led, PASS_LED_DEFAULT)

console.log('\n4. BirB Pass: what Next sends')
const fresh = passDraftFrom(MET, null, true, true)
const on = passSave(fresh, MET)
check('on, on Auto: with the mode byte, keeping its interval', on && { mode: on.mode, set: on.set },
  { mode: true, set: { on: true, every: 10, rssiMin: -75, remeetH: 8, message: '', auto: true } })
check('...which the tag takes (0.41 form)', !!on && metSetPayload(on.set, on.mode, 'yes').length > 0, true)
const dp: MetState = { ...MET, every: 0 }
check('Auto from double press only: an hour kept for older firmware', passSave(fresh, dp)?.set.every, MET_AUTO_FALLBACK)
const fixed: PassDraft = { ...fresh, every: 15, rssiMin: -90, message: 'Hello there' }
check('a fixed interval: not Auto, the mode byte sets it', passSave(fixed, MET),
  { set: { on: true, every: 15, rssiMin: -90, remeetH: 8, message: 'Hello there', auto: false }, mode: true })
check('...and an older tag takes it without the mode byte', metSetPayload(passSave(fixed, MET)!.set, true, 'no').length,
  metPayload({ on: true, every: 15, rssiMin: -90, remeetH: 8, message: 'Hello there' }).length)
check('off, and already off: nothing to send', passSave({ ...fresh, on: false }, MET), null)
check('off from on: the old form, keeping its Auto and message', passSave({ ...fresh, on: false }, { ...mine, auto: true }),
  { set: { on: false, every: 30, rssiMin: -65, remeetH: 8, message: 'Hi' }, mode: false })
check('nothing changed: nothing sent', passSave(passDraftFrom(mine, null, false, true), mine), null)
check('on Auto and still Auto: nothing sent', passSave(passDraftFrom({ ...mine, auto: true }, null, false, true), { ...mine, auto: true }), null)
check('a new message: sent', passSave({ ...passDraftFrom(mine, null, false, true), message: 'Bye' }, mine)?.set.message, 'Bye')
check('...in the old form, so a stored Auto stays', passSave({ ...passDraftFrom({ ...mine, auto: true }, null, false, true), message: 'Bye' }, { ...mine, auto: true }),
  { set: { on: true, every: 30, rssiMin: -65, remeetH: 8, message: 'Bye' }, mode: false })
check('a new range only: the old form', passSave({ ...passDraftFrom(mine, null, false, true), rssiMin: -90 }, mine)?.mode, false)
/* Run again on a tag the owner turned off with Auto stored: MET reads
 * Auto off while Pass is off. Turning it on, the interval left alone, must
 * not send mode 0 -- that would clear the stored Auto (live-spec, MET set). */
const offAuto: MetState = { ...mine, on: false, auto: false }
const turnOn = passSave({ ...passDraftFrom(offAuto, null, false, true), on: true }, offAuto)
check('off with Auto stored, turned on: the old form, its stored every', turnOn,
  { set: { on: true, every: 30, rssiMin: -65, remeetH: 8, message: 'Hi' }, mode: false })
check('...which goes without the mode byte to a 0.41 tag', !!turnOn && metSetPayload(turnOn.set, turnOn.mode, 'yes').length,
  metPayload({ on: true, every: 30, rssiMin: -65, remeetH: 8, message: 'Hi' }).length)
check('off, turned on and a new interval picked: the mode byte', passSave({ ...passDraftFrom(offAuto, null, false, true), on: true, every: 15 }, offAuto),
  { set: { on: true, every: 15, rssiMin: -65, remeetH: 8, message: 'Hi', auto: false }, mode: true })
check('off, turned on and Auto picked: the mode byte, keeping its every', passSave({ ...passDraftFrom(offAuto, null, false, true), on: true, every: MET_AUTO }, offAuto),
  { set: { on: true, every: 30, rssiMin: -65, remeetH: 8, message: 'Hi', auto: true }, mode: true })
check('on Auto, Auto picked again: nothing sent', passSave({ ...passDraftFrom({ ...mine, auto: true }, null, false, true) }, { ...mine, auto: true }), null)
check('on every 30, Auto picked: the mode byte', passSave({ ...passDraftFrom(mine, null, false, true), every: MET_AUTO }, mine)?.mode, true)
const back = passDraftSaved({ ...passDraftFrom(offAuto, null, false, true), on: true }, { ...mine, auto: true })
check('saved with the interval left alone: it follows the reply (Auto back)', [back.every, back.everyFrom], [MET_AUTO, MET_AUTO])
check('...and Next again sends nothing', passSave(back, { ...mine, auto: true }), null)
check('saved with an interval picked: kept', passDraftSaved({ ...passDraftFrom(mine, null, false, true), every: 15 }, { ...mine, every: 15 }).every, 15)
check('a fresh run keeps setup\'s pick', passDraftSaved(fresh, { ...MET, on: true, auto: true }), fresh)

console.log('\n5. The flash for a new pass')
check('Pass off: no flash sent', passLedSave({ ...fresh, on: false, led: { on: true, colour: 3 } }, PASS_LED_DEFAULT), null)
check('not readable (older firmware): none sent', passLedSave({ ...fresh, led: { on: true, colour: 3 } }, null), null)
check('unchanged: none sent', passLedSave(fresh, PASS_LED_DEFAULT), null)
check('turned on, in blue: sent', passLedSave({ ...fresh, led: { on: true, colour: 0x03 } }, PASS_LED_DEFAULT), { on: true, colour: 0x03 })

console.log('\n6. Smart Power')
check('a new tag: on, five days', powerDraftFrom({ on: false, sleepMin: 360 }, true), { on: true, sleepMin: 7200 })
check('nothing read: on, five days', powerDraftFrom(null, false), POWER_DEFAULT)
check('run again: what the tag has', powerDraftFrom({ on: false, sleepMin: 360 }, false), { on: false, sleepMin: 360 })
check('unchanged: nothing sent', powerSave({ on: true, sleepMin: 7200 }, { on: true, sleepMin: 7200 }), null)
check('changed: sent', powerSave({ on: true, sleepMin: 1440 }, { on: true, sleepMin: 7200 }), { on: true, sleepMin: 1440 })
check('not read: sent', powerSave({ on: true, sleepMin: 7200 }, null), { on: true, sleepMin: 7200 })
check('"Sleep after" offers five days', sleepChoices(7200).some((o) => o.v === 7200 && o.label === '5 days'), true)
check("a timeout the list hasn't: added, in words", sleepChoices(90).at(-1), { v: 90, label: '90 minutes' })
check('the list stays six otherwise', sleepChoices(1440).length, 6)
check('the switch says how long', [powerSwitchHint(true, 7200), powerSwitchHint(false, 7200)],
  ['On: it sleeps after 5 days without use.', 'Off: it stays awake, always easy to find.'])
check('what it is: two paragraphs, the second how to wake it', [powerIntro().length, powerIntro()[1]], [2, "It's easy to wake with two button presses."])
check('...the window below in setup, above on the Smart Power card', [powerIntro()[0].includes('after the window below,'), powerIntro('above')[0].includes('after the window above,')],
  [true, true])
check('timeouts in words', [sleepText(10080), sleepText(1440), sleepText(7200), sleepText(60), sleepText(360), sleepText(45)],
  ['a week', 'a day', '5 days', '1 hour', '6 hours', '45 minutes'])
check('time left in words', [leftText(4560), leftText(125), leftText(40)], ['3 days 4 h', '2 h 5 min', '40 min'])

console.log('\n7. The summary')
check('Pass on Auto', passSummary({ on: true, auto: true, every: 10 }), 'On · listens on Auto')
check('Pass every 10 min', passSummary({ on: true, auto: false, every: 10 }), 'On · every 10 min')
check('Pass every hour', passSummary({ on: true, auto: false, every: 60 }), 'On · every 1 hour')
check('Pass on a double press', passSummary({ on: true, auto: false, every: 0 }), 'On · listens after a double press')
check('Pass on, interval unread (INFO)', passSummary({ on: true, auto: false, every: null }), 'On')
check('Pass off', passSummary({ on: false, auto: true, every: 10 }), 'Off')
check('Smart Power on', powerSummary({ on: true, sleepMin: 7200 }), 'On · sleeps after 5 days without use')
check('Smart Power off', powerSummary({ on: false, sleepMin: 7200 }), 'Off: always awake')

console.log('\n8. The Pass choices shared with the Pass tab')
check('a listening interval the chips have: the list as it is', withCurrent(MET_EVERY, 10, String).length, MET_EVERY.length)
check("one they haven't: added", withCurrent(MET_EVERY, 120, (v) => `${v} min`).at(-1), { v: 120, label: '120 min' })
check('key states', [
  metKeyStateOf({ issuer: false, certified: false, fp: null }), metKeyStateOf({ issuer: true, certified: true, fp: 'ab' }),
  metKeyStateOf({ issuer: true, certified: false, fp: 'ab' }), metKeyStateOf({ issuer: true, certified: false, fp: null }),
], ['noIssuer', 'certified', 'uncertified', 'none'])
const cert = { issuer: true, certified: true }, uncert = { issuer: true, certified: false }
check('on, certified: nothing under the switch', [metOnHint(cert, false, 10), metOnHint(cert, false, MET_AUTO), metOnHint(null, false, 10)], [null, null, null])
check('on, not certified: it sends nothing yet', (metOnHint(uncert, false, MET_AUTO) ?? '').includes('sends nothing until it is certified'), true)
check('on, not certified, double press only: logs nobody', (metOnHint(uncert, false, 0) ?? '').includes('logs nobody'), true)
check('no issuer, or can\'t meet: says so', [(metOnHint({ issuer: false, certified: false }, false, 10) ?? '').includes('no issuer key'), (metOnHint(cert, true, 10) ?? '').includes("can't meet")], [true, true])
check('the switch', MET_SWITCH, 'Turn on BirB Pass')
check('what Pass is: two paragraphs, the leaderboard in the first', [MET_INTRO.length, MET_INTRO[0].includes('Leaderboard')], [2, true])
check('certified: no words for the key, only for trouble', Object.keys(MET_KEY_TEXT).sort(), ['noIssuer', 'none', 'uncertified'])

console.log(fail ? `\n${fail} FAILED` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
