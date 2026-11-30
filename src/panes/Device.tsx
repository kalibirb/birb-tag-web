/**
 * Tag Settings -> This tag: temperature, battery, name, firmware, clock, and
 * the firmware update card.
 */
import { useEffect, useRef, useState } from 'react'
import {
  faArrowsRotate, faBatteryEmpty, faBatteryFull, faBatteryQuarter, faCircleCheck,
  faDownload, faMicrochip, faPowerOff, faTemperatureHalf, faUpload,
} from '@fortawesome/free-solid-svg-icons'
import { link } from '../lib/transport.ts'
import { RESET_WORDS, cToF, panelOfInfo, resetReason, type GalleryInfo, type Msd } from '../lib/protocol.ts'
import { panelPixels } from '../lib/panel.ts'
import { UPDATE_MIN_MV, UPDATE_WARN_MV, batteryShown, type BatteryLevel } from '../lib/battery.ts'
import type { Run } from '../types.ts'
import { onIOS } from '../hooks/useBluefy.ts'
import { usePref } from '../hooks/usePref.ts'
import { Button, Card, ConfirmButton, Disclosure, Hint, Kv, Segmented, Stat, cx } from '../components/ui.tsx'
import { GblPicker, type PickedFirmware, type UpdateJob } from '../components/Firmware.tsx'
import { Icon, type IconDefinition } from '../components/icons.tsx'
import { IOS_NO_UPDATE, updateNeedsAndroid } from '../lib/ota.ts'
import { downloadFirmware, updateOffer, type FirmwareManifest } from '../lib/fwmanifest.ts'

export type FwVersion = Awaited<ReturnType<typeof link.firmwareVersion>>
/** What the Tag Settings tab reads from the tag itself: one set, so Refresh updates
 *  every card, and a failed battery read shows as failed rather than "reading". */
export interface DeviceData { msd: Msd | null; msdFailed: boolean; fw: FwVersion | null }

/** The tag's clock, ticking locally from the last INFO read. */
function TagTime({ info, at }: { info: GalleryInfo; at: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(id) }, [])
  if (!info.clockSet || !info.utc) return <>Not set</>
  return <>{fmtLocal(info.utc + Math.floor((now - at) / 1000), info.tzMin)}</>
}

/** How long the tag has been running since it last started (INFO's seconds
 *  up), ticking on here. */
function UpFor({ upS, at }: { upS: number; at: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(id) }, [])
  const m = Math.floor((upS + Math.max(0, now - at) / 1000) / 60)
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60)
  return <>{d ? `${d} d ${h} h` : h ? `${h} h ${m % 60} min` : m ? `${m} min` : '< 1 min'}</>
}

function fmtLocal(utc: number, tz: number): string {
  const d = new Date((utc + tz * 60) * 1000)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
}

/* The battery as a word, not a number: its reading moves with the cold, a
 * recent paint and the cells' age, so a voltage or a percentage read more
 * into it than there is. OK, Low (fit new ones soon), Change (now). */
const LEVEL: Record<BatteryLevel, { label: string; icon: IconDefinition; tone: string; hint: string | null }> = {
  ok: { label: 'OK', icon: faBatteryFull, tone: '', hint: null },
  low: { label: 'Low', icon: faBatteryQuarter, tone: 'text-warn', hint: 'Fit new batteries soon.' },
  critical: { label: 'Change', icon: faBatteryEmpty, tone: 'text-accent', hint: 'Fit new batteries.' },
}

/* ------------------------------------------------------------------ status */
/** The tag at a glance. Everything else it could report is left out on
 *  purpose. Its buttons go through run(), which brings a dropped link back
 *  first. */
export function TagStatusCard({ run, deviceName, tagInfo, infoAt, data, loading, onRefresh, busy, painting }: {
  run: Run; deviceName: string | null; tagInfo: GalleryInfo | null; infoAt: number
  data: DeviceData; loading: boolean; onRefresh: () => void
  busy: boolean; painting: boolean
}) {
  const { msd, fw } = data
  const [unit, setUnit] = usePref<'C' | 'F'>('birb.unit', 'F')
  const temp = msd ? (unit === 'F' ? cToF(msd.chipC) : msd.chipC) : null
  /* 'Low' as the tag's own rule at rest: 2.80 V or less, or when the tag says
   * so; 'Change' under 2.70 V, or when its last paint read under 2.55 V. */
  const level = msd ? batteryShown(msd.batteryMv, tagInfo).level : null
  const dash = <span className="text-muted">—</span>
  /* A 4.2" on firmware without its driver has no raster in INFO, only its
   * frame length. */
  const screen = tagInfo ? panelOfInfo(tagInfo) : null
  const noDriver = screen?.key === '4.2' && !tagInfo?.panelWidth

  return (
    <Card title="This tag" icon={faMicrochip}
          action={<Button size="sm" variant="soft" icon={faArrowsRotate} disabled={loading || busy || painting}
                          onClick={onRefresh}>{loading ? 'Reading…' : 'Refresh'}</Button>}>
      {/* Side by side where two fit; stacked on the narrowest phones. */}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))] gap-3">
        <Stat icon={faTemperatureHalf} label="Temperature" value={temp === null ? '—' : temp.toFixed(1)} unit={`°${unit}`} />
        <Stat icon={level ? LEVEL[level].icon : faBatteryFull} label="Battery"
              value={level ? <span className={LEVEL[level].tone}>{LEVEL[level].label}</span> : '—'}>
          {level && LEVEL[level].hint ? <p className={cx('mt-2 text-[12px]', LEVEL[level].tone)}>{LEVEL[level].hint}</p>
            : data.msdFailed && <p className="mt-2 text-[12px] text-accent">Couldn't read it.</p>}
        </Stat>
      </div>
      <div className="mt-4 flex items-center justify-between gap-3">
        <Hint>The chip's temperature, not the room's.</Hint>
        <Segmented size="sm" className="w-28 shrink-0" value={unit} onChange={setUnit} label="Temperature unit"
                   options={[{ value: 'F', label: '°F' }, { value: 'C', label: '°C' }]} />
      </div>

      <div className="mt-4">
        <Kv k="Name" v={deviceName ?? dash} />
        <Kv k="Firmware" v={fw ? `${fw.major}.${fw.minor}.${fw.patch}` : dash} />
        <Kv k="Screen" v={screen ? `${screen.name}, ${panelPixels(screen)} px` : tagInfo?.panelWidth ? `${tagInfo.panelWidth}\u00a0×\u00a0${tagInfo.panelHeight} px (not one this page knows)` : dash} />
        <Kv k="Tag clock" v={tagInfo ? <TagTime info={tagInfo} at={infoAt} /> : dash} />
      </div>
      {tagInfo?.hasDiag && (
        <div className="mt-3">
          <Disclosure title={<span className="text-[14px]">Details</span>}>
            <div>
              <Kv k="Restarts" v={Math.max(0, (tagInfo.boots ?? 1) - 1)} />
              <Kv k="Last restart" v={RESET_WORDS[resetReason(tagInfo.resetCause ?? 0)]} />
              <Kv k="Running for" v={<UpFor upS={tagInfo.upS ?? 0} at={infoAt} />} />
            </div>
          </Disclosure>
        </div>
      )}
      {tagInfo?.paintFailed && <Hint tone="warn" className="mt-3">Last paint failed. Timed paints wait for a press.</Hint>}
      {noDriver ? (
        <Hint tone="warn" className="mt-3">This screen needs firmware 0.42.</Hint>
      ) : tagInfo && !tagInfo.ready && (
        <Hint tone="warn" className="mt-3">
          The picture memory didn't start, so slots can't be used. Try Restart the tag.
        </Hint>
      )}

      <div className="mt-4 flex justify-end border-t border-line pt-4">
        <ConfirmButton size="sm" variant="danger" icon={faPowerOff} confirmLabel="Tap again to restart"
                       disabled={busy || painting}
                       onConfirm={() => void run('Restarting', () => link.reboot())}>Restart the tag</ConfirmButton>
      </div>
    </Card>
  )
}

/* ---------------------------------------------------------------- firmware */
export function FirmwareCard({ firmware, onStart, online, batteryMv, batteryFailed, onRetry, painting, sim, latest, birb }: {
  firmware: FwVersion | null
  /** Install: reconnects first when the link is down, and reads the battery
   *  again before the update starts (TagPane). */
  onStart: (job: UpdateJob) => void
  /** The owner's link is up. The card is only shown while the tag's PIN isn't
   *  wanted, so with it down Install brings it back. */
  online: boolean
  batteryMv: number | null
  batteryFailed: boolean
  onRetry: () => void
  painting: boolean
  /** The simulated tag: no browser cache in the way (unless the sim panel says so). */
  sim?: boolean
  /** The site's firmware manifest (lib/fwmanifest.ts), or null: none, offline, invalid. */
  latest: FirmwareManifest | null
  /** The tag answered BirB's INFO: only then is the site's firmware offered. */
  birb: boolean
}) {
  const [picked, setPicked] = useState<PickedFirmware | null>(null)
  /** "Use a file" opened while an update is offered. */
  const [manual, setManual] = useState(false)
  const [dl, setDl] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null })
  const bad = !!picked && picked.info.errors.length > 0
  const lowBatt = batteryMv !== null && batteryMv < UPDATE_MIN_MV
  const warnBatt = batteryMv !== null && !lowBatt && batteryMv < UPDATE_WARN_MV
  // The file only records major.minor, so builds and patches can't be told
  // apart; don't warn about local/CI builds, whose number never changes.
  const release = !!firmware?.buildId?.startsWith('v')
  const same = !!picked && !!firmware && release && picked.info.isBirbTag && picked.info.version === ((firmware.major << 8) | firmware.minor)
  // With the link down there's no reading of this link to wait for: Install
  // reconnects and reads the battery first.
  const gated = lowBatt || painting || (online && batteryMv === null)
  // A sim test image (random program data) never goes to a real tag.
  const simOnly = !!picked?.info.isSim && !sim
  const blocked = !picked || bad || gated || simOnly
  // Warned, not blocked: trying costs nothing (the tag goes back to its firmware), and it may yet work.
  const android = !sim && updateNeedsAndroid(firmware)
  const ios = onIOS()
  // Only for a BirB tag whose version is known; a sim manifest only for the simulated tag.
  const { offer, newer, upToDate } = updateOffer(latest, { fw: firmware, birb, sim })
  // The file picker shows straight away unless the card says "Update" or "Up to date".
  const showPicker = manual || !!picked || (!newer && !upToDate)
  // The card went away mid-download: drop it, start nothing.
  const dlAbort = useRef<AbortController | null>(null)
  useEffect(() => () => dlAbort.current?.abort(), [])

  /** One tap: download, check (size, sha256, parseGbl, version), then the usual install. */
  const update = async () => {
    if (!offer || dl.busy) return
    setDl({ busy: true, error: null })
    const ac = new AbortController()
    dlAbort.current = ac
    try {
      const fw = await downloadFirmware(offer, { signal: ac.signal })
      if (ac.signal.aborted) return
      setDl({ busy: false, error: null })
      onStart({ mode: 'update', fw })
    } catch (e) {
      if (!ac.signal.aborted) setDl({ busy: false, error: (e as Error).message })
    } finally {
      if (dlAbort.current === ac) dlAbort.current = null
    }
  }

  return (
    <Card title="Update the firmware" icon={faUpload} className="@container">
      {/* Side by side once the card is wide enough, whatever the screen. */}
      <div className="grid grid-cols-1 gap-5 @2xl:grid-cols-2">
        <div className="space-y-3">
          <p className="text-[14px]">
            Installed: <strong className="font-display">{firmware ? `${firmware.major}.${firmware.minor}.${firmware.patch}` : '…'}</strong>
          </p>
          {upToDate && (
            <p className="flex items-center gap-2 text-[13px] text-muted">
              <Icon icon={faCircleCheck} className="text-[12px] text-ok" /> Up to date
            </p>
          )}
          <Hint>Over Bluetooth, no cable. Your PIN, slots and settings are kept.</Hint>
          {ios && <Hint tone="warn"><strong>{IOS_NO_UPDATE}</strong></Hint>}
          {android && (
            <Hint tone="warn">
              From a Mac, firmware before 0.28 usually can't update this way (nothing changes on the tag).
              Update once from Chrome on Android.
            </Hint>
          )}
        </div>
        <div className="space-y-3">
          {newer && offer && (
            <div className="space-y-2 rounded-block border-2 border-ink p-3">
              <p className="font-display text-[15px] font-bold">Update available: {offer.version}</p>
              {offer.notes && <Hint>{offer.notes}</Hint>}
              <Button variant="primary" block icon={faDownload} disabled={gated || dl.busy} onClick={() => void update()}>
                {dl.busy ? 'Downloading…' : 'Update'}
              </Button>
              {dl.error && <Hint tone="err">{dl.error}</Hint>}
            </div>
          )}
          {(newer || (picked && !bad)) && (
            <ul className="space-y-1 text-[13px]">
              {!online && <li className="text-muted">Not connected: it reconnects first and reads the battery again.</li>}
              {online && batteryMv === null && !batteryFailed && <li className="text-muted">Reading the battery…</li>}
              {online && batteryMv === null && batteryFailed && (
                <li className="text-accent">
                  Couldn't read the battery.{' '}
                  <button type="button" onClick={onRetry} className="font-semibold underline underline-offset-2">Try again</button>
                </li>
              )}
              {painting && <li className="text-muted">Wait for the tag to finish repainting.</li>}
              {lowBatt && <li className="text-accent">The battery is too low to update safely. Fit new batteries first.</li>}
              {warnBatt && <li className="text-warn">The battery is getting low: fresh batteries are safer.</li>}
            </ul>
          )}
          {!showPicker && (
            <button type="button" onClick={() => setManual(true)}
                    className="text-[13px] font-semibold text-muted underline underline-offset-2 hover:text-ink">
              Use a file
            </button>
          )}
          {showPicker && (
            <>
              <GblPicker value={picked} onPick={setPicked} />
              {picked && !bad && (same || !picked.info.isBirbTag) && (
                <ul className="space-y-1 text-[13px]">
                  {same && <li className="text-warn">Same version number ({picked.info.versionText}) as installed — this may just reinstall it.</li>}
                  {simOnly && <li className="text-accent">Test firmware for the simulated tag: not for this one.</li>}
                  {!picked.info.isBirbTag && !picked.info.isSim && <li className="text-warn">Not marked as BirB Tag firmware: stock OpenDisplay firmware would drop the PIN, slots and live text.</li>}
                </ul>
              )}
              <ConfirmButton variant={newer ? 'soft' : 'primary'} block icon={faUpload} disabled={blocked}
                             confirmLabel="Tap again to install"
                             onConfirm={() => picked && onStart({ mode: 'update', fw: picked })}>
                Install on the tag
              </ConfirmButton>
            </>
          )}
        </div>
      </div>
    </Card>
  )
}
