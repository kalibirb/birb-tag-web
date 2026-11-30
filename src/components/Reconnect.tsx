/**
 * The bar under the header while this page works with a tag (LinkState.tag)
 * but the link is down: why it went, and what can be done. Anything done with
 * the tag brings the link back first, so the buttons only do that by hand.
 *
 * Chrome on a Mac forgets a tag it hasn't heard for 3 minutes, so Reconnect
 * after the tag's timeout opens the chooser, filtered to that tag
 * (LinkState.pickAgain, transport.ts forgotten()).
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { faBluetoothB } from '@fortawesome/free-brands-svg-icons'
import {
  faCircleNotch, faHandPointer, faListUl, faLock, faPowerOff, faRightFromBracket, faRightLeft, faRotate, faStop,
  faTriangleExclamation, faUpload,
} from '@fortawesome/free-solid-svg-icons'
import type { LinkDrop, PickAgain } from '../lib/transport.ts'
import { useBarsHidden } from '../hooks/useBarsHidden.ts'
import { Button, Hint, cx } from './ui.tsx'
import { Icon, type IconDefinition } from './icons.tsx'

/** The double press also closes a link that sent nothing for 10 s with no
 *  upload open (live-spec 2.17), freeing a tag held by a forgotten tab or
 *  another phone. */
export const WAKE_TIP = "Double-press its button to wake it."

/** A tag in stealth mode (live-spec 2.18) sends nothing, so no double press
 *  finds it: five presses turn its Bluetooth back on. */
export const STEALTH_TIP = 'In Stealth mode? Press its button five times.'

/** True once `on` has held for `ms`, so a hint doesn't flash past on a quick connect. */
function useAfter(on: boolean, ms: number): boolean {
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (!on) return
    const t = setTimeout(() => setLate(true), ms)
    return () => { clearTimeout(t); setLate(false) }
  }, [on, ms])
  return on && late
}

/** Where the link stands: 'trying' to bring it back (or connecting), up but
 *  waiting for the 'pin' to be typed, or 'down'. */
export type ReconnectMode = 'trying' | 'pin' | 'down'

/** What the bar says, from how the link went (LinkState.drop), and whether
 *  the tag has to be found in the chooser again (LinkState.pickAgain). */
function wording(mode: ReconnectMode, drop: LinkDrop | null, name: string, idleTimeout: boolean,
                 pickAgain: PickAgain | null): { icon: IconDefinition; text: string } {
  if (mode === 'pin') return { icon: faLock, text: `${name} wants its PIN again before it shows anything. Your work here is safe.` }
  if (mode === 'trying') {
    if (pickAgain === 'open') return { icon: faListUl, text: `Pick ${name} in the list…` }
    return { icon: faCircleNotch, text: drop === 'reboot' ? 'Restarting the tag…' : `Reconnecting to ${name}…` }
  }
  if (pickAgain === 'missed') return { icon: faHandPointer, text: `${name} wasn't picked in the list — your work is safe.` }
  switch (drop) {
    case 'idle': return { icon: faBluetoothB, text: 'The tag let go after 5 idle minutes to save its battery — your work is safe.' }
    case 'cap': return {
      icon: faBluetoothB,
      text: idleTimeout ? 'The tag let go after 30 minutes, its limit — your work is safe.'
        : 'The tag let go 5 minutes after connecting, its limit — your work is safe.',
    }
    case 'lost': return { icon: faTriangleExclamation, text: 'Lost the tag — is it nearby? Your work is safe.' }
    case 'reboot': return { icon: faPowerOff, text: "The tag restarted and hasn't come back yet — your work is safe." }
    default: return { icon: faBluetoothB, text: `Not connected to ${name} — your work is safe.` }
  }
}

export function ReconnectBar({
  mode, drop, error, pickAgain, mac, canStop, name, idleTimeout, canPick, onReconnect, onStop, onPickOther, onEnd, onFinishUpdate,
}: {
  mode: ReconnectMode
  drop: LinkDrop | null
  /** Why the last reconnect failed, or why the PIN is wanted, if known --
   *  with `pickAgain`, what the browser said. */
  error: string | null
  /** The tag has to be found in the chooser again (LinkState.pickAgain). */
  pickAgain: PickAgain | null
  /** Chrome on a Mac: Reconnect after the tag's timeout opens the list. */
  mac: boolean
  /** A reconnect, or a connect after "Connect a different tag", is running
   *  that Stop can end. */
  canStop: boolean
  /** The tag's name, as last known. */
  name: string
  /** The link that went was the owner's (INFO flags bit6): it closes after 5
   *  idle minutes, or 30 after it opened. Any other link closes 5 minutes
   *  after it opened. */
  idleTimeout: boolean
  /** This browser has Web Bluetooth, so the chooser can be shown. */
  canPick: boolean
  onReconnect: () => void
  onStop: () => void
  onPickOther: () => void
  /** Stop working with this tag: disconnect, and forget its PIN. */
  onEnd: () => void
  /** The reconnect found the tag waiting in its bootloader: send it a
   *  firmware file (the update dialog's recovery). Reconnecting can't help. */
  onFinishUpdate?: () => void
}) {
  const w = wording(mode, drop, name, idleTimeout, pickAgain)
  const slow = useAfter(mode === 'trying', 4000)
  const down = mode === 'down'
  /* Lost, not closed by the tag on time. */
  const wakeTip = down && !error && !pickAgain && drop !== 'idle' && drop !== 'cap' && drop !== 'reboot'
  /* The tag let go on time. */
  const tapTip = down && !error && !pickAgain && (drop === 'idle' || drop === 'cap')
  const inList = `pick ${name} in the list`
  /* Up to the top while the header is away. */
  const barsAway = useBarsHidden()
  /* --bars-h: where the header and this bar end, for the editor's sticky columns on a computer.
   * --recon-h: this bar's height, which what the editor brings into view on a phone clears. */
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = box.current, root = document.documentElement
    if (!el) return
    const set = () => {
      root.style.setProperty('--bars-h', `calc(4rem + ${el.offsetHeight}px)`)
      root.style.setProperty('--recon-h', `${el.offsetHeight}px`)
    }
    set()
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(set) : null
    ro?.observe(el)
    return () => { ro?.disconnect(); root.style.removeProperty('--bars-h'); root.style.removeProperty('--recon-h') }
  }, [])
  return (
    <div ref={box} role="status" aria-live="polite" data-top-bar
         className={cx('sticky z-30 border-b border-line bg-paper/95 backdrop-blur-xl transition-[top] duration-200 motion-reduce:transition-none',
           barsAway ? 'top-0' : 'top-16')}>
      {/* As wide as the header's row over it. */}
      <div className="mx-auto flex max-w-[160rem] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 2xl:px-6">
        <p className="flex min-w-0 flex-1 basis-64 items-start gap-2.5 text-[13px] leading-snug">
          <Icon icon={w.icon} className={cx('mt-0.5 shrink-0 text-[13px]', w.icon === faCircleNotch ? 'animate-spin text-ink' : mode === 'trying' ? 'text-ink' : 'text-accent')} />
          <span className="min-w-0">
            <span className="font-semibold">{w.text}</span>
            {down && pickAgain === 'tap' && (
              <span className="block">This browser lost track of the tag meanwhile. Tap Reconnect, then {inList}.</span>
            )}
            {down && pickAgain === 'missed' && (
              <span className="block">Not in the list? Double-press its button so it shows up (two blue blinks), then tap Reconnect again. {STEALTH_TIP}</span>
            )}
            {error && mode !== 'trying' && (down && pickAgain
              ? <span className="block text-muted">The browser said: “{error}”</span>
              : <span className="block text-accent">{error}</span>)}
            {tapTip && <span className="block">Tap Reconnect{mac ? `, then ${inList}` : ''}.</span>}
            {slow && (pickAgain === 'open'
              ? <span className="block text-muted">Not in the list? Double-press its button: it shows up within seconds. {STEALTH_TIP}</span>
              : <span className="block text-muted">Not coming back? {WAKE_TIP}<span className="block">{STEALTH_TIP}</span></span>)}
            {wakeTip && <span className="block text-muted">Asleep, or out of reach? {WAKE_TIP} Then tap Reconnect. {STEALTH_TIP}</span>}
            {!error && down && !wakeTip && !tapTip && !pickAgain && <span className="hidden text-muted sm:block">Anything you do with the tag reconnects first.</span>}
          </span>
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {mode === 'trying' && canStop && <Button size="sm" icon={faStop} onClick={onStop}>Stop</Button>}
          {mode === 'down' && (
            <>
              {onFinishUpdate && <Button size="sm" variant="primary" icon={faUpload} onClick={onFinishUpdate}>Finish the update</Button>}
              <Button size="sm" variant={onFinishUpdate ? 'soft' : 'primary'} icon={faRotate} onClick={onReconnect}>Reconnect</Button>
              {canPick && (
                <Button size="sm" icon={faRightLeft} onClick={onPickOther} aria-label="Connect a different tag">
                  <span className="sm:hidden">Other tag</span><span className="hidden sm:inline">Connect a different tag</span>
                </Button>
              )}
            </>
          )}
          {/* Always a way out: Stop, or End for a connect nothing here can stop. */}
          {(mode !== 'trying' || !canStop) && (
            <Button size="sm" variant="ghost" icon={faRightFromBracket} onClick={onEnd} aria-label="End session">
              <span className="sm:hidden">End</span><span className="hidden sm:inline">End session</span>
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

/** A connect still waiting for the tag (LinkState.connectWait), shown once
 *  the wait is a real one: a tag can be out of sight for up to a minute while
 *  it paints. */
export function ConnectWaitCard({ wait, name, onStop }: {
  wait: { since: number; until: number }
  /** The tag picked, as last known. */
  name: string | null
  onStop: () => void
}) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  const secs = Math.max(0, Math.floor((now - wait.since) / 1000))
  const left = Math.max(0, Math.ceil((wait.until - now) / 1000))
  if (secs < 3) return null
  return (
    <div role="status" aria-live="polite"
         className="pointer-events-auto w-full max-w-md animate-[birb-in_0.2s_ease-out] rounded-block border-2 border-ink bg-card p-4 shadow-float">
      <div className="flex items-start gap-3">
        <Icon icon={faCircleNotch} className="mt-1 animate-spin text-[14px]" />
        <div className="min-w-0 flex-1">
          <p className="font-display text-[15px] font-bold">Waiting for {name ?? 'the tag'}…</p>
          <p className="font-mono text-[12px] tabular-nums text-muted">{secs} s · gives up in {left} s</p>
        </div>
        <Button size="sm" icon={faStop} onClick={onStop}>Stop</Button>
      </div>
      <Hint className="mt-2.5">
        A tag changing its picture can't be reached for up to a minute: this keeps trying.{' '}
        <Icon icon={faHandPointer} className="text-[11px]" /> Asleep, or held by another phone? {WAKE_TIP} That frees it too.
        <span className="block">{STEALTH_TIP}</span>
      </Hint>
    </div>
  )
}
