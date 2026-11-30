import { useSyncExternalStore } from 'react'
import { NARROW } from './useMedia.ts'

/*
 * On a phone, the header and the tab bar go after 10 px of scrolling down and
 * come back on 4 px up, near the top or foot of the page, or on a page too
 * short to scroll. A text field taking the focus sends them away too; keyboard
 * focus inside a bar (data-bars) keeps them.
 *
 * The app's own scroll (lib/scroll.ts bringIn) sets them as they'll be when it
 * stops and holds them (holdBars), 2 s at most once moving. A tap, a drag or
 * the wheel doesn't end the hold (headless Chrome carries on with the app's
 * scroll under them); the page moving away from the target for two frames
 * running, or for one and then nothing, does. 'Nothing' is counted in frames,
 * not time: a busy page is late with the app's next move.
 */
let hidden = false, wasTyping = false
let last = 0, anchor = 0, dir = 0, frame = 0
/** The app's scroll's target (holdBars) and direction (1 down, -1 up); whether it has started; how far short of the
 *  target the page was (< 0: past it) and how tall, when last seen; and whether it then moved away (the user's
 *  scroll, unless it heads back next). */
let held: number | null = null, heldDir = 0, moving = false, ahead = 0, tall = 0, doubt = false
/** `capped`: the hold's timer is set for holdUntil. `scrolls`, `holds`: counts, so a wait for quiet frames can tell
 *  whether one came. */
let holdTimer = 0, holdUntil = 0, capped = false, scrolls = 0, holds = 0
const listeners = new Set<() => void>()

const typing = () => {
  const a = document.activeElement
  if (a instanceof HTMLTextAreaElement) return true
  if (a instanceof HTMLInputElement) return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(a.type)
  return a instanceof HTMLElement && a.isContentEditable
}
/** Tabbed into a bar: not a tap, which leaves a tab's button focused on Android. */
const inBars = () => {
  const a = document.activeElement
  if (!a?.closest('[data-bars]')) return false
  try { return a.matches(':focus-visible') } catch { return true }
}
const pageEnd = () => document.documentElement.scrollHeight - window.innerHeight
/** Shown whatever the scroll: at the top or foot, or on a page too short to scroll. */
const shownAt = (y: number, max: number) => max < 120 || y < 64 || y >= max - 2

const set = (next: boolean) => { if (next !== hidden) { hidden = next; listeners.forEach((l) => l()) } }
/** The user's scroll again, measured from where the app's ended. */
const settle = () => { last = anchor = window.scrollY; dir = 0; wasTyping = typing() }
/** `user`: the user's scroll took over, so it counts from where the app's was going. */
function release(user = false) {
  if (held === null) return
  const to = held
  held = null
  doubt = false
  clearTimeout(holdTimer)
  settle()
  if (user) last = to
  // Short of the target (the page got shorter, or turned), the top or foot can still want them back.
  schedule()
}
/** Held `ms` more, but never past holdUntil. */
const holdFor = (ms: number) => {
  clearTimeout(holdTimer)
  const left = holdUntil - performance.now()
  capped = ms >= left
  holdTimer = window.setTimeout(timeUp, Math.max(0, Math.min(ms, left)))
}
/** At holdUntil let go at once, else after two frames with no scroll. As the user's if the page last moved away
 *  from the target. */
function timeUp() {
  if (capped) return release(doubt)
  const n = scrolls, h = holds
  requestAnimationFrame(() => requestAnimationFrame(() => { if (held !== null && scrolls === n && holds === h) release(doubt) }))
}

function update() {
  frame = 0
  const y = window.scrollY
  const max = pageEnd()
  const t = typing()
  const narrow = matchMedia(NARROW).matches
  if (held !== null && narrow) {
    if (t && !wasTyping && !inBars()) set(true)
    wasTyping = t
    const h = document.documentElement.scrollHeight, same = h === tall, a = (held - y) * heldDir, g = Math.abs(a)
    // Past it (a hand carrying on), or back from past it (the app's scroll heading back).
    const off = g - Math.abs(ahead), crossed = ahead > -2 && a <= -2, back = ahead <= -2 && a > -2
    tall = h
    ahead = a
    // There (its last pixel counts as the app's too).
    if (g < 2) { const to = held; release(); last = anchor = to; return }
    // At the foot short of it: the page got shorter.
    if (held > y && y >= max - 1) release()
    else {
      // Moving away (same page height, no one typing: a caret moves it) is the user's if it happens again or
      // nothing more comes for a moment: Chrome can draw one frame of a wheel turned under the app's scroll,
      // then take it back.
      const away = moving && same && !t && ((off >= 1 && !back) || crossed)
      if (away && doubt) release(true)
      else {
        if (away) { doubt = true; holdFor(100) }
        else if ((off < 0 || back) && doubt) { doubt = false; holdFor(300) }
        last = anchor = y
        dir = 0
        return
      }
    }
  }
  const d = Math.sign(y - last)
  if (d && d !== dir) { anchor = last; dir = d }
  last = y
  let next = hidden
  if (!narrow || inBars()) next = false
  else if (t && !wasTyping) next = true
  else if (!t && shownAt(y, max)) next = false
  else if (dir > 0 && y - anchor > 10) next = true
  else if (dir < 0 && anchor - y > 4) next = false
  wasTyping = t
  set(next)
}
function schedule() { if (!frame) frame = requestAnimationFrame(update) }
/** The app's scroll has stopped once still for a moment, or 2 s after its first move (the longest smooth scroll is
 *  about 1.5 s, and a busy page sees its end late). */
const onScroll = () => {
  scrolls++
  if (held !== null) {
    // Its first move toward there (not the last of one it took over from).
    if (!moving && (window.scrollY - last) * heldDir > 0) { moving = true; holdUntil = performance.now() + 2000 }
    holdFor(doubt ? 100 : 300)
  }
  schedule()
}
/** Still a moment more: Chrome fires 'scrollend' too when a wheel turned under the app's scroll goes nowhere. */
const onScrollEnd = () => { if (held !== null && !doubt) holdFor(150) }
const LISTEN = [['scroll', onScroll], ['resize', schedule], ['focusin', schedule], ['focusout', schedule],
  ['scrollend', onScrollEnd]] as const

function subscribe(changed: () => void) {
  if (!listeners.size) {
    last = anchor = window.scrollY
    wasTyping = false
    LISTEN.forEach(([e, f]) => window.addEventListener(e, f, { passive: true }))
  }
  listeners.add(changed)
  return () => {
    listeners.delete(changed)
    if (!listeners.size) {
      LISTEN.forEach(([e, f]) => window.removeEventListener(e, f))
      if (frame) cancelAnimationFrame(frame)
      frame = 0
      held = null
      doubt = false
      clearTimeout(holdTimer)
      hidden = false
    }
  }
}

/** The header and the tab bar are out of the way (a phone, scrolling down or typing). */
export function useBarsHidden(): boolean {
  return useSyncExternalStore(subscribe, () => hidden, () => false)
}

/** For lib/scroll.ts bringIn: whether the bars are away (or about to go), and whether they'd be back with the page
 *  at `y`. Null where they don't come and go. */
export function barsNow(): { away: boolean; backAt: (y: number) => boolean } | null {
  if (!listeners.size || !matchMedia(NARROW).matches) return null
  const t = typing(), kept = inBars()
  return { away: !kept && (hidden || (t && !wasTyping)), backAt: (y) => kept || (!t && shownAt(y, pageEnd())) }
}

/** The app is scrolling to `y`: the bars are set now as they'll be there, and held till it stops. */
export function holdBars(away: boolean, y: number) {
  if (!listeners.size || !matchMedia(NARROW).matches) return
  set(away)
  clearTimeout(holdTimer)
  const from = window.scrollY
  if (Math.abs(from - y) < 2) { held = null; settle(); return }
  held = y
  holds++
  heldDir = Math.sign(y - from)
  moving = false
  doubt = false
  ahead = Math.abs(y - from)
  tall = document.documentElement.scrollHeight
  last = anchor = from
  dir = 0
  // Till it starts moving (a big re-render, its own included, can hold that up).
  holdUntil = performance.now() + 1500
  holdFor(1500)
}
