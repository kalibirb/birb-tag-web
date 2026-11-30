/**
 * The sim panel's advanced parts: what the tag is doing in full (Details),
 * the failure switches, timings and sliders, and the RTT log. Shown in the
 * full simulator, and on the live site with ?advanced; a chunk of its own,
 * so a demo without them never loads it.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  faCircleInfo, faClock, faHouseSignal, faMask, faPersonWalkingArrowRight, faRotate, faRotateRight, faSliders, faTerminal,
} from '@fortawesome/free-solid-svg-icons'
import { orientationLabel } from '../lib/panel.ts'
import { orientationOf, type Rot, type TagClock } from '../lib/live.ts'
import { Button, Disclosure, Field, Segmented, Slider, Switch } from '../components/ui.tsx'
import { Icon } from '../components/icons.tsx'
import { simBrowserMemory } from './device.ts'
import { simForgery, simIssuer, simNeighbour } from './met.ts'
import { house } from './samples.ts'
import { rgb332, type SimTag, type SimView } from './tag.ts'
import { fmtLong, fmtWait, pad2, useNow, type PartProps } from './simui.ts'

/** How the tag advertises now: fast after a boot, a double press (60 s), a
 *  link closing (30 s) and a button edge (3 s); every paint pauses it. */
function advertisingText(v: SimView, nowMs: number): string | null {
  if (v.phase === 'connected') {
    return v.wakeDue ? `Advertising: off while connected · a double press: fast for ${v.settings.wakeMs / 1000} s once the phone lets go`
      : v.advFastUntil !== null && v.advFastUntil > nowMs
        ? `Advertising: off while connected · fast for ${Math.ceil((v.advFastUntil - nowMs) / 1000)} s once the phone lets go`
        : 'Advertising: off while connected'
  }
  if (v.phase !== 'advertising') return null
  if (v.stealth) return 'Advertising: none, and no phone can connect — five presses turn it back on (fast for 60 s), as do new batteries'
  if (v.resting) return 'Advertising: none while it rests (Smart Power), and no phone can connect — a press wakes it (fast for 60 s)'
  if (v.advPaused) return 'Advertising: paused while it paints — phones find it after'
  if (v.advFastUntil !== null && v.advFastUntil > nowMs) {
    return `Advertising: fast (20–30 ms) for ${Math.ceil((v.advFastUntil - nowMs) / 1000)} s, then ~1 s`
  }
  return 'Advertising: every ~1 s (idle)'
}

function AdvertisingLine({ v }: { v: SimView }) {
  const text = advertisingText(v, useNow(1000))
  return text && <p className="text-muted">{text}</p>
}

/** With the Mac model on (macForget): whether this browser still knows the
 *  tag, as Chrome on a Mac would. */
function BrowserLine({ tag, v }: { tag: SimTag; v: SimView }) {
  useNow(1000)
  const m = simBrowserMemory(tag, v.phase === 'connected')
  if (!m) return null
  const text = m.forgotten ? 'Browser (a Mac\'s Chrome): forgot the tag — only its list finds it again'
    : v.phase === 'connected' ? `Browser (a Mac's Chrome): keeps the tag while connected${m.inMs > 0 ? '' : ', forgets it when the link closes'}`
      : `Browser (a Mac's Chrome): forgets the tag in ${fmtWait(m.inMs)} unless it connects`
  return <p className={m.forgotten ? 'text-accent' : 'text-muted'}>{text}</p>
}

const MET_KEY_TEXT = { none: 'no key', certified: 'certified', uncertified: 'a key without a valid certificate', noIssuer: 'no issuer built in' } as const
const MET_WHY_TEXT = { near: 'a tag not met near', logged: 'a tag just logged', courtesy: 'courtesy', press: 'double press' } as const

/** Pass on the tag: its listening, key, log, alert listening and LED. */
function PassLines({ v }: { v: SimView }) {
  const nowMs = useNow(1000)
  const m = v.met
  if (!m) return null
  const listen = !m.on ? 'off'
    : !m.issuer ? 'never listens: no issuer built in'
      : !m.units ? 'never listens: no log'
        : m.cantMeet ? (m.noRoom ? "can't meet: no room for its filter" : "can't meet: its filter failed the self-test")
          : m.listening ? 'listening now'
            : m.held ? 'a listen is due, held'
              : m.listenAt !== null ? `${m.alert?.next ? 'alert listen' : 'next listen'} in ${fmtWait(Math.max(0, m.listenAt - nowMs))}`
                : 'listens after a double press'
  const paused = v.phase === 'connected' || v.stealth || v.advPaused
  return (
    <div className="space-y-1">
      <p className={m.cantMeet ? 'text-accent' : ''}>
        Pass · {listen}{m.on ? ` · ${m.every ? `every ${m.every} min` : 'double press'} · ${m.rssiMin} dBm` : ''}
        {m.sending ? ` · ${paused ? 'sending (paused)' : 'sending'}` : ''}
      </p>
      <p className={m.key === 'certified' ? 'text-muted' : 'text-accent'}>
        Key: {MET_KEY_TEXT[m.key]}{m.pending ? ', a new one waiting' : ''} · issuer: {m.issuer === 'sim' ? "the sim's" : m.issuer === 'other' ? 'another' : 'none'}
      </p>
      <p className="text-muted">
        {m.units ? `Log: ${m.entries} ${m.entries === 1 ? 'entry' : 'entries'} · next seq ${m.nextSeq} · ${m.units} units` : 'No log'}
      </p>
      {m.alert && m.on && !m.cantMeet && (
        <p className="text-muted">
          {m.metTags ?? 0} {m.metTags === 1 ? 'tag' : 'tags'} met · alert listens {m.alert.today}/96 today, {Math.floor(m.alert.tokens)} in the bucket
          {m.alert.run ? `, ${m.alert.run} left in this run` : ''} · sent {Math.round((m.sentToday ?? 0) * 240)} of 240 min today
          · Met bit {m.bit ? 'on' : 'off'}{m.sending && m.why.length ? ` · sending for ${m.why.map((w) => MET_WHY_TEXT[w]).join(', ')}` : ''}
        </p>
      )}
      {m.last && <p className="text-muted">Last listen: {m.last}</p>}
      {m.near.some((n) => n.until > nowMs) && (
        <p className="text-muted">Near: {m.near.filter((n) => n.until > nowMs).map((n) => `${n.label} ${n.rssi} dBm`).join(', ')}</p>
      )}
      {m.passLed?.on && (
        <p className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-line" style={{ background: rgb332(m.passLed.colour) }} />
          LED flash {m.passLed.colour.toString(16).toUpperCase().padStart(2, '0')}
          {m.passLed.flashes ? ` · flashed ${m.passLed.flashes} ${m.passLed.flashes === 1 ? 'time' : 'times'}` : ''}
        </p>
      )}
    </div>
  )
}

/** Tag-local date and time, as the tag formats it (utc + offset). */
function fmtLocal(c: TagClock): string {
  const iso = new Date((c.utc + c.tzMin * 60) * 1000).toISOString()
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)}`
}
const fmtTz = (m: number) => `UTC${m < 0 ? '−' : '+'}${pad2(Math.floor(Math.abs(m) / 60))}:${pad2(Math.abs(m) % 60)}`

/** The tag's clock, and what is timed: live text, auto-cycle, a return, low batteries. */
function ClockLines({ tag, v }: { tag: SimTag; v: SimView }) {
  const nowMs = useNow(v.clockRate > 1 ? 250 : 1000)
  const clk = tag.clockNow()
  const l = v.live
  const wait = l && l.due !== null ? Math.max(0, l.due - nowMs) : null
  /* A double press's minute holds the timed paints too. */
  const woke = v.wakeDue ? ', or a double press waiting for the phone to let go'
    : v.wakeUntil !== null && v.wakeUntil > nowMs ? `, or the double press's minute: ${fmtWait(v.wakeUntil - nowMs)} left` : ''
  const back = v.opts?.back ?? null
  /** A slot left out of auto-cycle on screen stops it until the next show. */
  const outUp = !!v.opts?.slots[v.cur]?.out
  /** The last paint failed: every timed paint waits for one by hand. */
  const held = (why: string) => ` · due, held (${v.paintFailed ? 'the last paint failed: a press clears it' : why})`
  const state = !l ? '' : v.liveRepainting ? ' · redrawing now'
    : l.pending ? held(`phone connected or tag busy${woke}`)
      : wait !== null ? ` · next in ${fmtWait(wait)}` : ''
  return (
    <div className="space-y-1">
      <p>
        Clock · {clk ? `${fmtLocal(clk)} ${fmtTz(clk.tzMin)}` : 'not set'}{v.clockRate !== 1 ? ` · ${Math.round(v.clockRate * 10) / 10}× fast` : ''}
      </p>
      {l && <p>Live slot {l.slot + 1} · {l.periodMin ? `every ${l.periodMin} min` : 'redrawn only when shown'}{state}</p>}
      {v.cycleMin > 0 && (
        <p>
          Auto-cycle every {v.cycleMin} min
          {back ? ` · waits for slot ${(back.to ?? 0) + 1} to come back`
            : v.cycleRepainting ? ' · changing picture now'
              : outUp ? ` · stopped: slot ${v.cur + 1}, left out, stays until the next press or show`
                : v.cycleDue !== null ? ` · next in ${fmtWait(Math.max(0, v.cycleDue - nowMs))}`
                  : held(`phone connected, tag busy or PIN to change${woke}`)}
        </p>
      )}
      {/* A press's jump comes back to the slot it was made on. */}
      {back && back.to !== null && (
        <p>
          Slot {back.to + 1} comes back{v.used[back.to] ? '' : ' (empty: nothing to show)'}
          {back.at !== null && back.at > nowMs ? ` · in ${fmtWait(back.at - nowMs)}`
            : v.paint ? ' · now'
              : held(`a link not quiet or not the owner's, or tag busy${woke}`)}
        </p>
      )}
      {/* Low by a paint under 2.65 V, or 2.80 V or less at rest twice 5 min apart. */}
      {v.batt?.low && <p className="text-accent">Battery low · the icon on slot paints{v.batt.repaintDue ? ' · a repaint due' : ''}</p>}
      {(v.liveStats.repaints > 0 || v.liveStats.skips > 0) && (
        <p className="text-muted">Timed: {v.liveStats.repaints} redrawn · {v.liveStats.skips} unchanged, skipped</p>
      )}
    </div>
  )
}

/** Smart Power: awake or resting, when it rests, what holds it, Pass Auto and the auto-cycle limit. */
function PowerLines({ v }: { v: SimView }) {
  const nowMs = useNow(1000)
  const p = v.power
  if (!p) return null
  const state = v.resting ? 'resting'
    : !p.on ? 'off'
      : p.held ? `due to rest, held: ${p.held}`
        : p.sleepNow ? 'rests once the phone lets go'
          : p.until !== null ? `rests in ${fmtLong(Math.max(0, p.until - nowMs))} without use${p.attended ? '' : ' · not in use: live text and cycling wait'}` : ''
  return (
    <div className="space-y-1">
      <p className={v.resting ? 'text-accent' : ''}>Smart Power · {state}</p>
      {p.haHold && p.on && <p className="text-muted">Home Assistant access keeps it awake</p>}
      {p.auto && <p>Pass Auto: listens every {p.listenMin} min now</p>}
      {p.cycleH > 0 && p.cycleUntil !== null && <p>Auto-cycle stops in {fmtLong(Math.max(0, p.cycleUntil - nowMs))}</p>}
      {p.passWakes > 0 && <p className="text-muted">Woken by Pass {p.passWakes} of 8 times today</p>}
    </div>
  )
}

const bytes = (n: number) => `${n.toLocaleString('en-US')} B`

/** What the AppLoader is doing. */
function bootloaderText(v: SimView): string {
  const o = v.ota
  if (!o) return 'Bootloader (OTA)'
  const what = o.connected
    ? o.state === 'receiving' ? `phone connected · received ${bytes(o.received)}`
      : o.state === 'verified' ? `image verified (${bytes(o.received)}): boots it when the phone lets go`
        : o.state === 'rejected' ? `image refused${o.error ? ` (${o.error})` : ''}`
          : 'phone connected'
    : o.appIntact ? 'advertising as "OTA" · the old app is intact'
      : `advertising as "OTA" · no valid app${o.error ? ` · last image refused (${o.error})` : ''}: waiting for a complete update`
  return `Bootloader (OTA) · ${what}`
}

const phaseText = (v: SimView, secs: number): string => {
  if (v.busy) return `Busy: ${v.busy}`
  switch (v.phase) {
    case 'off': return 'No power'
    case 'booting': return 'Booting'
    case 'advertising': return v.stealth ? 'Stealth: Bluetooth off'
      : v.resting ? 'Resting (Smart Power): a press wakes it'
      : v.awayUntil !== null ? `Out of range (advertising as ${v.name})` : `Advertising as ${v.name}`
    case 'connected': return `Connected · ${Math.floor(secs / 60)}:${pad2(secs % 60)} · ${v.unlocked ? 'unlocked' : 'locked'}`
      + (v.ownerLink ? " · owner's link: closes when idle" : '')
    case 'asleep': return 'Asleep (EM4): the button or an NFC tap wakes it'
    case 'bootloader': return bootloaderText(v)
  }
}

function useConnSecs(at: number | null): number {
  const [n, setN] = useState(0)
  useEffect(() => {
    if (at === null) { setN(0); return }
    const id = setInterval(() => setN(Math.floor((performance.now() - at) / 1000)), 500)
    return () => clearInterval(id)
  }, [at])
  return n
}

/** All the tag is doing, closed until asked for. */
function Details({ tag, v }: { tag: SimTag; v: SimView }) {
  const secs = useConnSecs(v.connectedAt)
  return (
    <Disclosure title={<span className="flex items-center gap-2"><Icon icon={faCircleInfo} className="text-[12px]" /> Details</span>}>
      <div className="space-y-2 font-mono text-[11px] leading-snug">
        <p className={v.busy || v.phase === 'bootloader' ? 'text-accent' : ''}>
          {phaseText(v, secs)}{v.inputBlocked && !v.busy ? ' · button ignored' : ''}
        </p>
        <AdvertisingLine v={v} />
        <BrowserLine tag={tag} v={v} />
        <p className="text-muted">
          Firmware {v.fw} · {v.panel.name} screen · way up {v.orient === null ? 'not stored' : orientationLabel(orientationOf(v.orient as Rot), v.panel).toLowerCase()}
        </p>
        <p className="text-muted">
          Name {v.name} · {v.customName ? `owner's (default ${v.defaultName})` : 'default'}{v.nfcBootLink ? ' · NFC holds its boot link' : ''}
        </p>
        <p className="text-muted">
          PIN · {v.mustChange ? 'random, change pending' : v.pin ? (v.pinKept ? "owner's, kept through new batteries" : "owner's") : 'none'}
          {v.opts?.setupHidden ? ' · hidden from 3 presses' : ''}
        </p>
        <ClockLines tag={tag} v={v} />
        <PowerLines v={v} />
        <PassLines v={v} />
      </div>
    </Disclosure>
  )
}

/** Hands-on things beyond the basics: leave the bootloader, Home Assistant, out of range. */
function Actions({ tag, v, say, full }: Omit<PartProps, 'part'> & { full?: ReactNode }) {
  const alive = v.phase === 'advertising' || v.phase === 'connected'
  const stayMs = v.met ? Math.max(15 * 60_000, v.met.every * 60_000 * v.settings.timeScale * 1.5) : 0
  return (
    <div className="grid grid-cols-2 gap-2">
      {v.phase === 'bootloader' && (
        // Connect to "OTA" and leave without sending: boots the old app,
        // but only while no update data has been written over it.
        <Button size="sm" icon={faRotate} className="col-span-2" disabled={!v.ota?.appIntact || v.ota.connected}
                title={v.ota?.appIntact ? 'Connect to "OTA" and leave without sending anything: the old app boots'
                  : 'The app is partly overwritten: only a complete update brings the tag back'}
                onClick={() => tag.leaveBootloader()}>Leave DFU</Button>
      )}
      {v.ha && (
        <Button size="sm" icon={faHouseSignal} className="col-span-2" disabled={!alive}
                title="Home Assistant signs in with its key and sends a picture: it goes on the screen and is kept in the last slot"
                onClick={() => { say(null); void tag.haPush(house(v.panel)).then((e) => { if (e) say(`Home Assistant: ${e}.`) }) }}>
          Home Assistant sends a picture
        </Button>
      )}
      {v.ha && (
        <p className="col-span-2 text-[12px] text-muted" aria-live="polite">
          Heard {v.haHeard} {v.haHeard === 1 ? 'press' : 'presses'}.
        </p>
      )}
      {/* The link is lost, not closed: what the app does about a dropped link. */}
      <Button size="sm" icon={faPersonWalkingArrowRight} className="col-span-2" disabled={!alive || v.awayUntil !== null}
              title="Carry the tag out of range for 20 s: the link is lost, and it can't be reached until it is back"
              onClick={() => tag.outOfRange(20_000)}>
        {v.awayUntil !== null ? 'Out of range…' : 'Out of range for 20 s'}
      </Button>
      {v.met && (
        <Button size="sm" icon={faMask} className="col-span-2"
                onClick={() => void simIssuer().then((i) => simNeighbour(i)).then((n) => tag.metNearby(simForgery(n), stayMs))}
                title="A real tag's key and certificate with another message. Its signature fails: never logged">
          A fake tag
        </Button>
      )}
      {full && <div className="col-span-2 empty:hidden">{full}</div>}
    </div>
  )
}

/** Timings, failures, readings and the browser's quirks. */
function Settings({ tag, v, full }: { tag: SimTag; v: SimView; full?: ReactNode }) {
  const s = v.settings
  const alive = v.phase === 'advertising' || v.phase === 'connected'
  return (
    <Disclosure title={<span className="flex items-center gap-2"><Icon icon={faSliders} className="text-[12px]" /> Simulation</span>}>
      <Field group label="Panel refresh">
        <Segmented size="sm" value={String(s.refreshMs)} onChange={(x) => tag.setSettings({ refreshMs: Number(x) })}
                   options={[{ value: '500', label: '0.5 s' }, { value: '3000', label: '3 s' },
                     { value: '20000', label: '20 s' }, { value: '45000', label: '45 s' }]} />
      </Field>
      <Field group label="Connection timeout">
        <Segmented size="sm" value={String(s.capMs)} onChange={(x) => tag.setSettings({ capMs: Number(x) })}
                   options={[{ value: '300000', label: '5 min' }, { value: '60000', label: '1 min' }, { value: '20000', label: '20 s' }]} />
      </Field>
      <Switch checked={s.failNextRefresh} onChange={(x) => tag.setSettings({ failNextRefresh: x })}
              label="Next refresh times out" />
      <Field label="Battery" value={`${(s.batteryMv / 1000).toFixed(2)} V`}>
        <Slider min={2200} max={3100} step={10} value={s.batteryMv} onChange={(e) => tag.setSettings({ batteryMv: Number(e.target.value) })} />
      </Field>
      <Field label="Sag in a paint" value={`${(s.paintSagMv / 1000).toFixed(2)} V`}>
        <Slider min={0} max={400} step={10} value={s.paintSagMv} onChange={(e) => tag.setSettings({ paintSagMv: Number(e.target.value) })} />
      </Field>
      <Field label="Chip temperature" value={`${s.tempC.toFixed(1)} °C`}>
        <Slider min={-10} max={45} step={0.5} value={s.tempC} onChange={(e) => tag.setSettings({ tempC: Number(e.target.value) })} />
      </Field>
      <Field group label="Live-text time">
        <Segmented size="sm" value={String(s.liveMinuteMs)} onChange={(x) => tag.setSettings({ liveMinuteMs: Number(x) })}
                   options={[{ value: '60000', label: 'Real' }, { value: '10000', label: '6×' }, { value: '1000', label: '60×' }]} />
      </Field>
      <Button size="sm" block icon={faClock}
              onClick={() => tag.seedClock(Math.floor(Date.now() / 1000), -new Date().getTimezoneOffset())}>
        Set the tag clock to this computer's
      </Button>
      {v.met && (
        <Switch checked={s.metFilterFails} onChange={(x) => tag.setSettings({ metFilterFails: x })}
                label="Memory fails the Pass filter self-test" />
      )}
      <Button size="sm" block icon={faRotateRight} title="Warm: the PIN, the clock and stealth survive it" disabled={!alive && v.phase !== 'asleep'} onClick={() => tag.softReset()}>
        Reset (the reset pin)
      </Button>
      <Switch checked={s.staleGatt} onChange={(x) => tag.setSettings({ staleGatt: x })}
              label="Browser keeps the app's services"
              hint="As a Mac or an iPhone: an update stops in the bootloader." />
      <Switch checked={s.macForget} onChange={(x) => tag.setSettings({ macForget: x })}
              label="Browser forgets the tag (Chrome on a Mac)"
              hint={`After ${Math.round(s.capMs * 0.6 / 1000)} s unheard, only its list finds it.`} />
      {full}
    </Disclosure>
  )
}

function RttLog({ v }: { v: SimView }) {
  const ref = useRef<HTMLPreElement>(null)
  useEffect(() => { ref.current?.scrollTo({ top: 1e9 }) }, [v.log])
  return (
    <Disclosure title={<span className="flex items-center gap-2"><Icon icon={faTerminal} className="text-[12px]" /> RTT log</span>}>
      <pre ref={ref} className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-block bg-[#141311] p-2 font-mono text-[10.5px] leading-relaxed text-[#cfe8cf]">
        {v.log.join('\n') || '(quiet)'}
      </pre>
    </Disclosure>
  )
}

/** One of the parts, by name: 'details', 'actions' or 'settings' (the last
 *  two with the full simulator's own controls in them, `full`). */
export default function SimAdvanced({ part, tag, v, say, full }: PartProps & { full?: ReactNode }) {
  switch (part) {
    case 'details': return <Details tag={tag} v={v} />
    case 'actions': return <Actions tag={tag} v={v} say={say} full={full} />
    case 'settings': return <><Settings tag={tag} v={v} full={full} /><RttLog v={v} /></>
    default: return null
  }
}
