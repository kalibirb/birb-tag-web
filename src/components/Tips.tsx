import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { faLightbulb } from '@fortawesome/free-regular-svg-icons'
import { faXmark } from '@fortawesome/free-solid-svg-icons'
import { Icon } from './icons.tsx'
import { cx } from './ui.tsx'
import { useBarsHidden } from '../hooks/useBarsHidden.ts'

/** The small button a crowded tip shrinks to, px. */
const CHIP = 36
type Room = 'full' | 'chip' | 'none'

/**
 * A tip in a bubble at the bottom right, above a phone's tab bar and under the
 * toasts. Its × turns tips off (hooks/useTips.ts).
 *
 * It never covers what `avoid` gives or a field being typed in: where it
 * would, it shrinks to a small button that shows it on a tap, or waits out of
 * sight until there's room.
 */
export function TipBubble({ id, text, more, avoid, onHide }: {
  /** Which tip this is: a different one starts afresh. */
  id: string
  text: ReactNode
  /** A second line, for a mouse and keyboard only (hidden on a touch screen). */
  more?: ReactNode
  avoid: () => (Element | null | undefined)[]
  onHide: () => void
}) {
  const box = useRef<HTMLElement>(null)
  /** The tab bar is out of the way (a phone, scrolling down): down to the edge. */
  const barsAway = useBarsHidden()
  const avoidNow = useRef(avoid)
  // Before the measuring below, which runs before paint too.
  useLayoutEffect(() => { avoidNow.current = avoid })
  const [room, setRoom] = useState<Room>('full')
  /** Shown from its small button until a tap elsewhere or another tip. */
  const [peek, setPeek] = useState<string | null>(null)
  const peeking = peek === id

  /* Measured (the bubble is laid out even while hidden) on scroll, resize,
   * height and focus changes and for each new tip, at most once a frame; first
   * before paint, so it never shows for a frame over what it mustn't cover. */
  useLayoutEffect(() => {
    let frame = 0
    const measure = () => {
      frame = 0
      const el = box.current
      if (!el) return
      const r = el.getBoundingClientRect()
      // A field being typed in: a phone's keyboard can bring it right down to the corner.
      const typing = document.activeElement?.closest('input, textarea, select, [contenteditable="true"]')
      const covers = (a: { left: number; top: number; right: number; bottom: number }) => [...avoidNow.current(), typing].some((e) => {
        const o = e?.getBoundingClientRect()
        return !!o && o.width > 0 && o.height > 0 && a.left < o.right && o.left < a.right && a.top < o.bottom && o.top < a.bottom
      })
      const chip = { left: r.right - CHIP, top: r.bottom - CHIP, right: r.right, bottom: r.bottom }
      setRoom(!covers(r) ? 'full' : !covers(chip) ? 'chip' : 'none')
    }
    const soon = () => { if (!frame) frame = requestAnimationFrame(measure) }
    measure()
    const vv = window.visualViewport
    window.addEventListener('scroll', soon, { passive: true, capture: true })
    window.addEventListener('resize', soon)
    vv?.addEventListener('resize', soon)                   // an on-screen keyboard opening or closing
    document.addEventListener('focusin', soon)
    document.addEventListener('focusout', soon)
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(soon)
    ro?.observe(document.documentElement)
    if (box.current) ro?.observe(box.current)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', soon, { capture: true })
      window.removeEventListener('resize', soon)
      vv?.removeEventListener('resize', soon)
      document.removeEventListener('focusin', soon)
      document.removeEventListener('focusout', soon)
      ro?.disconnect()
    }
  }, [id])

  // Shown from its button: a tap anywhere else puts it away again (and still does what it was for).
  useEffect(() => {
    if (!peeking) return
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setPeek(null) }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [peeking])

  const full = room === 'full' || peeking
  return (
    <div className={cx('pointer-events-none fixed right-3 z-[35] lg:bottom-6 lg:right-6',
      barsAway ? 'bottom-[calc(1.5rem+env(safe-area-inset-bottom))]' : 'bottom-[calc(84px+env(safe-area-inset-bottom))]')}>
      <aside ref={box} aria-label="Tip" className={cx(
        'pointer-events-auto flex w-[min(19rem,calc(100vw-1.5rem))] animate-[birb-in_0.2s_ease-out] items-start gap-2.5 rounded-block border-2 border-ink bg-card py-2 pl-2.5 pr-1 shadow-float',
        !full && 'invisible',
      )}>
        <span className="mt-1 grid h-6 w-6 shrink-0 place-items-center rounded-[2px] bg-sun text-[#141311]">
          <Icon icon={faLightbulb} className="text-[12px]" />
        </span>
        <div className="min-w-0 flex-1 space-y-1 py-1 text-[13px] leading-snug">
          <p>{text}</p>
          {more && <p className="hidden text-[12px] text-muted pointer-fine:block">{more}</p>}
        </div>
        <button type="button" onClick={onHide} aria-label="Turn tips off" title="Turn tips off (Tools turns them back on)"
                className="grid h-8 w-8 shrink-0 place-items-center text-muted hover:text-ink">
          <Icon icon={faXmark} className="text-[13px]" />
        </button>
      </aside>
      {room === 'chip' && !peeking && (
        <button type="button" onClick={() => setPeek(id)} aria-label="Show the tip" title="Show the tip"
                className="pointer-events-auto absolute bottom-0 right-0 grid place-items-center rounded-block border-2 border-ink bg-sun text-[#141311] shadow-hard"
                style={{ width: CHIP, height: CHIP }}>
          <Icon icon={faLightbulb} className="text-[15px]" />
        </button>
      )}
    </div>
  )
}
