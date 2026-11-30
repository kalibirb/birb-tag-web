/**
 * Setting up a tag (components/Setup.tsx), the parts that are plain logic:
 * which steps a tag gets, where each step's choices start, what its Next
 * sends, the summary at the end, and this browser's note, per tag, of
 * whether setup is still open or was finished or left for later. Tested in
 * setup.test.ts.
 */
import { MET_AUTO, metEveryText } from './met.ts'
import { POWER_DEFAULT } from './power.ts'
import {
  MET_AUTO_FALLBACK, MET_DEFAULTS, MET_LIMITS, PASS_LED_DEFAULT, type GalleryInfo, type MetSettings, type MetState, type PassLed, type PowerState,
} from './protocol.ts'

/** The steps, in order: the PIN (done before setup opens, on a tag that was
 *  on its random PIN: shown as done), its Bluetooth name, BirB Pass, Smart
 *  Power, and the end. */
export type SetupStep = 'pin' | 'name' | 'pass' | 'power' | 'done'

/** A tag's steps: what its firmware can't do is left out. */
export function setupSteps(info: Pick<GalleryInfo, 'canRename' | 'canMet' | 'canSmartPower'>, withPin: boolean): SetupStep[] {
  const steps: SetupStep[] = withPin ? ['pin'] : []
  if (info.canRename) steps.push('name')
  if (info.canMet) steps.push('pass')
  if (info.canSmartPower) steps.push('power')
  steps.push('done')
  return steps
}

/** Whether five presses switch stealth (firmware 0.32 on), for the button at
 *  the end: by FIRMWARE_VERSION (`fw`), else INFO rev 7, which is sure to. */
export function setupStealth(fw: { major: number; minor: number } | null, rev: number): boolean {
  return fw ? fw.major > 0 || fw.minor >= 32 : rev >= 7
}

/** Where setup stands for a tag in this browser, kept by the session's tag id.
 *  `state`: 'open' (started, not finished: the next owner's link brings it
 *  back), 'finished', or 'later' (Finish later, or a tab). `fresh`: the run
 *  after the owner's first PIN, whose choices start from setup's own.
 *  `passed`: the steps already saved or skipped, so a run brought back starts
 *  at the next one, and those start from what the tag has. */
export interface SetupMark { state: 'open' | 'finished' | 'later'; fresh: boolean; passed: SetupStep[] }
export const setupKey = (tagId: string) => `birb.setup.${tagId}`
const STEPS: readonly SetupStep[] = ['pin', 'name', 'pass', 'power', 'done']
const STATES: readonly SetupMark['state'][] = ['open', 'finished', 'later']

export function readSetupMark(tagId: string): SetupMark | null {
  try {
    const v = localStorage.getItem(setupKey(tagId))
    if (v === null) return null
    const m = JSON.parse(v) as Partial<SetupMark> | null
    if (!m || typeof m !== 'object' || !STATES.includes(m.state!)) return null
    return {
      state: m.state!, fresh: m.fresh === true,
      passed: Array.isArray(m.passed) ? STEPS.filter((s) => m.passed!.includes(s)) : [],
    }
  } catch { return null }                         // no storage, or not ours: as if never started
}

export function writeSetupMark(tagId: string, mark: SetupMark): void {
  try { localStorage.setItem(setupKey(tagId), JSON.stringify(mark)) } catch { /* not kept: setup just isn't brought back */ }
}

/** Where a run starts: the first step not moved on from yet (never the PIN,
 *  done before setup opens), else the end. */
export function setupStart(steps: readonly SetupStep[], passed: readonly SetupStep[]): SetupStep {
  return steps.find((s) => s !== 'pin' && !passed.includes(s)) ?? 'done'
}

/** Setup closing: whether to suggest Templates. Only as the run after the
 *  owner's first PIN is finished (Done, or its Design a picture). Asked as
 *  setup closes, so a reconnect never brings it back. */
export function setupTemplatesTip(mark: Pick<SetupMark, 'fresh'>, finished: boolean): boolean {
  return finished && mark.fresh
}

/** The Pass step's choices. */
export interface PassDraft {
  on: boolean
  /** Minutes between listens (0: only after a double press), or MET_AUTO. */
  every: number
  /** The weakest signal it logs, dBm. */
  rssiMin: number
  message: string
  /** The flash for each new pass. */
  led: PassLed
  /** The interval the step started at; null on a fresh setup, whose interval
   *  is setup's own pick. Only a change from it sends the mode byte. */
  everyFrom: number | null
}

/** "Same room": how close a tag must be, to start with. */
export const SETUP_RANGE = -75

/** Where the Pass step's choices start. `fresh`, a tag that was just on its
 *  random PIN (new, or factory reset): on, on Auto where the firmware has
 *  it (`auto`) else every 10 minutes, the same room, the flash off in green,
 *  and whatever message it has. Otherwise what the tag has now. */
export function passDraftFrom(s: MetState, led: PassLed | null, fresh: boolean, auto: boolean): PassDraft {
  if (fresh) {
    return {
      on: true, every: auto ? MET_AUTO : MET_DEFAULTS.every, rssiMin: SETUP_RANGE, message: s.message,
      led: { ...PASS_LED_DEFAULT }, everyFrom: null,
    }
  }
  const every = metEveryOf(s)
  return { on: s.on, every, rssiMin: s.rssiMin, message: s.message, led: { ...(led ?? PASS_LED_DEFAULT) }, everyFrom: every }
}

/** How often MET says it listens: MET_AUTO, or its minutes. MET's Auto flag
 *  is Auto in effect, so it reads off while Pass is off, even when stored. */
const metEveryOf = (s: Pick<MetState, 'auto' | 'every'>) => (s.auto ? MET_AUTO : s.every)

/** What the Pass step's Next sends (transport metSettings), or null when the
 *  tag already has it. As in the Pass tab, the mode byte goes only when the
 *  interval was picked here, and then Auto keeps an interval for firmware
 *  without it: the tag's own, else an hour. Anything else goes without it,
 *  with the stored `every`, which keeps a stored Auto: MET reads Auto off
 *  while Pass is off, and that's no reason to send mode 0 (live-spec, MET set). */
export function passSave(d: PassDraft, s: MetState): { set: MetSettings; mode: boolean } | null {
  const base: MetSettings = { on: s.on, every: s.every, rssiMin: s.rssiMin, remeetH: s.remeetH, message: s.message }
  if (!d.on) return s.on ? { set: { ...base, on: false }, mode: false } : null
  const same = s.on && d.rssiMin === s.rssiMin && d.message === s.message
  if (d.everyFrom !== null && d.every === d.everyFrom) {
    return same ? null : { set: { ...base, on: true, rssiMin: d.rssiMin, message: d.message }, mode: false }
  }
  const auto = d.every === MET_AUTO
  const every = !auto ? d.every
    : s.every >= MET_LIMITS.everyMin && s.every <= MET_LIMITS.everyMax ? s.every : MET_AUTO_FALLBACK
  if (same && auto === s.auto && every === s.every) return null
  return { set: { ...base, on: true, every, rssiMin: d.rssiMin, message: d.message, auto }, mode: true }
}

/** The Pass step's choices once its Next went through (`s`, the tag's
 *  reply): an interval left alone follows what the tag now says -- Auto, say,
 *  back in effect with Pass on again -- so going Back shows it as it is. */
export function passDraftSaved(d: PassDraft, s: MetState): PassDraft {
  if (d.everyFrom === null || d.every !== d.everyFrom) return d
  const every = metEveryOf(s)
  return { ...d, every, everyFrom: every }
}

/** The flash the Pass step's Next sends (transport galleryPassLed), or null:
 *  Pass staying off, a tag that can't say (`led` null), or no change. */
export function passLedSave(d: PassDraft, led: PassLed | null): PassLed | null {
  if (!d.on || !led || (d.led.on === led.on && d.led.colour === led.colour)) return null
  return { on: d.led.on, colour: d.led.colour }
}

/** Pass as a short line: "On · listens on Auto", "On · every 10 min", "Off".
 *  `every` null: on, and how often not read (INFO doesn't say). */
export function passSummary(p: { on: boolean; auto: boolean; every: number | null } | null): string {
  if (!p) return 'Not read yet'
  if (!p.on) return 'Off'
  return p.auto ? 'On · listens on Auto' : p.every === null ? 'On' : p.every === 0 ? 'On · listens after a double press'
    : `On · every ${metEveryText(p.every)}`
}

export interface PowerDraft { on: boolean; sleepMin: number }

/** Where the Smart Power step starts: on, five days (`fresh`, or nothing
 *  read), else what the tag has. */
export function powerDraftFrom(p: Pick<PowerState, 'on' | 'sleepMin'> | null, fresh: boolean): PowerDraft {
  return fresh || !p ? { ...POWER_DEFAULT } : { on: p.on, sleepMin: p.sleepMin }
}

/** What the Smart Power step's Next sends (transport galleryPower), or null
 *  when the tag already has it. */
export function powerSave(d: PowerDraft, p: Pick<PowerState, 'on' | 'sleepMin'> | null): PowerDraft | null {
  return p && p.on === d.on && p.sleepMin === d.sleepMin ? null : { on: d.on, sleepMin: d.sleepMin }
}
