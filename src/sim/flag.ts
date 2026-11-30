/**
 * The simulated tag's flags. Only this module of src/sim is in the app's
 * first load; the rest is the lazy 'sim' chunk.
 *
 *   - the demo tag, in every build: "Try a demo tag" or ?demo (sim/demo.ts).
 *     In memory only, keyless.
 *   - the full simulator, SIM_FULL: dev and VITE_BIRB_SIM=1 builds. App.tsx
 *     and SimPanel test the same literal, so a normal build leaves it out.
 * In a normal build ?sim=1 acts as ?demo, and ?sim=0 hides the demo (a stand
 * that takes only real tags).
 * SIM_ADVANCED: the panel's log, timings, sliders and quirks; on the live site
 * with ?advanced.
 */
const params = typeof location !== 'undefined' ? new URLSearchParams(location.search) : null
const url = params?.get('sim') ?? null
/* Each value read by its literal name, so the bundler puts in just that
 * value, not the whole env object. Node (the tests) has no import.meta.env. */
const envRead = <T>(read: () => T): T | undefined => { try { return read() } catch { return undefined } }
const DEV_BUILD = envRead(() => import.meta.env.DEV) === true
const SIM_ENV = envRead(() => import.meta.env.VITE_BIRB_SIM) === '1'

export const SIM_FULL: boolean = DEV_BUILD || SIM_ENV

const asked = params?.has('demo') ?? false

/** The demo at page load: ?demo (and on the live site ?sim=1, not ?sim=0). */
export const DEMO: boolean = SIM_FULL ? asked : url !== '0' && (asked || url !== null)

/** The panel at page load: the full simulator's tag, or the demo. */
export const SIM_ENABLED: boolean = SIM_FULL
  ? DEMO || (url === '0' ? false : url !== null ? true : SIM_ENV)
  : DEMO

/** "Try a demo tag" on the front page. Not with ?sim=0 on the live site; in
 *  the full simulator only while its own tag is off (?sim=0), as the two
 *  would share the panel. */
export const DEMO_OFFERED: boolean = SIM_FULL ? !SIM_ENABLED || DEMO : url !== '0'

export const SIM_ADVANCED: boolean = SIM_FULL || (params?.has('advanced') ?? false)

/** Whether the tag of this page is the demo's (in memory, fixed id). Set
 *  before the first getSimTag(): by ?demo, or by the front page's button. */
export const simMode = { demo: DEMO }

/** True while the link is attached to the simulator (for the header badge).
 *  Lives here, not in the sim modules, so reading it pulls in nothing. */
export const simLink = { attached: false }
