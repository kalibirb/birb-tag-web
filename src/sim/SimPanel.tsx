/**
 * The simulated tag, on screen: its e-paper glass, the LED, the button, and
 * what you'd otherwise do by hand -- pull the batteries, tap a phone on it.
 * SimAdvanced (?advanced, and the full simulator) and SimFull (the full
 * simulator only) add theirs. It can live in a window of its own (popout.ts).
 */
import { Suspense, lazy, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  faBatteryEmpty, faBed, faChevronDown, faCube, faDownLeftAndUpRightToCenter, faEyeSlash, faHand, faHandPointer, faMicrochip, faMoon,
  faPersonWalkingArrowRight, faQrcode, faRightFromBracket, faTowerBroadcast, faUpRightFromSquare, faXmark,
} from '@fortawesome/free-solid-svg-icons'
import { faNfcSymbol } from '@fortawesome/free-brands-svg-icons'
import { PANELS, displaySize, type Orientation, type PanelKey } from '../lib/panel.ts'
import { usePref } from '../hooks/usePref.ts'
import { NARROW, useMedia } from '../hooks/useMedia.ts'
import { Badge, Button, ConfirmButton, Segmented, cx } from '../components/ui.tsx'
import { Icon } from '../components/icons.tsx'
import { SIM_ADVANCED, simMode } from './flag.ts'
import { getSimTag } from './store.ts'
import { useGlass } from './glass.ts'
import { simIssuer, simNeighbour } from './met.ts'
import { endDemo, startDemo } from './demo.ts'
import { focusPopup, popIn, popOut, popoutStore, titlePopup } from './popout.ts'
import type { SimTag, SimView } from './tag.ts'
import { fmtWait, useNow, type PartProps } from './simui.ts'
import Sim3d from './Sim3d.tsx'

/* The full simulator's own controls: the literal test, so a normal build
 * leaves them out. The advanced ones load when shown. */
const FULL = import.meta.env.DEV || import.meta.env.VITE_BIRB_SIM === '1'
const SimFull = FULL ? lazy(() => import('./SimFull.tsx')) : null
const SimAdvanced = lazy(() => import('./SimAdvanced.tsx'))

function Advanced(p: PartProps & { full?: ReactNode }) {
  return SIM_ADVANCED ? <Suspense fallback={null}><SimAdvanced {...p} /></Suspense> : null
}

function useSim(tag: SimTag): SimView {
  return useSyncExternalStore((fn) => tag.subscribe(fn), () => tag.getView())
}

function SimScreen({ view, orientation, big }: { view: SimView; orientation: Orientation; big?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const panel = view.panel
  const { width, height } = displaySize(orientation, panel)

  useGlass(ref, view, orientation)

  const portrait = height > width
  return (
    <div className={cx('rounded-[5px] border-2 border-ink bg-gradient-to-b from-[var(--shell-top)] to-[var(--shell-bot)] p-2',
      portrait ? 'mx-auto w-fit' : 'w-full')}>
      <canvas ref={ref} width={width} height={height}
              className={cx('block rounded-[2px] border border-ink/60 [image-rendering:pixelated]', portrait ? (big ? 'h-[min(60vh,560px)]' : 'h-64') : 'w-full')}
              style={{ aspectRatio: `${width} / ${height}` }} />
    </div>
  )
}

/** Real flashes can be 2 ms; hold each lit state long enough to see. */
function useVisibleLed(color: string | null): string | null {
  const [shown, setShown] = useState<string | null>(null)
  const litAt = useRef(0)
  useEffect(() => {
    if (color) { litAt.current = performance.now(); setShown(color); return }
    const left = 90 - (performance.now() - litAt.current)
    if (left <= 0) { setShown(null); return }
    const t = setTimeout(() => setShown(null), left)
    return () => clearTimeout(t)
  }, [color])
  return shown
}

function SimLed({ color: c }: { color: string | null }) {
  return (
    <span title="LED" className="grid h-9 w-9 shrink-0 place-items-center rounded-block border-2 border-ink bg-[#1e1d1b]">
      <span className="h-3.5 w-3.5 transition-[background,box-shadow] duration-75"
            style={{ background: c ?? '#3a3935', boxShadow: c ? `0 0 14px 4px ${c}` : 'none' }} />
    </span>
  )
}

interface Press { down: boolean; press: (on: boolean) => void; disabled: boolean }
/** The button, pressed and let go as a finger would (the panel's own, and the one on the 3D tag). */
function usePress(tag: SimTag, disabled: boolean): Press {
  const [down, setDown] = useState(false)
  const isDown = useRef(false)
  const downAt = useRef(0)
  const release = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (release.current) clearTimeout(release.current)
    if (release.current || isDown.current) tag.buttonEdge(false)
    release.current = null
    isDown.current = false
  }, [tag])
  useEffect(() => { if (disabled && isDown.current) { isDown.current = false; setDown(false) } }, [disabled])
  const press = useCallback((on: boolean) => {
    if (on === isDown.current) return
    isDown.current = on
    setDown(on)
    if (release.current) { clearTimeout(release.current); release.current = null; tag.buttonEdge(false) }
    if (on) { downAt.current = performance.now(); tag.buttonEdge(true); return }
    // A trackpad tap can be a few ms long, inside the firmware's 30 ms
    // debounce, which would swallow the release: hold it to 40 ms at least.
    const left = 40 - (performance.now() - downAt.current)
    if (left > 0) release.current = setTimeout(() => { release.current = null; tag.buttonEdge(false) }, left)
    else tag.buttonEdge(false)
  }, [tag])
  return { down, press, disabled }
}

function PressButton({ down, press, disabled, tall }: Press & { tall?: boolean }) {
  /* Gone while it's held (full screen left): let go. */
  const mine = useRef(false)
  const hold = (on: boolean) => { mine.current = on; press(on) }
  useEffect(() => () => { if (mine.current) { mine.current = false; press(false) } }, [press])
  return (
    <button
      type="button" disabled={disabled} aria-label="The tag's button: press, tap two, three or five times, or hold"
      onPointerDown={(e) => { if (e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); hold(true) }}
      onPointerUp={() => hold(false)} onPointerCancel={() => hold(false)}
      onLostPointerCapture={() => hold(false)} onBlur={() => hold(false)}
      onKeyDown={(e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); hold(true) } }}
      onKeyUp={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); hold(false) } }}
      className={cx('flex flex-1 select-none items-center justify-center gap-2 rounded-block border-2 border-ink font-display text-[13px] font-bold transition-transform duration-75 disabled:opacity-40',
        tall ? 'h-11 touch-none' : 'h-9', down ? 'translate-x-[2px] translate-y-[2px] bg-ink text-paper' : 'bg-paper text-ink shadow-hard')}
    >
      <Icon icon={faHandPointer} className="text-[12px]" /> Button
    </button>
  )
}

/** A Pass tag to bring near, and the ones there. They stay a while; the tag
 *  hears them at its next listen, or at once after a double press. */
function PassSim({ tag, v }: { tag: SimTag; v: SimView }) {
  const nowMs = useNow(1000)
  const [working, setWorking] = useState(false)
  const m = v.met
  if (!m) return null
  /* Near for 15 minutes, or longer than one listen's wait. */
  const stayMs = Math.max(15 * 60_000, m.every * 60_000 * v.settings.timeScale * 1.5)
  const demo = simMode.demo
  const walk = () => {
    setWorking(true)
    // The demo meets it at once, close enough for any "How close".
    void simIssuer().then((i) => simNeighbour(i, demo ? { rssi: -50 - Math.floor(Math.random() * 11) } : {}))
      .then(async (n) => {
        tag.metNearby(n, stayMs)
        if (!demo) return
        await tag.demoMeetNow()
        window.dispatchEvent(new Event('birb:demo-met'))
      })
      .finally(() => setWorking(false))
  }
  const near = m.near.filter((n) => n.until > nowMs)
  const hint = !m.on ? 'Pass is off.' : demo ? 'Met at once. A real tag waits until it\'s disconnected.' : m.listening ? 'Listening…'
    : v.phase === 'connected' ? 'It listens once disconnected: double-press.' : 'Double-press: it listens now.'
  return (
    <div className="space-y-1.5">
      <Button size="sm" block icon={faPersonWalkingArrowRight} disabled={working} onClick={walk}
              title="A BirB tag with a name and message of its own comes near for a while">
        A Pass tag walks by
      </Button>
      {near.length > 0 && (
        <div className="space-y-1 text-[12px]">
          <ul>
            {near.map((n) => (
              <li key={`${n.label}${n.until}`} className={cx('flex justify-between gap-3', n.fake && 'text-accent')}>
                <span className="truncate">{n.label}</span>
                <span className="shrink-0 font-mono text-muted">{fmtWait(n.until - nowMs)}</span>
              </li>
            ))}
          </ul>
          <p className="text-muted">{hint}</p>
          <Button size="sm" block variant="ghost" onClick={() => tag.metLeave()}>Everyone walks away</Button>
        </div>
      )}
    </div>
  )
}

/** Where the tag stands, in a few words (SimAdvanced's Details has the rest). */
const statusText = (v: SimView): string => {
  if (v.phase === 'bootloader') return 'Updating firmware'
  if (v.paint) return 'Drawing…'
  if (v.busy) return 'Busy…'
  switch (v.phase) {
    case 'off': return 'No power'
    case 'booting': return 'Starting…'
    case 'advertising': return v.stealth ? 'Stealth: five presses end it' : v.resting ? 'Asleep: press the button'
      : v.awayUntil !== null ? 'Out of range' : 'Ready to connect'
    case 'connected': return v.power?.sleepNow ? 'Sleeps once disconnected' : v.unlocked ? 'Connected' : 'Connected, locked'
    case 'asleep': return 'Asleep: press the button'
  }
}

/** Where the panel is: in the page (docked) or in a window of its own. */
type Mode = 'dock' | 'window'

const onVisibility = (f: () => void) => { document.addEventListener('visibilitychange', f); return () => document.removeEventListener('visibilitychange', f) }

/** The panel's header and everything under it, wherever it is. */
function SimBody({ tag, v, led, orientation, mode, three, setThree, onCollapse, onEnd }: {
  tag: SimTag; v: SimView; led: string | null; orientation: Orientation; mode: Mode
  /** The tag in 3D (experimental). */
  three: boolean; setThree: (on: boolean) => void
  onCollapse: () => void; onEnd?: () => void
}) {
  const [msg, setMsg] = useState<string | null>(null)
  const [blocked, setBlocked] = useState(false)
  const [ending, setEnding] = useState(false)
  useEffect(() => { if (!blocked) return; const t = setTimeout(() => setBlocked(false), 6000); return () => clearTimeout(t) }, [blocked])
  const alive = v.phase === 'advertising' || v.phase === 'connected'
  const button = usePress(tag, !alive && v.phase !== 'asleep')
  /* Only on a computer: a phone or a touch tablet would open it as a tab. */
  const canPop = useMedia('(min-width: 1024px) and (hover: hover) and (pointer: fine)') && typeof window.open === 'function'
  const demo = simMode.demo
  const name = v.phase === 'bootloader' ? 'OTA' : v.name
  /* The tag runs on this page's timers, which the browser slows while it is hidden. */
  const pageHidden = useSyncExternalStore(onVisibility, () => document.visibilityState === 'hidden')
  /* The demo fills the tag again at another size; the full simulator's tag
   * has its screen swapped (new batteries, slots of that size). */
  const setScreen = (k: PanelKey) => { if (demo) void startDemo({ screen: k }).catch((e) => setMsg((e as Error).message)); else tag.setScreen(k) }

  return (
    <>
      <header className={cx('flex items-center gap-2 border-b-2 border-ink px-3 py-2', mode === 'window' && 'sticky top-0 z-10 bg-card')}>
        <Icon icon={faMicrochip} className="text-[13px]" />
        <span className="font-display text-[15px] font-extrabold">Simulated tag</span>
        <span className="truncate font-mono text-[11px] text-muted">{name}</span>
        {v.stealth && <Badge tone="accent">stealth</Badge>}
        {demo && <Badge tone="sun">demo</Badge>}
        <span className="ml-auto flex shrink-0 items-center gap-3">
          {mode === 'dock' && canPop && (
            <button type="button" aria-label="Pop out" title="Open in its own window" className="text-muted hover:text-ink"
                    onClick={() => setBlocked(!popOut(`${name} · BirB sim`))}>
              <Icon icon={faUpRightFromSquare} className="text-[12px]" />
            </button>
          )}
          {mode === 'window' ? (
            <button type="button" aria-label="Put back in the page" title="Put back in the page" onClick={popIn} className="text-muted hover:text-ink">
              <Icon icon={faDownLeftAndUpRightToCenter} className="text-[12px]" />
            </button>
          ) : (
            <button type="button" aria-label="Collapse" onClick={onCollapse} className="text-muted hover:text-ink">
              <Icon icon={faChevronDown} className="text-[12px]" />
            </button>
          )}
        </span>
      </header>
      {blocked && <p role="status" className="border-b border-line px-3 py-1.5 text-[12px] text-accent">Pop-up blocked. Allow pop-ups for this site.</p>}
      {mode === 'window' && pageHidden && (
        <p className="border-b border-line px-3 py-1.5 text-[12px] text-muted">The page is hidden: the tag runs slow.</p>
      )}

      <div className={cx('space-y-3 p-3', mode === 'dock' ? 'overflow-y-auto' : 'flex-1')}>
        <div className="flex gap-2">
          <Segmented size="sm" label="Screen size" className="flex-1" value={v.panel.key} onChange={(x) => setScreen(x as PanelKey)}
                     options={PANELS.map((p) => ({ value: p.key, label: `${p.key === '2.6' ? '2.66' : p.key}″`, title: `${p.nativeWidth}×${p.nativeHeight}` }))} />
          <Button size="sm" icon={faCube} className="!h-auto !px-2.5" variant={three ? 'primary' : 'soft'} aria-pressed={three}
                  title="See it in 3D (experimental)" onClick={() => setThree(!three)}>3D</Button>
        </div>
        {three
          ? <Sim3d view={v} orientation={orientation} led={led} big={mode === 'window'} down={button.down} onPress={button.disabled ? null : button.press}
                   onFail={() => { setThree(false); setMsg("This browser can't show 3D.") }} bar={<PressButton {...button} tall />} />
          : <SimScreen view={v} orientation={orientation} big={mode === 'window'} />}

        <div className="flex items-center gap-2">
          <SimLed color={led} />
          <PressButton {...button} />
        </div>
        {/* The multi-tap gestures and the hold, pressed as a person does
            (humanTap): two and three briskly, five at an easy count. */}
        <div className="grid grid-cols-4 gap-2">
          {/* A sleeping tag takes it too: the first press wakes it. */}
          <Button size="sm" block className="!px-1" disabled={!alive && v.phase !== 'asleep'} onClick={() => void tag.humanTap(2)}
                  aria-label="Double-press: wake"
                  title={v.stealth ? 'Double-press: in stealth only one red blink — nothing to wake'
                    : 'Double-press: wakes it — fast advertising for 60 s, two blue blinks, the picture stays; lets go of a phone quiet for 10 s'}>
            <Icon icon={faTowerBroadcast} className="text-[12px]" />×2
          </Button>
          <Button size="sm" block className="!px-1" title={v.stealth ? 'Tap three times: the stealth screen (no PIN, no QR code)' : 'Tap three times: the boot screen'}
                  disabled={!alive} onClick={() => void tag.humanTap(3)}>
            <Icon icon={faQrcode} className="text-[12px]" />×3
          </Button>
          <Button size="sm" block className="!px-1" disabled={!alive} onClick={() => void tag.humanTap(5)} aria-label="Tap five times: stealth"
                  title={v.stealth ? 'Tap five times: stealth off — advertising again, fast for 60 s, three green blinks'
                    : 'Tap five times: stealth on — no advertising, any phone let go, red-blue-red-blue; new batteries end it too'}>
            <Icon icon={faEyeSlash} className="text-[12px]" />×5
          </Button>
          <Button size="sm" block className="!px-1" title="Hold 1.6 s" aria-label="Hold 1.6 s" disabled={!alive} onClick={() => void tag.longPress()}>
            <Icon icon={faHand} className="text-[12px]" />
          </Button>
        </div>

        <p aria-live="polite" className="text-[13px] text-muted">{statusText(v)}</p>

        <div className="rounded-block border border-line bg-paper p-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[11px] uppercase tracking-wider text-muted">PIN</span>
            <span className="font-display text-[22px] font-black leading-none tracking-[0.08em]">{v.pin ?? '——'}</span>
            {v.lockedOut ? <Badge tone="ink">locked out</Badge> : v.fails > 0 && <Badge>{v.fails}/5 wrong</Badge>}
          </div>
          <div className="mt-2 flex items-center gap-1" title="Slots: filled, and the one on screen; dashed: left out of auto-cycle">
            {v.used.map((u, i) => {
              const o = v.opts?.slots[i]
              return (
                <span key={i} className={cx('h-3 flex-1 border', u ? (v.liveSlots[i] ? 'border-ink bg-sun' : 'border-ink bg-ink') : 'border-ink/25',
                  o?.out && 'border-dashed opacity-50', v.cur === i && 'outline-2 outline-offset-1 outline-accent')}
                      title={`Slot ${i + 1}${v.liveSlots[i] ? ' · live text' : ''}${v.urls[i] ? ` · ${v.urls[i]}` : ''}${o?.out ? ' · left out of auto-cycle' : ''}${
                        o && o.press !== null ? ` · a press goes to slot ${o.press + 1}${o.backMin ? `, back after ${o.backMin} min` : ''}` : ''}${
                          o?.timeMin ? ` · ${o.out ? 'goes back after' : 'stays'} ${o.timeMin} min` : ''}`} />
              )
            })}
          </div>
        </div>

        <PassSim tag={tag} v={v} />

        <div className="grid grid-cols-2 gap-2">
          <Button size="sm" icon={faNfcSymbol} disabled={v.phase === 'bootloader'} title="Tap a phone on it" onClick={() => {
            const url = tag.nfcTap()
            setMsg(url ? `A phone would open ${url}` : 'The NFC chip is empty.')
          }}>NFC tap</Button>
          {v.phase === 'asleep' || v.resting ? (
            <Button size="sm" icon={faMoon} title="A press of its button" onClick={() => { setMsg(null); tag.wake() }}>Wake</Button>
          ) : (
            <Button size="sm" icon={faBed} disabled={!v.power?.on || v.power.haHold || v.stealth || v.power.sleepNow}
                    title="It sleeps once the phone lets go" onClick={() => setMsg(tag.sleepNow())}>Sleep now</Button>
          )}
          <ConfirmButton size="sm" variant="danger" icon={faBatteryEmpty} confirmLabel="Tap to pull" disabled={v.phase === 'asleep'}
                         className={cx(!(demo && onEnd) && 'col-span-2')} title="Pull the batteries and put them back"
                         onConfirm={() => { setMsg(null); tag.powerCycle() }}>Pull batteries</ConfirmButton>
          {demo && onEnd && (
            <Button size="sm" variant="ghost" icon={faRightFromBracket} disabled={ending}
                    title="Disconnect it and clear what this browser kept about it"
                    onClick={() => { setEnding(true); void endDemo().finally(onEnd) }}>
              End demo
            </Button>
          )}
        </div>
        {msg && (
          <div className="flex items-start gap-2 rounded-block border border-dashed border-line p-2 text-[12px]">
            <span className="flex-1 break-all">{msg}</span>
            <button type="button" aria-label="Dismiss" onClick={() => setMsg(null)} className="text-muted hover:text-ink">
              <Icon icon={faXmark} className="text-[11px]" />
            </button>
          </div>
        )}

        <Advanced part="actions" tag={tag} v={v} say={setMsg}
                  full={SimFull && <Suspense fallback={null}><SimFull part="certify" tag={tag} v={v} say={setMsg} /></Suspense>} />
        <Advanced part="details" tag={tag} v={v} say={setMsg} />
        <Advanced part="settings" tag={tag} v={v} say={setMsg}
                  full={SimFull && <Suspense fallback={null}><SimFull part="settings" tag={tag} v={v} say={setMsg} /></Suspense>} />
      </div>
    </>
  )
}

export default function SimPanel({ orientation, bar, onEnd }: {
  orientation: Orientation
  /** Its place in the header, on a phone or a tablet. */
  bar: HTMLElement | null
  onEnd?: () => void
}) {
  /* The tag this panel was mounted with: End demo drops it, and the panel
   * goes with it. */
  const [tag] = useState(getSimTag)
  const v = useSim(tag)
  const led = useVisibleLed(v.led)
  /* Tell the app when a repaint finishes, so its "drawing" notice can go. */
  const painting = useRef(false)
  useEffect(() => {
    if (painting.current && !v.paint) window.dispatchEvent(new Event('birb:sim-painted'))
    painting.current = !!v.paint
  }, [v.paint])
  // Open by default on a desktop; on a phone it would cover the app, so it
  // starts as a chip (in the header, which has room for it).
  const [open, setOpen] = usePref<'1' | '0'>('birb.sim.open',
    typeof matchMedia !== 'undefined' && matchMedia('(min-width: 1024px)').matches ? '1' : '0')
  const pop = useSyncExternalStore(popoutStore.subscribe, popoutStore.get)
  const [three, setThree] = useState(false)
  /* The window's title follows the tag's name. */
  useEffect(() => { if (pop) titlePopup(`${v.name} · BirB sim`) }, [pop, v.name])
  /* The panel goes with the demo: no window left behind. */
  useEffect(() => () => popIn(), [])

  // Phones and tablets: top right, under the header, clear of the toast dock
  // and the tab bar at the bottom (its chip: in the header). Desktop: bottom left.
  const narrow = useMedia(NARROW)
  const anchor = 'fixed right-4 top-[calc(env(safe-area-inset-top)+4.5rem)] z-40 lg:right-auto lg:top-auto lg:bottom-6 lg:left-6'
  const alive = v.phase === 'advertising' || v.phase === 'connected'
  const dot = (
    /* The dot is the LED: dark when off, so a green flash isn't mistaken for "alive". */
    <span className={cx('h-2.5 w-2.5 border', alive ? 'border-ink' : 'border-ink/30')}
          style={{ background: led ?? '#3a3935', boxShadow: led ? `0 0 8px 2px ${led}` : 'none' }} />
  )
  const chip = 'flex h-10 items-center gap-2 rounded-block border-2 border-ink bg-card px-3 font-display text-[13px] font-extrabold shadow-float'

  const inBar = narrow && bar && createPortal(
    <button type="button" aria-label="Simulated tag" title={pop ? 'Show its window' : 'Simulated tag'} aria-expanded={pop ? undefined : open === '1'}
            onClick={pop ? focusPopup : () => setOpen(open === '1' ? '0' : '1')}
            className="flex h-8 items-center gap-1.5 rounded-block border border-line bg-sun px-2 font-mono text-[11px] font-bold text-[#141311]">
      SIM {dot}
    </button>, bar)

  if (pop) {
    return (
      <>
        {inBar}
        {createPortal(
          <aside className="flex min-h-dvh flex-col bg-card" aria-label="Simulated tag">
            <SimBody tag={tag} v={v} led={led} orientation={orientation} mode="window" three={three} setThree={setThree} onCollapse={popIn} onEnd={onEnd} />
          </aside>, pop.root)}
        {!narrow && (
          <div className={cx(anchor, chip, 'pr-2')}>
            <button type="button" onClick={focusPopup} title="Show its window" className="flex items-center gap-2">
              <Icon icon={faMicrochip} className="text-[13px]" /> SIM · in a window {dot}
            </button>
            <button type="button" aria-label="Put back in the page" title="Put back in the page" onClick={popIn} className="ml-1 px-1 text-muted hover:text-ink">
              <Icon icon={faXmark} className="text-[12px]" />
            </button>
          </div>
        )}
      </>
    )
  }

  if (open !== '1') {
    return narrow ? inBar : (
      <button type="button" onClick={() => setOpen('1')} className={cx(anchor, chip)}>
        <Icon icon={faMicrochip} className="text-[13px]" /> SIM {dot}
      </button>
    )
  }

  return (
    <>
      {inBar}
      <aside className={cx(anchor, 'flex w-[min(360px,calc(100vw-2rem))] flex-col rounded-block border-2 border-ink bg-card shadow-float',
        'max-h-[calc(100dvh-4.5rem-env(safe-area-inset-top)-84px-env(safe-area-inset-bottom)-0.5rem)] lg:max-h-[calc(100dvh-3rem)]')}
             aria-label="Simulated tag">
        <SimBody tag={tag} v={v} led={led} orientation={orientation} mode="dock" three={three} setThree={setThree} onCollapse={() => setOpen('0')} onEnd={onEnd} />
      </aside>
    </>
  )
}
