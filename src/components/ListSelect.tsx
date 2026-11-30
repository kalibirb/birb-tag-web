import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { faCheck, faChevronDown } from '@fortawesome/free-solid-svg-icons'
import { barsBottom } from '../lib/scroll.ts'
import { Icon } from './icons.tsx'
import { control, cx } from './ui.tsx'

/** One choice. Its name is what shows, what's read out, and what typing finds. */
export interface ListOption<T extends string> {
  value: T
  label: string
  /** For its name, in the list and on the button: a font in its own face, say. */
  style?: CSSProperties
  /** What it shows is still loading: blank in the list, and a tap on it does nothing. */
  waiting?: boolean
}
export interface ListGroup<T extends string> { label: string; options: readonly ListOption<T>[] }

/** The list's tallest, px: it scrolls inside past that. */
const MAX_H = 352
/** As wide as this at least, px, when the button is narrower: all a 320 px screen has inside its gutters. */
const MIN_W = 288
/** Kept this far in from the screen's sides, px: the page's own gutter. */
const EDGE = 16
/** Letters typed this close together are one search, ms. */
const TYPE_MS = 700
/** Page Up and Page Down move this many options. */
const PAGE = 8

interface Place { left: number; width: number; up: boolean; max: number }

/**
 * A select whose list the page draws, not the browser, so each option can look
 * like what it picks (a phone's native list never shows that). The select-only
 * combobox of the ARIA practices: focus stays on the button and the list
 * follows it (aria-activedescendant).
 */
export function ListSelect<T extends string>({ value, onChange, groups, labelledBy, onOpenChange, className }: {
  value: T; onChange: (v: T) => void; groups: readonly ListGroup<T>[]
  labelledBy: string
  /** Told as the list opens and closes: to load what it shows, say. */
  onOpenChange?: (open: boolean) => void
  className?: string
}) {
  const id = useId()
  const flat = groups.flatMap((g) => g.options)
  const starts = groups.map((_, gi) => groups.slice(0, gi).reduce((n, g) => n + g.options.length, 0))
  const at = flat.findIndex((o) => o.value === value)
  const [open, setOpen] = useState(false)
  /** The option the keys or the pointer are on, while open. */
  const [active, setActive] = useState(0)
  const [place, setPlace] = useState<Place | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const typed = useRef({ text: '', at: 0 })
  /** The keys moved `active`: it's scrolled into view (the pointer's needn't be). */
  const byKey = useRef(false)
  const optId = (i: number) => `${id}o${i}`
  const listId = `${id}list`
  const clamp = (i: number) => Math.max(0, Math.min(flat.length - 1, i))

  useEffect(() => { onOpenChange?.(open) }, [open, onOpenChange])

  const show = (i: number) => { setActive(clamp(i)); setOpen(true) }
  const close = (refocus: boolean) => {
    setOpen(false); setPlace(null)
    if (refocus) buttonRef.current?.focus({ preventScroll: true })
  }
  const pick = (i: number, refocus = true) => {
    const o = flat[i]
    close(refocus)
    if (o && o.value !== value) onChange(o.value)
  }
  /** Where letters lead from `from`: one letter again and again steps through
   *  the names it starts; more letters go to the first name they all start. */
  const seek = (key: string, from: number): number | null => {
    const t = typed.current, now = Date.now()
    t.text = (now - t.at > TYPE_MS ? '' : t.text) + key.toLowerCase()
    t.at = now
    const same = [...t.text].every((c) => c === t.text[0])
    const want = same ? t.text[0] : t.text
    const first = Math.max(0, same ? from + 1 : from)
    for (let k = 0; k < flat.length; k++) {
      const i = (first + k) % flat.length
      if (flat[i].label.toLowerCase().startsWith(want)) return i
    }
    return null
  }

  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.ctrlKey || e.metaKey) return
    const typing = Date.now() - typed.current.at <= TYPE_MS && typed.current.text !== ''
    // A space while typing is part of a name ("Press Start").
    if (e.key.length === 1 && !e.altKey && (e.key !== ' ' || (open && typing))) {
      e.preventDefault()
      const i = seek(e.key, open ? active : at)
      byKey.current = true
      if (!open) show(i ?? at)
      else if (i !== null) setActive(i)
      return
    }
    if (!open) {
      const to = ({ ArrowDown: at, ArrowUp: at, Enter: at, ' ': at, Home: 0, End: flat.length - 1 } as Record<string, number>)[e.key]
      if (to === undefined) return
      e.preventDefault()
      byKey.current = true
      show(to)
      return
    }
    if (e.key === 'Escape') { e.preventDefault(); close(true); return }
    if (e.key === 'Tab') { pick(active, false); return }               // and on to the next control
    if (e.key === 'Enter' || e.key === ' ' || (e.altKey && e.key === 'ArrowUp')) { e.preventDefault(); pick(active); return }
    const to = ({ ArrowDown: active + 1, ArrowUp: active - 1, Home: 0, End: flat.length - 1, PageDown: active + PAGE, PageUp: active - PAGE } as Record<string, number>)[e.key]
    if (to === undefined) return
    e.preventDefault()
    byKey.current = true
    setActive(clamp(to))
  }

  /* Under the button, or over it when there's more room there; at least MIN_W
   * wide and inside the gutters. Measured before it paints and on resize. */
  useLayoutEffect(() => {
    if (!open) return
    const fit = () => {
      const b = buttonRef.current, l = listRef.current
      if (!b || !l) return
      const r = b.getBoundingClientRect(), vw = document.documentElement.clientWidth
      const width = Math.min(Math.max(r.width, MIN_W), vw - 2 * EDGE)
      const left = Math.max(EDGE, Math.min(r.left, vw - EDGE - width)) - r.left
      // Over the button, it stops at the bars pinned to the top, which would cover it.
      const below = window.innerHeight - r.bottom - 12, above = r.top - barsBottom() - 12
      const up = below < Math.min(MAX_H, l.scrollHeight) && above > below
      setPlace({ left, width, up, max: Math.max(120, Math.min(MAX_H, up ? above : below)) })
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [open])
  // Once placed, the chosen one in the middle of the list.
  const placed = place !== null
  useLayoutEffect(() => {
    const l = listRef.current, o = l?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (placed && l && o) l.scrollTop = o.offsetTop - (l.clientHeight - o.offsetHeight) / 2
  }, [placed])
  useEffect(() => {
    if (!open || !placed || !byKey.current) return
    byKey.current = false
    document.getElementById(optId(active))?.scrollIntoView({ block: 'nearest' })
  })
  // A tap or click anywhere else closes it, leaving the focus where that went.
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => { if (!rootRef.current?.contains(e.target as Node)) close(false) }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [open])

  const current = flat[at]
  return (
    <div ref={rootRef} className={cx('relative', className)}>
      <button
        ref={buttonRef} type="button" role="combobox" aria-haspopup="listbox" aria-expanded={open}
        aria-controls={open ? listId : undefined} aria-activedescendant={open ? optId(active) : undefined} aria-labelledby={labelledBy}
        onClick={() => (open ? close(true) : show(at))} onKeyDown={onKey}
        // Space picks on the way down; on the way up it would click the button and close the list again.
        onKeyUp={(e) => { if (e.key === ' ') e.preventDefault() }}
        onBlur={(e) => { if (open && !rootRef.current?.contains(e.relatedTarget as Node | null)) close(false) }}
        className={cx(control, 'flex h-10 cursor-pointer items-center gap-2 px-3 text-left', open && 'border-ink shadow-red')}
      >
        <span className="min-w-0 flex-1 truncate" style={current?.style}>{current?.label ?? value}</span>
        <Icon icon={faChevronDown} className={cx('shrink-0 text-[11px] text-muted transition', open && 'rotate-180')} />
      </button>
      {open && (
        <div
          ref={listRef} id={listId} role="listbox" aria-labelledby={labelledBy}
          onMouseDown={(e) => e.preventDefault()}   // the focus stays on the button
          className="absolute z-40 overflow-y-auto overscroll-contain rounded-block border-2 border-ink bg-card pb-1 shadow-hard"
          style={{ left: place?.left ?? 0, width: place?.width, maxHeight: place?.max ?? MAX_H, visibility: place ? undefined : 'hidden',
                   ...(place?.up ? { bottom: 'calc(100% + 6px)' } : { top: 'calc(100% + 6px)' }) }}
        >
          {groups.map((g, gi) => (
            <div key={g.label} role="group" aria-labelledby={`${id}g${gi}`}>
              <div id={`${id}g${gi}`} role="presentation"
                   className="sticky top-0 z-[1] bg-card px-3 pb-1 pt-2 font-mono text-[10.5px] font-medium uppercase leading-4 tracking-[0.16em] text-muted">
                {g.label}
              </div>
              {g.options.map((o, k) => {
                const i = starts[gi] + k
                return (
                  // Under the sticky group name when scrolled to (scroll-mt-7: its height).
                  <div key={o.value} id={optId(i)} role="option" aria-selected={i === at}
                       onPointerMove={() => { if (i !== active) setActive(i) }} onClick={() => pick(i)}
                       className={cx('flex h-10 cursor-pointer scroll-mt-7 items-center gap-2.5 px-3', i === active && 'bg-ink/[0.08]',
                                     o.waiting && 'pointer-events-none')}>
                    <Icon icon={faCheck} className={cx('w-3 shrink-0 text-[11px] text-accent', i !== at && 'invisible')} />
                    <span className={cx('min-w-0 truncate', o.waiting && 'opacity-0')} style={o.style}>{o.label}</span>
                  </div>
                )
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
