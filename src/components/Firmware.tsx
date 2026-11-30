/**
 * Firmware update: pick a .gbl, check it, and run the upload in a dialog that
 * belongs to the app shell -- entering update mode drops the connection, so
 * the Tag Settings pane that started it goes away mid-update.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  faBolt, faCircleCheck, faCircleExclamation, faDownload, faFileArrowUp, faMagnifyingGlass, faMicrochip, faRotate, faStop,
  faTriangleExclamation, faXmark,
} from '@fortawesome/free-solid-svg-icons'
import { parseGbl, type GblInfo } from '../lib/gbl.ts'
import { downloadFirmware, fetchManifest, type FirmwareManifest } from '../lib/fwmanifest.ts'
import {
  IOS_NO_UPDATE, OtaError, pickBootloader, pickUnlessCancelled, recoverFromBootloader, updateFirmware, type OtaProgress, type OtaStage,
} from '../lib/ota.ts'
import { onIOS } from '../hooks/useBluefy.ts'
import { Button, ConfirmButton, Hint, cx } from './ui.tsx'
import { Icon } from './icons.tsx'

/** `released`: set when downloaded from the site. `sim`: for the simulated
 *  tag only; never sent to a real one. */
export interface PickedFirmware { name: string; bytes: Uint8Array; info: GblInfo; modified: number; released?: string; sim?: boolean }
export type UpdateJob =
  | { mode: 'update'; fw: PickedFirmware }
  | { mode: 'recover'; fw: PickedFirmware | null }

const kib = (n: number) => `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KiB`

/* ------------------------------------------------------------ file picker */
export function GblPicker({ value, onPick, compact }: {
  value: PickedFirmware | null; onPick: (f: PickedFirmware | null) => void; compact?: boolean
}) {
  const [drag, setDrag] = useState(false)
  const take = async (file: File | undefined) => {
    if (!file) return
    const bytes = new Uint8Array(await file.arrayBuffer())
    const info = parseGbl(bytes)
    onPick({ name: file.name, bytes, info, modified: file.lastModified, ...(info.isSim ? { sim: true } : {}) })
  }
  const built = (ms: number) => {
    const d = new Date(ms)
    const same = d.toDateString() === new Date().toDateString()
    return `built ${same ? '' : `${d.toLocaleDateString()} `}${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
  }
  return (
    <div className="space-y-3">
      <label
        onDragOver={(e) => { e.preventDefault(); setDrag(true) }} onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); void take(e.dataTransfer.files?.[0]) }}
        className={cx('group flex cursor-pointer items-center gap-3 rounded-block border-2 border-dashed px-4 transition',
          compact ? 'py-3' : 'py-4', drag ? 'border-accent bg-accent/5' : 'border-ink/25 bg-paper hover:border-ink')}>
        {/* Cleared after each pick, so picking the same path after a rebuild reads the new file. */}
        <input type="file" accept=".gbl,application/octet-stream" className="sr-only"
               onChange={(e) => { const input = e.currentTarget; void take(input.files?.[0]).finally(() => { input.value = '' }) }} />
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-block bg-ink text-paper shadow-red">
          <Icon icon={faFileArrowUp} className="text-[15px]" />
        </span>
        <span className="min-w-0">
          <span className="block truncate font-display text-[15px] font-bold">{value ? value.name : 'Choose a firmware file'}</span>
          <span className="block text-[12px] text-muted">
            {value ? `${kib(value.info.size)} · ${value.info.versionText} · ${value.released ? `released ${value.released}` : built(value.modified)}` : 'A BirB Tag .gbl file'}
          </span>
        </span>
      </label>
      {value && <GblSummary info={value.info} />}
    </div>
  )
}

function GblSummary({ info }: { info: GblInfo }) {
  return (
    <ul className="space-y-1.5 text-[13px]">
      {/* Only claims that were actually checked; everything else is in errors. */}
      {info.crcChecked && info.crcOk && <Check ok text="File intact (checksum matches)" />}
      {info.hasApp && (
        <Check ok={info.isBirbTag} warn={!info.isBirbTag}
               text={info.isBirbTag ? `BirB Tag firmware ${info.versionText}`
                 : info.isSim ? `Simulated tag test firmware ${info.versionText}` : `Not marked as BirB Tag firmware (${info.versionText})`} />
      )}
      {info.errors.map((e) => <Check key={e} ok={false} text={e} />)}
      {info.warnings.map((w) => <Check key={w} ok={false} warn text={w} />)}
    </ul>
  )
}

function Check({ ok, warn, text }: { ok: boolean; warn?: boolean; text: string }) {
  return (
    <li className="flex items-start gap-2">
      <Icon icon={ok ? faCircleCheck : warn ? faTriangleExclamation : faCircleExclamation}
            className={cx('mt-0.5 text-[12px]', ok ? 'text-ok' : warn ? 'text-warn' : 'text-accent')} />
      <span className={cx(!ok && !warn && 'text-accent')}>{text}</span>
    </li>
  )
}

/* ------------------------------------------------------------- the dialog */
const STAGES: { key: OtaStage; label: string }[] = [
  { key: 'enter', label: 'Restart into update mode' },
  { key: 'reconnect', label: 'Connect to the bootloader' },
  { key: 'send', label: 'Send the firmware' },
  { key: 'finish', label: 'Check it and restart' },
  { key: 'verify', label: 'Reconnect and read the version' },
]
const ORDER: OtaStage[] = ['check', 'enter', 'reconnect', 'start', 'send', 'finish', 'reboot', 'verify', 'done']
const rank = (s: OtaStage) => ORDER.indexOf(s)
const stageOf = (s: OtaStage): OtaStage => (s === 'start' ? 'send' : s === 'reboot' ? 'finish' : s === 'check' ? 'enter' : s)

type Phase = 'pick' | 'running' | 'done' | 'failed'

export function UpdateDialog({ job, onClose, simDevice }: {
  job: UpdateJob
  onClose: () => void
  /** In dev with the simulator: hands over the simulated tag's device. */
  simDevice?: () => Promise<BluetoothDevice>
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [fw, setFw] = useState<PickedFirmware | null>(job.fw)
  const [phase, setPhase] = useState<Phase>(job.mode === 'update' ? 'running' : 'pick')
  const [progress, setProgress] = useState<OtaProgress | null>(null)
  const [result, setResult] = useState<string | null>(null)
  const [error, setError] = useState<{ message: string; stuck: boolean; stale: boolean; stage: OtaStage } | null>(null)
  const [pickError, setPickError] = useState<string | null>(null)
  /** The chooser is open, or the picked tag is being checked. */
  const [finding, setFinding] = useState(false)
  const abort = useRef<AbortController | null>(null)
  const sendStart = useRef(0)
  const started = useRef(false)
  const phaseRef = useRef(phase)
  useEffect(() => { phaseRef.current = phase }, [phase])
  /** Once closed, a tag still being found or checked must not start an update. */
  const closed = useRef(false)
  const dlAbort = useRef<AbortController | null>(null)
  useEffect(() => {
    closed.current = false
    return () => { closed.current = true; dlAbort.current?.abort() }
  }, [])

  useEffect(() => { ref.current?.showModal() }, [])

  /* Recovery's "Download latest"; a sim-only one only where the simulated tag
   * can be picked. Undefined until fetched. */
  const [latest, setLatest] = useState<FirmwareManifest | null>()
  const [dl, setDl] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null })
  useEffect(() => {
    if (job.mode !== 'recover') return
    let live = true
    void fetchManifest().then((m) => { if (live) setLatest(m && (!m.sim || simDevice) ? m : null) })
    return () => { live = false }
  }, [job.mode, simDevice])
  const getLatest = async () => {
    if (!latest || dl.busy) return
    setDl({ busy: true, error: null })
    const ac = new AbortController()
    dlAbort.current = ac
    try {
      const got = await downloadFirmware(latest, { signal: ac.signal })
      if (closed.current) return
      setFw(got)
      setDl({ busy: false, error: null })
    } catch (e) {
      if (!ac.signal.aborted) setDl({ busy: false, error: (e as Error).message })
    } finally {
      if (dlAbort.current === ac) dlAbort.current = null
    }
  }

  const run = useCallback(async (fn: (opts: { onProgress: (p: OtaProgress) => void; signal: AbortSignal }) => Promise<string | null>) => {
    setPhase('running'); phaseRef.current = 'running'; setError(null); setPickError(null); setProgress(null)
    sendStart.current = Date.now()
    const ac = new AbortController(); abort.current = ac
    // Keep the screen on; the lock is dropped when the page is hidden, so retake it on return.
    let lock: WakeLockSentinel | null = null
    const takeLock = async () => { try { lock = (await navigator.wakeLock?.request('screen')) ?? null } catch { /* not allowed */ } }
    const onVis = () => { if (document.visibilityState === 'visible' && (!lock || lock.released)) void takeLock() }
    await takeLock()
    document.addEventListener('visibilitychange', onVis)
    let last: OtaStage = 'check'
    const onProgress = (p: OtaProgress) => {
      // Time left is measured from the first byte sent, not from the restart.
      if (p.stage !== 'send' || p.sent === 0) sendStart.current = Date.now()
      last = p.stage
      setProgress(p)
    }
    try {
      const v = await fn({ onProgress, signal: ac.signal })
      setResult(v)
      setPhase('done')
    } catch (e) {
      const stuck = e instanceof OtaError ? e.stuckInBootloader : false
      const stale = e instanceof OtaError ? e.staleServices : false
      setError({ message: (e as Error).message, stuck, stale, stage: e instanceof OtaError ? e.stage : last })
      setPhase('failed')
    } finally {
      abort.current = null
      document.removeEventListener('visibilitychange', onVis)
      try { await (lock as WakeLockSentinel | null)?.release() } catch { /* ignore */ }
    }
  }, [])

  // Starts straight away: the Install tap already confirmed it.
  useEffect(() => {
    if (job.mode !== 'update' || started.current) return
    started.current = true
    void run(async (o) => (await updateFirmware(job.fw.bytes, o)).versionAfter)
  }, [job, run])

  /** Needs a user gesture: it opens the Bluetooth chooser. */
  const recover = async (useSim: boolean) => {
    if (!fw || fw.info.errors.length || finding || (fw.sim && !useSim)) return
    let device: BluetoothDevice | null = null
    setPickError(null)
    setFinding(true)
    try {
      // Closing the dialog while the picked tag is checked lets go of it.
      device = await pickUnlessCancelled(useSim && simDevice ? simDevice : pickBootloader, () => closed.current)
    } catch (e) {
      // Cancelling the chooser is not a failed update. (pickBootloader's own
      // check never throws a NotFoundError.)
      setPickError((e as Error).name === 'NotFoundError'
        ? 'No tag chosen. While it waits in update mode it shows up as “OTA” — on a Mac, perhaps under its usual name.'
        : (e as Error).message)
      return
    } finally {
      setFinding(false)
    }
    if (!device) return
    const picked = device
    void run(async (o) => (await recoverFromBootloader(picked, fw.bytes, o)).versionAfter)
  }

  const ios = onIOS()
  const running = phase === 'running'
  const pct = progress && progress.total ? Math.min(100, Math.round((progress.sent / progress.total) * 100)) : 0
  const cur = progress ? stageOf(progress.stage) : 'enter'
  const eta = (() => {
    if (!progress || progress.stage !== 'send' || progress.sent < 4096) return null
    const secs = ((Date.now() - sendStart.current) / progress.sent) * (progress.total - progress.sent) / 1000
    return secs > 5 ? `about ${secs >= 90 ? `${Math.round(secs / 60)} min` : `${Math.round(secs)} s`} left` : null
  })()

  return (
    <dialog ref={ref} aria-labelledby="fw-title"
            onCancel={(e) => { if (running) e.preventDefault() }}
            onClose={() => {
              // Browsers may force-close a modal (a repeated Escape, Android back)
              // even mid-update: put it back.
              if (phaseRef.current === 'running') ref.current?.showModal()
              else { closed.current = true; dlAbort.current?.abort(); onClose() }
            }}
            className="m-auto max-h-[min(92dvh,720px)] w-[min(520px,calc(100vw-1.5rem))] rounded-block border-2 border-ink bg-card p-0 text-ink shadow-float backdrop:bg-black/60">
      <div className="flex max-h-[min(92dvh,720px)] flex-col">
        <header className="flex items-center gap-3 border-b-2 border-ink px-5 py-4">
          <span className="grid h-9 w-9 place-items-center rounded-block bg-ink text-paper shadow-red">
            <Icon icon={faMicrochip} className="text-[14px]" />
          </span>
          <h2 id="fw-title" className="font-display text-[20px] font-extrabold tracking-tight">
            {job.mode === 'recover' ? 'Finish an interrupted update' : 'Updating the firmware'}
          </h2>
          {!running && (
            <button type="button" aria-label="Close" onClick={() => ref.current?.close()} className="ml-auto text-muted hover:text-ink">
              <Icon icon={faXmark} className="text-[16px]" />
            </button>
          )}
        </header>

        <div className="space-y-5 overflow-y-auto px-5 py-5">
          {phase === 'pick' && (
            <>
              {ios && <Hint tone="warn"><strong>{IOS_NO_UPDATE}</strong></Hint>}
              <Hint>
                A tag whose update was cut short waits in its bootloader and shows up in Bluetooth as <span className="font-mono text-ink">OTA</span> (a
                Mac may keep showing its usual name). Get the firmware, then find the tag — no PIN is needed in this state.
              </Hint>
              {latest && (
                <Button block icon={faDownload} disabled={dl.busy || finding} onClick={() => void getLatest()}>
                  {dl.busy ? 'Downloading…' : `Download latest (${latest.version})`}
                </Button>
              )}
              {dl.error && <Hint tone="err">{dl.error}</Hint>}
              <GblPicker value={fw} onPick={setFw} compact />
              <div className="grid gap-2 sm:grid-cols-2">
                <Button variant="primary" icon={faMagnifyingGlass} disabled={!fw || fw.info.errors.length > 0 || finding || !!fw.sim} onClick={() => void recover(false)}>
                  {finding ? 'Checking the tag…' : 'Find the tag'}
                </Button>
                {simDevice && (
                  <Button icon={faMicrochip} disabled={!fw || fw.info.errors.length > 0} onClick={() => void recover(true)}>Simulated tag</Button>
                )}
              </div>
              {pickError && <Hint tone="err">{pickError}</Hint>}
            </>
          )}

          {phase !== 'pick' && (
            <ol className="space-y-2.5">
              {STAGES.filter((s) => job.mode === 'update' || s.key !== 'enter').map((s) => {
                const done = phase === 'done' || rank(cur) > rank(s.key)
                const now = running && cur === s.key
                const bad = phase === 'failed' && cur === s.key
                return (
                  <li key={s.key} className="flex items-center gap-3">
                    <span className={cx('grid h-6 w-6 shrink-0 place-items-center rounded-block border-2 text-[11px]',
                      done ? 'border-ink bg-ink text-paper' : bad ? 'border-accent text-accent' : now ? 'border-accent' : 'border-line')}>
                      {done ? <Icon icon={faCircleCheck} className="text-[11px]" /> : bad ? '!' : now ? <span className="h-2 w-2 animate-[birb-blink_0.9s_steps(1)_infinite] bg-accent" /> : null}
                    </span>
                    <span className={cx('text-[14px]', done ? 'text-muted' : now || bad ? 'font-display font-bold' : 'text-muted')}>{s.label}</span>
                    {s.key === 'send' && (now || (bad && pct > 0)) && (
                      <span className="ml-auto font-mono text-[12px] tabular-nums text-muted">{pct}%</span>
                    )}
                  </li>
                )
              })}
            </ol>
          )}

          {running && cur === 'send' && (
            <div>
              <div className="grid grid-cols-20 gap-[3px]">
                {Array.from({ length: 20 }, (_, i) => (
                  <span key={i} className={cx('h-3 transition-colors', i < Math.round(pct / 5) ? 'bg-accent' : 'bg-ink/10')} />
                ))}
              </div>
              <p className="mt-2 flex justify-between font-mono text-[11px] text-muted">
                <span>{progress ? `${kib(progress.sent)} of ${kib(progress.total)}` : ''}</span>
                <span>{eta ?? ''}</span>
              </p>
            </div>
          )}

          {running && (
            <>
              {progress?.message && <Hint>{progress.message}</Hint>}
              <div className="rounded-block border border-dashed border-line p-3">
                <Hint>Keep this page open and the tag within a few metres. It takes a couple of minutes; the tag's screen does not change.</Hint>
              </div>
              <ConfirmButton size="sm" variant="danger" block icon={faStop}
                             confirmLabel={rank(progress?.stage ?? 'check') < rank('start') ? 'Stop? Nothing has been written yet'
                               : rank(progress?.stage ?? 'check') >= rank('reboot') ? 'Stop waiting? The update is already on the tag'
                                 : 'Stop? The tag will wait in update mode'}
                             onConfirm={() => abort.current?.abort()}>Stop</ConfirmButton>
            </>
          )}

          {phase === 'done' && (
            <div className="flex items-start gap-3 rounded-block border-2 border-ink p-3">
              <Icon icon={faCircleCheck} className="mt-0.5 text-[18px] text-ok" />
              <div>
                <p className="font-display text-[16px] font-bold">Updated{result ? ` — now running ${result}` : ''}</p>
                <Hint>Your PIN, clock, slots and settings are kept.</Hint>
              </div>
            </div>
          )}

          {phase === 'failed' && error && (
            <div className="space-y-3">
              <div className="flex items-start gap-3 rounded-block border-2 border-accent p-3">
                <Icon icon={faTriangleExclamation} className="mt-0.5 text-[16px] text-accent" />
                <div>
                  <p className="font-display text-[15px] font-bold text-accent">The update didn't finish</p>
                  <p className="text-[13px]">{error.message}</p>
                </div>
              </div>
              {ios && <Hint tone="warn"><strong>{IOS_NO_UPDATE}</strong></Hint>}
              {error.stuck ? (
                <>
                  <Hint>The tag is waiting in update mode (it shows up as <span className="font-mono text-ink">OTA</span>). Nothing is lost — send the firmware again:</Hint>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Button variant="primary" icon={faRotate} disabled={!fw || finding || !!fw.sim} onClick={() => void recover(false)}>
                      {finding ? 'Checking the tag…' : 'Find the tag and retry'}
                    </Button>
                    {simDevice && <Button icon={faMicrochip} disabled={!fw} onClick={() => void recover(true)}>Simulated tag</Button>}
                  </div>
                  {pickError && <Hint tone="err">{pickError}</Hint>}
                </>
              ) : (
                <Hint>
                  {error.stale
                    // Trying again from this browser stops at the same step; the message says what does work.
                    ? 'Nothing was written: the tag is still on its old firmware.'
                    : rank(error.stage) < rank('start')
                      ? 'Nothing was written: the tag is still on its old firmware. You can close this and try again.'
                      : 'The tag is back on its old firmware. You can close this and try again.'}
                </Hint>
              )}
            </div>
          )}

          {phase === 'done' && (
            <Button variant="primary" block icon={faBolt} onClick={() => ref.current?.close()}>Done</Button>
          )}
        </div>
      </div>
    </dialog>
  )
}
