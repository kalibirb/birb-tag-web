/**
 * Smart Power in words, shared by the Tag Settings tab's Smart Power card and
 * setup (components/Setup.tsx), so the two never differ.
 */
import { POWER_LIMITS, type PowerState } from './protocol.ts'

/** How long without use before the tag sleeps, in minutes (the tag takes 5..10080). */
export const SLEEP_AFTER: readonly { v: number; label: string }[] = [
  { v: 360, label: '6 hours' }, { v: 720, label: '12 hours' }, { v: 1440, label: '1 day' }, { v: 4320, label: '3 days' },
  { v: 7200, label: '5 days' }, { v: 10080, label: '1 week' },
]

/** A timeout in words, for "sleeps after …": "a day", "5 days", "6 hours". */
export const sleepText = (m: number) => (m === 10080 ? 'a week' : m === 1440 ? 'a day' : m % 1440 === 0 ? `${m / 1440} days`
  : m % 60 === 0 ? `${m / 60} ${m === 60 ? 'hour' : 'hours'}` : `${m} minutes`)

/** Minutes left, in words: "3 days 4 h", "2 h 5 min", "40 min". */
export const leftText = (min: number) => {
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60
  return d ? `${d} ${d === 1 ? 'day' : 'days'}${h ? ` ${h} h` : ''}` : h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`
}

/** The choices, with the tag's own timeout in them when the list doesn't have it. */
export function sleepChoices(current: number): { v: number; label: string }[] {
  return SLEEP_AFTER.some((o) => o.v === current) ? [...SLEEP_AFTER] : [...SLEEP_AFTER, { v: current, label: sleepText(current) }]
}

/** Smart Power as a short line: "On · sleeps after 5 days without use", "Off: always awake". */
export function powerSummary(p: Pick<PowerState, 'on' | 'sleepMin'> | null): string {
  if (!p) return 'Not read yet'
  return p.on ? `On · sleeps after ${sleepText(p.sleepMin)} without use` : 'Off: always awake'
}

/** What a tag that never stored a setting has, and a factory reset brings back. */
export const POWER_DEFAULT: Readonly<Pick<PowerState, 'on' | 'sleepMin'>> = { on: true, sleepMin: POWER_LIMITS.sleepDefault }

/** What Smart Power is, a paragraph each: before its choices in setup, after
 *  them on the Smart Power card (`where` the "Sleep after" choice is). */
export const powerIntro = (where: 'below' | 'above' = 'below'): string[] => [
  `When BirB Tag does not detect any activity after the window ${where}, it will go into a Deep Sleep to conserve power till your next event. `
    + 'This allows BirB Tag to save as much of the battery as possible when inactive.',
  "It's easy to wake with two button presses.",
]
/** The switch's label. */
export const POWER_SWITCH = 'Sleep when not in use'
/** Under the switch. */
export const powerSwitchHint = (on: boolean, sleepMin: number) =>
  (on ? `On: it sleeps after ${sleepText(sleepMin)} without use.` : 'Off: it stays awake, always easy to find.')
