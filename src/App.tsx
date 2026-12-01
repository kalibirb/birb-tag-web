import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from 'react'
import {
  faCircleCheck, faCircleNotch, faClock, faGear, faHandshake, faHouseSignal, faLinkSlash, faLock, faRotateRight, faSwatchbook, faTableCellsLarge,
  faToolbox, faTriangleExclamation, faWandMagicSparkles, faXmark,
} from '@fortawesome/free-solid-svg-icons'
import { faBluetoothB } from '@fortawesome/free-brands-svg-icons'
import { LINK_TIMING, OdLink, link, macBluetooth, rememberedChipId } from './lib/transport.ts'
import { useLink, useSessionSeconds } from './hooks/useLink.ts'
import { useBarsHidden } from './hooks/useBarsHidden.ts'
import { DEFAULT_ORIENTATION, DEFAULT_PANEL, ORIENTATIONS, orientationLabel, panelByKey, type Orientation, type Panel, type PanelKey } from './lib/panel.ts'
import { orientationOf, rotOf } from './lib/live.ts'
import type { OrientSync, Run, Tab } from './types.ts'
import type { Design, DesignIO, SlotDesign, SlotRef } from './panes/Create.tsx'
import { panelOfInfo, type GalleryInfo, type HaState } from './lib/protocol.ts'
import { GitHubLink, HeaderHelp, HelpLink, LeaderboardLink, WikiLink } from './components/HelpLink.tsx'
import { NewPinCard, UnlockCard } from './components/Pin.tsx'
import { Button, Card, Hint, cx } from './components/ui.tsx'
import { BirbMark, Icon, type IconDefinition } from './components/icons.tsx'
import { Announcement, HeaderConnect, Welcome, WelcomeNav } from './components/Welcome.tsx'
import { useConnect } from './hooks/useConnect.ts'
import type { UpdateJob } from './components/Firmware.tsx'
import { ConnectWaitCard, ReconnectBar, type ReconnectMode } from './components/Reconnect.tsx'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'
import { chunk, lazyRetry } from './components/lazyRetry.ts'
import { DEMO, DEMO_OFFERED, SIM_ENABLED, simLink, simMode } from './sim/flag.ts'
import { tagIdFrom } from './lib/bootscreen.ts'
import { adoptTagData, readTagData, writeTagData, type TagRef } from './lib/tagkeys.ts'
import { tagLinkFrom, type TagLink } from './lib/taglink.ts'
import { linkGate } from './lib/gate.ts'
import { readSetupMark, setupTemplatesTip, writeSetupMark, type SetupStep } from './lib/setup.ts'
import { applyUpdate, updateStore } from './lib/swclient.ts'
import { reloadSafe, showUpdatePrompt, type ReloadGuard } from './lib/appupdate.ts'

/* The demo tag is in every build (the lazy 'sim' chunk); the full simulator
 * only in dev and VITE_BIRB_SIM=1 builds. The literal import.meta.env test
 * lets the bundler drop what only the full one uses (sim/flag.ts). */
const SIM_FULL = import.meta.env.DEV || import.meta.env.VITE_BIRB_SIM === '1'
const SimPanel = lazy(() => import('./sim/SimPanel.tsx'))
/** The simulated tag's device, for the update dialog (the full simulator only). */
const simOtaDevice = async (): Promise<BluetoothDevice> => {
  const [{ getSimTag }, { simBluetoothDevice }] = await Promise.all([import('./sim/store.ts'), import('./sim/device.ts')])
  return simBluetoothDevice(getSimTag())
}
const connectSim = () => import('./sim/connect.ts').then((m) => m.connectSim())
/** The simulated tag's device ids (sim/device.ts): a session with one is the simulator's. */
const SIM_ID_PREFIX = 'birb-sim-'

/* The panes and the firmware update dialog: in chunks of their own, so the
 * front page's first paint doesn't wait for the editor and the dithering
 * package (WebAssembly, compiled on import). A failed fetch is tried three
 * times when a pane mounts, then shows the pane's error card. */
const loadCreate = chunk(() => import('./panes/Create.tsx'))
const loadSlots = chunk(() => import('./panes/Slots.tsx'))
const loadMet = chunk(() => import('./panes/Met.tsx'))
const loadTag = chunk(() => import('./panes/TagPane.tsx'))
const loadSettings = chunk(() => import('./panes/Settings.tsx'))
const loadFirmware = chunk(() => import('./components/Firmware.tsx'))
const loadSetup = chunk(() => import('./components/Setup.tsx'))
const PANE_CHUNKS = [loadCreate, loadSlots, loadMet, loadTag, loadSettings, loadFirmware, loadSetup]
/** Fetch every pane's chunk now, quietly: a failure is tried again later. */
function warmPanes() { for (const load of PANE_CHUNKS) void load().catch(() => {}) }
/** A lazy component whose chunk gets a couple more tries before React is told. */
function lazyPane<P extends object>(load: () => Promise<ComponentType<P>>) {
  return lazyRetry(async () => {
    for (let i = 0; ; i++) {
      try { return { default: await load() } } catch (e) {
        if (i >= 2) throw e
        await new Promise((r) => setTimeout(r, 1000 * (i + 1)))
      }
    }
  })
}
const CreatePane = lazyPane(() => loadCreate().then((m) => m.CreatePane))
const SlotsPane = lazyPane(() => loadSlots().then((m) => m.SlotsPane))
const MetPane = lazyPane(() => loadMet().then((m) => m.MetPane))
const TagPane = lazyPane(() => loadTag().then((m) => m.TagPane))
const SettingsPane = lazyPane(() => loadSettings().then((m) => m.SettingsPane))
const UpdateDialog = lazyPane(() => loadFirmware().then((m) => m.UpdateDialog))
const SetupWizard = lazyPane(() => loadSetup().then((m) => m.SetupWizard))
const TemplatesTip = lazyPane(() => loadSetup().then((m) => m.TemplatesTip))

/* Dev tooling (lib/render.ts window.__birbRender): that module comes with the
 * editor's chunk, so the front page stands in for it until then. The bundler
 * drops this from a real build. */
if (import.meta.env.DEV && typeof window !== 'undefined' && !window.__birbRender) {
  const standIn = async (text: string) => {
    await import('./lib/render.ts')                     // puts the real one in place
    if (window.__birbRender === standIn) throw new Error('lib/render.ts did not set window.__birbRender')
    return window.__birbRender!(text)
  }
  window.__birbRender = standIn
}

/** How long the tag keeps a link open, in seconds: 5 minutes after it opened
 *  until it's unlocked on the owner's own PIN. With INFO idleTimeout the
 *  owner's link closes after 5 minutes with nothing sent instead, or this
 *  ceiling after it opened. */
const SESSION_CAP_S = 300
const SESSION_CEILING_S = 1800
/** Tries at saving which way up on the tag before it waits for Try again. */
const ORIENT_TRIES = 3
/** How long a slot repaint is announced for: the slowest panel refresh, plus margin. */
const PAINT_NOTICE_MS = 75_000
const TABS: { key: Tab; label: string; icon: IconDefinition }[] = [
  { key: 'create', label: 'Create', icon: faWandMagicSparkles },
  { key: 'slots', label: 'Slots', icon: faTableCellsLarge },
  { key: 'met', label: 'Pass', icon: faHandshake },
  { key: 'tag', label: 'Tag Settings', icon: faGear },
  { key: 'templates', label: 'Templates', icon: faSwatchbook },
  { key: 'settings', label: 'Tools', icon: faToolbox },
]

/** The demo in the URL (?demo, &screen=), or none: what a reload comes back to. */
function setDemoUrl(screen: PanelKey | null) {
  const q = new URLSearchParams(location.search)
  for (const k of ['demo', 'screen', 'locked', 'newpin', 'sim']) q.delete(k)
  const rest = q.toString()
  const demo = screen === null ? '' : `demo${screen === DEFAULT_PANEL.key ? '' : `&screen=${screen}`}`
  const search = [demo, rest].filter(Boolean).join('&')
  try { history.replaceState(history.state, '', `${location.pathname}${search ? `?${search}` : ''}${location.hash}`) } catch { /* ignore */ }
}

export default function App() {
  const st = useLink()
  const busy = st.phase === 'busy'
  /** The sim panel: on at load (the full simulator, ?demo), or by "Try a demo tag". */
  const [simOn, setSimOn] = useState(SIM_ENABLED)
  /** Where the header has room for the simulator's chip, on a phone or a tablet. */
  const [simBar, setSimBar] = useState<HTMLElement | null>(null)
  /* The tag this page is working with (LinkState.tag), from the first unlock
   * on its owner's PIN. It stays when the link drops, so the next action
   * reconnects; End session, a factory reset or a different tag ends it. */
  const session = st.tag
  const sessionId = session?.id ?? null
  const sessionName = session?.name ?? null

  const linked = useLinkedTag()
  const connectFront = useConnect(linked)
  const [tab, setTabState] = useState<Tab>('create')
  /** Create's Save to slot brought the owner to Slots: picking a slot saves
   *  the picture there. Over once it's saved, cancelled, or another tab opens. */
  const [savingToSlot, setSavingToSlot] = useState(false)
  /** The slot that design was opened from: Slots starts with it picked. */
  const [saveFrom, setSaveFrom] = useState<SlotRef | null>(null)
  const setTab = useCallback((t: Tab) => {
    setTabState(t)
    if (t !== 'slots') setSavingToSlot(false)
    window.scrollTo({ top: 0 })
  }, [])
  const [note, setNote] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const say = useCallback((kind: 'ok' | 'err', text: string) => setNote({ kind, text }), [])

  /* A slot put on screen repaints for 20-60 s with the radio deaf; the
   * transport can't see that, so the app announces it and asks the tag when
   * it's done (link.awaitPaint). The notice's timeout is a backstop. */
  const [paint, setPaint] = useState<string | null>(null)
  const onPaint = useCallback((label: string) => {
    setPaint(label)
    void link.awaitPaint().then((done) => { if (done) setPaint((p) => (p === label ? null : p)) })
  }, [])
  useEffect(() => {
    if (!paint) return
    const t = setTimeout(() => setPaint(null), PAINT_NOTICE_MS)
    return () => clearTimeout(t)
  }, [paint])

  /* The prepared design (frame, live layout, preview) lives here so Slots can
   * store whatever Create currently has ready, without a second picker. */
  const [design, setDesign] = useState<Design | null>(null)
  /* Its own id per job, so a new one always remounts the dialog. */
  const [updateJob, setUpdateJob] = useState<(UpdateJob & { id: number }) | null>(null)
  const jobId = useRef(0)
  const startUpdate = useCallback((job: UpdateJob) => setUpdateJob({ ...job, id: ++jobId.current }), [])
  const onReady = useCallback((d: Design | null) => setDesign(d), [])
  /* Save and open design files: the editor owns them, Tools offers them too. */
  const designIO = useRef<DesignIO | null>(null)
  const showEditor = useCallback(() => setTab('create'), [setTab])
  /* The Templates tab: the editor's own (components/TemplatePicker.tsx), put
   * in this element by a portal, so this page isn't drawn again on every edit. */
  const [templatesHost, setTemplatesHost] = useState<HTMLDivElement | null>(null)
  const showTemplates = useCallback(() => setTab('templates'), [setTab])
  /* Edit design, in Slots: a slot's design for the editor, which takes it
   * when its chunk is here. It waits only as long as this tag's session does. */
  const [slotDesign, setSlotDesign] = useState<(SlotDesign & { session: string | null }) | null>(null)
  const editDesign = useCallback((d: SlotDesign) => { setSlotDesign({ ...d, session: link.getState().tag?.id ?? null }); setTab('create') }, [setTab])
  const slotDesignTaken = useCallback(() => setSlotDesign(null), [])
  /** The demo tag's slot 1 design, waiting for the editor to be at its size
   *  (below); `demoAsked` counts each one, so the wait looks again. */
  const demoOpen = useRef<SlotDesign | null>(null)
  const [demoAsked, setDemoAsked] = useState(0)

  /* One stop switch for whatever brings the link back (Reconnect, or an
   * action's ensureOnline()): reconnect() runs one at a time, so the first
   * caller's signal is the one it listens to. Stop throws it away. */
  const stopper = useRef<AbortController | null>(null)
  const stopSignal = useCallback(() => {
    if (!stopper.current || stopper.current.signal.aborted) stopper.current = new AbortController()
    return stopper.current.signal
  }, [])
  const stopReconnect = useCallback(() => { stopper.current?.abort(); stopper.current = null }, [])
  /** The bar's Reconnect: a click, so a tag the browser has forgotten (Chrome
   *  on a Mac) is found again through the chooser in that click's time. */
  const reconnect = useCallback(() => { void link.reconnect({ signal: stopSignal(), gesture: true }) }, [stopSignal])
  /** The same without a click (a restart, the update dialog closing): if the
   *  tag has to be picked again, the bar asks for a tap. */
  const reconnectAuto = useCallback(() => { void link.reconnect({ signal: stopSignal() }) }, [stopSignal])
  /** The page itself is unlocking the tag it just connected to again (the same
   *  tag picked from the chooser): its moment without the PIN is not a request for it. */
  const [unlocking, setUnlocking] = useState(false)

  /* Security (lib/gate.ts). Nothing about the tag is read or shown until its
   * owner's PIN is in: unlocked, and not on the random power-on PIN (which
   * anyone near the screen can read). When the tag wants its PIN typed again,
   * nothing read from it shows and nothing is sent to it until it's typed; the
   * editor and design files stay. Kept as state, adjusted while rendering, so
   * the panes never show for a frame in between. */
  const [gatedTag, setGatedTag] = useState<string | null>(null)
  const gate = linkGate(st, { unlocking, updating: !!updateJob, gatedTag })
  if (gate.gatedTag !== gatedTag) setGatedTag(gate.gatedTag)
  const { connected, owner, gated } = gate
  if (slotDesign && (gated || slotDesign.session !== sessionId)) setSlotDesign(null)
  /** Before any tag: the front page. */
  const welcome = !session && !connected
  /* The panes' chunks: fetched while the front page is idle, or at the first
   * pointer or focus on it, so they're here by the time a tag is. Not without
   * Web Bluetooth, unless the simulated tag stands in. */
  useEffect(() => {
    if (!welcome || !(OdLink.supported() || simOn)) return
    const idle = typeof requestIdleCallback === 'function' ? requestIdleCallback(warmPanes, { timeout: 4000 }) : null
    const timer = idle === null ? setTimeout(warmPanes, 1500) : null
    const opts = { capture: true, once: true } as const
    window.addEventListener('pointerdown', warmPanes, opts)
    window.addEventListener('focusin', warmPanes, opts)
    return () => {
      if (idle !== null) cancelIdleCallback(idle)
      if (timer !== null) clearTimeout(timer)
      window.removeEventListener('pointerdown', warmPanes, opts)
      window.removeEventListener('focusin', warmPanes, opts)
    }
  }, [welcome, simOn])
  /* A button that talks to the tag can be used: its owner's link is up, or it
   * dropped and run() brings it back first. */
  const canAct = gate.canAct

  /** For what stays in this browser (design files): never touches the link. */
  const runLocal: Run = useCallback(async (label, fn, opts) => {
    setNote(null)
    try {
      const msg = await fn()
      const text = typeof msg === 'string' ? msg : label
      if (text) say('ok', text)                        // no label, no message: done quietly
    } catch (e) {
      const text = (e as Error).message
      if (opts?.onError) opts.onError(text)
      else say('err', text)
    }
  }, [say])
  /** For what goes to the tag: a link that dropped comes back first, unlocked
   *  with this page's PIN. They are clicks, so a tag the browser has forgotten
   *  is found in the chooser in that click's time: checked straight away,
   *  before anything slow. */
  const run: Run = useCallback((label, fn, opts) => runLocal(label, async () => {
    if (link.getState().tag) {
      try {
        await link.ensureOnline({ signal: stopSignal(), gesture: true })
      } catch (e) {
        const s = link.getState()
        if (s.tag && s.pickAgain && s.phase === 'lost') return ''   // no message: the bar says it
        throw e
      }
    }
    try {
      return await fn()
    } catch (e) {
      if (/^disconnected while waiting/.test((e as Error).message)) {
        throw new Error('The connection to the tag dropped partway through. Try again: it reconnects first.')
      }
      throw e
    }
  }, opts), [runLocal, stopSignal])

  /* A restart comes back by itself. Once per link, never in a loop: while
   * connected the tag can't advertise to anyone else, and live text and
   * auto-cycle wait for the link to close. */
  const autoFor = useRef(-1)
  useEffect(() => {
    if (st.phase !== 'lost' || st.drop !== 'reboot' || !sessionId || st.reconnecting || updateJob) return
    if (autoFor.current === st.epoch) return
    autoFor.current = st.epoch
    reconnectAuto()
  }, [st.phase, st.drop, sessionId, st.reconnecting, st.epoch, updateJob, reconnectAuto])

  /** "Connect a different tag" from the reconnect bar. The same tag picked
   *  again is unlocked with this page's PIN; another one ends the session. */
  const pickOther = useCallback(() => {
    stopReconnect()
    // From the start: the same tag comes up locked for a moment before this
    // page unlocks it, which must not read as the tag wanting its PIN.
    setUnlocking(true)
    void (async () => {
      try {
        // Stop on the bar ends the connect after the chooser, which can otherwise hang.
        await link.pick(null, { signal: stopSignal() }) // throws if the chooser was closed, or the tag didn't answer
        const s = link.getState()
        if (s.tag && !s.unlocked) await link.reconnect({ signal: stopSignal() })
      } catch { /* the bar and the connect screen show the error */ } finally { setUnlocking(false) }
    })()
  }, [stopReconnect, stopSignal])

  /* The tag's INFO: read once per owner's link; kept, for the same tag, while
   * the link is down, so the panes keep what they know. */
  const [infoState, setInfoState] = useState<{ tag: string; epoch: number; info: GalleryInfo; at: number } | null>(null)
  const tagInfo = infoState && infoState.tag === sessionId ? infoState.info : null
  const infoAt = tagInfo ? infoState!.at : 0
  /** Read on the link that's up now. */
  const infoFresh = owner && !!tagInfo && infoState!.epoch === st.epoch
  const onInfo = useCallback((i: GalleryInfo) => {
    const s = link.getState()
    if (s.tag) setInfoState({ tag: s.tag.id, epoch: s.epoch, info: i, at: Date.now() })
  }, [])
  const refreshInfo = useCallback(async () => {
    try { onInfo(await link.galleryInfo()) } catch { /* no gallery, or busy */ }
  }, [onInfo])
  /** A rename went through (the tag's NAME reply): what's shown follows it at
   *  once, whether or not the INFO read after it comes back. */
  const onRenamed = useCallback((r: { name: string; custom: boolean }) => {
    setInfoState((i) => i && i.tag === link.getState().tag?.id ? { ...i, info: { ...i.info, name: r.name, customName: r.custom } } : i)
  }, [])
  /** Home Assistant access as the tag last answered (gallery sub 0x0E): the
   *  pill and its slot's badge follow it, whether or not an INFO read does. */
  const onHaChanged = useCallback((s: HaState) => {
    setInfoState((i) => i && i.tag === link.getState().tag?.id ? { ...i, info: { ...i.info, homeAssistant: s.on, haSlot: s.slot } } : i)
  }, [])

  /* Successes fade on their own; errors stay until dismissed. */
  useEffect(() => {
    if (note?.kind !== 'ok') return
    const t = setTimeout(() => setNote(null), 4000)
    return () => clearTimeout(t)
  }, [note])

  useEffect(() => { if (!connected) setPaint(null) }, [connected])
  useEffect(() => { if (owner) void refreshInfo() }, [owner, st.epoch, refreshInfo])

  /* The simulated tag's "Connection timeout" setting shortens its link limits.
   * The transport judges why a link went against the same numbers, so a drop
   * at them reads as the tag's timeout; a Mac's forgetting scales the same way. */
  const simSession = !!sessionId?.startsWith(SIM_ID_PREFIX)
  useEffect(() => {
    if (!simSession) return
    const real = { ...LINK_TIMING }
    let off: (() => void) | null = null
    let live = true
    void import('./sim/store.ts').then(({ getSimTag }) => {
      if (!live) return
      const tag = getSimTag()
      const sync = () => {
        const cap = tag.getSettings().capMs
        Object.assign(LINK_TIMING, {
          capMs: cap, idleMs: cap, ceilingMs: 6 * cap, slackMs: Math.min(real.slackMs, cap / 4),
          forgetMs: real.forgetMs * cap / real.capMs,
        })
      }
      sync()
      off = tag.subscribe(sync)
    })
    return () => { live = false; off?.(); Object.assign(LINK_TIMING, real) }
  }, [simSession])

  /* Set the tag's clock from this phone. Not while the tag repaints: it can't answer then. */
  const paintRef = useRef(paint)
  useEffect(() => { paintRef.current = paint }, [paint])
  const syncClock = useCallback(() => run('', async () => {
    if (paintRef.current) throw new Error('The tag is repainting; set the clock when it finishes.')
    const r = await link.timeSet(Math.floor(Date.now() / 1000), -new Date().getTimezoneOffset())
    await refreshInfo()
    return `Tag clock set: ${fmtClock(r.utc, r.tzMin, true)}`
  }), [run, refreshInfo])

  /* A missed INFO read (tag busy, a lost notification) must not hide the clock
   * and live text for the whole session: retry while idle, a few times. */
  const infoTries = useRef(0)
  useEffect(() => { if (!owner) infoTries.current = 0 }, [owner])
  useEffect(() => {
    if (!owner || infoFresh || busy || paint || infoTries.current >= 4) return
    const t = setTimeout(() => { infoTries.current++; void refreshInfo() }, 3000 + 3000 * infoTries.current)
    return () => clearTimeout(t)
  }, [owner, infoFresh, busy, paint, refreshInfo])

  /* ...and do it by itself once per link when the clock is unset, off by more
   * than a minute, or on another time zone. */
  const autoSynced = useRef(false)
  useEffect(() => { if (!connected) autoSynced.current = false }, [connected])
  useEffect(() => {
    if (autoSynced.current || !infoFresh || !tagInfo || tagInfo.rev < 2 || busy || paint) return
    autoSynced.current = true
    const drift = tagInfo.clockSet && tagInfo.utc
      ? Math.abs(tagInfo.utc + (Date.now() - infoAt) / 1000 - Date.now() / 1000) : Infinity
    if (drift <= 60 && tagInfo.tzMin === -new Date().getTimezoneOffset()) return
    // Quietly: a toast would replace whatever the user just did. The pill shows the result.
    void (async () => {
      try {
        await link.timeSet(Math.floor(Date.now() / 1000), -new Date().getTimezoneOffset())
        await refreshInfo()
      } catch { /* the pill still says Set clock */ }
    })()
  }, [tagInfo, infoFresh, infoAt, busy, paint, refreshInfo])

  /* What this browser keeps about the tag (lib/tagkeys.ts) goes by its chip
   * id: from INFO rev 6, from a default name (BirBTag + id), or remembered for
   * its address. Two tags can share a name, so a name is used only while
   * there is no id to go by. */
  const knownChip = useMemo(() => (sessionId ? rememberedChipId(sessionId) : null), [sessionId])
  const sessionChip = tagInfo?.chipId ?? tagIdFrom(sessionName) ?? knownChip
  const who = useMemo<TagRef | null>(() => (sessionName ? { name: sessionName, chipId: sessionChip } : null), [sessionName, sessionChip])
  const whoRef = useRef(who)
  useEffect(() => { whoRef.current = who }, [who])

  /* Screen orientation, applied the moment it's known. The tag keeps it
   * (INFO rev 3); this browser keeps a copy per tag, the only store before that. */
  const [orientation, setOrientationState] = useState<Orientation>(DEFAULT_ORIENTATION)
  const [panel, setPanel] = useState<Panel>(DEFAULT_PANEL)
  /** A change made here and not on the tag yet, and which tag it's for: the
   *  session's id (the name can change under it), and its chip id when known.
   *  `quiet`: copying this browser's value onto the tag, not a choice just made. */
  const [orientPending, setOrientPending] = useState<{ tag: string; chip: string | null; o: Orientation; quiet: boolean } | null>(null)
  const [orientSaving, setOrientSaving] = useState(false)
  const [orientError, setOrientError] = useState<string | null>(null)
  const orientTries = useRef(0)
  const orientPendingRef = useRef(orientPending)
  useEffect(() => { orientPendingRef.current = orientPending }, [orientPending])
  const tagInfoRef = useRef(tagInfo)
  useEffect(() => { tagInfoRef.current = tagInfo }, [tagInfo])
  /** Bumps on every disconnect: a write that ends after it is ignored. A
   *  choice waiting to be written comes back from this browser's copy once
   *  the next link's INFO is in. */
  const linkGen = useRef(0)
  useEffect(() => {
    if (connected) return
    linkGen.current++
    orientTries.current = 0
    setOrientPending(null); setOrientSaving(false); setOrientError(null)
  }, [connected])

  /* Once the id is known, what was kept by name moves to it (under the tag's
   * name now, and the one it had before a rename here). This browser's copy
   * shows at once; the tag's own replaces it once INFO is in (the effect
   * below, which runs after this one). */
  const namedAs = useRef<{ id: string; name: string } | null>(null)
  useEffect(() => {
    const prev = namedAs.current
    namedAs.current = sessionId && sessionName ? { id: sessionId, name: sessionName } : null
    if (!sessionId || !who) return
    if (sessionChip) adoptTagData(sessionChip, [sessionName, prev?.id === sessionId ? prev.name : null])
    setOrientationState(cachedOrientation(who) ?? DEFAULT_ORIENTATION)
  }, [sessionId, sessionName, sessionChip, who])

  /* Which screen the tag has: from its INFO once that's in, else this
   * browser's copy, so the editor is its size before then. Not known yet:
   * the editor's screen stays, rather than moving the design to a guess and back. */
  const infoPanel = useMemo(() => (tagInfo ? panelOfInfo(tagInfo) : null), [tagInfo])
  const keptPanel = useMemo(() => (who ? cachedPanel(who) : null), [who])
  const wantPanel = infoPanel ?? keptPanel
  if (wantPanel && !samePanel(wantPanel, panel)) setPanel(wantPanel)
  useEffect(() => { if (infoPanel && who) cachePanel(who, infoPanel) }, [infoPanel, who])
  /* The demo tag's slot 1 design opens as Edit design opens one, once its
   * INFO is in and the editor is at its size and way up. */
  useEffect(() => {
    const d = demoOpen.current
    if (!d || !infoFresh || !infoPanel || !samePanel(infoPanel, panel)) return
    if (orientation !== (tagInfo!.rot === null ? DEFAULT_ORIENTATION : orientationOf(tagInfo!.rot))) return
    demoOpen.current = null
    editDesign(d)
  }, [demoAsked, infoFresh, infoPanel, panel, orientation, tagInfo, editDesign])

  /* What the tag keeps wins, unless a change made here is still on its way to
   * it. A tag that can keep one but has none gets this browser's copy
   * (quietly); with no copy nothing is written, so "never set" stays apart
   * from "set to rot 0". */
  useEffect(() => {
    if (!tagInfo || !who || !sessionId) return
    if (!tagInfo.storesOrientation) { setOrientPending(null); forgetUnsaved(who); return }
    if (orientPendingRef.current) {
      // Chosen before INFO came in: note what the tag held, so a later
      // reconnect can tell whether another phone has changed it since.
      const u = readUnsaved(who)
      if (u && u.base === undefined) rememberUnsaved(who, { o: u.o, base: tagInfo.rot })
      return
    }
    /* A choice made here that never reached the tag: send it now, unless
     * another phone has set it since, which then wins. */
    const unsaved = readUnsaved(who)
    if (unsaved) {
      if (unsaved.o === (tagInfo.rot === null ? null : orientationOf(tagInfo.rot))) { forgetUnsaved(who) }
      else if (unsaved.base === undefined || unsaved.base === tagInfo.rot) {
        setOrientationState(unsaved.o)
        setOrientPending({ tag: sessionId, chip: sessionChip, o: unsaved.o, quiet: false })
        return
      } else {
        forgetUnsaved(who)
        if (tagInfo.rot !== null) {
          say('ok', `This tag was set to ${orientationLabel(orientationOf(tagInfo.rot), infoPanel ?? undefined).toLowerCase()} from another phone or computer, so that's used.`)
        }
      }
    }
    if (tagInfo.rot !== null) {
      const o = orientationOf(tagInfo.rot)
      setOrientationState(o)
      cacheOrientation(who, o)
      return
    }
    // Only ever this tag's own copy, kept by its chip id.
    const cached = cachedOrientation(who)
    if (cached) setOrientPending({ tag: sessionId, chip: sessionChip, o: cached, quiet: true })
  }, [tagInfo, infoPanel, who, sessionId, sessionChip, say])

  /* A choice made here. With the link down it's kept, the link is brought
   * back, and it's written once the link is up. */
  const setOrientation = useCallback((o: Orientation) => {
    setOrientationState(o)
    const t = link.getState().tag
    if (!t || t.id !== sessionId || !who) return
    cacheOrientation(who, o)
    if (tagInfo && !tagInfo.storesOrientation) return       // this browser only
    // Kept until the tag has it, with what the tag held then, so a dropped link doesn't lose it.
    rememberUnsaved(who, { o, base: tagInfo ? tagInfo.rot : undefined })
    orientTries.current = 0
    setOrientError(null)
    setOrientPending({ tag: t.id, chip: sessionChip, o, quiet: false })
    // Not while the tag wants its PIN typed: nothing goes to it before that.
    if (!owner && !gated) void link.ensureOnline({ signal: stopSignal(), gesture: true }).catch(() => { /* the bar says why */ })
  }, [tagInfo, who, sessionId, sessionChip, owner, gated, stopSignal])
  const retryOrientation = useCallback(() => { orientTries.current = 0; setOrientError(null) }, [])

  /* ...written once the tag can take it: unlocked with the owner's PIN, idle
   * and not repainting. A short wait lets quick taps end up as one write;
   * failures retry with backoff. Guarded by the session's tag id (a rename
   * changes the name) and the chip id it was chosen for. */
  const canWriteOrient = owner && !busy && !paint && !!tagInfo?.storesOrientation
  const infoChip = tagInfo?.chipId ?? null
  useEffect(() => {
    const p = orientPending
    if (!p || orientSaving || orientError || !canWriteOrient || p.tag !== sessionId) return
    if (p.chip && infoChip && p.chip !== infoChip) return
    const gen = linkGen.current
    const up = () => {
      const s = link.getState()
      return gen === linkGen.current && s.tag?.id === p.tag && (s.phase === 'ready' || s.phase === 'busy')
    }
    const t = setTimeout(() => {
      if (!up()) return
      setOrientSaving(true)
      const before = tagInfoRef.current
      void (async () => {
        try {
          const rot = await link.galleryOrientation(rotOf(p.o))
          if (gen !== linkGen.current) return
          // Half a turn from what the pictures were drawn for: turn them too.
          if (!p.quiet && before && rot !== null && ((before.rot ?? 0) ^ rot) === 2) {
            const panelNow = panelOfInfo(before) ?? DEFAULT_PANEL
            void run('', async () => {
              const m = await import('./lib/slotturn.ts')
              return m.turnMessage(await m.turnTagSlots(link, panelNow, before.slotCount, { chipId: before.chipId ?? null, device: link.getState().tag?.id ?? null }, p.o))
            })
          }
          orientTries.current = 0
          setInfoState((i) => i && i.tag === p.tag ? { ...i, info: { ...i.info, rot } } : i)
          setOrientPending((cur) => (cur && cur.tag === p.tag && cur.o === p.o ? null : cur))
          const w = whoRef.current
          if (w && link.getState().tag?.id === p.tag && readUnsaved(w)?.o === p.o) forgetUnsaved(w)
        } catch (e) {
          if (!up()) return                       // the link went: nothing to report
          if (++orientTries.current >= ORIENT_TRIES) {
            setOrientError((e as Error).message)
            if (!p.quiet) say('err', `Couldn't save which way up on the tag (${(e as Error).message}). Try again under Tag Settings → Which way up.`)
          }
        } finally {
          if (gen === linkGen.current) setOrientSaving(false)
        }
      })()
    }, orientTries.current ? 1500 * 2 ** (orientTries.current - 1) : 300)
    return () => clearTimeout(t)
  }, [orientPending, orientSaving, orientError, canWriteOrient, sessionId, infoChip, say, run])

  /* For the Tag Settings tab's "Which way up": where it stands with the tag. */
  const orientSync: OrientSync = !tagInfo ? { state: 'unknown' }
    : !tagInfo.storesOrientation ? { state: 'browser' }
      : orientError ? { state: 'failed', error: orientError }
        : orientSaving ? { state: 'saving' }
          : orientPending ? (!st.unlocked ? { state: 'waiting', why: 'locked' }
            : st.mustChangePin ? { state: 'waiting', why: 'pin' }
              : busy || paint ? { state: 'waiting', why: 'busy' } : { state: 'saving' })
            : tagInfo.rot === null ? { state: 'default' }
              : { state: 'saved' }

  /* ?demo: the simulated tag, pre-filled and connected. */
  useEffect(() => {
    if (DEMO) void import('./sim/demo.ts').then((m) => m.startDemo(m.demoOptionsFromUrl())).catch((e) => say('err', (e as Error).message))
  }, [say])
  /* "Try a demo tag": the same, at the size picked; the URL says so, so a
   * reload comes back to a demo. */
  const tryDemo = useCallback((screen: PanelKey) => {
    simMode.demo = true
    setSimOn(true)
    setDemoUrl(screen)
    void import('./sim/demo.ts').then((m) => m.startDemo({ screen })).catch((e) => say('err', (e as Error).message))
  }, [say])
  const endDemo = useCallback(() => { setDemoUrl(null); setSimOn(false); demoOpen.current = null }, [])
  useEffect(() => {
    const open = (e: Event) => { demoOpen.current = (e as CustomEvent<SlotDesign>).detail; setDemoAsked((n) => n + 1) }
    window.addEventListener('birb:demo-design', open)
    return () => window.removeEventListener('birb:demo-design', open)
  }, [])

  /* The sim finishes a repaint in seconds: drop the notice when it says so. */
  useEffect(() => {
    const done = () => { if (simLink.attached || simSession) setPaint(null) }
    window.addEventListener('birb:sim-painted', done)
    return () => window.removeEventListener('birb:sim-painted', done)
  }, [simSession])

  /* The tabs and panes: for the owner, and while their tag is away. */
  const app = gate.app
  /** On a phone, the header and tab bar out of the way while the page scrolls down (hooks/useBarsHidden). */
  const barsAway = useBarsHidden() && app
  /* The PIN card, on its own before any work with a tag, or above the tabs
   * when that tag wants its PIN again. On the random PIN of a new tag the tag
   * refuses everything until the owner picks their own. */
  const pinCard = gate.pinCard === 'unlock' ? <UnlockCard run={runLocal} /> : gate.pinCard === 'newPin' ? <NewPinCard run={runLocal} /> : null

  /* Setting up the tag (components/Setup.tsx). It opens by itself once the
   * owner has chosen their own PIN on a tag that was on its random one this
   * session, and from Run setup again. It shows in place of the panes (they
   * stay mounted). This browser remembers per tag whether it was finished or
   * left (lib/setup.ts), and brings back one never finished or left at the
   * step it got to. `fresh`: the run after the owner's first PIN; `passed`:
   * the steps moved on from. Kept as state, adjusted while rendering. */
  const [setup, setSetup] = useState<{ tag: string; fresh: boolean; passed: SetupStep[]; id: number } | null>(null)
  /** How many times it has opened: each opening's id. */
  const [setupRuns, setSetupRuns] = useState(0)
  /** The new-PIN card showed on this link: once the owner's PIN is in, setup opens. */
  const [newPinSeen, setNewPinSeen] = useState(false)
  /** The owner's link (tag and epoch) whose remembered setup was looked at. */
  const [setupLooked, setSetupLooked] = useState<string | null>(null)
  const ownerLinkKey = owner && sessionId ? `${sessionId}:${st.epoch}` : null
  if (gate.pinCard === 'newPin') {
    if (!newPinSeen) setNewPinSeen(true)
  } else if (newPinSeen && !connected) {
    setNewPinSeen(false)                         // left without choosing one: nothing to set up yet
  } else if (newPinSeen && ownerLinkKey) {
    setNewPinSeen(false)
    setSetupLooked(ownerLinkKey)
    setSetupRuns(setupRuns + 1)
    setSetup({ tag: sessionId!, fresh: true, passed: [], id: setupRuns + 1 })
  } else if (ownerLinkKey && setupLooked !== ownerLinkKey) {
    setSetupLooked(ownerLinkKey)
    const mark = setup?.tag !== sessionId ? readSetupMark(sessionId!) : null
    if (mark?.state === 'open') {
      setSetupRuns(setupRuns + 1)
      setSetup({ tag: sessionId!, fresh: mark.fresh, passed: mark.passed, id: setupRuns + 1 })
    }
  }
  /* Open until finished or left: so a page reloaded halfway brings it back. */
  useEffect(() => {
    if (setup) writeSetupMark(setup.tag, { state: 'open', fresh: setup.fresh, passed: setup.passed })
  }, [setup])
  /** The pop-up that suggests Templates after the first setup, until closed
   *  or the session ends. */
  const [templatesTip, setTemplatesTip] = useState(false)
  if (templatesTip && !app) setTemplatesTip(false)
  const closeSetup = (finished: boolean) => {
    if (setup) {
      writeSetupMark(setup.tag, { state: finished ? 'finished' : 'later', fresh: setup.fresh, passed: setup.passed })
      if (setupTemplatesTip(setup, finished)) setTemplatesTip(true)
    }
    setSetup(null)
  }
  /** Setup moved on from a step: kept, the wizard as it is (same id). */
  const setupPassed = useCallback((passed: SetupStep[]) => setSetup((s) => (s ? { ...s, passed } : s)), [])
  const runSetup = () => {
    if (!sessionId) return
    setSetupRuns(setupRuns + 1)
    setSetup({ tag: sessionId, fresh: false, passed: [], id: setupRuns + 1 })
    window.scrollTo({ top: 0 })
  }
  const setupOn = !!setup && setup.tag === sessionId && app && !gated
  /** The editor is showing: the page goes wide for it. */
  const editorWide = app && tab === 'create' && !setupOn
  /** A tab: one picked while setup shows leaves it for later. */
  const pickTab = (t: Tab) => {
    if (setupOn) closeSetup(false)
    setTab(t)
  }
  /* The editor mounts once and then stays, hidden while the connect screen
   * shows: a design survives a dropped link, Disconnect and a different tag. */
  const [createMounted, setCreateMounted] = useState(false)
  if (app && !createMounted) setCreateMounted(true)
  const sim = simLink.attached || simSession
  const idleTimeout = !!tagInfo?.idleTimeout
  /* Whether the last link was the owner's: the tag's limit on it differs. */
  const [lastOwner, setLastOwner] = useState(false)
  if (connected && lastOwner !== owner) setLastOwner(owner)
  const barMode: ReconnectMode | null = gate.bar

  /* A new version of the app is ready (lib/swclient.ts): a reload is offered
   * only when one is safe (lib/appupdate.ts). */
  const updateReady = useSyncExternalStore(updateStore.subscribe, updateStore.getSnapshot)
  const [updateLater, setUpdateLater] = useState(false)
  const reloadGuard: ReloadGuard = { phase: st.phase, transferring: !!st.progress, updating: !!updateJob, painting: paint !== null }
  const guardRef = useRef(reloadGuard)
  useEffect(() => { guardRef.current = reloadGuard })
  const reloadNow = useCallback(() => applyUpdate(() => {
    const s = link.getState()
    return reloadSafe({ ...guardRef.current, phase: s.phase, transferring: !!s.progress })
  }), [])

  return (
    <div className="min-h-dvh">
      {/* ----------------------------------------------------------- header */}
      {/* z-40: above the reconnect bar (z-30, just under it and later in the
          page), which would otherwise cover the Help menu hanging from it. */}
      <header data-bars className={cx('sticky top-0 z-40 border-b border-line bg-paper/85 backdrop-blur-xl transition-transform duration-200 motion-reduce:transition-none',
        barsAway && '-translate-y-full')}>
        {/* relative: the Help menu (HeaderHelp) hangs from the row's right edge. */}
        {/* With a tag, as wide as the editor (on every tab, so it never jumps); the front page's stays at 1152 px. */}
        {/* With a tag, from lg the tabs in the middle of the row, the brand and the pills each in a side. */}
        <div className={cx('relative mx-auto flex h-16 items-center gap-2 px-4 sm:gap-4',
          app ? 'max-w-[160rem] lg:grid lg:grid-cols-[1fr_auto_1fr] 2xl:px-6' : 'max-w-6xl')}>
          <Brand compact={!welcome || simOn} tight={simOn && app && !!tagInfo?.homeAssistant} tabs={app} />
          <span ref={setSimBar} className="shrink-0 empty:hidden lg:hidden" />

          {welcome && <WelcomeNav />}
          {/* Six tabs, as words: icons don't fit beside the brand and the pills.
              The brand's words only from xl, so a 1024 px screen fits them all. */}
          {app && (
            <nav className="mx-auto hidden shrink-0 items-center gap-1 rounded-block border border-line bg-card p-1 lg:flex">
              {TABS.map(({ key, label }) => (
                <button key={key} type="button" onClick={() => pickTab(key)} aria-current={tab === key && !setupOn ? 'page' : undefined}
                        className={cx('flex h-9 items-center whitespace-nowrap rounded-[2px] px-3 font-display text-[14px] font-bold transition xl:px-3.5',
                          tab === key && !setupOn ? 'bg-ink text-paper' : 'text-muted hover:bg-ink/[0.06] hover:text-ink')}>
                  {label}
                </button>
              ))}
            </nav>
          )}

          <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            {/* With a tag, one Help button: two links don't fit beside the pills. */}
            {welcome ? <><LeaderboardLink /><WikiLink /><HelpLink /><GitHubLink className="max-md:hidden" /></> : <HeaderHelp />}
            {app && tagInfo?.homeAssistant && <HaPill onOpen={() => pickTab('tag')} />}
            {owner && tagInfo && tagInfo.rev >= 2 && (
              <ClockPill info={tagInfo} at={infoAt} onSync={() => void syncClock()}
                         disabled={busy || paint !== null || !st.unlocked || st.mustChangePin} />
            )}
            {(connected || session) && (
              <SessionPill name={session?.name ?? st.deviceName} sim={sim}
                           state={connected ? 'online' : barMode === 'trying' ? 'reconnecting' : 'offline'}
                           idleTimeout={owner && idleTimeout} />
            )}
            {welcome && <HeaderConnect linked={linked} connect={connectFront} />}
            {connected && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void link.disconnect()}
                      aria-label="Disconnect" title="Disconnect and end the session with this tag (your designs stay)">
                {/* Its icon only: beside the tabs and the pills, the word doesn't fit. */}
                <Icon icon={faLinkSlash} className="text-[13px]" />
              </Button>
            )}
          </div>
        </div>
      </header>

      {welcome && <Announcement />}

      {session && barMode && !updateJob && (
        <ReconnectBar mode={barMode} drop={st.drop} error={barMode === 'trying' ? null : friendlyError(st.error)}
                      pickAgain={st.pickAgain} mac={macBluetooth()}
                      canStop={st.reconnecting || unlocking} name={session.name} idleTimeout={idleTimeout && lastOwner} canPick={OdLink.supported()}
                      onReconnect={reconnect} onStop={stopReconnect} onPickOther={pickOther}
                      onEnd={() => { stopReconnect(); void link.disconnect() }}
                      onFinishUpdate={/bootloader/.test(st.error ?? '') ? () => startUpdate({ mode: 'recover', fw: null }) : undefined} />
      )}

      {/* ------------------------------------------------------------- body */}
      {/* The editor takes the width of the screen (to 2560 px), its picture and side columns pinned; everything else stays at 1152 px.
          At its foot only a little room: the pinned columns would be pushed up by more. */}
      <main className={cx('mx-auto px-4', editorWide ? 'max-w-[160rem] 2xl:px-6' : 'max-w-6xl',
        !app ? 'pt-6 pb-16' : editorWide ? 'pt-4 pb-36 lg:pb-2' : 'pt-4 pb-36 lg:pt-6 lg:pb-16')}>
        {welcome && (
          <ErrorBoundary name="Front page">
            <Welcome linked={linked} connect={connectFront}
                     onConnectSim={SIM_FULL && simOn && !simMode.demo ? () => void connectSim().catch(() => {}) : undefined}
                     onTryDemo={DEMO_OFFERED ? tryDemo : undefined} />
          </ErrorBoundary>
        )}

        {/* Connected but not the owner yet: the PIN card and nothing else. */}
        {pinCard && <div className={cx(app && 'mb-6')}>{pinCard}</div>}

        {/* Setup, in place of the panes; kept (hidden) while its tag wants its PIN. */}
        {setup && setup.tag === sessionId && app && (
          <div hidden={!setupOn}>
            <ErrorBoundary name="Setup">
              <Suspense fallback={null}>
                <SetupWizard key={setup.id} run={run} busy={busy} painting={paint !== null} online={owner} epoch={st.epoch}
                             tagInfo={tagInfo} deviceName={session?.name ?? null} panel={panel} fresh={setup.fresh}
                             passed={setup.passed} onPassed={setupPassed}
                             refreshInfo={refreshInfo} onRenamed={onRenamed} onClose={closeSetup}
                             onCreate={() => { closeSetup(true); setTab('create') }} />
              </Suspense>
            </ErrorBoundary>
          </div>
        )}

        {(app || createMounted) && (
          <div hidden={!app || setupOn}>
            {/* One pane shows at a time (no spacing between them: it would push the editor's pinned
                columns up). Panes stay mounted, so they survive switching tabs and a dropped link. The
                tag's own panes are keyed by the session's tag, so another tag always starts empty. */}
            <div hidden={tab !== 'create'}>
              <ErrorBoundary name="Create">
                <Suspense fallback={null}>
                  {/* Not keyed: the editor keeps the user's design across tags. */}
                  <CreatePane busy={busy} painting={paint !== null} run={run} runLocal={runLocal} say={say}
                              panel={panel} orientation={orientation} onReady={onReady} online={owner} epoch={st.epoch}
                              tagId={sessionId} gated={gated} reconnectBar={!!(session && barMode && !updateJob)}
                              onSaveToSlot={(from) => { setTab('slots'); setSavingToSlot(true); setSaveFrom(from) }} onSyncClock={() => void syncClock()}
                              ioRef={designIO} onOpened={showEditor} onSetOrientation={setOrientation}
                              slotDesign={slotDesign} onSlotDesignTaken={slotDesignTaken}
                              templatesHost={templatesHost} templatesShown={app && tab === 'templates' && !setupOn} onShowTemplates={showTemplates}
                              caps={gated ? { known: false, live: false, clockSet: false, deviceName: sessionName }
                                : { known: tagInfo !== null, live: (tagInfo?.rev ?? 0) >= 2, clockSet: !!tagInfo?.clockSet, deviceName: session?.name ?? st.deviceName }} />
                </Suspense>
              </ErrorBoundary>
            </div>
            <div hidden={tab !== 'slots'}>
              {session && !gated ? (
                <ErrorBoundary name="Slots">
                  <Suspense fallback={null}>
                    <SlotsPane key={session.id} active={tab === 'slots' && !setupOn} busy={busy} painting={paint !== null} design={design}
                               run={run} runLocal={runLocal} onPaint={onPaint} onInfo={onInfo} tagInfo={tagInfo}
                               online={owner} epoch={st.epoch}
                               panel={panel} orientation={orientation} onGoCreate={() => setTab('create')}
                               saving={savingToSlot} onSaveDone={() => setSavingToSlot(false)} saveFrom={saveFrom}
                               io={designIO} onEditDesign={editDesign} />
                  </Suspense>
                </ErrorBoundary>
              ) : <PinFirst name={sessionName} connected={connected} what="its slots" />}
            </div>
            <div hidden={tab !== 'met'}>
              {/* The tags it met: this browser's copy shows while the link is
                  down; the tag's own, once it's read. */}
              {session && !gated ? (
                <ErrorBoundary name="Pass">
                  <Suspense fallback={null}>
                    <MetPane key={session.id} active={tab === 'met' && !setupOn} busy={busy} painting={paint !== null} run={run} runLocal={runLocal}
                             tagInfo={tagInfo} online={owner} epoch={st.epoch} who={who} deviceName={session.name}
                             refreshInfo={refreshInfo} />
                  </Suspense>
                </ErrorBoundary>
              ) : <PinFirst name={sessionName} connected={connected} what="the tags it met" />}
            </div>
            <div hidden={tab !== 'tag'}>
              {session && !gated ? (
                <ErrorBoundary name="Tag Settings">
                  <Suspense fallback={null}>
                    <TagPane key={session.id} active={tab === 'tag' && !setupOn} busy={busy} painting={paint !== null} run={run}
                             panel={panel} orientation={orientation} setOrientation={setOrientation}
                             orientSync={orientSync} onRetryOrientation={retryOrientation}
                             deviceName={session.name} tagInfo={tagInfo} infoAt={infoAt} refreshInfo={refreshInfo}
                             onRenamed={onRenamed} onHaChanged={onHaChanged} sim={sim} onStartUpdate={startUpdate} online={owner} epoch={st.epoch}
                             onRunSetup={runSetup} />
                  </Suspense>
                </ErrorBoundary>
              ) : <PinFirst name={sessionName} connected={connected} what="how it's doing and its settings" />}
            </div>
            <div ref={setTemplatesHost} hidden={tab !== 'templates'} />
            <div hidden={tab !== 'settings'}>
              <ErrorBoundary name="Tools">
                <Suspense fallback={null}>
                  <SettingsPane busy={busy} painting={paint !== null} run={run} panel={panel} orientation={orientation} online={canAct}
                                onSaveDesign={() => designIO.current?.save()} onOpenDesign={() => designIO.current?.open()} />
                </Suspense>
              </ErrorBoundary>
            </div>
          </div>
        )}
      </main>

      {/* ------------------------------------------------- mobile tab bar */}
      {app && (
        <nav data-bars className={cx('fixed inset-x-0 bottom-0 z-30 border-t border-line bg-paper/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl lg:hidden',
          'transition-transform duration-200 motion-reduce:transition-none', barsAway && 'translate-y-full')}>
          {/* Six even columns, none narrower than its label: on a 320 px phone the long
              labels take a few px from the others rather than wrapping. Under 320 px
              the words are a size smaller, so Tools isn't cut off. */}
          <div className="mx-auto grid max-w-md grid-cols-[repeat(6,minmax(max-content,1fr))]">
            {TABS.map(({ key, label, icon }) => {
              const on = tab === key && !setupOn
              return (
                <button key={key} type="button" onClick={() => pickTab(key)} aria-current={on ? 'page' : undefined}
                        className={cx('relative flex flex-col items-center gap-1 px-1 pb-2 pt-2.5 font-display text-[11px] font-bold transition min-[320px]:text-[12px]',
                          on ? 'text-ink' : 'text-muted')}>
                  <span className={cx('absolute inset-x-3 top-0 h-[3px] transition', on ? 'bg-accent' : 'bg-transparent')} />
                  <span className={cx('grid h-8 w-full max-w-12 place-items-center rounded-block transition', on && 'bg-ink text-paper')}>
                    <Icon icon={icon} className="text-[16px]" />
                  </span>
                  {label}
                </button>
              )
            })}
          </div>
        </nav>
      )}

      {/* ------------------------------------------ progress + toast dock */}
      {simOn && <Suspense fallback={null}><SimPanel orientation={orientation} bar={simBar} onEnd={endDemo} /></Suspense>}

      {templatesTip && (
        <ErrorBoundary name="Templates tip">
          <Suspense fallback={null}>
            <TemplatesTip onOpen={() => { setTemplatesTip(false); setTab('templates') }} onClose={() => setTemplatesTip(false)} />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* Lives here, not in the Tag Settings tab: entering update mode drops
          the link. Closing it brings the link back once, if the update didn't. */}
      {updateJob && (
        <ErrorBoundary key={updateJob.id} name="Firmware update">
          <Suspense fallback={null}>
            <UpdateDialog job={updateJob} simDevice={SIM_FULL && simOn ? simOtaDevice : undefined}
                          onClose={() => {
                            setUpdateJob(null)
                            const s = link.getState()
                            if (s.tag && s.phase !== 'ready' && s.phase !== 'busy' && s.phase !== 'connecting') reconnectAuto()
                            else if (s.tag && s.unlocked && !s.mustChangePin) void refreshInfo()
                          }} />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* What a toast says, read out: from regions that are always there, as
          one added with its words already in is often missed. */}
      <div role="status" className="sr-only">{note?.kind === 'ok' ? note.text : ''}</div>
      <div role="alert" className="sr-only">{note?.kind === 'err' ? note.text : ''}</div>
      {/* Over the editor's settings column, as wide as it, not its picture's buttons. */}
      <div className={cx(
        'pointer-events-none fixed inset-x-0 z-40 flex flex-col items-center gap-3 px-4 lg:items-end',
        editorWide ? 'lg:right-[max(0px,calc((100%-160rem)/2))] lg:left-auto lg:w-[20rem] xl:w-[24rem] 2xl:w-[28rem] 2xl:px-6' : 'lg:px-6',
        app && !barsAway ? 'bottom-[calc(84px+env(safe-area-inset-bottom))] lg:bottom-6' : 'bottom-[calc(1.5rem+env(safe-area-inset-bottom))] lg:bottom-6',
      )}>
        {note && (
          <div className={cx('pointer-events-auto flex w-full max-w-md animate-[birb-in_0.2s_ease-out] items-start gap-3 rounded-block border-2 bg-card px-4 py-3 text-sm shadow-float',
                 note.kind === 'err' ? 'border-accent' : 'border-ink')}>
            <Icon icon={note.kind === 'err' ? faTriangleExclamation : faCircleCheck}
                  className={cx('mt-0.5 text-[16px]', note.kind === 'err' ? 'text-accent' : 'text-ok')} />
            <span className={cx('min-w-0 flex-1 break-words font-medium', note.kind === 'err' && 'text-accent')}>{note.text}</span>
            <button type="button" aria-label="Dismiss" onClick={() => setNote(null)} className="text-muted hover:text-ink">
              <Icon icon={faXmark} className="text-[14px]" />
            </button>
          </div>
        )}
        {showUpdatePrompt(updateReady, updateLater, reloadGuard) && (
          <UpdateReady onReload={reloadNow} onLater={() => setUpdateLater(true)} />
        )}
        {st.progress
          ? <ProgressCard label={st.progress.label} done={st.progress.done} total={st.progress.total} />
          : paint ? <PaintCard label={paint} onDismiss={() => setPaint(null)} />
            /* The front page's connect after the chooser, still waiting. With a
               work tag the reconnect bar says so, with its own Stop. */
            : st.connectWait && st.phase === 'connecting' && !session && (
              <ConnectWaitCard key={st.connectWait.since} wait={st.connectWait} name={st.deviceName}
                               onStop={() => void link.disconnect()} />
            )}
      </div>
    </div>
  )
}

/** What a failed connect or reconnect said, for the reconnect bar: not the
 *  transport's plain "Tag disconnected." or a chooser closed on purpose, and
 *  "not reached" in words that don't repeat the line above it. */
function friendlyError(e: string | null): string | null {
  if (!e || e === 'Tag disconnected.' || /cancel/i.test(e)) return null
  if (/^Couldn't reach the tag/.test(e)) return "Couldn't reach it. Double-press its button to wake it (one press changes the picture), then tap Reconnect."
  return e
}

/** A new version of the app is installed and waiting. */
function UpdateReady({ onReload, onLater }: { onReload: () => void; onLater: () => void }) {
  return (
    <div role="status" className="pointer-events-auto flex w-full max-w-md animate-[birb-in_0.2s_ease-out] items-center gap-3 rounded-block border-2 border-ink bg-card px-4 py-2.5 text-sm shadow-float">
      <span className="flex-1 font-medium">New version ready</span>
      <Button size="sm" variant="primary" icon={faRotateRight} onClick={onReload}>Reload</Button>
      <button type="button" aria-label="Later" title="Later" onClick={onLater} className="text-muted hover:text-ink">
        <Icon icon={faXmark} className="text-[14px]" />
      </button>
    </div>
  )
}

/** In place of Slots, Pass and Tag Settings while the tag wants its PIN
 *  again: nothing read from it shows until then. */
function PinFirst({ name, connected, what }: { name: string | null; connected: boolean; what: string }) {
  return (
    <Card icon={faLock} title={`${name ?? 'The tag'} needs its PIN`} className="mx-auto max-w-md">
      <Hint className="-mt-2">
        {connected
          ? `Enter its PIN above to see ${what} again.`
          : `Reconnect (the bar at the top) and enter its PIN to see ${what} again.`}{' '}
        Your designs in Create are safe.
      </Hint>
    </Card>
  )
}

/* ------------------------------------------------------------------ pieces */
/** This browser's copy of a tag's orientation (lib/tagkeys.ts). */
function cachedOrientation(t: TagRef): Orientation | null {
  const v = readTagData(t, 'orient')
  return ORIENTATIONS.some((o) => o.key === v) ? v as Orientation : null
}
function cacheOrientation(t: TagRef, o: Orientation) { writeTagData(t, 'orient', o) }
/** This browser's copy of which screen a tag has: its key, and '!' after it
 *  for one that takes red and yellow swapped (lib/tagkeys.ts). */
function cachedPanel(t: TagRef): Panel | null {
  const v = readTagData(t, 'panel') ?? ''
  const p = panelByKey(v.replace(/!$/, ''))
  return p && v.endsWith('!') ? { ...p, wire: [0, 1, 3, 2] } : p
}
function cachePanel(t: TagRef, p: Panel) { writeTagData(t, 'panel', `${p.key}${p.wire[2] === 3 ? '!' : ''}`) }
/** The same screen, taking its inks the same way. */
const samePanel = (a: Panel, b: Panel) => a.key === b.key && a.wire.join() === b.wire.join()

/** A choice not on the tag yet: the orientation, and the tag's rot when it
 *  was made (null = none stored; undefined = not known yet). */
interface Unsaved { o: Orientation; base: number | null | undefined }
function readUnsaved(t: TagRef): Unsaved | null {
  try {
    const v = JSON.parse(readTagData(t, 'unsaved') ?? 'null') as { o?: unknown; base?: unknown } | null
    if (!v || !ORIENTATIONS.some((x) => x.key === v.o)) return null
    const base = v.base === null || (typeof v.base === 'number' && v.base >= 0 && v.base <= 3) ? v.base : undefined
    return { o: v.o as Orientation, base }
  } catch { return null }                       // unreadable: as if none
}
function rememberUnsaved(t: TagRef, u: Unsaved) {
  writeTagData(t, 'unsaved', JSON.stringify({ o: u.o, base: u.base ?? 'unknown' }))
}
function forgetUnsaved(t: TagRef) { writeTagData(t, 'unsaved', null) }

/** Local wall time from a tag clock, e.g. "14:32" or "Thu 25 Sep 14:32". */
function fmtClock(utc: number, tzMin: number, long = false): string {
  const d = new Date((utc + tzMin * 60) * 1000)
  const hm = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
  if (!long) return hm
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()]
  const mo = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]
  return `${wd} ${d.getUTCDate()} ${mo} ${hm}`
}

/** The tag's clock, ticking locally from the last INFO read; tap to sync. */
function ClockPill({ info, at, onSync, disabled }: { info: GalleryInfo; at: number; onSync: () => void; disabled: boolean }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 5_000); return () => clearInterval(id) }, [])
  const set = info.clockSet && !!info.utc
  const tagUtc = set ? info.utc! + Math.floor((now - at) / 1000) : 0
  const drift = set ? tagUtc - Math.floor(now / 1000) : 0
  const off = set && (Math.abs(drift) > 60 || info.tzMin !== -new Date().getTimezoneOffset())
  const title = !set ? "The tag's clock isn't set. Tap to set it from this phone."
    : `Tag clock: ${fmtClock(tagUtc, info.tzMin, true)}${off ? ` (off by ${Math.round(drift / 60)} min)` : ''}. Tap to sync with this phone.`
  return (
    <button type="button" onClick={onSync} disabled={disabled} title={title} aria-label={title}
            className={cx('flex h-8 items-center gap-1.5 rounded-block border px-2 text-[13px] transition disabled:opacity-50',
              !set ? 'border-accent bg-accent/10 font-display font-bold text-accent' : off ? 'border-warn text-warn' : 'border-line bg-card text-ink hover:border-ink')}>
      <Icon icon={faClock} className={cx('text-[12px]', set && 'hidden sm:inline-block')} />
      {set ? <span className="font-mono tabular-nums">{fmtClock(tagUtc, info.tzMin)}</span> : <span className="hidden sm:inline">Set clock</span>}
      {off && <span className="h-1.5 w-1.5 bg-warn" />}
    </button>
  )
}

/** The mark and the name. `compact`, with a tag: on a phone the pills need
 *  the room, so the mark only, and under 360 px not that either (`tight`:
 *  under 375). On the front page the name goes under 375 px. `tabs`: the six
 *  top tabs are beside it from lg, and the name waits for xl's room. */
function Brand({ compact, tight, tabs }: { compact: boolean; tight: boolean; tabs: boolean }) {
  return (
    <div className={cx('min-w-0 items-center gap-2 sm:gap-2.5', tight ? 'hidden min-[375px]:flex' : compact ? 'hidden min-[360px]:flex' : 'flex')}>
      <BirbMark className="h-8 w-8 shrink-0 shadow-red sm:h-9 sm:w-9" />
      <span className={cx('items-center font-display text-[20px] font-black tracking-tight sm:text-[22px]',
        compact ? cx('hidden sm:flex', tabs && 'lg:hidden xl:flex') : 'hidden min-[375px]:flex')}>
        BirB
        <span className="ml-1 bg-sun px-1 py-px text-[13px] font-extrabold tracking-normal text-[#141311] sm:ml-1.5 sm:px-1.5 sm:text-[16px]">Tag</span>
      </span>
    </div>
  )
}

/**
 * The link at a glance: the tag's name and how long this link has been open,
 * or that it's reconnecting / offline. Owns the session clock, so its
 * half-second tick re-renders only itself. Red in the last minute before the
 * tag's limit on the link.
 */
/** Home Assistant access is on for this tag. A tap opens its settings. */
function HaPill({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} aria-label="Home Assistant is on: open its settings"
            title="Home Assistant can send pictures to this tag (kept in its last slot). Its settings are under Tag Settings."
            className="flex h-8 items-center gap-1.5 rounded-block border border-line bg-card px-2 text-[13px] text-muted transition hover:border-ink/40 hover:text-ink sm:px-2.5">
      <Icon icon={faHouseSignal} className="text-[13px] text-[#18bcf2]" />
      {/* Its name only while the tabs are at the bottom: beside the top tabs there's no room. */}
      <span className="hidden font-display text-[12px] font-bold text-ink md:inline lg:hidden">Home Assistant</span>
    </button>
  )
}

function SessionPill({ name, state, idleTimeout, sim }: {
  name: string | null; state: 'online' | 'reconnecting' | 'offline'
  /** INFO idleTimeout, on the owner's link. */
  idleTimeout: boolean
  sim: boolean
}) {
  const secs = useSessionSeconds(state === 'online')
  const cap = idleTimeout ? SESSION_CEILING_S : SESSION_CAP_S
  const near = state === 'online' && secs > cap - 60
  const title = state === 'reconnecting' ? 'Reconnecting to the tag…'
    : state === 'offline' ? 'Not connected. Your work stays here, and the next thing you do with the tag reconnects.'
      : idleTimeout
        ? 'The tag closes the connection after 5 minutes with nothing sent, or 30 minutes after it opened. Your work stays here, and the next thing you do reconnects.'
        : 'The tag closes the connection 5 minutes after it opened. Your work stays here, and the next thing you do reconnects.'
  return (
    <span className={cx('flex h-8 items-center gap-1.5 rounded-block border px-2 text-[13px] sm:gap-2 sm:px-2.5',
      near ? 'border-accent text-accent' : state === 'online' ? 'border-line bg-card text-muted' : 'border-dashed border-line text-muted')}
      title={title}>
      {/* On a phone or a tablet the simulator's chip in the header says it. */}
      {sim
        ? <span className="hidden bg-sun px-1 font-mono text-[10px] font-bold text-[#141311] lg:inline" title="The simulated tag">SIM</span>
        : state === 'reconnecting' ? <Icon icon={faCircleNotch} className="animate-spin text-[12px] text-ink" />
          : <Icon icon={faBluetoothB} className={cx('text-[13px]', near ? 'text-accent' : state === 'online' ? 'text-ok' : 'text-muted')} />}
      {/* Cut short past 7rem: a long name (16 characters, in capitals) would push the header past the screen's edge. */}
      <span className="hidden max-w-[7rem] truncate font-display font-bold text-ink sm:block">{name ?? 'tag'}</span>
      {state === 'online'
        ? <span className="font-mono tabular-nums">{Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')}</span>
        : <span className="font-display text-[12px] font-semibold">{state === 'reconnecting' ? 'Reconnecting' : 'Offline'}</span>}
    </span>
  )
}

function DockCard({ children }: { children: ReactNode }) {
  return (
    <div className="pointer-events-auto w-full max-w-md animate-[birb-in_0.2s_ease-out] rounded-block border-2 border-ink bg-card p-4 shadow-float">
      {children}
    </div>
  )
}

function Indeterminate({ label }: { label: string }) {
  return (
    <div role="progressbar" aria-label={label} className="h-2 overflow-hidden border border-ink/20 bg-ink/[0.06]">
      {/* Standing still (less motion): all of it, faint, so it isn't read as a third done. */}
      <div className="h-full w-1/3 animate-[birb-slide_1.4s_ease-in-out_infinite] bg-accent motion-reduce:w-full motion-reduce:opacity-40" />
    </div>
  )
}

function ProgressCard({ label, done, total }: { label: string; done: number; total: number }) {
  const refreshing = done >= total && /refresh/i.test(label)
  const pct = Math.round((done / Math.max(1, total)) * 100)
  return (
    <DockCard>
      <div className="mb-2.5 flex items-baseline justify-between gap-3">
        <span className="font-display text-[15px] font-bold">{refreshing ? 'The tag is repainting' : label}</span>
        <span className="font-mono text-[12px] tabular-nums text-muted">{refreshing ? '20–60 s' : `${pct}%`}</span>
      </div>
      {refreshing ? <Indeterminate label="The tag is repainting" /> : (
        /* Twenty blocks, lit left to right. */
        <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}
             className="grid grid-cols-20 gap-[3px]">
          {Array.from({ length: 20 }, (_, i) => (
            <span key={i} className={cx('h-2.5 transition-colors', i < Math.round(pct / 5) ? 'bg-accent' : 'bg-ink/10')} />
          ))}
        </div>
      )}
      <Hint className="mt-2.5">Keep this screen open — the transfer stalls in a background tab.</Hint>
    </DockCard>
  )
}

function PaintCard({ label, onDismiss }: { label: string; onDismiss: () => void }) {
  return (
    <DockCard>
      <div className="mb-2.5 flex items-start justify-between gap-3">
        <span className="font-display text-[15px] font-bold">{label}</span>
        <button type="button" aria-label="Dismiss" onClick={onDismiss} className="text-muted hover:text-ink">
          <Icon icon={faXmark} className="text-[14px]" />
        </button>
      </div>
      <Indeterminate label={label} />
      <Hint className="mt-2.5">Usually 20–60 s. The tag can't answer until it finishes.</Hint>
    </DockCard>
  )
}

/** The tag a link names (its QR code and NFC link open
 *  https://birbtag.com/#BirBTag0B24D7, or #Kitchen once its owner named it), or null. */
function useLinkedTag(): TagLink | null {
  const [linked, setLinked] = useState(() => (typeof location === 'undefined' ? null : tagLinkFrom(location.hash)))
  useEffect(() => {
    const on = () => setLinked(tagLinkFrom(location.hash))
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return linked
}
