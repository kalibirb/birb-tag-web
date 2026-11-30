import { useDeferredValue, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { faRotate } from '@fortawesome/free-solid-svg-icons'
import { ICON_BLEED, ICON_SETS, type IconSet } from '../lib/compose.ts'
import { ICON_SET_LABELS, iconKey, loadIconSet, searchIcons, startersFirst, type CatalogueIcon } from '../lib/icons.ts'
import { bringIn } from '../lib/scroll.ts'
import { Button, Hint, Input, Segmented, cx } from './ui.tsx'

/** A design's icon or the catalogue's: its one path in the text's colour, sized by className.
 *  Here, not in components/icons.tsx, which every page loads first. */
export function IconShape({ icon, className }: { icon: { w: number; h: number; path: string }; className?: string }) {
  // As the editor draws it, past its box by ICON_BLEED; the scale gives the box className's size again.
  const b = Math.max(icon.w, icon.h) * ICON_BLEED
  return (
    <svg viewBox={`${-b} ${-b} ${icon.w + 2 * b} ${icon.h + 2 * b}`} className={className} style={{ transform: `scale(${1 + 2 * ICON_BLEED})` }}
         aria-hidden focusable="false">
      <path d={icon.path} fill="currentColor" />
    </svg>
  )
}

type Filter = IconSet | 'all'
const FILTERS: { value: Filter; label: string }[] = [{ value: 'all', label: 'All' }, ...ICON_SETS.map((s) => ({ value: s, label: ICON_SET_LABELS[s] }))]
/** How many the grid shows, and how many more each "More" adds: each is an SVG in the page, and a set has over a thousand. */
const PAGE = 96

/**
 * Font Awesome Free to choose from: search, a set filter and a grid. The
 * catalogue loads on first open, a set at a time, solid first, so the grid
 * fills early; only a page of icons is drawn at a time.
 */
export function IconPicker({ id, revealId, style, onPick, current, onClose }: {
  /** For the button that opens it (aria-controls). */
  id?: string
  /** What to bring into view as it opens, if more than itself (the row of buttons over it, say). */
  revealId?: string
  /** Its own: the scroll margin it's brought into view with, when that's itself. */
  style?: CSSProperties
  /** `keys`: picked from the keyboard (Enter or Space on a tile). */
  onPick: (icon: CatalogueIcon, keys: boolean) => void
  /** The icon being changed, marked in the grid (lib/icons.ts iconKey). */
  current?: string
  /** Esc in an empty search box. */
  onClose?: () => void
}) {
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const typed = useDeferredValue(query)
  const [sets, setSets] = useState<Partial<Record<IconSet, readonly CatalogueIcon[]>>>({})
  /** Each Try again is a new try; the one that failed, if it's the latest, says so. */
  const [tries, setTries] = useState(0)
  const [failed, setFailed] = useState<number | null>(null)
  const want = filter === 'all' ? ICON_SETS : [filter]
  useEffect(() => {
    let live = true
    void (async () => {
      for (const s of filter === 'all' ? ICON_SETS : [filter]) {
        try {
          const icons = await loadIconSet(s)
          if (!live) return
          setSets((had) => (had[s] ? had : { ...had, [s]: icons }))
        } catch {
          if (live) setFailed(tries)
          return
        }
      }
    })()
    return () => { live = false }
  }, [filter, tries])
  const pool = useMemo(() => (filter === 'all' ? ICON_SETS : [filter]).flatMap((s) => sets[s] ?? []), [filter, sets])
  const found = useMemo(() => (typed.trim() ? searchIcons(pool, typed) : startersFirst(pool)), [pool, typed])
  /** "More" pressed this many times, for this search: a new one starts at a page again. */
  const [more, setMore] = useState({ for: '', n: 0 })
  const searchKey = `${filter} ${typed}`
  const shown = found.slice(0, PAGE * (1 + (more.for === searchKey ? more.n : 0)))
  const error = failed === tries
  const loading = !error && want.some((s) => !sets[s])

  // On a computer the cursor in the search box, then into view (after, so a phone-sized window's scroll knows
  // the header goes for the typing).
  const box = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  /** As it was opened: brought into view once. */
  const reveal = useRef(revealId)
  useEffect(() => {
    if (typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches) search.current?.focus({ preventScroll: true })
    bringIn(reveal.current ? document.getElementById(reveal.current) : box.current)
  }, [])
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && !query && onClose) { e.preventDefault(); onClose() }
  }

  return (
    <div ref={box} id={id} className="space-y-3 scroll-mb-4" style={style}>
      <Input ref={search} type="search" placeholder="Search icons" aria-label="Search icons" value={query} enterKeyHint="search"
             autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(e) => setQuery(e.target.value)} onKeyDown={onKey} />
      <Segmented size="sm" label="Set" value={filter} onChange={setFilter} options={FILTERS} />
      {error ? (
        <div className="flex flex-wrap items-center gap-2">
          <Hint tone="err">Couldn't load the icons.</Hint>
          <Button size="sm" icon={faRotate} onClick={() => setTries((n) => n + 1)}>Try again</Button>
        </div>
      ) : (
        <p className="font-mono text-[11px] text-muted" aria-live="polite">
          {loading && !shown.length ? 'Loading icons…' : `${found.length} ${found.length === 1 ? 'icon' : 'icons'}${loading ? ' · loading more…' : ''}`}
        </p>
      )}
      {/* The grid's room is kept while the first set loads, so what scrolled this into view still shows all of it. */}
      {loading && !shown.length && <div aria-hidden className="h-80 rounded-block border border-line bg-paper" />}
      {shown.length > 0 && (
        <div className="max-h-80 overflow-y-auto overscroll-contain rounded-block border border-line bg-paper p-1.5">
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(2.75rem,1fr))] gap-1" aria-label="Icons">
            {shown.map((icon) => {
              const key = iconKey(icon), on = key === current
              const name = filter === 'all' ? `${icon.name} (${ICON_SET_LABELS[icon.set]})` : icon.name
              return (
                <li key={key}>
                  <button type="button" title={name} aria-label={name} aria-pressed={current === undefined ? undefined : on} onClick={(e) => onPick(icon, e.detail === 0)}
                          className={cx('grid aspect-square w-full place-items-center rounded-[2px] transition',
                            on ? 'bg-ink text-paper' : 'text-ink hover:bg-ink/[0.08] focus-visible:bg-ink/[0.08]')}>
                    <IconShape icon={icon} className="h-6 w-6" />
                  </button>
                </li>
              )
            })}
          </ul>
          {shown.length < found.length && (
            <Button size="sm" variant="ghost" block className="mt-1"
                    onClick={() => setMore((m) => ({ for: searchKey, n: m.for === searchKey ? m.n + 1 : 1 }))}>More</Button>
          )}
        </div>
      )}
      {filter === 'brands' && <Hint>Brand icons are trademarks of their owners.</Hint>}
    </div>
  )
}
