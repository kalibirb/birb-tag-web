/**
 * The sim panel in a window of its own: SimPanel renders into it through a
 * portal; the tag and the link stay in this page. Module state, so
 * StrictMode's double effects can't open or close it twice.
 *
 * The window is about:blank, so it has this page's origin and CSP: the
 * stylesheets are copied in as they are (the CSP refuses styles built from
 * text). Closed by hand: beforeunload, and a poll as a backstop.
 */
export interface Popup { win: Window; root: HTMLElement }

let cur: Popup | null = null
let poll = 0
let mo: MutationObserver | null = null
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())

export const popoutStore = {
  subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f) } },
  get: (): Popup | null => cur,
}

const COPY = 'link[rel="stylesheet"], style, link[rel~="icon"]'
const isStyle = (n: Node | null): boolean => n instanceof Element ? n.matches(COPY) : !!n && isStyle(n.parentNode)

/** This page's stylesheets and icon, in its order, over any copied before. */
function copyStyles(to: Document): Promise<unknown> {
  for (const n of Array.from(to.head.querySelectorAll('[data-birb-copy]'))) n.remove()
  const loads: Promise<unknown>[] = []
  for (const n of Array.from(document.head.querySelectorAll(COPY))) {
    const c = to.importNode(n, true) as HTMLElement
    c.setAttribute('data-birb-copy', '')
    if (c.tagName === 'LINK' && (c as HTMLLinkElement).rel === 'stylesheet') {
      loads.push(new Promise((r) => { c.addEventListener('load', r); c.addEventListener('error', r) }))
    }
    to.head.append(c)
  }
  return Promise.all(loads)
}

/** The html element's lang, classes, data-* and style (through the CSSOM). */
function copyHtml(to: Document) {
  const a = document.documentElement, b = to.documentElement
  if (a.lang) b.lang = a.lang
  b.className = a.className
  for (const k of Object.keys(a.dataset)) b.dataset[k] = a.dataset[k]
  b.style.cssText = a.style.cssText
  to.body.className = document.body.className
}

/** Open it (from a click: a pop-up blocker lets only those through). False if blocked. */
export function popOut(title: string): boolean {
  if (cur && !cur.win.closed) { cur.win.focus(); return true }
  const W = 420, H = Math.min((screen.availHeight || 980) - 80, 900)
  const right = window.screenX + window.outerWidth + 8
  const L = right + W <= (screen.availWidth || Infinity) ? right : Math.max(0, window.screenX + window.outerWidth - W - 24)
  const w = window.open('', 'birb-sim', `popup,width=${W},height=${H},left=${L},top=${window.screenY + 40}`)
  if (!w) return false
  const d = w.document
  // A window of that name left from before (a reload) comes back as it was.
  d.head.replaceChildren()
  d.body.replaceChildren()
  d.title = title
  const vp = d.createElement('meta')
  vp.name = 'viewport'
  vp.content = 'width=device-width, initial-scale=1'
  d.head.append(vp)
  copyHtml(d)
  d.body.hidden = true          // until its styles are in
  void Promise.race([copyStyles(d), new Promise((r) => setTimeout(r, 1000))]).then(() => { d.body.hidden = false })
  const root = d.createElement('div')
  root.id = 'sim-root'
  d.body.append(root)
  w.addEventListener('beforeunload', () => popIn())
  poll = window.setInterval(() => { if (w.closed) popIn() }, 500)
  // Dev edits styles in place, and lazy chunks add theirs: copy again.
  let queued = false
  mo = new MutationObserver((muts) => {
    if (queued || !muts.some((m) => isStyle(m.target) || [...m.addedNodes, ...m.removedNodes].some(isStyle))) return
    queued = true
    requestAnimationFrame(() => { queued = false; if (cur?.win === w && !w.closed) void copyStyles(d) })
  })
  mo.observe(document.head, { childList: true, subtree: true, characterData: true })
  cur = { win: w, root }
  emit()
  w.focus()
  return true
}

/** The panel goes first (React unmounts it while its document is still
 *  there), then the window closes. */
export function popIn() {
  if (!cur) return
  clearInterval(poll)
  mo?.disconnect()
  mo = null
  const w = cur.win
  cur = null
  emit()
  if (!w.closed) w.close()
}

export function titlePopup(t: string) { if (cur && !cur.win.closed) cur.win.document.title = t }

export function focusPopup() { cur?.win.focus() }

if (typeof window !== 'undefined') window.addEventListener('pagehide', () => { if (cur && !cur.win.closed) cur.win.close() })
