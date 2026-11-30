/**
 * What the tag's button does, press by press, and what its light flashes.
 * wiki/articles/button.md says the same: a change here goes there too.
 */
import {
  faEyeSlash, faHand, faHandPointer, faMoon, faQrcode, faTowerBroadcast,
} from '@fortawesome/free-solid-svg-icons'
import { Icon, type IconDefinition } from './icons.tsx'
import { cx } from './ui.tsx'

/* `led`: one colour a blink; an empty string separates two alternative
   patterns (×5: stealth on, or off). `needs`: only on firmware that has it. */
const BUTTON: { icon: IconDefinition; label: string; does: string; led: string[]; needs?: 'stealth' | 'sleep' }[] = [
  { icon: faHandPointer, label: 'Tap', does: 'Next picture', led: ['#3b6fe0'] },
  { icon: faTowerBroadcast, label: 'Tap ×2', does: 'Wake it for a minute, and swap passes', led: ['#3b6fe0', '#3b6fe0'] },
  { icon: faQrcode, label: 'Tap ×3', does: 'Show its QR code and PIN', led: ['#2f9e5a', '#e5413a', '#3b6fe0'] },
  { icon: faEyeSlash, label: 'Tap ×5', does: 'Stealth on or off: no Bluetooth at all', led: ['#e5413a', '#3b6fe0', '#e5413a', '#3b6fe0', '', '#2f9e5a', '#2f9e5a', '#2f9e5a'], needs: 'stealth' },
  { icon: faHand, label: 'Hold 1.5 s', does: 'First picture', led: ['#3b6fe0'] },
  { icon: faMoon, label: 'Any press, asleep', does: 'Only wakes a sleeping tag', led: ['#3b6fe0', '#3b6fe0'], needs: 'sleep' },
]

/** For a screen reader. */
const LED_NAME: Record<string, string> = { '#3b6fe0': 'blue', '#2f9e5a': 'green', '#e5413a': 'red' }

/** "blue, blue"; two patterns "…; or …". */
function ledWords(led: readonly string[]): string {
  return led.map((c) => LED_NAME[c] ?? '').join(', ').replace(/, , /g, '; or ')
}

function Blocks({ led, className }: { led: readonly string[]; className?: string }) {
  return (
    <span className={cx('flex gap-[3px]', className)} aria-hidden="true">
      {led.map((c, i) => c
        ? <span key={i} className="h-2.5 w-2.5 border border-black/20" style={{ background: c }} />
        : <span key={i} className="w-1.5" />)}
    </span>
  )
}

/** Three presses on a tag whose setup screen is hidden. */
const SETUP_HIDDEN = { does: 'Nothing: the PIN is hidden', led: ['#e5413a'] }

/** Leaves out what the tag's firmware can't do (`stealth`; `sleeps`: Smart
 *  Power). `setupHidden`: three presses show nothing. */
export function ButtonRows({ stealth = true, sleeps = true, setupHidden = false, className }: {
  stealth?: boolean; sleeps?: boolean; setupHidden?: boolean; className?: string
}) {
  const rows = BUTTON.filter((b) => (b.needs !== 'stealth' || stealth) && (b.needs !== 'sleep' || sleeps))
    .map((b) => (setupHidden && b.icon === faQrcode ? { ...b, ...SETUP_HIDDEN } : b))
  return (
    <ul className={cx('grid gap-2 sm:grid-cols-2', className)}>
      {rows.map((b) => (
        <li key={b.label} className="flex items-center gap-2.5 rounded-block border border-line bg-paper px-3 py-2.5">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-block bg-ink text-paper">
            <Icon icon={b.icon} className="text-[13px]" />
          </span>
          <span className="min-w-0 flex-1 leading-tight">
            <span className="block font-display text-[14px] font-bold">{b.label}</span>
            <span className="text-[12px] text-muted">{b.does}</span>
            {b.led.length > 4 && <Blocks led={b.led} className="mt-1.5" />}
          </span>
          {b.led.length > 0 && <span className="sr-only">Light: {ledWords(b.led)}.</span>}
          {b.led.length <= 4 && <Blocks led={b.led} />}
        </li>
      ))}
    </ul>
  )
}
