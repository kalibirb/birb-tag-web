import { barsNow, holdBars } from '../hooks/useBarsHidden.ts'

/** Brings a part of the page into view: smoothly, unless the user asked for
 *  less motion. `focus`: moves keyboard focus to its heading (tabIndex -1)
 *  too, so the next Tab carries on from there, not from the top of the page. */
export function scrollToId(id: string, block: ScrollLogicalPosition = 'start', { focus = false }: { focus?: boolean } = {}) {
  const el = document.getElementById(id)
  if (!el) return
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  el.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block })
  if (!focus) return
  const target = el.matches('[tabindex]') ? el : el.querySelector<HTMLElement>('[tabindex="-1"]')
  target?.focus({ preventScroll: true })
}

/** Brings a part of the page into view as 'nearest' does, except that one
 *  above the line its scroll margin keeps clear (under what's pinned to the
 *  top) goes to that line: taller than the view, 'nearest' would leave its top
 *  under them. `block` 'start': to that line wherever it is. `upTo`: left as
 *  it is while its top is clear and upTo's foot shows, else to the line (a
 *  card, with a box in it). On a phone the page goes where the header and tab bar will be when it
 *  stops, and they're held so till then (hooks/useBarsHidden.ts). */
export function bringIn(el: Element | null, block?: 'start', upTo?: Element | null) {
  if (!el) return
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  const s = getComputedStyle(el)
  const clear = parseFloat(s.scrollMarginTop) || 0, below = parseFloat(s.scrollMarginBottom) || 0
  const r = el.getBoundingClientRect(), end = upTo ? upTo.getBoundingClientRect().bottom : r.bottom + below
  /** How far down the page goes for it to show under `line` and over `foot` (in the window): 0 to stay. */
  const shift = (line: number, foot: number) => {
    if (r.top >= line - 1 && (block && !upTo ? r.top <= line + 1 : end <= foot + 1)) return 0
    if (block || r.top < line) return r.top - line
    return Math.min(end - foot, r.top - line)
  }
  const bars = barsNow()
  if (!bars) {
    // In a box with its own scroll, all in view (the editor's pinned Layers column): only the box moves. The
    // browser's own would scroll the page as well, by as far as the box is pinned from its top.
    const box = ownBox(el)
    if (box) {
      const b = box.getBoundingClientRect(), d = shift(b.top + clear, b.bottom)
      if (d) box.scrollTo({ top: box.scrollTop + d, behavior: still ? 'auto' : 'smooth' })
      return
    }
    if (upTo && !shift(clear, innerHeight)) return
    el.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: block ?? (r.top < clear ? 'start' : 'nearest') })
    return
  }
  const head = document.querySelector('header[data-bars]')?.getBoundingClientRect().height ?? 0
  const tabs = document.querySelector('nav[data-bars]')?.getBoundingClientRect().height ?? 0
  const by = (away: boolean) => shift(clear + (away ? 0 : head), innerHeight - (away ? 0 : tabs))
  if (!by(bars.away)) return
  const y = scrollY, max = Math.max(0, document.documentElement.scrollHeight - innerHeight)
  const to = (away: boolean) => Math.round(Math.min(max, Math.max(0, y + by(away))))
  let away = true, top = to(true)
  if (bars.backAt(top)) { away = false; top = to(false) }
  holdBars(away, top)
  if (Math.abs(top - y) >= 1) window.scrollTo({ top, behavior: still ? 'auto' : 'smooth' })
}

/** The nearest box around `el` that scrolls on its own (not the page), when it's all in the window. */
function ownBox(el: Element) {
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY
    if ((o !== 'auto' && o !== 'scroll') || p.scrollHeight <= p.clientHeight + 1) continue
    const b = p.getBoundingClientRect()
    return b.top >= -1 && b.bottom <= innerHeight + 1 ? p : null
  }
  return null
}

/** Where the bars pinned to the top of the window end (the header, and the reconnect bar under it):
 *  what's above that is hidden. 0 when they're away. */
export function barsBottom() {
  let b = 0
  for (const el of document.querySelectorAll('header[data-bars], [data-top-bar]')) b = Math.max(b, el.getBoundingClientRect().bottom)
  return b
}

/** Brings a part of the page into view (bringIn) unless its top already shows: below the line its
 *  scroll margin keeps clear and `room` px or more above the foot of the view. For the editor's
 *  settings column on a computer, which shouldn't move for nothing. Not when it isn't shown. */
export function showTop(el: Element | null, room = 200) {
  if (!el || !el.getClientRects().length) return
  const top = el.getBoundingClientRect().top
  const line = parseFloat(getComputedStyle(el).scrollMarginTop) || 0
  if (top >= line - 1 && top <= innerHeight - room) return
  bringIn(el)
}
