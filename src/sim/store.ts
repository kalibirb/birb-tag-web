/**
 * The one simulated tag for this page. The full simulator's (SIM_FULL, dev)
 * lives in localStorage, so a reload is not a battery pull. The demo tag lives
 * in memory only, with a fixed id (sim/demo.ts endDemo clears what the app
 * keeps for it).
 */
import { simMode } from './flag.ts'
import { SimTag, type SimSnapshot, type SimStore } from './tag.ts'

/* The literal test, so a normal build leaves the kept tag out. */
const FULL = import.meta.env.DEV || import.meta.env.VITE_BIRB_SIM === '1'
const KEY = 'birb.sim.v1'

/** The demo tag's chip id: one for every visit, so the app's notes on it
 *  (name, way up, slot designs) don't pile up. */
export const DEMO_UID = 0xb12de0

const local: SimStore | null = FULL ? {
  load() {
    try { const s = localStorage.getItem(KEY); return s ? (JSON.parse(s) as SimSnapshot) : null } catch { return null }
  },
  save(s) {
    try { localStorage.setItem(KEY, JSON.stringify(s)) } catch { /* full or blocked */ }
  },
} : null

const memory = (): SimStore => {
  let snap: SimSnapshot | null = null
  return { load: () => snap, save: (s) => { snap = s } }
}

let tag: SimTag | null = null

export function getSimTag(): SimTag {
  if (!tag) tag = simMode.demo || !local ? new SimTag(memory(), { uid: DEMO_UID }) : new SimTag(local)
  return tag
}

/** The demo is over: the next getSimTag() makes a new one. */
export function dropSimTag() {
  tag?.dispose()
  tag = null
}

/** Throw the simulated tag away -- flash, PIN, everything -- and start a new one. */
export function forgetSimTag() {
  tag?.dispose()                 // no pending save may write the old tag back
  try { localStorage.removeItem(KEY) } catch { /* ignore */ }
  location.reload()
}

if (FULL && typeof window !== 'undefined') {
  // Save immediately when the page goes away, rather than after the debounce.
  window.addEventListener('pagehide', () => tag?.flush())
  // Another tab replaced the tag: this tab's copy is stale, so follow it.
  window.addEventListener('storage', (e) => {
    if (e.key === KEY && e.newValue === null && tag && !simMode.demo) { tag.dispose(); location.reload() }
  })
}

// Editing any sim module in dev: reload the page rather than end up with two
// tags, one holding the live link and one on screen. State survives in storage.
if (import.meta.hot) {
  import.meta.hot.dispose(() => { tag?.flush(); tag?.dispose(); location.reload() })
}
