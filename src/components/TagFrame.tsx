import type { CSSProperties, ReactNode } from 'react'
import { DEFAULT_PANEL, buttonSpot, displaySize, type ButtonSpot, type Orientation, type Panel } from '../lib/panel.ts'
import { cx } from './ui.tsx'

/**
 * The preview dressed as the physical tag: a shell, an e-paper window at the
 * panel's true aspect (`panel`: the 2.6" unless said), a status LED that blinks
 * while busy, and the button as a notch where it sits on the case (when known).
 * Portrait is height-limited so it never runs off a laptop screen, nor off a
 * phone's sides (the 4.2" would). `windowClassName` sizes a portrait window
 * some other way (the front page's does).
 *
 * `fit` (the editor's): from lg up, as big as its column (a size container) and
 * the height it leaves (--room, set by the editor) allow; on a phone a wide one
 * is held to 58vh tall too, for a phone on its side.
 */
export function TagFrame({ panel = DEFAULT_PANEL, orientation, busy, children, className, windowClassName, fit }: {
  panel?: Panel; orientation: Orientation; busy?: boolean; children: ReactNode; className?: string; windowClassName?: string; fit?: boolean
}) {
  const { width, height } = displaySize(orientation, panel)
  const portrait = height > width
  const button = buttonSpot(orientation, panel)
  return (
    <div className={cx(
      'relative rounded-[6px] border-2 border-ink bg-gradient-to-b from-[var(--shell-top)] to-[var(--shell-bot)] p-3 shadow-hard-lg sm:p-4',
      portrait ? 'mx-auto w-fit'
        // The shell's edges (2 px) and padding (0.75rem, 1rem from sm) round the window.
        : fit ? 'mx-auto w-full max-lg:max-w-[calc(58vh*var(--tag-wide)+1.5rem+4px)] sm:max-lg:max-w-[calc(58vh*var(--tag-wide)+2rem+4px)] lg:w-fit'
        : 'w-full', className,
    )} style={{ '--tag-wide': width / height } as CSSProperties}>
      {button && <ButtonNotch spot={button} />}
      <div className="mb-2 flex items-center justify-between px-0.5">
        <span className="font-display text-[11px] font-black tracking-[0.3em] text-muted">BirB</span>
        <span className="flex items-center gap-2">
          <span className="font-mono text-[9px] uppercase tracking-widest text-muted/80">{busy ? 'busy' : 'idle'}</span>
          <span
            title={busy ? 'Tag is busy' : 'Tag idle'}
            className={cx('h-2 w-2 transition', busy ? 'animate-[birb-blink_0.9s_steps(1)_infinite] bg-accent shadow-[0_0_8px_var(--accent)]' : 'bg-ink/20')}
          />
        </span>
      </div>
      <div
        className={cx(
          'relative overflow-hidden rounded-[2px] border-2 border-ink/80 bg-white',
          // `fit`: as wide as the column it's in (100cqw, not the window and its scrollbar) less the shell round it.
          fit ? cx(portrait ? 'max-lg:h-[min(58vh,520px,calc((100cqw-1.5rem-8px)*var(--tag-tall)))]' : 'max-lg:w-full',
            'lg:w-[min(calc(100cqw-2rem-4px),calc(var(--room)*var(--tag-wide)))]')
            : portrait ? windowClassName ?? 'h-[min(58vh,520px,calc((100vw-3.5rem-8px)*var(--tag-tall)))]' : 'w-full',
        )}
        style={{ aspectRatio: `${width} / ${height}`, '--tag-tall': height / width } as CSSProperties}
      >
        {children}
      </div>
    </div>
  )
}

/** The tag's button: a notch standing out of the shell's edge, in the
 *  shell's colour there, its outline running on from the shell's. */
function ButtonNotch({ spot }: { spot: ButtonSpot }) {
  const side = spot.edge === 'left' || spot.edge === 'right'
  const along = `calc(${(spot.at * 100).toFixed(2)}% - 15px)`
  const top = spot.edge === 'top' || (side && spot.at < 0.5)
  return (
    <span aria-hidden title="The tag's button"
          className={cx('absolute border-2 border-ink', side ? 'h-[30px] w-[7px]' : 'h-[7px] w-[30px]', {
            right: '-right-[7px] rounded-r-[3px] border-l-0',
            left: '-left-[7px] rounded-l-[3px] border-r-0',
            top: '-top-[7px] rounded-t-[3px] border-b-0',
            bottom: '-bottom-[7px] rounded-b-[3px] border-t-0',
          }[spot.edge])}
          style={{ [side ? 'top' : 'left']: along, background: top ? 'var(--shell-top)' : 'var(--shell-bot)' }} />
  )
}

/** What the window shows before there is a picture: the four inks. */
export function InkPlaceholder({ label = 'Your picture appears here' }: { label?: string }) {
  return (
    <div className="absolute inset-0 grid place-items-center bg-[#fbfaf6]
                    bg-[linear-gradient(#0000000a_1px,transparent_1px),linear-gradient(90deg,#0000000a_1px,transparent_1px)] bg-[size:12px_12px]">
      <div className="flex flex-col items-center gap-3 px-4 text-center">
        <div className="flex">
          {['#141311', '#ffffff', '#d2392b', '#f0bd2b'].map((c) => (
            <span key={c} className="h-6 w-6 border border-black/20 first:border-r-0 [&:nth-child(2)]:border-r-0 [&:nth-child(3)]:border-r-0" style={{ background: c }} />
          ))}
        </div>
        <span className="font-display text-[14px] font-bold text-[#6b665c]">{label}</span>
      </div>
    </div>
  )
}
