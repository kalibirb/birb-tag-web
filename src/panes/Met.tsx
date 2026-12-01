/**
 * The Pass tab (live-spec 2.20), headed BirB Pass: the passes it collected
 * from other BirB tags — built from its log, which this browser keeps a copy
 * of, so they show offline and a sync asks the tag only for what's new — then
 * this tag's own pass and its settings (My BirB Pass). Internally it's Met.
 */
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  faAnglesDown, faArrowsRotate, faBoxArchive, faCheck, faCircleInfo, faCopy, faEnvelope,
  faFileCsv, faFloppyDisk, faHandPointer, faHandshake, faIdBadge, faMagnifyingGlass, faRepeat, faScissors,
  faStamp, faStopwatch, faTicket, faTrashCan, faTriangleExclamation, faTrophy,
} from '@fortawesome/free-solid-svg-icons'
import { link } from '../lib/transport.ts'
import { chooseSaveFile } from '../lib/files.ts'
import { scrollToId } from '../lib/scroll.ts'
import {
  MET_AUTO_FALLBACK, MET_DEFAULTS, MET_LIMITS, NEEDS_PASS_LED, PASS_LED_DEFAULT, PASS_LED_PRESETS, metMessageProblem, rgb332FromHex, rgb332Hex,
  type GalleryInfo, type MetKey, type MetKeyState, type MetSettings, type MetState, type PassLed,
} from '../lib/protocol.ts'
import {
  MET_AUTO as AUTO, MET_EVERY as EVERY, MET_KEY_TEXT as KEY_TEXT, MET_RANGE as RANGE, emptyMetLog, forgetMetLog, fpShort, fpTail, fpText, loadMetLog,
  metCsv, metEveryText as everyText, metGapText as gapText, metKeyStateOf, metLogKey, metSignal, metStamp, metTable,
  metWhen, saveMetLog, sortMetRows, syncMetLog, withCurrent, MET_PRESS_DEAD, MET_SWITCH, metOnHint,
  type MetKeyTrouble as KeyTrouble, type MetLog, type MetRow, type MetSortKey,
} from '../lib/met.ts'
import { passLook, passWords } from '../lib/passicons.ts'
import { OPT_OUT_EMAIL, optOutMailto, tagIdText } from '../lib/optout.ts'
import type { TagRef } from '../lib/tagkeys.ts'
import type { Run } from '../types.ts'
import {
  Badge, Button, Card, ConfirmButton, Disclosure, Field, Hint, Input, Segmented, Select, Switch, cx,
} from '../components/ui.tsx'
import { BirbMark, Icon, type IconDefinition } from '../components/icons.tsx'
import { PassIcon } from '../components/PassIcon.tsx'

/* How often it listens, how close and what its key's state means: lib/met.ts,
 * shared with setting up a tag (components/Setup.tsx). No "meet again after":
 * each tag is logged once (MET ver 2), and a save writes back the remeet_h the
 * tag read out. */

type SortId = 'newest' | 'oldest' | 'name' | 'message' | 'rssi' | 'times'
/** One of the list's orders: a key, and which way. */
interface MetSort { id: SortId; label: string; key: MetSortKey; desc: boolean; repeats?: true }

/* Each order and its way as one choice, so the control is one select that fits
 * a 320 px screen. Newest is the latest meeting, oldest the earliest: the same
 * date once each tag is met once. `repeats`: only while some tag was logged
 * more than once. */
const SORTS: readonly MetSort[] = [
  { id: 'newest', label: 'Newest met first', key: 'last', desc: true },
  { id: 'oldest', label: 'Oldest met first', key: 'first', desc: false },
  { id: 'name', label: 'Name, A to Z', key: 'name', desc: false },
  { id: 'message', label: 'Message, A to Z', key: 'message', desc: false },
  { id: 'rssi', label: 'Best signal first', key: 'rssi', desc: true },
  { id: 'times', label: 'Most met first', key: 'times', desc: true, repeats: true },
]

/** The rows in an order, the tags with no message after those with one: A to Z
 *  would put every blank first. */
function sortRows(rows: readonly MetRow[], s: MetSort): MetRow[] {
  const out = sortMetRows(rows, s.key, s.desc)
  return s.key === 'message' ? [...out.filter((r) => r.message), ...out.filter((r) => !r.message)] : out
}

/** The link is down and this session hasn't read Met from the tag yet. */
const NOT_READ = "Not connected: Sync reads the Pass log from the tag once it's back."
/** The read on this link failed: nothing reads again until Sync. */
const NOT_READ_FAILED = "Couldn't read the Pass log from the tag: Sync to try again."

/** Only shown while the tag's PIN isn't wanted (App), so every button here can
 *  be used: with the link down, run() brings it back first. */
export function MetPane({ active, busy, painting, run, runLocal, tagInfo, online, epoch, who, deviceName, refreshInfo }: {
  active: boolean
  busy: boolean
  /** The tag is repainting and can't answer: reads wait for it. */
  painting: boolean
  run: Run
  /** For what stays in this browser (Export CSV): never touches the link. */
  runLocal: Run
  /** What the app last read about the tag: whether its firmware has Met. */
  tagInfo: GalleryInfo | null
  /** The owner's link is up: Met is read only then. */
  online: boolean
  /** Changes with each new owner's link: Met is read again. */
  epoch: number
  /** The tag, for this browser's copy of its log (by its chip id). */
  who: TagRef | null
  deviceName: string | null
  refreshInfo: () => Promise<void>
}) {
  /* This browser's copy of the log: loaded once per tag, then kept in step
   * with every sync. The ref is what a sync builds on, so two can't lose an
   * entry between them. */
  const [log, setLog] = useState<MetLog | null>(null)
  const logRef = useRef<MetLog | null>(null)
  const loaded = useRef<Promise<void>>(Promise.resolve())
  const cacheKey = who ? metLogKey(who) : null
  const whoRef = useRef(who)
  useEffect(() => { whoRef.current = who }, [who])
  useEffect(() => {
    if (!cacheKey) return
    let live = true
    const w = whoRef.current
    loaded.current = w ? loadMetLog(w).then((l) => { if (live && l) { logRef.current = l; setLog(l) } }) : Promise.resolve()
    return () => { live = false }
  }, [cacheKey])
  const keep = useCallback(async (l: MetLog) => {
    logRef.current = l
    setLog(l)
    if (whoRef.current) await saveMetLog(whoRef.current, l)
  }, [])

  /* The passes the last sync that brought anything added to, and by how many
   * meetings (NEW, +N): this visit only, so nothing to keep. */
  const [fresh, setFresh] = useState<ReadonlyMap<string, number>>(() => new Map())

  /* What the tag said, with the link it said it on: its settings (MET) and
   * its key (MET_KEY). The last reading stays on show while the link is
   * down; a new link reads them again. */
  const [read, setRead] = useState<{ epoch: number; s: MetState } | null>(null)
  const [keyRead, setKeyRead] = useState<{ epoch: number; k: MetKey } | null>(null)
  /* Pass's LED flash: what the tag said, or why it couldn't say. */
  const [ledRead, setLedRead] = useState<PassLedRead | null>(null)
  const met = read?.s ?? null
  const [loading, setLoading] = useState(false)
  const canMet = tagInfo ? tagInfo.canMet : null
  /** The link a read failed on: nothing reads again on it until Sync. */
  const [failedOn, setFailedOn] = useState<number | null>(null)
  const failed = failedOn === epoch

  /** Read Met and bring this browser's copy up to date. Resolves to what
   *  changed, in words. */
  const sync = useCallback(async (): Promise<string> => {
    await loaded.current
    const at = link.getState().epoch
    const s = await link.metSettings()
    setRead({ epoch: at, s })
    setKeyRead({ epoch: at, k: await link.metKey() })
    // MET ver 3 has the Pass flash -- unless it's an early build (E_SUB):
    // the card says so then, and the sync goes on.
    if (s.ver >= 3) {
      try { setLedRead({ led: await link.galleryPassLed(), why: null }) }
      catch (e) { setLedRead({ led: null, why: (e as Error).message }) }
    }
    const r = await syncMetLog(logRef.current, s, (since) => link.metRead(since, s.nextSeq))
    await keep(r.log)
    if (r.added) {
      // syncMetLog puts what it added at the end: the last r.added are this sync's.
      const m = new Map<string, number>()
      for (const e of r.log.entries.slice(-r.added)) m.set(e.fp, (m.get(e.fp) ?? 0) + 1)
      setFresh(m)
    }
    const missed = r.missed ? ` ${r.missed} older ${r.missed === 1 ? 'one was' : 'ones were'} gone from the tag before this browser kept ${r.missed === 1 ? 'it' : 'them'}.` : ''
    const unread = r.unread ? ` ${r.unread} ${r.added ? 'more' : 'new'} ${r.unread === 1 ? 'meeting' : 'meetings'} couldn't be read: Sync to try again.` : ''
    return ((r.added ? `${r.added} new ${r.added === 1 ? 'meeting' : 'meetings'} from the tag.` : r.unread ? '' : 'Up to date.') + missed + unread).trim()
  }, [keep])

  /* One read per link at a time, as the other panes do: Sync always reads,
   * and the read on opening the tab joins one already running on that link. */
  const inflight = useRef<{ epoch: number; p: Promise<string> } | null>(null)
  const load = useCallback((join: boolean): Promise<string> => {
    const at = link.getState().epoch
    const cur = inflight.current
    if (join && cur && cur.epoch === at) return cur.p
    const mine = { epoch: at, p: Promise.resolve('') }
    mine.p = (async () => {
      setLoading(true)
      try {
        const said = await sync()
        setFailedOn(null)
        return said
      } catch (e) {
        setFailedOn(at)
        throw e
      } finally {
        if (inflight.current === mine) { inflight.current = null; setLoading(false) }
      }
    })()
    inflight.current = mine
    return mine.p
  }, [sync])

  /* Read on each visit and on each new link -- once the tag can answer
   * (online, idle, not repainting) and its firmware has Met. */
  const wanted = useRef(true)
  useEffect(() => { if (active && online) wanted.current = true }, [active, online, epoch])
  useEffect(() => {
    if (!wanted.current || !active || !online || busy || painting || !canMet) return
    wanted.current = false
    void load(true).catch(() => { /* Sync says why */ })
  }, [active, online, busy, painting, epoch, canMet, load])

  /* The demo tag met one while connected (sim/SimPanel): read it now. */
  useEffect(() => {
    const read = () => { if (online) void load(false).catch(() => { /* Sync says why */ }) }
    window.addEventListener('birb:demo-met', read)
    return () => window.removeEventListener('birb:demo-met', read)
  }, [online, load])

  /* On the entries, not the log: a sync that brings nothing keeps them (only
   * syncedAt changes), so the tickets aren't all drawn again. */
  const entries = log?.entries
  const rows = useMemo(() => metTable(entries ?? []), [entries])
  const nothingYet = rows.length === 0
  /* The list's order, which Export CSV keeps too. Most met first is only
   * offered while some tag was met more than once; without one, newest first. */
  const [sortId, setSortId] = useState<SortId>('newest')
  const repeats = useMemo(() => rows.some((r) => r.times > 1), [rows])
  const sorts = useMemo(() => (repeats ? SORTS : SORTS.filter((s) => !s.repeats)), [repeats])
  const sort = sorts.find((s) => s.id === sortId) ?? sorts[0]
  /** Save the list as a CSV file, a row per tag met, in the list's order.
   *  Asks where first, straight from the click (lib/files.ts): runLocal calls
   *  this before any await of its own. */
  const saving = useRef(false)
  const exportCsv = () => {
    if (saving.current) return        // a second click while the save dialog is open
    saving.current = true
    const csv = metCsv(sortRows(rows, sort))
    const count = `${rows.length} ${rows.length === 1 ? 'tag' : 'tags'}`
    const name = `met-${(deviceName ?? 'tag').replace(/[^A-Za-z0-9-]/g, '')}-${metStamp(Math.floor(Date.now() / 1000)).slice(0, 10)}.csv`
    void runLocal('', async () => {
      try {
        const target = await chooseSaveFile(name, { description: 'CSV spreadsheet', mime: 'text/csv', ext: '.csv' })
        if (!target) return ''                                   // the dialog was cancelled
        return `Saved “${await target.write(new Blob([csv], { type: 'text/csv;charset=utf-8' }))}”: ${count}.`
      } catch (e) {
        throw new Error(`Couldn't save: ${(e as Error).message}`)
      } finally { saving.current = false }
    })
  }

  /* Whether other tags can tell this one is genuine: MET_KEY's answer, or
   * what MET or INFO said until it comes. */
  const keyInfo = keyRead?.k ?? null
  const keyState: MetKeyState | null = keyInfo?.state
    ?? (met ? metKeyStateOf(met)
      : tagInfo?.canMet ? (!tagInfo.metIssuer ? 'noIssuer' : tagInfo.metCertified ? 'certified' : null) : null)
  const name = deviceName ?? tagInfo?.name ?? 'This tag'
  /* Its memory chip can't keep the filter of tags met (no room for it, or
   * it failed its self-test): no meeting, the log still reads and clears.
   * MET says so once read, INFO until then. */
  const cantMeet = met ? met.cantMeet : tagInfo?.metCantMeet ?? false
  /* A tag not read yet is taken to log each tag once. */
  const once = met ? met.once : true
  /* The tag's log holds entries, whether or not this browser has them: a log
   * that won't read (an entry it rejects) can still be cleared. */
  const tagHasLog = !!met && met.logAvailable && met.firstSeq !== met.nextSeq
  const settingsId = useId()
  const headId = useId()

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3.5">
            <BirbMark className="h-12 w-12 shrink-0 shadow-red" />
            <div className="min-w-0">
              <h2 className="font-display text-[32px] font-black leading-none tracking-tight">BirB Pass</h2>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {/* The list can be long on a phone: this skips it to the settings. */}
            {!nothingYet && canMet !== false && (
              <Button size="sm" variant="ghost" icon={faAnglesDown} aria-label="Jump to the Pass settings"
                      onClick={() => scrollToId(settingsId, 'start', { focus: true })}>
                Settings
              </Button>
            )}
            <Button size="sm" variant="primary" icon={faArrowsRotate} className={cx(loading && '[&_svg]:animate-spin')}
                    disabled={busy || painting || loading || canMet === false}
                    onClick={() => void run('', () => load(false))}>{loading ? 'Syncing…' : 'Sync'}</Button>
          </div>
        </div>
        <p className="mt-2 text-[13px] text-muted">
          <StatusLine rows={rows} log={log} online={online} loading={loading} failed={failed} canMet={canMet} />
        </p>
      </div>

      {canMet === false && (
        <Card title="Pass needs firmware 0.38" icon={faHandshake} className="max-w-xl">
          <Hint className="-mt-2">Update it under Tag Settings → Update the firmware.</Hint>
        </Card>
      )}

      {(rows.length > 0 || canMet !== false) && (
        <section aria-labelledby={headId} className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-block bg-ink text-paper shadow-red">
                <Icon icon={faTicket} className="text-[15px]" />
              </span>
              <div className="min-w-0">
                <h2 id={headId} tabIndex={-1} className="flex items-center gap-2.5 font-display text-[22px] font-extrabold leading-tight tracking-tight">
                  Passes collected {!nothingYet && <Badge tone="ink">{rows.length}</Badge>}
                </h2>
              </div>
            </div>
            {!nothingYet && <Button size="sm" icon={faFileCsv} onClick={exportCsv}>Export CSV</Button>}
          </div>
          {nothingYet
            ? <EmptyPasses on={met?.on ?? tagInfo?.metOn ?? false} met={met} online={online} failed={failed} cantMeet={cantMeet} />
            : <PassList rows={rows} sorts={sorts} sort={sort} setSort={setSortId} fresh={fresh} />}

          {/* With the list, or with none here while the tag's log has entries
            * and no read is running (so one failed: an entry it rejects, say):
            * clearing is then the way out, and the way to meet tags again. */}
          {(!nothingYet || (tagHasLog && !loading)) && canMet !== false && (
            <ClearBar run={run} busy={busy} painting={painting} ready={!!met} once={once} cantMeet={cantMeet} unread={nothingYet}
                      notReady={!met ? (!online ? NOT_READ : failed ? NOT_READ_FAILED : 'Reading the tag…') : null}
                      onExport={exportCsv}
                      onCleared={async () => {
                        // The tag's log is gone: this browser's copy goes at once (keeping
                        // its generation and next seq: the tag's count goes on), and so
                        // does the bar, even if the tag doesn't answer below.
                        await forgetMetLog(who?.name ?? null, who?.chipId)
                        const gen = logRef.current?.gen ?? 0
                        await keep({ ...emptyMetLog(), gen, nextSeq: logRef.current?.nextSeq ?? 0, syncedAt: Date.now() })
                        setRead((r) => r && { ...r, s: { ...r.s, firstSeq: r.s.nextSeq } })
                        try {
                          const s = await link.metSettings()
                          setRead({ epoch: link.getState().epoch, s })
                          await keep({ ...emptyMetLog(), gen, nextSeq: s.nextSeq, syncedAt: Date.now() })
                        } catch { /* the next sync reads them */ }
                        // The button pressed has gone with the list: focus goes on from its heading.
                        document.getElementById(headId)?.focus()
                      }} />
          )}
        </section>
      )}

      {canMet !== false && (
        <MyPassCard id={settingsId} run={run} met={met} keyState={keyState} metKey={keyInfo} tagName={deviceName ?? tagInfo?.name ?? null} loading={loading}
                    name={name} online={online} failed={failed} busy={busy} painting={painting}
                    deviceName={deviceName} cantMeet={cantMeet} once={once} infoOn={tagInfo?.canMet ? tagInfo.metOn : null}
                    v041={(met?.ver ?? 0) >= 3 || !!tagInfo?.canSmartPower} passLed={ledRead}
                    onLedSaved={(led) => setLedRead({ led, why: null })}
                    onSaved={(s) => { setRead({ epoch: link.getState().epoch, s }); void refreshInfo() }} />
      )}
    </div>
  )
}

/** The line under the title: how many, and how fresh. */
function StatusLine({ rows, log, online, loading, failed, canMet }: {
  rows: MetRow[]; log: MetLog | null; online: boolean; loading: boolean; failed: boolean; canMet: boolean | null
}) {
  if (canMet === false) return <>This tag's firmware has no Pass.</>
  if (loading && !log) return <>Reading the tag…</>
  if (!log) return <>{!online ? NOT_READ : failed ? NOT_READ_FAILED : 'Reading the tag…'}</>
  /* Meetings only when they aren't the tags: each tag is logged once. */
  const n = log.entries.length
  const count = `${rows.length} ${rows.length === 1 ? 'tag' : 'tags'}${n !== rows.length ? ` · ${n} ${n === 1 ? 'meeting' : 'meetings'}` : ''}`
  const when = log.syncedAt ? metWhen(Math.floor(log.syncedAt / 1000)) : null
  return (
    <>
      <span className="font-mono tabular-nums">{count}</span>
      {!online && when && <> · Not connected: this browser's copy from {when}</>}
      {online && when && !loading && <> · synced {when}</>}
      {online && failed && !loading && <> · couldn't read the tag just now: Sync to try again</>}
      {loading && <> · syncing…</>}
    </>
  )
}

/* ---------------------------------------------------------------- my pass */
/** The same, as the stamp on the pass says it. */
const STAMP: Record<MetKeyState, string> = { certified: 'Legit', none: 'No key yet', uncertified: 'Not certified', noIssuer: 'No issuer' }

/** Each key state that needs doing something in one line, with what to do
 *  (KeyStateLine, MET_KEY_TEXT, says more in setup). Certified needs no line:
 *  the stamp says it. */
const KEY_SHORT: Record<KeyTrouble, string> = {
  none: "other tags can't log it. Whoever programs your tags can give it one.",
  uncertified: "other tags won't log it. Whoever programs your tags can certify it.",
  noIssuer: 'Pass logs nobody. A firmware with the issuer key fixes it.',
}

/** Why other tags can't tell it's genuine, in one line with its tone. */
function KeyShortLine({ state }: { state: KeyTrouble }) {
  const t = KEY_TEXT[state]
  return (
    <p className="flex items-start gap-2 text-[13px] leading-relaxed text-muted">
      <Icon icon={faTriangleExclamation} className={cx('mt-[3px] shrink-0 text-[12px]', t.tone === 'err' ? 'text-accent' : 'text-warn')} />
      <span><strong className="font-semibold text-ink">{t.title}:</strong> {KEY_SHORT[state]}</span>
    </p>
  )
}

/** My BirB Pass, the settings under the list: on or off, whether it's
 *  certified, the owner's public message beside its pass, how often it listens
 *  and how close, the flash, the leaderboard opt-out, and how meeting works.
 *  Each change goes to the tag at once. */
function MyPassCard({ id, run, met, keyState, metKey, tagName, loading, name, online, failed, busy, painting, deviceName, cantMeet, once, infoOn, v041, passLed, onLedSaved, onSaved }: {
  /** For the header's jump to the settings. */
  id: string
  run: Run; met: MetState | null
  /** Whether other tags can tell it's genuine; null until something says. */
  keyState: MetKeyState | null
  /** MET_KEY as last read (its address is the leaderboard opt-out's ID); null until read. */
  metKey: MetKey | null
  /** The tag's own name, for the opt-out email; null when unknown. */
  tagName: string | null
  /** A sync is reading the tag. */
  loading: boolean
  /** What it calls itself, for its pass. */
  name: string
  online: boolean; failed: boolean; busy: boolean; painting: boolean; deviceName: string | null
  /** Its memory chip can't keep the filter of tags met, so it doesn't meet. */
  cantMeet: boolean
  /** Each tag is logged once (MET ver 2), not again after remeet_h. */
  once: boolean
  /** Whether INFO said Met is on: shown until MET is read. */
  infoOn: boolean | null
  /** Firmware 0.41 (INFO features bit3, or MET ver 3): Pass Auto, and Smart
   *  Power, under which a sleeping tag can't be met. */
  v041: boolean
  /** Pass's LED flash as the tag last said it; null until read. */
  passLed: PassLedRead | null
  onLedSaved: (led: PassLed) => void
  onSaved: (s: MetState) => void
}) {
  /* What was asked for and not answered yet: each change builds on it, not
   * on the tag's last reply, so two quick ones (or two waiting for the link
   * to come back) don't undo each other -- and the controls show it meanwhile. */
  const want = useRef<MetSettings | null>(null)
  const [wanted, setWanted] = useState<MetSettings | null>(null)
  const cur: MetSettings = wanted ?? met ?? MET_DEFAULTS
  /* On or off as INFO said until MET is read (offline, or the first read
   * still running), not the defaults' off: the switch stays greyed meanwhile. */
  const on = wanted?.on ?? met?.on ?? infoOn ?? false
  /* The message as typed; null follows the tag's, so a change elsewhere shows. */
  const [draft, setDraft] = useState<string | null>(null)
  const message = draft ?? cur.message
  const problem = draft === null ? null : metMessageProblem(message)
  const everyId = useId()
  const why = !met ? (!online ? NOT_READ : failed ? NOT_READ_FAILED : 'Reading the Pass settings from the tag…') : painting ? 'The tag is repainting.' : null
  const off = why !== null || busy
  /* `mode`: the save sets Auto or a fixed interval (the chips), so the mode
   * byte goes with it; any other save keeps the Auto the tag has. */
  const save = (patch: Partial<MetSettings>, done: (s: MetState) => string, mode = false) => {
    // remeetH goes back as the tag read it out: nothing here changes it.
    const next = { ...(want.current ?? met ?? MET_DEFAULTS), ...patch }
    want.current = next
    setWanted(next)
    void run('', async () => {
      try {
        const s = await link.metSettings(next, { mode })
        onSaved(s)
        // Typing may have gone on while it saved: that stays, and stays unsaved.
        if (patch.message !== undefined) setDraft((d) => (d === patch.message ? null : d))
        return done(s)
      } finally {
        // A newer change is still on its way: it shows until its own reply.
        if (want.current === next) { want.current = null; setWanted(null) }
      }
    })
  }
  const saveMessage = () => save({ message }, (s) => (s.message ? 'Message saved.' : 'Message removed.'))
  /* Auto first, on firmware that has it; the tag's own interval stays behind it. */
  const auto = !!cur.auto
  const every = [...(v041 ? [{ v: AUTO, label: 'Auto' }] : []), ...(auto ? EVERY : withCurrent(EVERY, cur.every, everyText))]
  /* It can meet tags at all: no "now every …" for one that can't listen. */
  const meets = !cantMeet && (!met || (met.issuer && met.logAvailable))
  /** How often it listens now: Auto's pick, as MET last said. */
  const gapNow = auto && !wanted && met?.auto && meets ? met.gapNow : null
  /* What stops "on" working for this tag, if anything (INFO's word until MET says more). */
  const onHint = metOnHint(met, cantMeet, cur.every)
  /* A double press doesn't listen on a tag with a key but no certificate, or none. */
  const pressDead = keyState === 'uncertified' || keyState === 'none'
  /* How often it listens, in a line: Auto's range and pick, and the double press. */
  const listen = [
    auto ? `Auto: every 5 min with a new tag near, 15 in a crowd, else hourly.${gapNow ? ` Now every ${gapText(gapNow)}.` : ''}` : null,
    auto || cur.every !== 0 ? `A double press listens for 30 s${keyState === 'certified' ? '' : " once it's certified"}.` : null,
  ].filter(Boolean).join(' ')
  return (
    <div id={id} className="scroll-mt-20">
      <Card icon={faIdBadge}
            title={<span tabIndex={-1}>My BirB Pass</span>}>
        <div className="space-y-5">
          <section className="space-y-2">
            <div className={cx('rounded-block border-2 px-3 py-1.5', on ? 'border-ink' : 'border-line')}>
              <Switch checked={on} disabled={off} onChange={(v) => save({ on: v }, (s) => (!s.on ? 'Pass is off: the tag no longer listens or sends.'
                : s.cantMeet ? "Pass is on, but this tag's memory chip can't keep the Pass filter, so it can't meet tags."
                  : 'Pass is on: the tag logs the BirB tags it meets.'))}
                      label={MET_SWITCH}
                      hint={on ? onHint ?? undefined : undefined} />
            </div>
            <PassMeetWarning noLog={!!met && met.issuer && !met.logAvailable} cantMeet={cantMeet} />
            {/* Up here, so it explains the greyed-out controls before they come. */}
            {why && <p className="text-[12px] text-muted">{why}</p>}
            {keyState && keyState !== 'certified' && <KeyShortLine state={keyState} />}
          </section>

          {/* The message, with its pass beside it (under it on a phone): the pass shows it as typed. */}
          <section className="grid items-start gap-5 border-t-2 border-dashed border-line pt-5 sm:grid-cols-[minmax(0,1fr)_minmax(0,250px)]">
            <div className="min-w-0 space-y-3">
              <PassMessageField value={message} problem={problem} disabled={!met} onChange={setDraft}
                                onEnter={() => { if (!problem && draft !== null && draft !== cur.message && !off) saveMessage() }} />
              <PassMessageHint deviceName={deviceName} />
              <Button size="sm" variant="primary" icon={faFloppyDisk} disabled={off || problem !== null || draft === null || draft === cur.message}
                      onClick={saveMessage}>Save message</Button>
            </div>
            <PassBadge fp={met ? met.fp : undefined} name={name} message={message} unsaved={draft !== null && draft !== cur.message}
                       keyState={keyState} on={on} />
          </section>

          <section className="space-y-3 border-t-2 border-dashed border-line pt-5">
            <Field group labelId={everyId} label="How often it listens">
              <Choices value={auto ? AUTO : cur.every} disabled={off} options={every}
                       onChange={(v) => {
                         if (off) return
                         // Auto keeps an interval for firmware without it: the tag's own, else an hour.
                         if (v === AUTO) {
                           if (!auto) {
                             const keep = cur.every >= MET_LIMITS.everyMin && cur.every <= MET_LIMITS.everyMax ? cur.every : MET_AUTO_FALLBACK
                             save({ auto: true, every: keep }, (s) => (s.auto
                               ? `It listens on Auto${s.gapNow && !s.cantMeet && s.issuer && s.logAvailable ? `: every ${gapText(s.gapNow)} now` : ''}.`
                               : `It listens every ${s.every} minutes.`), true)
                           }
                         } else if (auto || v !== cur.every) {
                           save({ auto: false, every: v }, (s) => (s.every ? `It listens every ${s.every} minutes.`
                             : s.certified ? 'It listens only after a double press.'
                               : "It listens only after a double press, and a double press listens only once it's certified."), true)
                         }
                       }} />
            </Field>
            {cur.every === 0 && pressDead && <Hint tone="warn">{MET_PRESS_DEAD}</Hint>}
            {listen && <p className="text-[12px] text-muted">{listen}</p>}
            <PassRangeField value={cur.rssiMin} disabled={off} manual
                            onChange={(v) => { if (!off && v !== cur.rssiMin) save({ rssiMin: v }, (s) => `It logs tags down to ${s.rssiMin} dBm.`) }} />
          </section>

          {v041 && <PassFlash run={run} read={passLed} off={off} onSaved={onLedSaved} />}

          <LeaderboardOptOut metKey={metKey} name={tagName} loading={loading} />

          <Disclosure title={<span className="flex items-center gap-2"><Icon icon={faCircleInfo} className="text-[13px] text-muted" />How meeting works</span>}>
            <HowMeetingWorks once={once} every={cur.every} auto={auto} remeetH={cur.remeetH} cap={met?.logAvailable ? met.cap : null} />
          </Disclosure>
        </div>
      </Card>
    </div>
  )
}

/** A soft small Button's look, for a link. */
const LINK_BUTTON = 'inline-flex h-8 select-none items-center justify-center gap-2 rounded-block border border-line bg-card px-3 font-display text-[13px] font-bold '
  + 'leading-tight tracking-[0.01em] text-ink transition-[border-color] duration-100 hover:border-ink'

/** The event leaderboard (leaderboard/, its own page): a line, and Opt out
 *  of Leaderboard, which shows this tag's ID to email (lib/optout.ts: its
 *  public address, from MET_KEY), a Copy and the email. The link opens a new
 *  tab: following it would drop the tag's Bluetooth link. A tag without a
 *  public address is never on the board. */
function LeaderboardOptOut({ metKey, name, loading }: { metKey: MetKey | null; name: string | null; loading: boolean }) {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const tagId = metKey && metKey.addrType === 0 ? tagIdText(metKey.addr) : null
  const copy = () => {
    if (!tagId) return
    void navigator.clipboard?.writeText(tagId).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }, () => {})
  }
  return (
    <section className="space-y-3 border-t-2 border-dashed border-line pt-5">
      <p className="flex items-start gap-2 text-[13px] leading-relaxed text-muted">
        <Icon icon={faTrophy} className="mt-[3px] shrink-0 text-[12px]" />
        <span>
          Renamed tags at BirB events show on the{' '}
          <a href="leaderboard/" target="_blank" rel="noopener noreferrer" className="font-semibold text-ink underline underline-offset-2">
            leaderboard<span className="sr-only"> (opens in a new tab)</span>
          </a>.
        </span>
      </p>
      <Button size="sm" aria-expanded={open} onClick={() => setOpen((o) => !o)}>Opt out of Leaderboard</Button>
      {open && (
        <div className="space-y-3 rounded-block border border-line bg-paper p-3">
          {tagId ? (
            <>
              <p className="text-[13px] leading-snug">To opt out, email this tag's ID.</p>
              <div className="flex flex-wrap items-center gap-2">
                {/* One tap selects it all, for a browser that won't let Copy write. */}
                <code className="select-all rounded-block border border-line bg-card px-2.5 py-1.5 font-mono text-[13px] font-semibold">{tagId}</code>
                <Button size="sm" icon={copied ? faCheck : faCopy} onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>
              </div>
              <a href={optOutMailto(tagId, name)} className={LINK_BUTTON}>
                <Icon icon={faEnvelope} className="text-[14px]" />Email {OPT_OUT_EMAIL}
              </a>
            </>
          ) : (
            <Hint>
              {metKey ? "This tag has no public address, so it's never on the leaderboard."
                : loading ? 'Reading the tag…' : 'Sync with the tag connected to see its ID.'}
            </Hint>
          )}
        </div>
      )}
    </section>
  )
}

/** Pass's LED flash as the tag said it, or why it couldn't (NEEDS_PASS_LED:
 *  an early 0.41 build). */
interface PassLedRead { led: PassLed | null; why: string | null }

/** The Pass flash: whether the tag flashes its LED when a listen logs a tag
 *  it hasn't met, and in what colour -- a preset, or Custom from the system
 *  colour picker, which the LED shows in RGB332. Each change goes to the tag
 *  at once; with the flash on it shows the colour once. */
function PassFlash({ run, read, off, onSaved }: {
  run: Run
  read: PassLedRead | null
  /** The card's controls are greyed (not read yet, offline, busy, painting). */
  off: boolean
  onSaved: (led: PassLed) => void
}) {
  /* As in MyPassCard: a change builds on what was asked for last, not yet answered. */
  const want = useRef<PassLed | null>(null)
  const [wanted, setWanted] = useState<PassLed | null>(null)
  const led = read?.led ?? null
  const cur = wanted ?? led ?? PASS_LED_DEFAULT
  const disabled = off || !led
  const preset = PASS_LED_PRESETS.find((p) => p.colour === cur.colour) ?? null
  /* The picker's colour while it's open: the Custom swatch follows it. */
  const [picking, setPicking] = useState<string | null>(null)
  const pickerId = useId()
  const groupId = useId()
  const save = (patch: Partial<PassLed>) => {
    const next = { ...(want.current ?? led ?? PASS_LED_DEFAULT), ...patch }
    want.current = next
    setWanted(next)
    void run('', async () => {
      try {
        const got = await link.galleryPassLed(next)
        onSaved(got)
        const name = PASS_LED_PRESETS.find((p) => p.colour === got.colour)?.name.toLowerCase() ?? 'in your colour'
        return got.on ? `It flashes ${name} for each new pass: the tag shows the colour once now, if its LED isn't busy.`
          : patch.on === false ? 'No flash for a new pass.' : `Colour saved: it flashes ${name} once the flash is on.`
      } finally {
        if (want.current === next) { want.current = null; setWanted(null) }
      }
    })
  }
  /* The picker commits on its change event (closed, or Enter); React's
   * onChange is every input event, which would send each colour dragged past. */
  const picker = useRef<HTMLInputElement>(null)
  /* Bound again each render: the handler sees this render's colour and save. */
  useEffect(() => {
    const el = picker.current
    if (!el) return
    const commit = () => {
      setPicking(null)
      const c = rgb332FromHex(el.value)
      if (c === null || disabled) return
      if (c === 0) {
        void run('', async () => { throw new Error("That colour is too dark: the LED wouldn't light. Pick a brighter one.") })
        return
      }
      if (c !== cur.colour) save({ colour: c })
    }
    el.addEventListener('change', commit)
    return () => el.removeEventListener('change', commit)
  })
  const customHex = picking ?? rgb332Hex(cur.colour)
  /* What the Custom swatch shows: the picker's colour as the LED would take it. */
  const customShown = picking ? rgb332Hex(rgb332FromHex(picking) ?? 0) : preset ? null : rgb332Hex(cur.colour)
  return (
    <section className="space-y-3 border-t-2 border-dashed border-line pt-5">
      {read?.why === NEEDS_PASS_LED ? (
        <Hint>{NEEDS_PASS_LED}</Hint>
      ) : (
        <>
          <div className={cx('rounded-block border-2 px-3 py-1.5', cur.on ? 'border-ink' : 'border-line')}>
            <Switch checked={cur.on} disabled={disabled} onChange={(v) => save({ on: v })}
                    label="Flash its LED for each new pass"
                    hint={cur.on ? `Quick blinks in ${preset ? preset.name.toLowerCase() : 'your colour'}.` : undefined} />
          </div>
          <Field group labelId={groupId} label="Colour">
            <div className={cx('flex flex-wrap gap-2', disabled && 'opacity-50')}>
              {PASS_LED_PRESETS.map((p) => (
                <LedPresetChip key={p.colour} name={p.name} colour={p.colour} on={!picking && p.colour === cur.colour} disabled={disabled}
                               onPick={() => { if (p.colour !== cur.colour) save({ colour: p.colour }) }} />
              ))}
              {/* Custom: the system picker, under a label styled as a chip. */}
              <label htmlFor={pickerId}
                     className={cx('relative flex h-9 items-center gap-2 rounded-block border-2 pl-1.5 pr-3 font-display text-[13px] font-bold transition',
                       disabled ? 'cursor-not-allowed' : 'cursor-pointer',
                       !preset || picking ? 'border-ink bg-ink text-paper shadow-red' : 'border-line bg-paper text-muted hover:border-ink/50 hover:text-ink',
                       'has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent')}>
                <Swatch hex={customShown} />Custom
                <input id={pickerId} ref={picker} type="color" value={customHex} disabled={disabled}
                       aria-label="Custom colour" aria-describedby={groupId}
                       onChange={(e) => setPicking(e.target.value)} onBlur={() => setPicking(null)}
                       className="absolute inset-0 h-full w-full cursor-[inherit] opacity-0" />
              </label>
            </div>
          </Field>
          {read?.why && <Hint tone="warn">{read.why}</Hint>}
          {(!preset || picking) && <Hint>A custom colour comes out close, not exact.</Hint>}
        </>
      )}
    </section>
  )
}

/** One of the Pass flash's preset colours, as a chip: here, and when setting
 *  up a tag (components/Setup.tsx). */
export function LedPresetChip({ name, colour, on, disabled, onPick }: {
  name: string; colour: number; on: boolean; disabled: boolean; onPick: () => void
}) {
  return (
    <button type="button" aria-pressed={on} disabled={disabled} title={name} onClick={onPick}
            className={cx('flex h-9 items-center gap-2 rounded-block border-2 pl-1.5 pr-3 font-display text-[13px] font-bold transition disabled:cursor-not-allowed',
              on ? 'border-ink bg-ink text-paper shadow-red' : 'border-line bg-paper text-muted enabled:hover:border-ink/50 enabled:hover:text-ink')}>
      <Swatch hex={rgb332Hex(colour)} />{name}
    </button>
  )
}

/* My BirB Pass's pieces that setting up a tag (components/Setup.tsx) shows
 * too, so the two never differ. */

/** Why other tags can't tell it's genuine, as a line with its tone; nothing
 *  once it's certified. */
export function KeyStateLine({ state }: { state: MetKeyState }) {
  if (state === 'certified') return null
  const t = KEY_TEXT[state]
  return (
    <p className="flex items-start gap-2 text-[13px] leading-relaxed text-muted">
      <Icon icon={faTriangleExclamation} className={cx('mt-[3px] shrink-0 text-[12px]', t.tone === 'err' ? 'text-accent' : 'text-warn')} />
      <span><strong className="font-semibold text-ink">{t.title}.</strong> {t.body}</span>
    </p>
  )
}

/** Why it can't meet tags: no Pass log (`noLog`), or its memory chip can't
 *  keep the filter (`cantMeet`). Nothing when it can. */
export function PassMeetWarning({ noLog, cantMeet }: { noLog: boolean; cantMeet: boolean }) {
  if (noLog) {
    return (
      <Hint tone="warn">No Pass log (no room after its slots, or a faulty memory chip): it can't keep the tags it meets.</Hint>
    )
  }
  if (!cantMeet) return null
  return (
    <Hint tone="warn">
      <strong className="text-ink">It can't meet tags:</strong> its memory chip can't keep the Pass filter. Its log still
      reads and clears.
    </Hint>
  )
}

/** How close a tag must be to be logged: the three choices, and the tag's
 *  own when it has another. `manual`: each pick goes to the tag at once, so
 *  the arrow keys only move (Segmented). */
export function PassRangeField({ value, disabled, onChange, manual }: {
  value: number; disabled: boolean; onChange: (v: number) => void; manual?: boolean
}) {
  const rangeId = useId()
  const range = withCurrent(RANGE, value, (v) => `${v} dBm`)
  return (
    <Field group labelId={rangeId} label="How close" className="sm:max-w-sm">
      {/* The items grow rather than spill: at 320 px "Same room" takes two lines. */}
      <Segmented size="md" itemClassName="!h-auto min-h-10 py-1 !px-1 leading-tight" value={String(value)} disabled={disabled} labelledBy={rangeId} manual={manual}
                 onChange={(v) => onChange(Number(v))}
                 options={range.map((o) => ({
                   value: String(o.v), title: `${o.v} dBm`, label: RANGE.some((r) => r.v === o.v)
                     ? <span className="flex flex-col items-center"><span>{o.label}</span><span className="font-mono text-[10px] font-medium">{o.v} dBm</span></span>
                     : o.label,
                 }))} />
    </Field>
  )
}

/** The pass's public message, with its count and what's wrong with it
 *  (`problem`, protocol.ts metMessageProblem). Enter calls `onEnter`. */
export function PassMessageField({ value, problem, disabled, onChange, onEnter }: {
  value: string; problem: string | null; disabled: boolean; onChange: (v: string) => void; onEnter?: () => void
}) {
  const labelId = useId()
  const errId = useId()
  return (
    <>
      <Field labelId={labelId} label={<span className="flex items-center gap-2">Your message <Badge tone="accent">Public</Badge></span>}
             value={`${[...value].length}/${MET_LIMITS.messageMax}`}>
        <Input value={value} maxLength={MET_LIMITS.messageMax + 20} disabled={disabled} aria-labelledby={labelId} aria-label="Your message"
               placeholder="Say hello (optional)" autoComplete="off" spellCheck={false}
               aria-invalid={problem !== null} aria-describedby={problem ? errId : undefined}
               onChange={(e) => onChange(e.target.value)}
               onKeyDown={(e) => { if (e.key === 'Enter') onEnter?.() }} />
      </Field>
      {problem && <p id={errId} role="alert" className="text-[12px] font-medium text-accent">{problem}</p>}
    </>
  )
}

/** That the message is public, and what it may hold. */
export function PassMessageHint({ deviceName, className }: { deviceName: string | null; className?: string }) {
  return (
    <Hint className={className}>
      <strong className="text-ink">Anyone nearby can read it,</strong> with this tag's name
      {deviceName ? <> (<span className="font-mono">{deviceName}</span>)</> : null}. Up to {MET_LIMITS.messageMax} plain
      characters.
    </Hint>
  )
}

/** A colour dot; none (a dashed ring) for a Custom not picked yet. */
function Swatch({ hex }: { hex: string | null }) {
  return (
    <span aria-hidden className={cx('h-5 w-5 shrink-0 rounded-full border-2', hex ? 'border-ink/20' : 'border-dashed border-current')}
          style={hex ? { background: hex } : undefined} />
  )
}

/** About how many entries a log with room for `cap` of the longest holds when
 *  names and messages are short, to the hundred: a 4 KiB unit takes 37 entries
 *  of 108 bytes, and about 97 of 42 (a ten-letter name, no message). */
const shortCap = (cap: number) => Math.round((cap * 97) / 37 / 100) * 100

/** Meeting in a few numbers and lines, for the firmware the tag has: each tag
 *  once (`once`), else again after `remeetH` hours. `cap`: the log's room for
 *  the longest entries, when read (else the firmware's on a 512 KiB chip).
 *  `auto`: Pass Auto picks the interval. */
function HowMeetingWorks({ once, every, auto, remeetH, cap }: {
  once: boolean; every: number; auto: boolean; remeetH: number; cap: number | null
}) {
  const room = cap ?? (once ? 1221 : 1332)
  const about = cap === null ? '~' : ''
  const longText = (cap ?? Math.round(room / 100) * 100).toLocaleString()
  const shortText = shortCap(room).toLocaleString()
  const tiles = [
    { icon: faHandPointer, label: 'Double press', value: '30 s', sub: 'of listening' },
    { icon: faStopwatch, label: 'Timed listen', value: '1.1 s', sub: auto ? 'on Auto' : every ? `every ${everyText(every)}` : 'off: double press only' },
    once
      ? { icon: faStamp, label: 'Each tag', value: 'Once', sub: 'logged, until cleared' }
      : { icon: faRepeat, label: 'Meet again', value: `${remeetH} h`, sub: 'or sooner if its name or message changes' },
    { icon: faBoxArchive, label: 'Log holds', value: `${about}${longText}`, sub: `${once ? 'tags' : 'meetings'}, ~${shortText} with short names` },
  ]
  const lines = [
    'Double press both tags to meet now.',
    'Otherwise it listens on its own, as set above.',
    'It never meets while a phone is connected (this page counts), in Stealth or while painting.',
    once ? 'The log keeps each tag once, until you clear it.' : `It logs the same tag again after ${remeetH} h.`,
  ]
  return (
    <>
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {tiles.map((t) => <FactTile key={t.label} {...t} />)}
      </div>
      <ul className="space-y-1.5 text-[13px] leading-relaxed">
        {lines.map((line) => (
          <li key={line} className="flex gap-2.5"><span className="mt-2 h-1.5 w-1.5 shrink-0 bg-ink" />{line}</li>
        ))}
      </ul>
    </>
  )
}

/** This tag's pass, as other BirB pages show it: on a lanyard, live -- the
 *  message as it's typed, before it's saved. The stamp on the icon's corner,
 *  the last four digits of its fingerprint by On. `fp` undefined: not read yet; null: no key
 *  yet. */
function PassBadge({ fp, name, message, unsaved, keyState, on }: {
  fp: string | null | undefined; name: string; message: string; unsaved: boolean; keyState: MetKeyState | null; on: boolean
}) {
  return (
    <figure aria-label="My BirB Pass, as other BirB pages show it" className="mx-auto w-full max-w-[320px]">
      <div aria-hidden className="flex flex-col items-center">
        <span className="h-7 w-6 bg-accent" />{/* the strap */}
        <span className="h-3 w-11 border-2 border-ink bg-sun" />{/* its clip */}
      </div>
      {/* On the card, never the paper: the stamp's colours keep their contrast there. */}
      <div className="-mt-px origin-top border-2 border-ink bg-card shadow-hard-lg transition-transform duration-200 motion-safe:hover:-rotate-1">
        <div className="grid h-10 grid-cols-[1fr_auto_1fr] items-center gap-2 bg-ink px-3 text-paper">
          {/* One line, beside a centred slot: under 360 px there's only room without the mark. */}
          <span className="flex items-center gap-1.5 whitespace-nowrap font-mono text-[10px] font-semibold uppercase tracking-[0.18em]">
            <BirbMark className="hidden h-4 w-4 min-[360px]:block" />BirB Pass
          </span>
          <span aria-hidden className="h-1.5 w-10 bg-paper" />{/* the clip's slot */}
          <span className="flex items-center gap-2 justify-self-end">
            {fp && (
              <span title={`Fingerprint ${fpText(fp)}`} className="font-mono text-[10px] font-semibold tracking-[0.12em] text-paper/70">
                <span className="sr-only">Fingerprint ending </span>{fpTail(fp)}
              </span>
            )}
            {on
              ? <Badge tone="sun">On</Badge>
              : <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-paper/60">Off</span>}
          </span>
        </div>
        <div className="@container flex flex-col items-center px-5 pb-5 pt-5 text-center">
          {/* The stamp on the icon's bottom right corner. */}
          <span className="relative">
            <PassIcon fp={fp} size="lg" label />
            {keyState && <span className="absolute -bottom-1.5 -right-2 whitespace-nowrap"><Stamp state={keyState} /></span>}
          </span>
          {fp === null && <p className="mt-2 font-mono text-[10.5px] uppercase tracking-[0.16em] text-muted">Not hatched yet</p>}
          {/* A name is one word of up to 16 letters, digits and dashes: it shrinks
            * to the pass's width (0.62 em a letter covers most names) rather than
            * break on a phone; only a run of W and M still wraps. The class is for
            * a browser without container units. */}
          <p className="mt-5 wrap-anywhere font-display text-[22px] font-black leading-tight tracking-tight"
             style={{ fontSize: `clamp(15px, calc(100cqi / ${(Math.max(1, [...name].length) * 0.62).toFixed(2)}), 24px)` }}>{name}</p>
          <p className="mt-1 wrap-anywhere text-[15px] leading-snug">
            {message ? <>“{message}”</> : <span className="text-muted">No message yet</span>}
          </p>
          {unsaved && <Badge tone="sun" className="mt-2">Not saved yet</Badge>}
        </div>
      </div>
    </figure>
  )
}

/** Whether it's genuine, as a rubber stamp on its pass. */
function Stamp({ state }: { state: MetKeyState }) {
  const tone = state === 'certified' ? 'ok' : KEY_TEXT[state].tone
  return (
    <span className={cx('inline-block -rotate-6 border-[3px] border-double bg-card px-1 font-mono text-[9px] font-bold uppercase leading-[14px] tracking-[0.12em]',
      tone === 'ok' ? 'border-ok text-ok' : tone === 'err' ? 'border-accent text-accent' : 'border-warn text-warn')}>{STAMP[state]}</span>
  )
}

/** A choice with too many options for one Segmented row: chips that wrap, in
 *  the group its Field names. Toggle buttons, each a Tab stop, not radios:
 *  a radio group's arrow keys would pick as they move, and each pick goes to
 *  the tag at once. */
export function Choices({ value, onChange, options, disabled }: {
  value: number; onChange: (v: number) => void; options: { v: number; label: string }[]; disabled?: boolean
}) {
  return (
    <div className={cx('flex flex-wrap gap-2', disabled && 'opacity-50')}>
      {options.map((o) => {
        const on = o.v === value
        return (
          <button key={o.v} type="button" aria-pressed={on} disabled={disabled} onClick={() => onChange(o.v)}
                  className={cx('h-9 min-w-14 rounded-block border-2 px-3 font-display text-[13px] font-bold transition disabled:cursor-not-allowed',
                    on ? 'border-ink bg-ink text-paper shadow-red' : 'border-line bg-paper text-muted enabled:hover:border-ink/50 enabled:hover:text-ink')}>
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

/** One of How meeting works' numbers. */
function FactTile({ icon, label, value, sub }: { icon: IconDefinition; label: string; value: string; sub: string }) {
  return (
    <div className="min-w-0 rounded-block border border-line bg-card p-3">
      <p className="flex items-center gap-1.5 font-display text-[12px] font-semibold text-muted"><Icon icon={icon} className="text-[11px]" />{label}</p>
      <p className="mt-1 font-display text-[22px] font-extrabold leading-none tracking-tight tabular-nums">{value}</p>
      <p className="mt-1.5 text-[11.5px] leading-snug text-muted">{sub}</p>
    </div>
  )
}

/* ----------------------------------------------------------------- passes */
/** Before any meeting: what makes one -- or what stops this tag. */
function EmptyPasses({ on, met, online, failed, cantMeet }: {
  on: boolean; met: MetState | null; online: boolean; failed: boolean
  /** Its memory chip can't keep the filter of tags met. */
  cantMeet: boolean
}) {
  const noLog = met !== null && met.issuer && !met.logAvailable
  return (
    <div className="rounded-block border-2 border-dashed border-line bg-card p-5 sm:p-6">
      <p className="font-display text-[20px] font-extrabold tracking-tight">{cantMeet && !noLog ? "This tag can't meet tags" : "Nobody's passed by yet"}</p>
      <Hint className="mt-1">
        {!met && !online && !cantMeet ? NOT_READ
          : !met && failed && !cantMeet ? NOT_READ_FAILED
            : met && !met.issuer ? "This firmware has no issuer key, so Pass can't log any tag."
              : noLog ? "No room for a Pass log on this tag (or a faulty memory chip), so it can't keep the tags it meets."
                : cantMeet ? "Its memory chip can't keep the Pass filter, so it can't meet tags. Its log still reads and clears."
                  : !on ? 'Turn on BirB Pass below to start collecting.'
                    : 'It meets tags only while no phone is connected, and this page counts: disconnect and carry on.'}
      </Hint>
    </div>
  )
}

/** When, or that the tag's clock wasn't set then. */
const when = (utc: number | null) => (utc === null ? 'clock not set' : metWhen(utc))

/** Passes shown at a time: a log can hold thousands of meetings, and this
 *  browser's copy more, so hundreds of passes come a page at a time. */
const PAGE = 40

/** The passes collected: found by name, message, icon or fingerprint, in any
 *  order, a page at a time. */
function PassList({ rows, sorts, sort, setSort, fresh }: {
  rows: MetRow[]
  /** The orders on offer, and the one in use. */
  sorts: readonly MetSort[]; sort: MetSort; setSort: (id: SortId) => void
  /** What the last sync added, per fingerprint. */
  fresh: ReadonlyMap<string, number>
}) {
  const sortId = useId()
  const [query, setQuery] = useState('')
  const sorted = useMemo(() => sortRows(rows, sort), [rows, sort])
  const q = query.trim().toLowerCase()
  const matched = useMemo(() => {
    if (!q) return sorted
    /* Four or more hex digits (spaces allowed, as the fingerprint is shown)
     * look in the fingerprints too. */
    const hex = q.replace(/\s+/g, ''), byFp = hex.length >= 4 && /^[0-9a-f]+$/.test(hex)
    return sorted.filter((r) => {
      const l = passLook(r.fp)
      return r.name.toLowerCase().includes(q) || r.message.toLowerCase().includes(q)
        || (l !== null && passWords(l).includes(q)) || (byFp && r.fp.includes(hex))
    })
  }, [sorted, q])
  const viewKey = `${sort.id}.${q}`
  const [page, setPage] = useState({ key: viewKey, n: PAGE })
  const n = page.key === viewKey ? page.n : PAGE          // a new sort or search starts at the first page again
  /* Where focus goes once more passes are drawn: the first of them. The
   * button pressed may have gone (the last page, or Show all), and the page
   * reads on from there anyway. */
  const listRef = useRef<HTMLOListElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const focusAt = useRef<number | null>(null)
  useEffect(() => {
    const i = focusAt.current
    focusAt.current = null
    if (i !== null) (listRef.current?.children[i] as HTMLElement | undefined)?.focus()
  }, [n])
  const showTo = (to: number) => { focusAt.current = n; setPage({ key: viewKey, n: to }) }
  return (
    <>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        {rows.length >= 10 && (
          <div className="relative min-w-0 sm:flex-1">
            <Icon icon={faMagnifyingGlass} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[12px] text-muted" />
            {/* Short enough to show whole at 320 px: it's the only hint that a search looks at icons and fingerprints too. */}
            <Input ref={searchRef} type="search" className="!pl-9" value={query} onChange={(e) => setQuery(e.target.value)}
                   placeholder="Name, message, icon or fingerprint" aria-label="Find a pass"
                   autoComplete="off" spellCheck={false} enterKeyHint="search" />
          </div>
        )}
        <div className="flex min-w-0 items-center gap-2 sm:ml-auto">
          <label htmlFor={sortId} className="shrink-0 font-display text-[13px] font-semibold text-muted">Sort</label>
          <div className="min-w-0 flex-1 sm:w-48 sm:flex-none">
            <Select id={sortId} value={sort.id} onChange={(e) => setSort(e.target.value as SortId)}>
              {sorts.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </Select>
          </div>
        </div>
      </div>

      {/* What a search found, for a screen reader: the list changes silently. */}
      <p role="status" className="sr-only">{q ? `${matched.length.toLocaleString()} of ${rows.length.toLocaleString()} passes match` : ''}</p>
      {q && matched.length === 0 ? (
        <div className="rounded-block border-2 border-dashed border-line px-4 py-6 text-center">
          <p className="text-[13px] text-muted">No pass matches “{query.trim()}”.</p>
          {/* This goes as the search empties: focus goes back to the search. */}
          <Button size="sm" variant="ghost" className="mt-2" onClick={() => { setQuery(''); searchRef.current?.focus() }}>Show them all</Button>
        </div>
      ) : (
        <ol ref={listRef} aria-label="Passes" className="space-y-3">
          {matched.slice(0, n).map((r) => <PassTicket key={r.fp} r={r} fresh={fresh.get(r.fp)} sortKey={sort.key} />)}
        </ol>
      )}

      {n < matched.length && (
        <div className="flex flex-wrap items-center justify-center gap-2">
          <p className="w-full text-center font-mono text-[12px] text-muted">{n} of {matched.length}</p>
          <Button size="sm" icon={faAnglesDown} onClick={() => showTo(n + PAGE)}>Show {Math.min(PAGE, matched.length - n)} more</Button>
          <Button size="sm" variant="ghost" onClick={() => showTo(Infinity)}>Show all {matched.length}</Button>
        </div>
      )}
    </>
  )
}

/** A pass collected, as a tear-off ticket: its icon, then who and when it was
 *  met, then (on a wider screen) how close. One logged more than once shows
 *  how often and when last. Names and messages come from other people's tags,
 *  so they are only ever text -- never in a title or a label. What the list is
 *  sorted by stands out. */
const PassTicket = memo(function PassTicket({ r, fresh, sortKey }: { r: MetRow; fresh: number | undefined; sortKey: MetSortKey }) {
  const hi = (on: boolean) => (on ? 'font-semibold text-ink' : '')
  const again = r.times > 1
  const look = passLook(r.fp)
  return (
    // Focusable from script only: Show more puts focus on the first pass it brought.
    <li tabIndex={-1} className="relative grid grid-cols-[64px_minmax(0,1fr)] rounded-block border border-line bg-card shadow-block sm:grid-cols-[80px_minmax(0,1fr)_8.5rem]">
      <div className="grid place-items-center px-2 py-3"><PassIcon fp={r.fp} /></div>
      {/* The notches either end of the perforation. */}
      <span aria-hidden className="absolute -top-px left-16 h-1.5 w-3 -translate-x-1/2 border-x border-b border-line bg-paper sm:left-20" />
      <span aria-hidden className="absolute -bottom-px left-16 h-1.5 w-3 -translate-x-1/2 border-x border-t border-line bg-paper sm:left-20" />
      <div className="min-w-0 border-l-2 border-dashed border-line px-3.5 py-3 sm:px-4">
        <div className="flex items-start justify-between gap-3">
          <h3 className="min-w-0 wrap-anywhere font-display text-[17px] font-extrabold leading-tight">{r.name}</h3>
          {again && (
            <Badge className="shrink-0 sm:hidden">
              <span aria-hidden>×{r.times}</span><span className="sr-only">met {r.times} times</span>
            </Badge>
          )}
        </div>
        <p className="mt-1 flex flex-wrap items-center gap-1.5">
          <span className="font-mono text-[11px] text-muted" title={`Fingerprint ${fpText(r.fp)}`}>{fpShort(r.fp)}</span>
          {/* The icon is drawn for the eye only: its words here, as a search finds them. */}
          {look && <span className="sr-only">, icon: {passWords(look)}</span>}
          <FreshMark times={r.times} fresh={fresh} />
        </p>
        {r.message && <p className="mt-1.5 wrap-anywhere text-[14px] leading-snug">“{r.message}”</p>}
        <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-0.5 text-[12px]">
          <div className="flex flex-wrap gap-x-1.5">
            <dt className="text-muted">{again ? 'First met' : 'Met'}</dt>
            <dd className={cx('whitespace-nowrap font-mono', hi(sortKey === 'first' || (sortKey === 'last' && !again)))}>{when(r.firstMet)}</dd>
          </div>
          {again && (
            <div className="flex flex-wrap gap-x-1.5">
              <dt className="text-muted">Last met</dt><dd className={cx('whitespace-nowrap font-mono', hi(sortKey === 'last'))}>{when(r.lastMet)}</dd>
            </div>
          )}
          {/* At 320 px the words go under the number, not the label over two lines. */}
          <div className="flex items-center gap-1.5 sm:hidden">
            <dt className="whitespace-nowrap text-muted">Best signal</dt>
            <dd className={cx('flex flex-wrap items-center gap-x-1.5 font-mono', hi(sortKey === 'rssi'))}>
              <span className="flex items-center gap-1.5 whitespace-nowrap"><SignalBars rssi={r.bestRssi} />{r.bestRssi} dBm</span>
              <span className="text-muted">({metSignal(r.bestRssi)})</span>
            </dd>
          </div>
        </dl>
      </div>
      <div className="hidden flex-col items-end justify-center gap-1 border-l border-dashed border-line px-4 py-3 text-right sm:flex">
        {again && (
          <>
            <p className={cx('font-display text-[28px] font-black leading-none tabular-nums', sortKey === 'times' && 'text-accent')}>
              <span aria-hidden>×</span>{r.times}
            </p>
            <p className="mb-1.5 text-[11px] text-muted">meetings</p>
          </>
        )}
        <p className={cx('flex items-center gap-1.5 font-mono text-[11px]', hi(sortKey === 'rssi'))}><SignalBars rssi={r.bestRssi} />{r.bestRssi} dBm</p>
        <p className="text-[11px] text-muted">{metSignal(r.bestRssi)}</p>
      </div>
    </li>
  )
})

/** A signal as bars, by metSignal's steps (the words beside it say the same). */
function SignalBars({ rssi }: { rssi: number }) {
  const n = rssi >= -65 ? 3 : rssi >= -75 ? 2 : 1
  return (
    <span aria-hidden className="inline-flex h-3 items-end gap-px">
      {[5, 8, 11].map((h, i) => <span key={h} className={cx('w-[3px]', i < n ? 'bg-ink' : 'bg-ink/20')} style={{ height: h }} />)}
    </span>
  )
}

/** What the last sync brought: a tag met for the first time, or more meetings with one. */
function FreshMark({ times, fresh }: { times: number; fresh: number | undefined }) {
  if (!fresh) return null
  return fresh >= times
    ? <Badge tone="sun">New</Badge>
    : <Badge tone="ink">+{fresh}<span className="sr-only"> since the last sync</span></Badge>
}

/* ------------------------------------------------------------------ clear */
/** Clear the log, at the end of the list it clears: on the tag, and this
 *  browser's copy with it. There while there's a list, or while the tag's log
 *  has entries this browser hasn't read (`unread`): then it's the way out of a
 *  log that won't read. */
function ClearBar({ run, busy, painting, ready, once, cantMeet, unread, notReady, onExport, onCleared }: {
  run: Run; busy: boolean; painting: boolean
  /** Met has been read from the tag. */
  ready: boolean
  /** Each tag is met once until a clear: clearing lets it meet them all again. */
  once: boolean
  /** It can't meet (MET flags bit5): a clear doesn't change that, so it promises nothing. */
  cantMeet: boolean
  /** Nothing of the tag's log is in this browser: nothing to export either. */
  unread: boolean
  /** Why it can't be cleared yet, when it can't. */
  notReady: string | null
  onExport: () => void
  /** The tag cleared it: this browser's copy goes too. */
  onCleared: () => Promise<void>
}) {
  const again = once && !cantMeet
  return (
    <div className="pt-2">
      <div aria-hidden className="flex items-center gap-2 text-muted">
        <Icon icon={faScissors} className="text-[13px]" /><span className="flex-1 border-t-2 border-dashed border-line" />
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-72">
          <Hint>
            {unread
              ? <>The tag's log isn't in this browser yet: clearing erases it unread{again ? ', and the tag can meet every tag again' : ''}. Sync first to keep a copy. Settings and key stay.</>
              : <>Clearing erases every pass, on the tag and here{again ? ', and the tag can meet them all again' : ''}. Settings and key stay.</>}
          </Hint>
          {notReady && <p className="mt-1 text-[12px] text-muted">{notReady}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {!unread && <Button size="sm" icon={faFileCsv} onClick={onExport}>Export CSV</Button>}
          <ConfirmButton variant="danger" size="sm" icon={faTrashCan} disabled={busy || painting || !ready} confirmLabel="Tap again to clear"
                         onConfirm={() => void run('', async () => {
                           await link.metClear()
                           await onCleared()
                           return again ? 'The Pass log is cleared: the tag can meet every tag again.' : 'The Pass log is cleared.'
                         })}>
            Clear the log
          </ConfirmButton>
        </div>
      </div>
    </div>
  )
}
