import { faEgg, faQuestion } from '@fortawesome/free-solid-svg-icons'
import { passLook, passWords, type PassInk } from '../lib/passicons.ts'
import { Icon } from './icons.tsx'
import { cx } from './ui.tsx'

/* Literal classes so Tailwind sees them (index.css --pass-*). */
const BG: Record<PassInk, string> = { k: 'bg-pass-k', w: 'bg-pass-w', r: 'bg-pass-r', y: 'bg-pass-y' }
const FG: Record<PassInk, string> = { k: 'text-pass-k', w: 'text-pass-w', r: 'text-pass-r', y: 'text-pass-y' }
const SIZE = { md: 'h-11 w-11 text-[21px] sm:h-13 sm:w-13 sm:text-[25px]', lg: 'h-[88px] w-[88px] text-[42px] shadow-hard' } as const

/** A tag's pass icon on its tile, from its fingerprint: the same on every BirB page.
 *  fp null: no key yet (the egg). undefined, or not a fingerprint: not read yet (?).
 *  `label`: an image named for screen readers; otherwise decorative, words in title only.
 *  Every tile has an ink edge: white, black and yellow ones nearly vanish on a card. */
export function PassIcon({ fp, size = 'md', label = false }: { fp: string | null | undefined; size?: keyof typeof SIZE; label?: boolean }) {
  const look = passLook(fp)
  const words = look ? passWords(look) : fp === null ? 'Not hatched yet: no key' : 'Not read from the tag yet'
  return (
    <span role={label ? 'img' : undefined} aria-label={label ? `Pass icon: ${words}` : undefined} aria-hidden={label ? undefined : true} title={words}
          className={cx('grid shrink-0 place-items-center rounded-block border-2', SIZE[size],
            look ? cx('border-ink', BG[look.tile.bg], FG[look.tile.fg]) : 'border-dashed border-ink/40 bg-paper text-muted')}>
      <Icon icon={look ? look.icon : fp === null ? faEgg : faQuestion} />
    </span>
  )
}
