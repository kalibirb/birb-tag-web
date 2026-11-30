import { useCallback, useEffect, useRef, useState } from 'react'
import { link } from '../lib/transport.ts'
import type { GalleryInfo, HaState } from '../lib/protocol.ts'
import type { Orientation, Panel } from '../lib/panel.ts'
import type { OrientSync, Run } from '../types.ts'
import type { UpdateJob } from '../components/Firmware.tsx'
import { UPDATE_MIN_MV } from '../lib/battery.ts'
import { fetchManifest, type FirmwareManifest } from '../lib/fwmanifest.ts'
import { Eyebrow, cx } from '../components/ui.tsx'
import { FirmwareCard, TagStatusCard, type DeviceData } from './Device.tsx'
import { SIM_FULL, simMode } from '../sim/flag.ts'
import {
  DeviceConfigCard, FactoryResetCard, HomeAssistantCard, NameCard, OrientationCard, PinCard, QuickPaintCard, SmartPowerCard,
} from './TagCards.tsx'

const NOTHING_READ: DeviceData = { msd: null, msdFailed: false, fw: null }

/** Everything about the tag itself. Only shown while the tag's PIN isn't
 *  wanted (App), so every button here can be used: with the link down, run()
 *  brings it back first. */
export function TagPane({
  active, busy, painting, run, panel, orientation, setOrientation, orientSync, onRetryOrientation, deviceName, tagInfo, infoAt,
  refreshInfo, onRenamed, onHaChanged, sim, onStartUpdate, online, epoch, onRunSetup,
}: {
  active: boolean
  busy: boolean
  /** The tag is repainting and can't answer: reads wait for it. */
  painting: boolean
  run: Run
  panel: Panel
  orientation: Orientation; setOrientation: (o: Orientation) => void
  /** Where the orientation stands with the tag, and a retry once saving it failed. */
  orientSync: OrientSync; onRetryOrientation: () => void
  deviceName: string | null
  tagInfo: GalleryInfo | null
  infoAt: number
  refreshInfo: () => Promise<void>
  /** A rename went through: what the app shows of the tag follows it. */
  onRenamed: (r: { name: string; custom: boolean }) => void
  /** Home Assistant access was read or turned on or off: the header follows it. */
  onHaChanged: (s: HaState) => void
  sim: boolean
  onStartUpdate: (job: UpdateJob) => void
  /** Connected and unlocked on the owner's PIN: the pane reads the tag only
   *  then. While it's false what was read before stays on show. */
  online: boolean
  /** Changes with each new link: what was read on an older one is dropped. */
  epoch: number
  /** Run setup again (components/Setup.tsx): App opens it in place of the tabs. */
  onRunSetup?: () => void
}) {
  /* One set of readings for the status and firmware cards, kept with the
   * link it was read on: a new link shows nothing until its own read. */
  const [read, setRead] = useState<DeviceData & { epoch: number }>({ ...NOTHING_READ, epoch })
  const data = read.epoch === epoch ? read : NOTHING_READ
  const [loading, setLoading] = useState(false)
  /* One read per link at a time. The epoch is the transport's own, not this
   * render's: after run() reconnects, the new link's epoch is out but not yet
   * rendered, and the read its effect asks for joins this one. */
  const inflight = useRef<{ epoch: number; p: Promise<void> } | null>(null)
  const load = useCallback((join: boolean): Promise<void> => {
    const at = link.getState().epoch
    const cur = inflight.current
    if (join && cur && cur.epoch === at) return cur.p
    const mine = { epoch: at, p: Promise.resolve() }
    mine.p = (async () => {
      setLoading(true)
      try {
        const msd = await link.readMsd().catch(() => null)
        const fw = await link.firmwareVersion().catch(() => null)
        if (at !== link.getState().epoch) return          // the link changed under the read
        setRead((d) => {
          const was = d.epoch === at ? d : NOTHING_READ
          return { epoch: at, msd: msd ?? was.msd, msdFailed: !msd, fw: fw ?? was.fw }
        })
        await refreshInfo()
      } finally {
        if (inflight.current === mine) { inflight.current = null; setLoading(false) }
      }
    })()
    inflight.current = mine
    return mine.p
  }, [refreshInfo])
  const reload = useCallback(() => load(false), [load])

  /* The site's latest firmware (lib/fwmanifest.ts), on each visit and on
   * Refresh, connected or not. The newest ask wins. */
  const [latest, setLatest] = useState<FirmwareManifest | null>(null)
  const askSeq = useRef(0)
  const checkLatest = useCallback(() => {
    const n = ++askSeq.current
    void fetchManifest().then((m) => { if (n === askSeq.current) setLatest(m) })
  }, [])
  useEffect(() => { if (active) checkLatest() }, [active, checkLatest])

  /* Read on each visit, and again on a new link -- but only once the tag can
   * answer: online, idle and not repainting. */
  const wanted = useRef(true)
  useEffect(() => { if (active && online) wanted.current = true }, [active, online, epoch])
  useEffect(() => {
    if (!wanted.current || !active || !online || busy || painting) return
    wanted.current = false
    void load(true)
  }, [active, online, busy, painting, epoch, load])

  /* Install, from the firmware card. With the link down it reconnects first
   * (run()), and the battery is read again on that link either way: the card
   * only let it start on a reading that was good enough. */
  const install = useCallback((job: UpdateJob) => void run('', async () => {
    const msd = await link.readMsd()
    const at = link.getState().epoch
    setRead((d) => ({ ...(d.epoch === at ? d : NOTHING_READ), epoch: at, msd, msdFailed: false }))
    if (msd.batteryMv < UPDATE_MIN_MV) {
      throw new Error('The battery is too low to update safely. Fit new batteries first.')
    }
    onStartUpdate(job)
  }), [run, onStartUpdate])

  /* Two stacks side by side on a wide screen, so a short card leaves no hole
   * beside it. One column on a phone. */
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 lg:items-start">
      <div className="flex min-w-0 flex-col gap-6">
        <Group>Tag Info</Group>
        <TagStatusCard run={run} deviceName={deviceName} tagInfo={tagInfo} infoAt={infoAt} data={data} loading={loading}
                       onRefresh={() => { checkLatest(); void run('', reload) }} busy={busy} painting={painting} />

        <NameCard run={run} panel={panel} tagInfo={tagInfo} deviceName={deviceName} firmware={data.fw} refreshInfo={refreshInfo}
                  onRenamed={onRenamed} online={online} busy={busy} painting={painting} />

        <OrientationCard deviceName={deviceName} panel={panel} orientation={orientation} setOrientation={setOrientation}
                         sync={orientSync} onRetry={onRetryOrientation} online={online} />

        <PinCard run={run} firmware={data.fw} tagInfo={tagInfo} refreshInfo={refreshInfo} busy={busy} painting={painting} epoch={epoch} />
      </div>

      <div className="flex min-w-0 flex-col gap-6">
        {/* Room for the label on the left, so the two columns' cards start level. */}
        <Group className="invisible max-lg:hidden">Tag Info</Group>
        <SmartPowerCard run={run} tagInfo={tagInfo} refreshInfo={refreshInfo} online={online} busy={busy} painting={painting} epoch={epoch} />

        <QuickPaintCard run={run} firmware={data.fw} panel={panel} tagInfo={tagInfo} refreshInfo={refreshInfo} online={online}
                        busy={busy} painting={painting} epoch={epoch} />

        <HomeAssistantCard run={run} firmware={data.fw} tagInfo={tagInfo} deviceName={deviceName} refreshInfo={refreshInfo} onHaChanged={onHaChanged}
                           online={online} busy={busy} painting={painting} epoch={epoch} />

        {/* Not for the demo tag: its bootloader would take a real update. */}
        {(!sim || SIM_FULL) && (
          <FirmwareCard firmware={data.fw} onStart={install} online={online}
                        batteryMv={data.msd?.batteryMv ?? null} batteryFailed={data.msdFailed && !data.msd}
                        onRetry={() => void run('', reload)} painting={painting} sim={sim} latest={latest} birb={!!tagInfo} />
        )}

        {/* The literal test lets the bundler drop the card from a production build. */}
        {import.meta.env.DEV && !(sim && simMode.demo) && (
          <DeviceConfigCard run={run} panel={panel} deviceName={deviceName} online={online} busy={busy} painting={painting} />
        )}

        <FactoryResetCard run={run} deviceName={deviceName} tagInfo={tagInfo} busy={busy} painting={painting} online={online}
                          onRunSetup={onRunSetup} />
      </div>
    </div>
  )
}

/** A group's label, above its cards. Not a heading: the cards' own titles are
 *  the page's headings, and this only sorts them. */
function Group({ children, className }: { children: string; className?: string }) {
  return <div className={cx('-mb-3', className)}><Eyebrow className="mb-0">{children}</Eyebrow></div>
}
