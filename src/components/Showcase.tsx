/**
 * The front page's tag: the example designs on a portrait tag, crossfading
 * every few seconds as the tag's button flips through its slots. It waits
 * while hovered or key-focused, while the page is hidden, and for the next
 * picture to arrive; with reduced motion it doesn't turn by itself.
 *
 * Only the picture showing and the next are in the page to begin with, so the
 * first paint fetches one small PNG. A picture that can't be had is left out
 * of the turn rather than stopping it.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react'
import { faPause, faPlay } from '@fortawesome/free-solid-svg-icons'
import { InkPlaceholder, TagFrame } from './TagFrame.tsx'
import { Icon } from './icons.tsx'
import { cx } from './ui.tsx'
import { exampleLabel, loadExamples, type Example } from '../lib/examples.ts'

/** How long each example stays up. */
const EVERY_MS = 4000

const REDUCED = '(prefers-reduced-motion: reduce)'
const subscribeReduced = (cb: () => void) => {
  const m = matchMedia(REDUCED)
  m.addEventListener('change', cb)
  return () => m.removeEventListener('change', cb)
}
const subscribeVisible = (cb: () => void) => {
  document.addEventListener('visibilitychange', cb)
  return () => document.removeEventListener('visibilitychange', cb)
}

export function Showcase({ className }: { className?: string }) {
  /* null while the list loads; empty when there is none (the four inks show). */
  const [list, setList] = useState<Example[] | null>(null)
  useEffect(() => {
    const stop = new AbortController()
    loadExamples(stop.signal).then(setList, () => { if (!stop.signal.aborted) setList([]) })
    return () => stop.abort()
  }, [])
  /* By name: pictures that arrived, and ones that couldn't be had. */
  const [loaded, setLoaded] = useState<ReadonlySet<string>>(() => new Set())
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set())
  const shown = (list ?? []).filter((e) => e.orientation === 'portrait' && !failed.has(e.name))
  const n = shown.length

  /* The one on screen, the one under it while it fades in, and how many are
   * in the page: the one showing and the next, then every one shown so far.
   * Positions in `shown`: one that fails drops out, and `at` wraps to fit. */
  const [pos, setPos] = useState({ at: 0, prev: -1, reach: 2 })
  /* Play or Pause pressed; until then, whatever the motion setting says. */
  const [choice, setChoice] = useState<'play' | 'pause' | null>(null)
  const [hover, setHover] = useState(false)
  const [keyFocus, setKeyFocus] = useState(false)
  const reduced = useSyncExternalStore(subscribeReduced, () => matchMedia(REDUCED).matches, () => false)
  const visible = useSyncExternalStore(subscribeVisible, () => document.visibilityState !== 'hidden', () => true)

  const at = n ? pos.at % n : 0
  const auto = (choice ?? (reduced ? 'pause' : 'play')) === 'play'
  const playing = auto && n > 1 && !hover && !keyFocus && visible
  const go = useCallback((k: number) => {
    if (!n) return
    const next = ((k % n) + n) % n
    setPos((p) => (p.at === next ? p : { at: next, prev: p.at, reach: Math.max(p.reach, next + 2) }))
  }, [n])

  /* The next one only once it's here: a slow line never fades to nothing. */
  const nextReady = n > 1 && loaded.has(shown[(at + 1) % n].name)
  useEffect(() => {
    if (!playing || !nextReady) return
    const t = setTimeout(() => go(at + 1), EVERY_MS)
    return () => clearTimeout(t)
  }, [playing, nextReady, at, go])

  const dots = useRef<(HTMLButtonElement | null)[]>([])
  const onDotKey = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const k = (at + step + n) % n
    go(k)
    dots.current[k]?.focus()
  }

  return (
    <figure role="region" aria-roledescription="carousel" aria-label="Example designs"
            className={cx('flex flex-col items-center', className)}
            onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHover(true) }}
            onPointerLeave={(e) => { if (e.pointerType === 'mouse') setHover(false) }}
            onFocus={(e) => setKeyFocus(e.target.matches(':focus-visible'))}
            onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setKeyFocus(false) }}>
      {/* The tag on a block of its own yellow, with a couple of its numbers stuck on. */}
      <div className="relative isolate px-5 py-5 sm:px-10">
        <div aria-hidden className="absolute inset-x-0 bottom-12 top-12 -z-10 rounded-block border-2 border-ink bg-sun shadow-hard-lg" />
        {/* On a narrow, tall phone the width caps the height, so the tag never
            runs past the screen (7rem: the page's, this block's and the shell's
            sides; 1.957 is 360 / 184). */}
        <TagFrame orientation="portrait" windowClassName="h-[min(56vh,460px,calc((100vw_-_7rem)*1.957))] lg:h-[min(62vh,540px)]">
          <div className="absolute inset-0">
            {list === null ? null : n === 0 ? <InkPlaceholder label="Your picture here" /> : shown.slice(0, pos.reach).map((ex, k) => (
              <Slide key={ex.name} ex={ex} label={exampleLabel(ex, k, n)} first={k === 0}
                     state={k === at ? 'on' : k === pos.prev ? 'under' : 'off'}
                     onLoad={() => setLoaded((s) => (s.has(ex.name) ? s : new Set(s).add(ex.name)))}
                     onError={() => setFailed((s) => (s.has(ex.name) ? s : new Set(s).add(ex.name)))} />
            ))}
          </div>
        </TagFrame>
        {/* From lg to 72rem the tag runs close to the page's edge: there the
            right one sits on the tag's edge, not past the screen's. */}
        <Sticker className="-left-9 top-24 hidden -rotate-3 sm:block">4 inks</Sticker>
        <Sticker className="-right-14 bottom-28 hidden rotate-2 sm:block lg:max-[72rem]:-right-8">184 × 360</Sticker>
      </div>

      {n > 1 && (
        <div className="mt-1 flex items-center gap-2">
          <button type="button" onClick={() => setChoice(auto ? 'pause' : 'play')}
                  aria-label={auto ? 'Pause the examples' : 'Play the examples'} title={auto ? 'Pause' : 'Play'}
                  className="grid h-8 w-8 place-items-center rounded-block border border-line bg-card text-ink transition hover:border-ink">
            <Icon icon={auto ? faPause : faPlay} className="text-[11px]" />
          </button>
          <div role="group" aria-label="Choose an example" className="flex items-center" onKeyDown={onDotKey}>
            {shown.map((ex, k) => (
              <button key={ex.name} type="button" ref={(el) => { dots.current[k] = el }} onClick={() => go(k)}
                      aria-label={`Show ${exampleLabel(ex, k, n)}`} aria-current={k === at ? 'true' : undefined}
                      tabIndex={k === at ? 0 : -1}
                      className="group grid h-8 w-6 place-items-center">
                <span className={cx('block h-2.5 transition-all',
                  k === at ? 'w-5 bg-ink' : 'w-2.5 bg-ink/25 group-hover:bg-ink/50')} />
              </button>
            ))}
          </div>
          <span className="ml-1 font-mono text-[11px] tabular-nums text-muted" aria-hidden>{at + 1} / {n}</span>
        </div>
      )}
      {/* Read out when someone changes it, not every few seconds by itself. */}
      <p className="sr-only" aria-live={playing ? 'off' : 'polite'}>{n ? exampleLabel(shown[at], at, n) : ''}</p>
    </figure>
  )
}

/**
 * One example in the window: fading in on top ('on'), whole under the one
 * fading in ('under'), or hidden. `ex.color`, the design before inks, is there
 * for a later "original, then converted" effect.
 */
function Slide({ ex, label, state, first, onLoad, onError }: {
  ex: Example; label: string; state: 'on' | 'under' | 'off'; first: boolean; onLoad: () => void; onError: () => void
}) {
  return (
    <img src={ex.tag} width={ex.width ?? 184} height={ex.height ?? 360} alt={state === 'on' ? label : ''}
         aria-hidden={state !== 'on' || undefined} decoding="async"
         loading={first ? 'eager' : 'lazy'} fetchPriority={first ? 'high' : 'low'} onLoad={onLoad} onError={onError}
         className={cx('absolute inset-0 h-full w-full select-none [image-rendering:pixelated]',
           state === 'on' ? 'z-[2] opacity-100 transition-opacity duration-700 ease-out'
             : state === 'under' ? 'z-[1] opacity-100' : 'z-0 opacity-0')} />
  )
}

function Sticker({ className, children }: { className?: string; children: string }) {
  return (
    <span aria-hidden className={cx('absolute z-10 border-2 border-ink bg-card px-2 py-1 font-mono text-[11px] font-bold uppercase tracking-[0.12em] text-ink shadow-hard', className)}>
      {children}
    </span>
  )
}
