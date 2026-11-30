/**
 * The Tag Settings tab's cards for the tag itself. They show only while the
 * tag's PIN isn't wanted (App): with the link down, run() brings it back first.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  faArrowUp, faArrowsRotate, faBed, faBolt, faCheck, faCircleCheck, faCircleInfo, faCircleQuestion, faCopy, faEyeSlash, faFileArrowDown, faFloppyDisk, faHourglassHalf,
  faHouseSignal, faLinkSlash, faListCheck, faMobileScreen, faMoon,
  faRotateLeft, faScrewdriverWrench, faShieldHalved, faTrashCan, faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import { faBluetoothB } from '@fortawesome/free-brands-svg-icons'
import { eraseThenForget, link } from '../lib/transport.ts'
import { configFileName, configSummary, parseConfig } from '../lib/config.ts'
import { chooseSaveFile } from '../lib/files.ts'
import { buttonSpot, displaySize, orientationLabel, orientationsFor, type Orientation, type Panel } from '../lib/panel.ts'
import { POWER_LIMITS, QUICK_FW_MINOR, TAG_NAME_MAX, haAdvertName, tagNameProblem, type GalleryInfo, type HaState, type PowerState } from '../lib/protocol.ts'
import { BOOT_QR_VERSION, bootLayout, bootUrl, tagNameFor } from '../lib/bootscreen.ts'
import { ADVANCE, GLYPH_H, GLYPH_W, glyphFor } from '../lib/tagfont.ts'
import { forgetTagData } from '../lib/tagkeys.ts'
import { forgetMetLog } from '../lib/met.ts'
import { forgetDesigns } from '../lib/slotdesign.ts'
import { POWER_SWITCH, leftText, powerIntro, powerSwitchHint, sleepChoices, sleepText } from '../lib/power.ts'
import type { OrientSync, Run } from '../types.ts'
import { SetPinForm } from '../components/Pin.tsx'
import { Button, Card, ConfirmButton, Disclosure, Field, Hint, Input, Select, Switch, cx } from '../components/ui.tsx'
import { Icon, type IconDefinition } from '../components/icons.tsx'
import type { FwVersion } from './Device.tsx'

/** The link is down, and this session hasn't read the tag's INFO yet. */
const NOT_READ = 'Not connected: Refresh (under This tag) reconnects.'
/** The link is down: a choice brings it back, and is kept until it's on the tag. */
const KEPT = 'Not connected: choosing reconnects and saves it on the tag.'
/** Why a control is greyed out on older firmware. */
const needsFw = (v: string) => `Needs firmware ${v} or later: update it first.`
/** 'a, b and c'. */
const listText = (xs: string[]) => xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`

/** Longer explanations, closed until asked for. */
function More({ children }: { children: ReactNode }) {
  return (
    <Disclosure title={<span className="flex items-center gap-2 text-[14px]"><Icon icon={faCircleInfo} className="text-[12px] text-muted" />More</span>}>
      {children}
    </Disclosure>
  )
}

/** A short list of notes, a line each. */
function Notes({ items, className }: { items: string[]; className?: string }) {
  return (
    <ul className={cx('space-y-1.5 text-[13px] leading-relaxed text-muted', className)}>
      {items.map((t) => (
        <li key={t} className="flex gap-2.5"><span className="mt-2 h-1.5 w-1.5 shrink-0 bg-ink/40" />{t}</li>
      ))}
    </ul>
  )
}

/* -------------------------------------------------------------------- name */
/** Modules across the boot screen's QR code (version 3). */
const QR_MODULES = 17 + 4 * BOOT_QR_VERSION

/**
 * The tag's Bluetooth name (INFO rev 6): what phones list it as, and what its
 * boot screen, QR code and NFC boot link carry. Checked here as the tag checks it.
 */
export function NameCard({ run, panel, tagInfo, deviceName, firmware, refreshInfo, onRenamed, online, busy, painting }: {
  run: Run
  /** The tag's screen, for the preview of its name line. */
  panel: Panel
  tagInfo: GalleryInfo | null
  /** The work tag's name as the transport keeps it: in step with both INFO
   *  and the NAME reply, so it's right the moment a rename goes through. */
  deviceName: string | null
  firmware: FwVersion | null
  refreshInfo: () => Promise<void>
  /** A rename went through: App updates what it shows of the tag at once. */
  onRenamed: (r: { name: string; custom: boolean }) => void
  /** The owner's link is up. */
  online: boolean
  busy: boolean; painting: boolean
}) {
  const current = deviceName ?? tagInfo?.name ?? ''
  const ownDefault = tagInfo?.chipId ? tagNameFor(tagInfo.chipId) : null
  /* What's typed; null follows the tag's own name, so a rename elsewhere shows. */
  const [draft, setDraft] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const value = draft ?? current
  const problem = draft === null ? null : tagNameProblem(value, ownDefault)
  const unchanged = value === current
  const errId = useId()
  const labelId = useId()
  const why = !tagInfo ? (online ? 'Reading what this tag can do…' : NOT_READ)
    : !tagInfo.canRename ? needsFw('0.30')
      : painting ? 'The tag is repainting.' : null

  const save = (name: string | null) => void run('', async () => {
    const was = current
    const r = await link.galleryName(name)
    // Shown from the reply straight away; the INFO read after it is only a
    // refresh, so a failed one can't put the old name back in the box.
    onRenamed(r)
    setDraft(null)
    await refreshInfo()
    if (r.name === was) return `It's already called ${r.name}.`
    setDone(r.name)
    return r.custom ? `Renamed to ${r.name}.` : `Back to its own name, ${r.name}.`
  })

  return (
    <Card title="Bluetooth name" icon={faBluetoothB}>
      <Hint className="-mt-2 mb-4">How phones list it, and the name on its screen, QR code and NFC link.</Hint>
      <div className="space-y-4">
        <Field label="Name" labelId={labelId} value={`${value.length}/${TAG_NAME_MAX}`}>
          {/* Named by the label's own text, not the counter beside it. aria-label
              says the same for tools that don't follow aria-labelledby. */}
          <Input value={value} maxLength={TAG_NAME_MAX} disabled={!tagInfo?.canRename} aria-labelledby={labelId} aria-label="Name"
                 autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false}
                 aria-invalid={problem !== null} aria-describedby={problem ? errId : undefined}
                 onChange={(e) => { setDraft(e.target.value); setDone(null) }}
                 onKeyDown={(e) => { if (e.key === 'Enter' && !problem && !unchanged && why === null && !busy) save(value) }} />
        </Field>
        {problem && <p id={errId} role="alert" className="-mt-2 text-[12px] font-medium text-accent">{problem}</p>}

        <NamePreview panel={panel} name={value} fwLen={firmware ? `FW ${firmware.major}.${firmware.minor}.${firmware.patch}`.length : 9} fw={firmware} />

        <div className="flex flex-wrap gap-2">
          <Button variant="primary" icon={faFloppyDisk} disabled={why !== null || busy || problem !== null || unchanged}
                  onClick={() => save(value)}>Save</Button>
          {ownDefault && tagInfo?.customName && (
            <Button icon={faRotateLeft} disabled={why !== null || busy} onClick={() => save(null)}>
              Reset to {ownDefault}
            </Button>
          )}
        </div>
        {why && <p className="text-[12px] text-muted">{why}</p>}
        {done && <RenamedNote name={done} className="border-t border-line pt-3" />}
      </div>
    </Card>
  )
}

/** Where a new name shows, and when: after a rename here, and when setting
 *  up a tag (components/Setup.tsx). */
export function RenamedNote({ name, className }: { name: string; className?: string }) {
  return (
    <Hint className={className}>
      <strong className="text-ink">{name}</strong> shows in Bluetooth lists once this page disconnects. The QR code on
      its screen updates after three presses of its button. Devices that connected before may show the old name until
      their Bluetooth is turned off and on.
    </Hint>
  )
}

/** The name line of the tag's boot screen, drawn as the tag draws it: its
 *  5x7 font in capitals, at the size bootLayout() gives it, centred on the
 *  panel's width. `fw`: the tag's firmware, for the link its QR code holds. */
export function NamePreview({ panel, name, fwLen, fw }: {
  panel: Panel; name: string; fwLen: number; fw?: { major: number; minor: number } | null
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const W = panel.nativeWidth
  const scale = name ? bootLayout(W, panel.nativeHeight, { id: name.length, fw: fwLen, pin: 6 }, QR_MODULES).id.scale : 2
  const pad = 6
  const H = GLYPH_H * 2 + 2 * pad        // room for the big size, so the strip doesn't jump
  useEffect(() => {
    const cv = ref.current
    const ctx = cv?.getContext('2d')
    if (!cv || !ctx) return
    cv.width = W; cv.height = H
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, W, H)
    ctx.fillStyle = '#141311'
    const width = name ? (name.length * ADVANCE - 1) * scale : 0
    let x = Math.floor((W - width) / 2)
    const y = Math.floor((H - GLYPH_H * scale) / 2)
    for (const ch of name) {
      const g = glyphFor(ch.charCodeAt(0))
      for (let gy = 0; gy < GLYPH_H; gy++) for (let gx = 0; gx < GLYPH_W; gx++) {
        if (g[gy][gx] === '#') ctx.fillRect(x + gx * scale, y + gy * scale, scale, scale)
      }
      x += ADVANCE * scale
    }
  }, [name, scale, W, H])
  return (
    <figure className="space-y-1.5">
      <canvas ref={ref} role="img" aria-label={`${name.toUpperCase()} as the tag's screen shows it`}
              className="block w-full max-w-[368px] border border-ink/15 [image-rendering:pixelated]" />
      <figcaption className="text-[12px] text-muted">
        On the tag's screen. Its QR code opens <span className="break-all font-mono text-ink">{bootUrl(name, fw).replace('https://', '')}</span>
      </figcaption>
    </figure>
  )
}

/* ------------------------------------------------------------- which way up */
export function OrientationCard({ deviceName, panel, orientation, setOrientation, sync, onRetry, online }: {
  deviceName: string | null
  /** The tag's screen: the sizes shown are its. */
  panel: Panel
  /** A choice made with the link down brings it back (App), and is kept until the tag has it. */
  orientation: Orientation; setOrientation: (o: Orientation) => void
  /** Where the orientation stands with the tag, and a retry once saving it failed. */
  sync: OrientSync; onRetry: () => void
  /** The owner's link is up. */
  online: boolean
}) {
  return (
    <Card title="Which way up" icon={faMobileScreen}>
      <Hint className="-mt-2 mb-4">
        How {deviceName ?? 'this tag'} is mounted{panel.button ? ' (the notch is its button)' : ''}. Saved on the tag, so every phone gets it right.
      </Hint>
      <div className="grid grid-cols-2 gap-3">
        {orientationsFor(panel).map((o) => {
          const { width, height } = displaySize(o.key, panel)
          const on = orientation === o.key
          const button = buttonSpot(o.key, panel)
          const side = button && (button.edge === 'left' || button.edge === 'right')
          return (
            <button
              key={o.key} type="button" aria-pressed={on} onClick={() => setOrientation(o.key)}
              className={cx(
                'flex flex-col items-center gap-2.5 rounded-block border-2 bg-paper p-4 transition disabled:opacity-40',
                on ? '-translate-x-0.5 -translate-y-0.5 border-ink shadow-red' : 'border-line hover:border-ink/50',
              )}
            >
              <span className="grid h-14 place-items-center">
                <span className={cx('relative grid place-items-center rounded-[2px] border-2', on ? 'border-ink bg-ink text-paper' : 'border-ink/40 text-ink/60')}
                      style={{ width: width > height ? 56 : 30, height: width > height ? 30 : 56 }}>
                  <Icon icon={faArrowUp} className={cx('text-[13px]', on && 'text-sun', o.key.endsWith('flipped') && 'rotate-180')} />
                  {/* The tag's button, where it is on the case this way up. */}
                  {button && (
                    <span aria-hidden className={cx('absolute rounded-[1px]', on ? 'bg-ink' : 'bg-ink/40', side ? 'h-3 w-[3px]' : 'h-[3px] w-3',
                      { right: '-right-[5px]', left: '-left-[5px]', top: '-top-[5px]', bottom: '-bottom-[5px]' }[button.edge])}
                          style={{ [side ? 'top' : 'left']: `calc(${(button.at * 100).toFixed(2)}% - 6px)` }} />
                  )}
                </span>
              </span>
              <span className="font-display text-[15px] font-bold">{o.label}</span>
              <span className="font-mono text-[11px] text-muted">{width}×{height}</span>
            </button>
          )
        })}
      </div>
      {online ? <OrientStatus panel={panel} sync={sync} onRetry={onRetry} /> : <p className="mt-4 text-[12px] text-muted">{KEPT}</p>}
    </Card>
  )
}

/** One line under "Which way up": is the choice on the tag yet? */
function OrientStatus({ panel, sync, onRetry }: { panel: Panel; sync: OrientSync; onRetry: () => void }) {
  const line = (icon: IconDefinition, text: string, tone?: 'ok' | 'warn' | 'err') => (
    <p role="status" className={cx('mt-4 flex items-start gap-2 text-[12px] leading-snug',
      tone === 'err' ? 'text-accent' : tone === 'warn' ? 'text-warn' : 'text-muted')}>
      <Icon icon={icon} className={cx('mt-0.5 text-[11px]', tone === 'ok' && 'text-ok')} />
      <span>{text}</span>
    </p>
  )
  switch (sync.state) {
    case 'saved': return line(faCircleCheck, 'Saved on the tag.', 'ok')
    case 'default': return line(faMobileScreen, `Nothing saved on the tag yet: ${orientationLabel('portrait', panel).toLowerCase()} until you choose.`)
    case 'saving': return line(faHourglassHalf, 'Saving on the tag…')
    case 'waiting': return line(faHourglassHalf, sync.why === 'locked' ? 'Saves on the tag once you unlock it.'
      : sync.why === 'pin' ? 'Saves on the tag once you choose your own PIN.' : "Saves on the tag as soon as it's free.")
    case 'browser': return line(faTriangleExclamation,
      'Saved in this browser only: update the firmware to keep it on the tag.', 'warn')
    case 'unknown': return line(faMobileScreen, "Saved in this browser. The tag hasn't said yet if it can keep it.")
    case 'failed': return (
      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
        <p role="alert" className="flex flex-1 items-start gap-2 text-[12px] leading-snug text-accent">
          <Icon icon={faTriangleExclamation} className="mt-0.5 text-[11px]" />
          <span>Couldn't save it on the tag ({sync.error}). It's still used here.</span>
        </p>
        <Button size="sm" icon={faArrowsRotate} onClick={onRetry}>Try again</Button>
      </div>
    )
  }
}

/* --------------------------------------------------------------- PIN, Stealth */
/** The PIN, and Stealth beneath it once the tag's firmware has it. With INFO
 *  features bit4 (gallery sub OPTS) the owner can hide the setup screen from
 *  three presses, so only new batteries show the PIN. What INFO says is shown,
 *  or the tag's last OPTS reply on this link when that is newer. */
export function PinCard({ run, firmware, tagInfo, refreshInfo, busy, painting, epoch }: {
  run: Run; firmware: FwVersion | null; tagInfo: GalleryInfo | null
  refreshInfo: () => Promise<void>
  busy: boolean; painting: boolean
  /** Changes with each new link: a reply read on an older one is dropped. */
  epoch: number
}) {
  /* The last OPTS reply, with its link and the INFO shown when it was asked
   * for: any INFO after that one is newer and wins. */
  const [read, setRead] = useState<{ epoch: number; info: GalleryInfo | null; hidden: boolean } | null>(null)
  const can = !!tagInfo?.canSlotOptions
  const fromRead = !!read && read.epoch === epoch && read.info === tagInfo
  const hidden = can && (fromRead ? read!.hidden : !!tagInfo?.setupHidden)
  const why = painting ? 'The tag is repainting.' : null
  const setHidden = (v: boolean) => void run('', async () => {
    const r = await link.galleryOptsFlags({ setupHidden: v })
    setRead({ epoch, info: tagInfo, hidden: r.setupHidden })
    await refreshInfo()
    return r.setupHidden ? 'Three presses no longer show the PIN.' : 'Three presses show the PIN again.'
  })
  return (
    <Card title={hasStealth(firmware) ? 'PIN and Stealth' : 'Change your PIN'} icon={faShieldHalved}
          className="@container">
      {/* The notes go beside the form once the card is wide, so its digits don't grow huge. */}
      <div className="grid gap-5 @2xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] @2xl:gap-8">
        <SetPinForm run={run} />
        <div className="space-y-3 border-t border-line pt-4 @2xl:border-l @2xl:border-t-0 @2xl:pl-8 @2xl:pt-0">
          {can && (
            <div>
              <Switch checked={hidden} disabled={why !== null || busy} onChange={setHidden} label="Hide the PIN on three presses" />
              {why && <p className="mt-1 text-[12px] text-muted">{why}</p>}
            </div>
          )}
          <NoteLine icon={faCircleQuestion}>
            <strong>Forgot it?</strong> {hidden ? 'New batteries show it.'
              : `Three presses${atLeast(firmware, 41) ? ', or new batteries,' : ''} show it.`}
          </NoteLine>
          <StealthNote firmware={firmware} />
        </div>
      </div>
    </Card>
  )
}

/** A short note with an icon, as the PIN card's. */
function NoteLine({ icon, children }: { icon: IconDefinition; children: ReactNode }) {
  return (
    <p className="flex gap-2.5 text-[13px] leading-relaxed text-muted">
      <Icon icon={icon} className="mt-[5px] w-3 shrink-0 text-[12px] text-ink" />
      <span>{children}</span>
    </p>
  )
}

/* --------------------------------------------------------------- quick paint */
/** Quick paint on the 2.9" (OPTS flags bit1): about 9 s a refresh instead of
 *  20, a little paler, and only at 15-30 C. Only for a 2.9" on firmware 0.51
 *  or later. */
export function QuickPaintCard({ run, firmware, panel, tagInfo, refreshInfo, online, busy, painting, epoch }: {
  run: Run; firmware: FwVersion | null; panel: Panel; tagInfo: GalleryInfo | null
  refreshInfo: () => Promise<void>
  /** The owner's link is up. */
  online: boolean
  busy: boolean; painting: boolean
  /** Changes with each new link: a reply read on an older one is dropped. */
  epoch: number
}) {
  const [read, setRead] = useState<{ epoch: number; info: GalleryInfo | null; on: boolean } | null>(null)
  if (panel.key !== '2.9' || !atLeast(firmware, QUICK_FW_MINOR)) return null
  const can = !!tagInfo?.canSlotOptions
  const fromRead = !!read && read.epoch === epoch && read.info === tagInfo
  const on = can && (fromRead ? read!.on : !!tagInfo?.quickPaint)
  const why = !tagInfo ? (online ? 'Reading what this tag can do…' : NOT_READ) : painting ? 'The tag is repainting.' : null
  const set = (v: boolean) => void run('', async () => {
    const r = await link.galleryOptsFlags({ quick: v })
    setRead({ epoch, info: tagInfo, on: r.quick })
    await refreshInfo()
    return r.quick ? 'Quick Paint is on.' : 'Quick Paint is off.'
  })
  return (
    <Card title="Quick Paint" icon={faBolt}>
      <Hint className="-mt-2 mb-4">Pictures may not be as clear as a normal paint.</Hint>
      <div className="space-y-4">
        <Switch checked={on} disabled={why !== null || busy || !can} onChange={set} label="Paint faster"
                hint="About 9 s instead of 20." />
        {why && <p className="text-[12px] text-muted">{why}</p>}
        <More>
          <Notes items={[
            'Only at 15–30 °C. Colder or warmer, it paints as usual.',
            'It stays on with new batteries.',
          ]} />
        </More>
      </div>
    </Card>
  )
}

/* ----------------------------------------------------------------- stealth */
/** The tag's firmware is 0.<minor> or later. */
function atLeast(fw: FwVersion | null, minor: number): boolean {
  return !!fw && (fw.major > 0 || fw.minor >= minor)
}

/** Firmware 0.32 or later: five presses switch its Bluetooth off (stealth). */
function hasStealth(fw: FwVersion | null): boolean {
  return atLeast(fw, 32)
}

/**
 * Stealth (live-spec 2.18): nothing here can switch it, as a tag in stealth
 * can't be reached, so this only explains the button. Shown by the version
 * the tag reports (no wire change).
 */
function StealthNote({ firmware }: { firmware: FwVersion | null }) {
  if (!hasStealth(firmware)) return null
  return (
    <NoteLine icon={faEyeSlash}>
      <strong>Stealth:</strong> five presses turn Bluetooth off. Five more, or new batteries, turn it back on.
    </NoteLine>
  )
}

/* ------------------------------------------------------------- Smart Power */
/* The "Sleep after" choices and the timeouts in words: lib/power.ts (Setup.tsx offers the same). */

/**
 * Smart Power (INFO features bit3, gallery sub POWER): after a while without
 * use the tag sleeps, no longer advertising. A press wakes it, as does a BirB
 * tag it hasn't met, heard at its hourly listen. Sleep now sends it to sleep
 * once this page lets go.
 */
export function SmartPowerCard({ run, tagInfo, refreshInfo, online, busy, painting, epoch }: {
  run: Run; tagInfo: GalleryInfo | null
  refreshInfo: () => Promise<void>
  /** The owner's link is up. */
  online: boolean
  busy: boolean; painting: boolean
  /** Changes with each new link: a reply read on an older one is dropped. */
  epoch: number
}) {
  /* The tag's last POWER reply, with its link and the INFO shown when it was
   * asked for: any INFO after that one is newer and wins. */
  const [read, setRead] = useState<{ epoch: number; info: GalleryInfo | null; p: PowerState } | null>(null)
  const can = !!tagInfo?.canSmartPower
  const fromRead = !!read && read.epoch === epoch && read.info === tagInfo
  const p = (fromRead ? read!.p : null) ?? tagInfo?.power ?? null
  const on = p?.on ?? true
  const sleepMin = p?.sleepMin ?? POWER_LIMITS.sleepDefault
  /* Home Assistant access keeps it awake: POWER's bit1 when that reply is
   * the newest, else INFO's access flag (which the HA card updates at once). */
  const haHold = !!p && (fromRead ? p.haHold : !!tagInfo?.homeAssistant)
  /* An auto-cycle with a time limit keeps it awake until it stops: the tag
   * refuses Sleep now meanwhile. Minutes left as INFO said them. */
  const limitLeft = tagInfo && tagInfo.cycleMin > 0 && tagInfo.cycleStopH > 0 ? tagInfo.cycleLeftMin : 0
  const why = !tagInfo ? (online ? 'Reading what this tag can do…' : NOT_READ)
    : !can ? needsFw('0.41')
      : painting ? 'The tag is repainting.' : null
  const options = sleepChoices(sleepMin)
  const save = (next: { on: boolean; sleepMin: number }, done: string) => void run('', async () => {
    const r = await link.galleryPower(next)
    setRead({ epoch, info: tagInfo, p: r })
    await refreshInfo()
    return done
  })
  const sleepNow = () => void run('', async () => {
    const r = await link.galleryPower({ on: true, sleepMin, sleepNow: true })
    setRead({ epoch, info: tagInfo, p: r })
    // It sleeps once the link closes: let go of it now.
    await link.disconnect()
    return 'Asleep. Press its button to wake it.'
  })
  return (
    <Card title="Smart Power" icon={faMoon}>
      <Hint className="-mt-2 mb-4">Asleep, phones can't find it. A press of its button wakes it.</Hint>
      {can ? <div className="space-y-4">
        <Switch checked={on} disabled={why !== null || busy}
                onChange={(v) => save({ on: v, sleepMin }, v ? `It sleeps after ${sleepText(sleepMin)} without use.` : 'Smart Power is off: the tag stays awake.')}
                label={POWER_SWITCH} hint={powerSwitchHint(on, sleepMin)} />
        <Field label="Sleep after">
          <Select value={sleepMin} disabled={why !== null || busy || !on}
                  onChange={(e) => save({ on, sleepMin: Number(e.target.value) }, `It sleeps after ${sleepText(Number(e.target.value))} without use.`)}>
            {options.map((o) => <option key={o.v} value={o.v}>{o.label}</option>)}
          </Select>
        </Field>
        {haHold && on && (
          <p className="flex items-start gap-2 text-[12px] leading-snug text-warn">
            <Icon icon={faHouseSignal} className="mt-0.5 text-[11px]" />
            <span>Home Assistant access is on, which keeps it awake. Turn access off to let it sleep.</span>
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button icon={faBed} disabled={why !== null || busy || !on || haHold || limitLeft > 0} onClick={sleepNow}>Sleep now</Button>
          <span className="text-[12px] text-muted">Disconnects, and it sleeps at once.</span>
        </div>
        {on && !haHold && limitLeft > 0 && (
          <p className="text-[12px] text-muted">Its timed auto-cycle keeps it awake for {leftText(limitLeft)} more.</p>
        )}
        {why && <p className="text-[12px] text-muted">{why}</p>}
        <More>
          <div className="space-y-2">
            {powerIntro('above').map((t) => <Hint key={t}>{t}</Hint>)}
          </div>
        </More>
      </div> : why && <p className="text-[12px] text-muted">{why}</p>}
    </Card>
  )
}

/* ----------------------------------------------------------- Home Assistant */
/** Firmware 0.49 or later: the tag shows itself to Home Assistant for a while. */
function hasHaWindow(fw: FwVersion | null): boolean {
  return atLeast(fw, 49)
}

/**
 * Home Assistant access (INFO rev 8, gallery sub HA): on, the tag makes a key
 * for Home Assistant's OpenDisplay integration, which may then put a picture
 * in the last slot (INFO ha_slot) and light the LED, nothing else. Off, the
 * key goes and so does that slot's picture. The key is read with the PIN.
 * Given the button (HaState.button), a single press changes nothing on the tag.
 * Home Assistant lists a new device only if its advertised name starts with
 * OD, so with hasHaWindow() turning this on, or Show in Home Assistant, makes
 * the tag advertise as OD + its name for 10 minutes once this link closes
 * (live-spec 2.19): a plain [0E][01], not the button's form.
 */
export function HomeAssistantCard({ run, firmware, tagInfo, deviceName, refreshInfo, onHaChanged, online, busy, painting, epoch }: {
  run: Run; firmware: FwVersion | null; tagInfo: GalleryInfo | null; deviceName: string | null
  refreshInfo: () => Promise<void>
  /** The tag answered with where access stands: the header follows it at once. */
  onHaChanged: (s: HaState) => void
  /** The owner's link is up. */
  online: boolean
  busy: boolean; painting: boolean
  /** Changes with each new link: a key read on an older one is dropped. */
  epoch: number
}) {
  const [read, setRead] = useState<{ epoch: number; s: HaState } | null>(null)
  const ha = read && read.epoch === epoch ? read.s : null
  const on = ha?.on ?? tagInfo?.homeAssistant ?? false
  const slot = (ha?.slot ?? tagInfo?.haSlot ?? null)
  const slotName = slot === null ? 'its slot' : `slot ${slot + 1}`
  const haWindow = hasHaWindow(firmware)
  /** The name to look for in Home Assistant. */
  const listedAs = deviceName && (haWindow ? haAdvertName(deviceName) : deviceName)
  /** The link the turn-off confirm was opened on: a new one (a factory reset,
   *  say) closes it. */
  const [sureOn, setSureOn] = useState<number | null>(null)
  const sure = sureOn === epoch
  const setSure = (v: boolean) => setSureOn(v ? epoch : null)
  /** The link a key read failed on: no more tries on it until Retry. */
  const [failedOn, setFailedOn] = useState<number | null>(null)
  const failed = failedOn === epoch
  const [copied, setCopied] = useState(false)
  const why = !tagInfo ? (online ? 'Reading what this tag can do…' : NOT_READ)
    : !tagInfo.canHomeAssistant ? needsFw('0.35')
      : painting ? 'The tag is repainting.' : null
  /* The key: read once per link while it's on (only the owner can), once the
   * tag can answer -- not behind a repaint, where it would time out. */
  useEffect(() => {
    if (!online || busy || painting || failed || !tagInfo?.homeAssistant || ha?.on) return
    let live = true
    void link.galleryHomeAssistant().then(
      (s) => { if (live) { setRead({ epoch, s }); onHaChanged(s) } },
      () => { if (live) setFailedOn(epoch) })
    return () => { live = false }
  }, [online, busy, painting, failed, tagInfo?.homeAssistant, ha?.on, epoch, onHaChanged])

  const turn = (want: boolean) => void run('', async () => {
    const s = await link.galleryHomeAssistant(want)
    setRead({ epoch, s }); setSureOn(null); onHaChanged(s)
    await refreshInfo()
    return want ? 'Home Assistant can sign in now: copy the key, disconnect here, and add the tag there.'
      : `Home Assistant access is off, and ${slotName} is cleared.`
  })
  const show = () => void run('', async () => {
    const s = await link.galleryHomeAssistant(true)
    setRead({ epoch, s }); onHaChanged(s)
    return 'Now disconnect: it shows in Home Assistant for 10 minutes.'
  })
  const setButton = (theirs: boolean) => void run('', async () => {
    const s = await link.galleryHomeAssistant(true, theirs)
    setRead({ epoch, s }); onHaChanged(s)
    return theirs ? "A single press is Home Assistant's now: the picture stays." : 'A single press changes the picture again.'
  })
  const copy = () => {
    if (!ha?.key) return
    void navigator.clipboard?.writeText(ha.key).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }, () => {})
  }

  return (
    <Card title="Home Assistant" icon={faHouseSignal}>
      <Hint className="-mt-2 mb-4">Lets Home Assistant (OpenDisplay) show pictures and light the LED. Nothing else.</Hint>
      <Switch checked={on} disabled={why !== null || busy}
              onChange={(v) => (v ? turn(true) : setSure(true))}
              label="Home Assistant access"
              hint={on ? 'On: it signs in with the key below.' : 'Off: it can see the tag, but not use it.'} />
      {why && <p className="mt-2 text-[12px] text-muted">{why}</p>}
      {sure && on && (
        <div role="alert" className="mt-3 space-y-3 rounded-block border-2 border-accent p-3">
          <p className="text-[13px] leading-snug">
            Turn it off? Home Assistant can't sign in any more, and its picture in {slotName} is erased.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="danger" disabled={busy} onClick={() => turn(false)}>Turn off</Button>
            <Button size="sm" variant="ghost" onClick={() => setSure(false)}>Keep it on</Button>
          </div>
        </div>
      )}
      {on && (
        <div className="mt-4 space-y-4">
          <Field label="Key">
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 break-words rounded-block border border-line bg-paper px-2.5 py-2 font-mono text-[13px] tracking-wider">
                {ha?.key ? ha.key.match(/.{4}/g)!.join(' ') : !online ? 'Connect to see it' : failed ? "Couldn't read it" : 'Reading…'}
              </code>
              {failed && !ha?.key
                ? <Button size="sm" icon={faArrowsRotate} disabled={busy || painting} onClick={() => setFailedOn(null)}>Try again</Button>
                : <Button size="sm" icon={copied ? faCheck : faCopy} disabled={!ha?.key} onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>}
            </div>
          </Field>
          <div role="note" className="space-y-2.5 rounded-block border-2 border-warn p-3">
            <p className="flex gap-2 text-[13px] font-bold leading-snug text-warn">
              <Icon icon={faTriangleExclamation} className="mt-0.5 text-[12px]" />
              Disconnect here before you add the tag in Home Assistant.
            </p>
            <p className="text-[13px] leading-snug">The tag takes one connection at a time.</p>
            {online && (
              <Button size="sm" icon={faLinkSlash} disabled={busy} onClick={() => void link.disconnect()}>Disconnect</Button>
            )}
          </div>
          <ol className="list-decimal space-y-1.5 pl-5 text-[13px] leading-relaxed">
            <li>Copy the key, then disconnect here.</li>
            <li>In Home Assistant, Settings → Devices &amp; services: add the new OpenDisplay device
              {listedAs ? <> (<span className="font-mono">{listedAs}</span>)</> : null}.</li>
            <li>Paste the key when it asks for the encryption key.</li>
            <li>Send pictures with “Upload image”, its rotation set to match the tag.</li>
          </ol>
          {haWindow ? (
            <div className="space-y-2">
              <Button size="sm" icon={faHouseSignal} disabled={why !== null || busy} onClick={show}>Show in Home Assistant</Button>
              <Hint>It shows for 10 minutes after you disconnect.</Hint>
            </div>
          ) : firmware && (
            <Hint tone="warn">Home Assistant 2026.10 or later needs firmware 0.49 to add this tag.</Hint>
          )}
          {ha && ha.button !== null ? (
            <div className="border-t border-line pt-4">
              <Switch checked={!ha.button} disabled={busy || painting || !online} onChange={(v) => setButton(!v)}
                      label="Single press changes the picture"
                      hint={ha.button
                        ? "Off: a single press is Home Assistant's alone; the picture stays."
                        : 'On: a single press shows the next slot (Home Assistant hears it too).'} />
            </div>
          ) : ha?.on ? (
            <Hint className="border-t border-line pt-4">Firmware 0.36 or later can give Home Assistant the button.</Hint>
          ) : null}
          <Hint>Its pictures go in {slotName}, replacing what's there.</Hint>
          <More>
            <Notes items={[
              "While this page is connected the tag goes quiet, so Home Assistant can't find it. Once it's added, connect here whenever you like: Home Assistant only connects for a moment to send a picture.",
              'If Home Assistant doesn\'t find the device, add the OpenDisplay integration and pick the tag. Spaces in the key don\'t matter; Copy leaves them out.',
              ...(haWindow ? [`It can take a minute to show. Home Assistant keeps the name ${listedAs ?? 'with OD in front'}: rename it there if you like.`] : []),
              ...(ha && ha.button !== null ? [
                'In Home Assistant the button is the tag\'s Button event entity: trigger an automation on button_down or button_up. '
                + 'It hears presses only while nothing is connected and the tag isn\'t repainting, and a very quick tap can slip past now and then. '
                + `Two, three and five presses and a long press do what they always do${ha.button ? ', and in Stealth mode so does a single press' : ''}.`,
              ] : []),
              `${ha?.button
                ? "Auto-cycle and the Slots tab bring its picture back like any other (a single press is Home Assistant's)"
                : 'The button brings its picture back like any other'}.`,
              "Disconnect here when you're done, or the tag lets go after 5 idle minutes.",
              "Each picture rewrites that slot's memory, good for about 100,000 rewrites: a picture an hour lasts decades, one every few minutes a year or two.",
              'In Stealth mode nothing can reach the tag, Home Assistant included.',
            ]} />
          </More>
        </div>
      )}
    </Card>
  )
}

/* ------------------------------------------------------------ device config */
/**
 * The tag's device config (CONFIG_READ, with the owner's PIN), saved as it is
 * as a .bin file. `birb_issuer.py setup --config FILE` gives it to the tags it
 * sets up: their erase wipes their own, and without one a tag has no screen,
 * button, NFC or pictures. Only while the owner's link is up: the save dialog
 * takes the click, and run() would want it again to bring a dropped link back.
 */
export function DeviceConfigCard({ run, panel, deviceName, online, busy, painting }: {
  run: Run
  /** The tag's screen: it goes in the file's name, as setup gives every tag the same config. */
  panel: Panel
  deviceName: string | null
  /** The owner's link is up. */
  online: boolean
  busy: boolean; painting: boolean
}) {
  const [saved, setSaved] = useState<string | null>(null)
  const saving = useRef(false)
  const why = !online ? 'Not connected: connect and unlock the tag first.' : painting ? 'The tag is repainting.' : null
  const save = () => {
    if (saving.current) return        // a second click while the save dialog is open
    saving.current = true
    // Where to save, straight from the click (lib/files.ts); the tag is read after.
    const pick = chooseSaveFile(configFileName(panel, deviceName),
      { description: 'BirB Tag device config', mime: 'application/octet-stream', ext: '.bin' })
    pick.catch(() => {})              // reported below, or not wanted when run() stops first
    void run('', async () => {
      const target = await pick.catch((e: Error) => { throw new Error(`Couldn't save: ${e.message}`) })
      if (!target) return ''          // the dialog was cancelled
      const blob = await link.readConfig()
      if (!blob) throw new Error('This tag has no device config, so there\'s nothing to save: save it from a tag whose screen works.')
      const { text, problems, secrets } = configSummary(parseConfig(blob))
      const name = await target.write(new Blob([blob as BlobPart], { type: 'application/octet-stream' }))
        .catch((e: Error) => { throw new Error(`Couldn't save: ${e.message}`) })
      const line = `“${name}”: ${text}.${problems.length ? ` Setup won't take it: ${problems.join(', ')}.` : ''}`
        + (secrets.length ? ` It holds ${secrets.join(' and ')}: keep the file private.` : '')
      setSaved(line)
      return `Saved ${line}`
    }).finally(() => { saving.current = false })
  }
  return (
    <Card title="Device config" icon={faScrewdriverWrench} className="@container">
      <div className="grid gap-5 @xl:grid-cols-[minmax(0,1fr)_auto] @xl:items-end">
        <div className="space-y-3 text-[14px] leading-relaxed">
          <p>
            Its hardware setup, for setting up new tags (<span className="font-mono">birb_issuer.py setup --config</span>).
            Save it from a tag with the same screen as theirs.
          </p>
          {saved && <p className="text-[13px] text-muted">Saved {saved}</p>}
          <More>
            <Notes items={[
              'It says which screen, button, LED, NFC and memory chip the tag has, and on which pins. Updates and a factory reset keep it.',
              'Setting up a new tag erases it completely, this setup too, and gives it the one in this file, less any Wi-Fi password or Find My keys.',
            ]} />
          </More>
        </div>
        <div className="space-y-2">
          <Button icon={faFileArrowDown} disabled={why !== null || busy} onClick={save} className="w-full @xl:w-auto">
            Save device config
          </Button>
          {why && <p className="text-[12px] text-muted">{why}</p>}
        </div>
      </div>
    </Card>
  )
}

/* ------------------------------------------------- setup and factory reset */
/**
 * Factory reset (gallery FACTORY_RESET, INFO rev 4): the tag wipes itself back
 * to how it came, keeping its display and hardware configuration, and this
 * browser forgets what it kept for it. Above it, running setup again
 * (components/Setup.tsx), which erases nothing.
 */
export function FactoryResetCard({ run, deviceName, tagInfo, busy, painting, online, onRunSetup }: {
  run: Run; deviceName: string | null; tagInfo: GalleryInfo | null; busy: boolean; painting: boolean
  /** The owner's link is up. */
  online: boolean
  /** Run setup again: App opens it in place of the tabs. */
  onRunSetup?: () => void
}) {
  const [sure, setSure] = useState(false)
  const why = !tagInfo ? (online ? 'Reading what this tag can do…' : NOT_READ)
    : !tagInfo.canFactoryReset ? needsFw('0.28')
      : painting ? 'The tag is repainting.' : null
  /* What FACTORY_RESET forgets: birb_gallery_factory_wipe() in the firmware.
   * Keep the two in step when the firmware forgets something more. */
  const slots = tagInfo?.slotCount
  const erased = [
    `${slots ? `All ${slots}` : 'All the'} pictures, with their NFC links and live text`,
    'Cycling through slots',
    'Which way up it is mounted',
    'The clock',
    ...(tagInfo?.canRename && tagInfo.chipId ? [`Its Bluetooth name — it goes back to ${tagNameFor(tagInfo.chipId)}`] : []),
    ...(tagInfo?.homeAssistant ? ["Home Assistant's key — it can't sign in until you turn access on again and give it the new one"] : []),
    ...(tagInfo?.canMet ? ['The tags it met (its Pass log, and this browser\'s copy) and the Pass settings — its key and certificate stay'] : []),
    ...(tagInfo?.canSmartPower ? ['Smart Power (back on, sleeping after five days without use), Pass Auto and the auto-cycle time limit'] : []),
    ...(tagInfo?.canSlotOptions ? ["Each slot's auto-cycle, press and time settings, and hiding the PIN from three presses"] : []),
    'The PIN — it makes a new one and shows it on its screen, and you choose your own again',
  ]
  const erase = () => {
    const name = deviceName
    const chip = tagInfo?.chipId ?? null
    const device = link.getState().tag?.id ?? null
    void run('', async () => {
      await eraseThenForget(() => link.factoryReset(), () => forgetDesigns(chip, device))
      forgetTagData(name, chip)
      await forgetMetLog(name, chip)
      setSure(false)
      return 'Erased. The tag restarts and shows a new PIN on its screen — connect again and choose your own.'
    })
  }
  return (
    <Card title={onRunSetup ? 'Setup and factory reset' : 'Factory reset'} icon={faTriangleExclamation}
          tone="alert" className="@container">
      {onRunSetup && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-b border-line pb-5">
          <Hint className="min-w-[12rem] flex-1">Name, Pass, Smart Power, the button. Erases nothing.</Hint>
          <Button icon={faListCheck} onClick={onRunSetup} className="w-full @xl:w-auto">Run setup again</Button>
        </div>
      )}
      <div className="grid gap-5 @xl:grid-cols-[minmax(0,1fr)_auto] @xl:items-end">
        <div className="space-y-3 text-[14px] leading-relaxed">
          <p>Erases {deviceName ?? 'the tag'} back to how it came: {listText([
            'pictures', 'settings', 'the PIN',
            ...(tagInfo?.homeAssistant ? ["Home Assistant's key"] : []),
            ...(tagInfo?.canMet ? ['the passes it collected (here too)'] : []),
          ])}. It can't be undone.</p>
          <Disclosure title={<span className="text-[14px]">What it erases</span>}>
            <ul className="space-y-1.5 text-[13px]">
              {erased.map((t) => (
                <li key={t} className="flex gap-2.5"><span className="mt-2 h-1.5 w-1.5 shrink-0 bg-accent" />{t}</li>
              ))}
            </ul>
            <Hint>
              Kept: the tag's display and hardware setup, and the design in the editor. This browser forgets what it
              kept for this tag.
            </Hint>
          </Disclosure>
          <label className="flex cursor-pointer items-center gap-2.5 text-[13px] font-semibold">
            <input type="checkbox" className="h-4 w-4 accent-[var(--accent)]" checked={sure}
                   disabled={why !== null} onChange={(e) => setSure(e.target.checked)} />
            I understand everything on the tag will be erased
          </label>
        </div>
        <div className="space-y-2">
          <ConfirmButton variant="danger" icon={faTrashCan} disabled={!sure || busy || why !== null}
                         confirmLabel="Tap again to erase" onConfirm={erase} className="w-full @xl:w-auto">
            Erase everything
          </ConfirmButton>
          {why && <p className="text-[12px] text-muted">{why}</p>}
        </div>
      </div>
    </Card>
  )
}
