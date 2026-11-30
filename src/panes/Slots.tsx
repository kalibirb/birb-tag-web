import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
  faArrowsRotate, faFloppyDisk, faHouseSignal, faLink, faPaperPlane, faPen, faPlus, faRotate,
  faTrashCan, faTriangleExclamation, faWandMagicSparkles,
} from '@fortawesome/free-solid-svg-icons'
import { eraseThenForget, link } from '../lib/transport.ts'
import {
  CYCLE_KEEP, NFC_LINK_MAX, SLOT_NEXT, crc32, linkBytes, type GalleryInfo, type GallerySlot, type SlotOpts, type TagOpts,
} from '../lib/protocol.ts'
import { displaySize, type Orientation, type Panel } from '../lib/panel.ts'
import { dropLinkJob, getLinkJobs, getPreviews, putFrame, putLinkJob, putPreview, touchFrames } from '../lib/cache.ts'
import { findSlotFrame, jobsWanted, saveSlotLink, type SlotLinkJob } from '../lib/slotlink.ts'
import { designTag, designTags, dropDesign, keepDesign, keptDesigns, offersDesign, readDesign, type KeptDesign } from '../lib/slotdesign.ts'
import type { Run } from '../types.ts'
import type { Design, DesignIO, SlotDesign, SlotRef } from './Create.tsx'
import { Badge, Button, Card, ConfirmButton, Field, Hint, Input, Select, Switch, cx } from '../components/ui.tsx'
import { Icon } from '../components/icons.tsx'

const pad2 = (n: number) => String(n).padStart(2, '0')
/** Auto-cycle choices, in minutes (the tag takes 0 or 5..1440). */
const CYCLES = [
  { v: 0, label: 'Off' }, { v: 15, label: 'Every 15 min' }, { v: 30, label: 'Every 30 min' },
  { v: 60, label: 'Every hour' }, { v: 120, label: 'Every 2 hours' }, { v: 180, label: 'Every 3 hours' },
  { v: 360, label: 'Every 6 hours' }, { v: 720, label: 'Every 12 hours' }, { v: 1440, label: 'Once a day' },
]
/** When auto-cycle turns itself off, in hours from when it's set: 0 never
 *  (the tag takes 0..168). */
const STOPS = [
  { v: 0, label: 'Never' }, { v: 1, label: '1 hour' }, { v: 2, label: '2 hours' }, { v: 4, label: '4 hours' },
  { v: 8, label: '8 hours' }, { v: 12, label: '12 hours' }, { v: 24, label: '1 day' }, { v: 72, label: '3 days' },
  { v: 168, label: '1 week' },
]
/** A slot's own time in auto-cycle, in minutes: 0 the shared one; the tag
 *  takes 0 or 5..1440. */
const CYCLE_TIMES = [
  { v: 0, label: 'Shared' }, { v: 15, label: '15 min' }, { v: 30, label: '30 min' }, { v: 60, label: '1 hour' },
  { v: 120, label: '2 hours' }, { v: 180, label: '3 hours' }, { v: 360, label: '6 hours' }, { v: 720, label: '12 hours' },
  { v: 1440, label: '1 day' },
]
/** Come back after, in minutes: how long after a press showed the slot
 *  picked the tag comes back to this one; 0 it stays. The tag takes 0..1440. */
const COME_BACK = [
  { v: 0, label: 'Stays' }, { v: 1, label: '1 min' }, { v: 2, label: '2 min' }, { v: 5, label: '5 min' }, { v: 10, label: '10 min' },
  { v: 15, label: '15 min' }, { v: 30, label: '30 min' }, { v: 60, label: '1 hour' }, { v: 120, label: '2 hours' },
  { v: 360, label: '6 hours' }, { v: 720, label: '12 hours' }, { v: 1440, label: '1 day' },
]
/** A time in minutes, in words: "3 days 4 h", "2 h 5 min", "40 min". */
const spanText = (min: number) => {
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60
  return d ? `${d} ${d === 1 ? 'day' : 'days'}${h ? ` ${h} h` : ''}` : h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`
}
/** Whose Save link jobs (lib/cache.ts) and kept designs these are. */
const jobTagOf = (i: GalleryInfo | null): string | null => designTag(i?.chipId, link.getState().tag?.id)

/** The tag's slots. Only shown while the tag's PIN isn't wanted (App); with
 *  the link down, run() brings it back first. */
export function SlotsPane({
  active, busy, painting, design, run, runLocal, onPaint, onInfo, panel, orientation, onGoCreate, online, epoch, tagInfo, saving = false, onSaveDone,
  saveFrom = null, io, onEditDesign,
}: {
  active: boolean
  busy: boolean
  painting: boolean
  /** The owner's link is up: the slots are read only then. */
  online: boolean
  /** Changes with each new owner's link: the slots are read again. */
  epoch: number
  /** What the app last read about the tag, until this pane has read its own. */
  tagInfo: GalleryInfo | null
  /** What Create has ready: frame, live layout and preview. */
  design: Design | null
  /** Every INFO read here also refreshes the app's view of the tag. */
  onInfo?: (info: GalleryInfo) => void
  run: Run
  /** For what stays in this browser: Edit design works with the link down. */
  runLocal: Run
  onPaint: (label: string) => void
  panel: Panel
  orientation: Orientation
  onGoCreate: () => void
  /** Create's Save to slot sent the owner here: a slot picked asks only for
   *  its link, then saves the picture or replaces the one it has. */
  saving?: boolean
  /** Saved, or Cancel: back to plain slots. */
  onSaveDone?: () => void
  /** The slot the design being saved was opened from: it starts picked, if it's on this tag. */
  saveFrom?: SlotRef | null
  /** Create's design, as a slot keeps it. */
  io?: RefObject<DesignIO | null>
  /** Edit design: this slot's design, for the editor. */
  onEditDesign?: (d: SlotDesign) => void
}) {
  const { width, height } = displaySize(orientation, panel)
  const [info, setInfo] = useState<GalleryInfo | null>(null)
  const [slots, setSlots] = useState<GallerySlot[]>([])
  const [thumbs, setThumbs] = useState<Record<number, string>>({})
  const [unsupported, setUnsupported] = useState(false)
  const [loading, setLoading] = useState(true)
  const [sel, setSel] = useState<number | null>(null)
  /* Save to slot starts with none picked: the one last picked here was for
   * something else. A design opened from a slot lands on it, below. */
  const [wasSaving, setWasSaving] = useState(saving)
  if (saving !== wasSaving) {
    setWasSaving(saving)
    if (saving) setSel(null)
  }
  const [url, setUrl] = useState('')
  /** Show on tag sent and not answered yet: the tag may finish a paint of its
   *  own first (up to 90 s). */
  const [showing, setShowing] = useState(false)
  /** The slot options, read with the slots; null when the tag has none. */
  const [opts, setOpts] = useState<TagOpts | null>(null)
  /** When INFO was last read here: a return's minutes left count down from then. */
  const [infoAt, setInfoAt] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  /** Per slot, a Save link's bytes from just before its WRITE_START, until the
   *  slot has its picture again: what the next store puts back after one failed
   *  twice. Kept in IndexedDB too (keepJob). */
  const [jobs, setJobs] = useState<Record<number, SlotLinkJob>>({})
  /** A Save link under way: the slot's other buttons wait for it, so a
   *  Replace or a Clear can't land between its store and its checks. */
  const [linking, setLinking] = useState(false)
  /** The designs this browser keeps for this tag, by slot, read with the slots
   *  (their text isn't: lib/slotdesign.ts); null until then. */
  const [designs, setDesigns] = useState<Record<number, KeptDesign> | null>(null)
  /** A save taking its design, or Edit design reading one: with big images,
   *  a moment in which a second tap would do it twice. */
  const [keeping, setKeeping] = useState(false)
  /** This pane is over: its session ended, or the tag wants its PIN (App). */
  const over = useRef(false)
  useEffect(() => {
    over.current = false
    return () => { over.current = true }
  }, [])
  const editorRef = useRef<HTMLDivElement>(null)
  const savingPng = useMemo(() => (saving && design ? design.preview() : ''), [saving, design])
  /* Has the gallery ever answered this session? A timeout after that means
   * "busy" (usually repainting), not "this firmware has no gallery". */
  const answered = useRef(false)

  const read = useCallback(async () => {
    try {
      const i = await link.galleryInfo()
      answered.current = true
      setInfo(i)
      setInfoAt(Date.now())
      onInfo?.(i)
      // The flash chip didn't start: there's nothing to list (the card says so).
      if (!i.ready) { setSlots([]); setThumbs({}); setOpts(null); setUnsupported(false); return }
      const list = await link.galleryList(i.slotCount)
      const tag = jobTagOf(i)
      // With the list: a slot isn't shown against what was kept for the last one.
      const kept = tag ? await keptDesigns(tag) : {}
      setSlots(list)
      setDesigns(kept)
      const crcs = list.filter((s) => s.used).map((s) => s.crc32)
      void touchFrames(crcs)                              // the frames these are: kept the longest
      setThumbs(await getPreviews(crcs))
      // Save link jobs kept from before (a reload, another visit), as this list
      // leaves them: one a slot no longer wants goes.
      const stored = tag ? await getLinkJobs(tag) : {}
      const wanted = jobsWanted(stored, list)
      for (const k of Object.keys(stored)) if (!wanted[Number(k)]) void dropLinkJob(tag!, Number(k))
      setJobs((m) => jobsWanted({ ...m, ...wanted }, list))
      setUnsupported(false)
      // The slot options, read again with the slots: an erase resets a slot's.
      if (!i.canSlotOptions) setOpts(null)
      else setOpts(await link.galleryOpts().catch((e: Error) => { setOpts(null); throw e }))
    } catch (e) {
      // Unknown opcodes are silently dropped by the firmware, so "no gallery"
      // only ever shows up as a timeout.
      if (/timed out/.test((e as Error).message)) {
        if (!answered.current) { setUnsupported(true); return }
        throw new Error("The tag didn't answer — it may still be repainting. Try again in a moment.")
      }
      throw e
    } finally {
      setLoading(false)
    }
  }, [onInfo])
  /* One read per link at a time: Refresh and the re-read after a store always read; the effect's read
   * joins one already running on the same link epoch. */
  const inflight = useRef<{ epoch: number; p: Promise<void> } | null>(null)
  const load = useCallback((join: boolean): Promise<void> => {
    const at = link.getState().epoch
    const cur = inflight.current
    if (join && cur && cur.epoch === at) return cur.p
    const mine = { epoch: at, p: Promise.resolve() }
    mine.p = read().finally(() => { if (inflight.current === mine) inflight.current = null })
    inflight.current = mine
    return mine.p
  }, [read])
  const refresh = useCallback(() => load(false), [load])

  /* Re-read whenever the tab is opened and on each new link, but never while
   * the link is down, or the tag is mid-transfer or mid-repaint: it can't
   * answer then, and the timeout would be misread. */
  useEffect(() => {
    if (active && online && !busy && !painting) void load(true).catch(() => {})
  }, [active, online, busy, painting, epoch, load])

  /* A slot coming back by itself: its minutes left from when INFO said them, a tick every 30 s. With
   * canComeBack the tag comes back on time even while connected, so the slot is then shown as on screen
   * without reading INFO (which would count as use of the link and hold it). */
  const counting = !!info && info.backLeftMin > 0
  const comeBackDue = counting && info!.canComeBack ? infoAt + info!.backLeftMin * 60_000 : null
  useEffect(() => {
    if (!counting) return
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [counting])
  useEffect(() => {
    if (comeBackDue === null) return
    const id = setTimeout(() => setInfo((i) => i && i.backSlot !== null ? { ...i, currentSlot: i.backSlot, backSlot: null, backLeftMin: 0 } : i),
      Math.max(0, comeBackDue - Date.now()))
    return () => clearTimeout(id)
  }, [comeBackDue])
  const backLeft = counting ? info!.backLeftMin - Math.floor(Math.max(0, now - infoAt) / 60_000) : 0

  /** Save link: the picked slot's exact frame from the frame cache, or made back from its preview
   *  (lib/slotlink.ts), once per slot and picture; null frame: this browser hasn't got it. */
  const [found, setFound] = useState<{ slot: number; crc: number; frame: Uint8Array | null } | null>(null)
  const picked = sel === null ? null : slots.find((s) => s.slot === sel) ?? null
  const lookCrc = active && picked?.used ? picked.crc32 : null
  const lookThumb = lookCrc === null ? undefined : thumbs[lookCrc]
  const frameBytes = info?.frameBytes || panel.frameBytes
  useEffect(() => {
    if (sel === null || lookCrc === null) return
    let gone = false
    void findSlotFrame({ crc32: lookCrc, frameBytes }, panel, { preview: lookThumb }).catch(() => null).then((frame) => {
      if (!gone) setFound({ slot: sel, crc: lookCrc, frame })
    })
    return () => { gone = true }
  }, [sel, lookCrc, lookThumb, frameBytes, panel])
  const designCrc = useMemo(() => (design ? crc32(design.frame) : null), [design])

  const pick = (s: GallerySlot) => {
    setSel(s.slot)
    // A slot left empty by a Save link that failed: the link it was being saved with.
    const j = s.used ? undefined : jobs[s.slot]
    setUrl(j ? j.url : s.url)
    // On a phone the editor is below the grid: bring it into view.
    requestAnimationFrame(() => editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }))
  }
  /* The slot a design came from starts picked, as a tap picks it, so with its
   * link: once the list is here, on the same tag, and not Home Assistant's. */
  const landed = useRef(false)
  useEffect(() => {
    if (!saving) landed.current = false
    if (!saving || !saveFrom || landed.current || loading || !info) return
    landed.current = true
    const s = saveFrom.tag === jobTagOf(info) && !(info.homeAssistant && info.haSlot === saveFrom.slot)
      ? slots.find((o) => o.slot === saveFrom.slot) : undefined
    if (s) pick(s)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saving, saveFrom, loading, info, slots])

  if (unsupported) return (
    <Card title="No slots on this firmware" className="mx-auto max-w-lg">
      <Hint>This tag's firmware doesn't have slots. Update it to BirB Tag firmware under Tag Settings → Update the firmware.</Hint>
      <Button className="mt-4" icon={faArrowsRotate} onClick={() => void run('Slots found', refresh)}>Try again</Button>
    </Card>
  )

  if (info && !info.ready) return (
    <Card title="The picture memory isn't ready" icon={faTriangleExclamation} tone="alert" className="mx-auto max-w-lg">
      <Hint className="-mt-2">
        The tag's memory chip for pictures didn't start, so slots can't be filled or shown right now. Restart the tag
        (Tag Settings → This tag → Restart the tag) and try again; if it keeps happening, the chip may be faulty. Pictures
        sent straight to the screen from Create still work.
      </Hint>
      <Button className="mt-4" icon={faArrowsRotate} disabled={busy || painting}
              onClick={() => void run('', refresh)}>Try again</Button>
    </Card>
  )

  const current = sel === null ? null : slots.find((s) => s.slot === sel) ?? null
  const bytes = linkBytes(url)
  const long = bytes > NFC_LINK_MAX
  const used = slots.filter((s) => s.used).length
  /* Placeholders while the first read is on its way: as many as the tag has. */
  const known = info ?? tagInfo
  /** Home Assistant's slot (the last) while its access is on: each picture it
   *  sends is kept there, so it isn't for storing your own. */
  const haSlot = known?.homeAssistant ? known.haSlot : null
  /** Saving Create's picture to this slot: its link, then Save or Replace -- nothing else. */
  const savingHere = saving && !!design && !!current && current.slot !== haSlot
  const tiles = loading && !slots.length
    ? Array.from({ length: known?.ready ? known.slotCount : 0 }, (_, i) => ({ slot: i, used: false } as GallerySlot)) : slots
  /** The options of the stored slot picked, not while saving to it. */
  const so = info?.canSlotOptions && opts && current?.used && !savingHere ? opts.slots[current.slot] ?? null : null
  /** Stored slots in auto-cycle; null when the tag has no slot options. */
  const inCycle = info?.canSlotOptions && opts ? slots.filter((s) => s.used && !opts.slots[s.slot]?.out).length : null
  const held = busy || painting || linking || keeping
  const saveOpts = (slot: number, next: SlotOpts, done: string) => void run('', async () => {
    setOpts(await link.galleryOpts({ slot, opts: next }, info!.slotCount))
    return done
  })
  /** The picked stored slot's frame for Save link: Create's picture when it
   *  is the one, else what was found; undefined while looking, null when
   *  this browser hasn't got it. */
  const slotFrame = !current?.used ? null
    : design && designCrc === current.crc32 && design.frame.length === frameBytes ? design.frame
      : found && found.slot === current.slot && found.crc === current.crc32 ? found.frame : undefined
  /** This slot is empty after a Save link that failed: its picture to put back. */
  const keptHere = current && !current.used ? jobs[current.slot] ?? null : null
  const jobTag = jobTagOf(info)
  /** Keep a slot's Save link job (null: forget it), here and in IndexedDB --
   *  with its frame in the frame cache too, before its WRITE_START. */
  const keepJob = (slot: number) => async (job: SlotLinkJob | null) => {
    setJobs((m) => {
      if (!job && !(slot in m)) return m
      const next = { ...m }
      if (job) next[slot] = job
      else delete next[slot]
      return next
    })
    if (job) await Promise.all([jobTag ? putLinkJob(jobTag, job) : null, putFrame(job.frame)])
    else if (jobTag) await dropLinkJob(jobTag, slot)
  }
  /** Save link: the slot's own frame (and live layout) stored again with the
   *  link in the field; on screen, the NFC chip gets it now too. */
  const saveLink = (slot: number, frame: Uint8Array) => {
    // A job puts its picture back only into a slot the list shows empty (the
    // restore asked for), never into one emptied elsewhere since it was read.
    const kept = slots.find((s) => s.slot === slot)?.used === false ? jobs[slot] ?? null : null
    setLinking(true)
    void run('', async () => {
      try {
        const r = await saveSlotLink(link, { slot, frame, url, kept, onScreen: info?.currentSlot === slot, keep: keepJob(slot) })
        await refresh().catch(() => {})                // saved and checked: a read that fails now changes nothing
        return !url ? 'Link removed' : r.nfc === 'failed' ? 'Link saved. The chip updates when the slot is next shown.' : 'Link saved'
      } catch (e) {
        await refresh().catch(() => {})                // the slot as it is now, if the link allows
        throw e
      }
    }).finally(() => setLinking(false))
  }
  /** Edit design: this slot's design, if it's still what this browser has,
   *  and it's still this session's once it has been read. */
  const editDesign = (s: GallerySlot) => {
    setKeeping(true)
    void runLocal('', async () => {
      const text = jobTag ? await readDesign(jobTag, s.slot, s.crc32) : null
      if (over.current) return
      if (text === null) {
        if (jobTag) setDesigns(await keptDesigns(jobTag))
        throw new Error("This browser doesn't have its design any more.")
      }
      onEditDesign?.({ text, from: { tag: jobTag!, slot: s.slot } })
    }).finally(() => setKeeping(false))
  }
  /** Each key this tag's designs can be kept by. */
  const keptKeys = () => designTags(info?.chipId, link.getState().tag?.id)
  /** This slot's design goes, under each of them. */
  const dropKept = (slot: number, keys = keptKeys()) => Promise.all(keys.map((t) => dropDesign(t, slot)))

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
      <div>
        <div className="mb-5 flex items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-[32px] font-black leading-none tracking-tight">Slots</h2>
            <p className="mt-1.5 flex flex-wrap items-center gap-2 text-[13px] text-muted">
              {info ? (
                <>
                  <span className="font-mono tabular-nums">{pad2(used)}/{pad2(info.slotCount)} filled</span>
                  {/* Filled-slot meter: one block per slot. */}
                  <span className="flex gap-[2px]">
                    {slots.map((s) => <span key={s.slot} className={cx('h-2 w-1.5', s.used ? 'bg-ink' : 'bg-ink/15')} />)}
                  </span>
                </>
              ) : loading ? (online ? 'Reading the tag…' : 'Not connected: Refresh reads the slots once the tag is back.') : ''}
            </p>
          </div>
          <Button size="sm" variant="soft" icon={faArrowsRotate} disabled={busy || painting}
                  onClick={() => void run('Slots re-read', refresh)}>Refresh</Button>
        </div>

        {saving && design && (
          <div className="mb-4 flex items-center gap-3 rounded-block border-2 border-ink bg-card p-3 shadow-hard" role="status">
            {savingPng && (
              <img src={savingPng} alt="" className="max-h-14 w-auto shrink-0 border border-ink/20 bg-white [image-rendering:pixelated]"
                   style={{ aspectRatio: `${width} / ${height}` }} />
            )}
            <p className="min-w-0 flex-1 font-display text-[15px] font-bold leading-snug">Pick a slot for your picture</p>
            <Button size="sm" variant="ghost" onClick={() => { setSel(null); onSaveDone?.() }}>Cancel</Button>
          </div>
        )}

        {!saving && !loading && slots.length > 0 && used === 0 && (
          <p className="mb-3 text-[13px] text-muted">No pictures stored yet. Pick a slot to save one.</p>
        )}

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
          {tiles.map((s) => {
            const onScreen = info?.currentSlot === s.slot
            const on = sel === s.slot
            return (
              <button
                key={s.slot} type="button" onClick={() => !loading && pick(s)} aria-pressed={on}
                className={cx(
                  'group relative rounded-block border-2 bg-card p-2 text-left transition',
                  on ? '-translate-x-0.5 -translate-y-0.5 border-ink shadow-red-lg'
                    : 'border-line hover:-translate-y-0.5 hover:border-ink/50 hover:shadow-block',
                  loading && 'animate-pulse',
                )}
              >
                <div className="relative overflow-hidden rounded-[2px] border border-ink/10 bg-white" style={{ aspectRatio: `${width} / ${height}` }}>
                  {s.used && thumbs[s.crc32]
                    ? <img src={thumbs[s.crc32]} alt="" className="absolute inset-0 h-full w-full object-contain [image-rendering:pixelated]" />
                    : <div className={cx('absolute inset-0 grid place-items-center font-display text-[12px] font-semibold',
                        s.used ? 'bg-[#f4f1ea] text-[#6b665c]' : 'bg-[repeating-linear-gradient(135deg,#f3f0e8_0_6px,#fbfaf6_6px_12px)] text-[#9a958a]')}>
                        {s.used ? 'No preview here' : <Icon icon={faPlus} className="text-[18px] opacity-60 transition group-hover:scale-125 group-hover:opacity-100" />}
                      </div>}
                  {onScreen && <Badge tone="sun" className="absolute left-1.5 top-1.5 border border-[#141311]">On screen</Badge>}
                  {info?.backSlot === s.slot && backLeft > 0 && <Badge tone="ink" className="absolute bottom-1.5 left-1.5">Back in {spanText(backLeft)}</Badge>}
                  {s.live && <Badge tone="accent" className="absolute bottom-1.5 right-1.5">Live</Badge>}
                  {!s.used && jobs[s.slot] && <Badge tone="accent" className="absolute bottom-1.5 left-1.5">Not saved</Badge>}
                  {s.slot === haSlot && (
                    <Badge className="absolute right-1.5 top-1.5">
                      <Icon icon={faHouseSignal} className="mr-1 text-[10px] text-[#18bcf2]" />HA
                    </Badge>
                  )}
                </div>
                <div className="flex items-center justify-between px-0.5 pb-0.5 pt-2">
                  <span className={cx('font-display text-[18px] font-black leading-none tabular-nums', !s.used && 'text-muted')}>{pad2(s.slot + 1)}</span>
                  <span className="flex items-center gap-1.5">
                    {/* The link the slot really has: one stored over 80 bytes reads back
                        empty, with its flag still set, and isn't used. */}
                    {s.url && <Icon icon={faLink} className="text-[11px] text-accent" />}
                    <span className={cx('h-2 w-2', s.used ? 'bg-ink' : 'border border-ink/30')} />
                  </span>
                </div>
              </button>
            )
          })}
        </div>
      </div>

      <div ref={editorRef} className="space-y-5 lg:sticky lg:top-24">
        {current ? (
          <Card eyebrow={current.used ? `Slot ${pad2(current.slot + 1)}` : 'Empty slot'}
                title={savingHere ? `Save to slot ${current.slot + 1}` : current.used ? 'Edit slot' : `Fill slot ${current.slot + 1}`}
                tone="strong" className="animate-[birb-in_0.2s_ease-out]">
            <div className="space-y-4">
              {!savingHere && <Button variant="accent" block icon={faPaperPlane} disabled={held || showing || !current.used}
                      onClick={() => {
                        setShowing(true)
                        void run('', async () => {
                          await link.galleryShow(current.slot)
                          // The tag is deaf while it repaints, so don't re-read it now:
                          // record what we asked for and announce the wait instead.
                          setInfo((i) => i && { ...i, currentSlot: current.slot, backSlot: null, backLeftMin: 0 })
                          onPaint(`Drawing slot ${current.slot + 1}…`)
                          return `Slot ${current.slot + 1} is on its way.`
                        }).finally(() => setShowing(false))
                      }}>
                {showing ? 'Waiting for the tag…' : 'Show on tag'}
              </Button>}
              {!savingHere && current.used && current.slot !== haSlot && designs && (offersDesign(designs, current)
                ? <Button block icon={faPen} disabled={linking || keeping} onClick={() => editDesign(current)}>Edit design</Button>
                : <Hint className="-mt-2">This browser doesn't have its design.</Hint>)}

              {current.slot === haSlot ? (
                <Hint>
                  <Icon icon={faHouseSignal} className="mr-1.5 text-[12px] text-[#18bcf2]" />
                  Slot {current.slot + 1} is Home Assistant's: each picture it sends is kept here, so the tag's button
                  brings it back. To use it for your own pictures, turn Home Assistant off under Tag Settings.
                </Hint>
              ) : <>
              <Field label="Tap-to-open link"
                     value={<span className={long ? 'font-bold text-accent' : undefined}>{bytes}/{NFC_LINK_MAX}</span>}>
                <Input type="url" value={url} placeholder="https://… (optional)"
                       onChange={(e) => setUrl(e.target.value)} aria-invalid={long} />
              </Field>
              {long && (
                <Hint tone="err" className="-mt-2">
                  That link is {bytes} bytes; a slot keeps at most {NFC_LINK_MAX}. Try a shorter address, or a link shortener.
                </Hint>
              )}
              {current.hasUrl && !current.url && !url && (
                <Hint tone="warn" className="-mt-2">
                  This slot's link was longer than this firmware keeps (80 bytes), so it isn't used any more. Enter it
                  again, shorter, and save the slot.
                </Hint>
              )}
              <Hint className="-mt-2">Written to the tag's NFC chip whenever this slot is on screen.</Hint>

              {!savingHere && current.used && url !== current.url && (
                <>
                  <Button variant="primary" block icon={faLink} disabled={held || long || !slotFrame}
                          onClick={() => slotFrame && saveLink(current.slot, slotFrame)}>
                    Save link
                  </Button>
                  {slotFrame === null && <Hint className="-mt-2">Can't save the link from here. Save the picture again from Create.</Hint>}
                </>
              )}
              {!savingHere && keptHere && (
                <>
                  <Button variant="primary" block icon={faLink} disabled={held || long}
                          onClick={() => saveLink(keptHere.slot, keptHere.frame)}>
                    Save link
                  </Button>
                  <Hint tone="warn" className="-mt-2">Its picture didn't save. Save link puts it back.</Hint>
                </>
              )}

              {design ? (
                <>
                  <Button variant={savingHere ? 'accent' : 'primary'} block icon={faFloppyDisk}
                          disabled={held || long || !!design.liveError || (!!design.live && (info?.rev ?? 0) < 2)}
                          onClick={() => {
                            setKeeping(true)
                            // Now, as what's in the editor may change while the link comes back: it's of this very frame.
                            const taken = io?.current?.text() ?? null
                            void run('', async () => {
                              const made = await taken
                              await link.galleryStore(current.slot, design.frame, url, design.live ?? undefined)
                              await keepJob(current.slot)(null)     // another picture there: none to put back
                              const crc = crc32(design.frame), png = design.preview()
                              if (png) await putPreview(crc, png)
                              await putFrame(design.frame)          // Save link stores it again from this
                              const kept = !!jobTag && !!made && await keepDesign(jobTag, current.slot, crc, made.text, !!design.live)
                              if (!kept) await dropKept(current.slot)   // the one it had isn't of this picture
                              onSaveDone?.()
                              await refresh()
                              return `Saved to slot ${current.slot + 1}${!kept ? ". Its design wasn't kept in this browser." : made?.changed ? `. Its design was kept with ${made.changed} images.` : ''}`
                            }).finally(() => setKeeping(false))
                          }}>
                    {savingHere ? (current.used ? `Replace slot ${current.slot + 1}` : 'Save here')
                      : current.used ? 'Replace with current picture' : 'Save current picture here'}
                  </Button>
                  {design.liveError && <Hint tone="err" className="-mt-2">Can't save the live text: {design.liveError}</Hint>}
                  {design.note && <Hint className="-mt-2">{design.note}</Hint>}
                  {design.live && (
                    <Hint className="-mt-2">
                      {(info?.rev ?? 0) >= 2
                        ? 'The picture has live text: the tag fills it in whenever this slot is on screen, and keeps it up to date.'
                        : "The picture has live text, which this tag's firmware can't store. Update the firmware first."}
                    </Hint>
                  )}
                </>
              ) : (
                <Button variant="primary" block icon={faWandMagicSparkles} onClick={onGoCreate}>Make a picture first</Button>
              )}
              </>}

              {so && <SlotOptions slot={current.slot} o={so} slots={slots} cycleOn={(known?.cycleMin ?? 0) > 0}
                                  comeBack={!!info?.canComeBack} disabled={held} onSave={saveOpts} />}

              {savingHere && (
                <Button variant="ghost" size="sm" block onClick={() => { setSel(null); onSaveDone?.() }}>Cancel</Button>
              )}
              {current.used && !savingHere && (
                <ConfirmButton variant="danger" size="sm" block icon={faTrashCan} disabled={held}
                               onConfirm={() => void run(`Slot ${current.slot + 1} cleared`, async () => {
                                 const keys = keptKeys()            // now: a Disconnect during the erase takes its device
                                 await eraseThenForget(() => link.galleryErase(current.slot), () => dropKept(current.slot, keys))
                                 await keepJob(current.slot)(null)  // cleared on purpose: nothing to put back
                                 await refresh()
                               })}>
                  Clear this slot
                </ConfirmButton>
              )}
            </div>
          </Card>
        ) : (
          <Card>
            <p className="font-display text-[20px] font-extrabold tracking-tight">Pick a slot</p>
            <Hint className="mt-1">Saving costs no refresh, so filling slots is quick.</Hint>
          </Card>
        )}

        <CycleCard info={known} busy={busy} painting={painting} run={run} used={used} inCycle={inCycle} online={online} onChanged={() => refresh()} />

      </div>
    </div>
  )
}

/**
 * Auto-cycle (INFO rev 5): the tag shows its next stored picture every so
 * often, each a full refresh. With INFO features bit3 it can stop by itself
 * ("Stop after"); changing the period alone keeps that limit (CYCLE_KEEP).
 */
function CycleCard({ info, busy, painting, run, used, inCycle, online, onChanged }: {
  info: GalleryInfo | null; busy: boolean; painting: boolean; run: Run; used: number
  /** Stored slots in auto-cycle; null when the tag has no slot options. */
  inCycle: number | null
  online: boolean
  onChanged: () => Promise<void>
}) {
  const current = info?.cycleMin ?? 0
  const limits = !!info?.canSmartPower
  const stopH = limits ? info!.cycleStopH : 0
  /* When this INFO came: its minutes left count down from then, a tick every 30 s. */
  const [seen, setSeen] = useState<{ info: GalleryInfo | null; at: number } | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const running = limits && current > 0 && stopH > 0 && (info?.cycleLeftMin ?? 0) > 0
  useEffect(() => {
    const id = setTimeout(() => { const t = Date.now(); setSeen({ info, at: t }); setNow(t) }, 0)
    return () => clearTimeout(id)
  }, [info])
  useEffect(() => {
    if (!running) return
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [running])
  const since = seen && seen.info === info ? Math.max(0, now - seen.at) : 0
  const leftMin = running ? info!.cycleLeftMin - Math.floor(since / 60_000) : 0
  /* The time is up: the tag turns it off about now. Read INFO again, once for
   * this INFO, when the link is free. */
  const over = running && leftMin <= 0
  const asked = useRef<GalleryInfo | null>(null)
  useEffect(() => {
    if (!over || !online || busy || painting || asked.current === info) return
    asked.current = info
    void onChanged().catch(() => {})                      // the next Refresh tries again
  }, [over, online, busy, painting, info, onChanged])
  const stops = STOPS.some((o) => o.v === stopH) ? STOPS : [...STOPS, { v: stopH, label: spanText(stopH * 60) }]
  const why = !info ? (online ? 'Reading the tag…' : 'Not connected: Refresh reads the tag once it\'s back.')
    : !info.canCycle ? "This tag's firmware can't do this: update it to 0.29 or later."
      : painting ? 'The tag is repainting.' : null
  /* The period alone keeps the time limit as it is (CYCLE_KEEP). */
  const set = (minutes: number) => void run('', async () => {
    const got = await link.galleryCycle(minutes, CYCLE_KEEP)
    await onChanged()
    return got.minutes ? `The tag now shows its next picture ${CYCLES.find((c) => c.v === got.minutes)?.label.toLowerCase() ?? `every ${got.minutes} min`}.` : 'Auto-cycle is off.'
  })
  const setStop = (h: number) => void run('', async () => {
    const got = await link.galleryCycle(current, h)
    await onChanged()
    return got.stopH ? `Auto-cycle stops by itself in ${spanText(got.leftMin || got.stopH * 60)}.` : 'Auto-cycle runs until you turn it off.'
  })
  const perDay = current ? Math.round(1440 / current) : 0
  return (
    <Card title="Cycle through slots" icon={faRotate}>
      <Field label="Show the next picture">
        <Select value={CYCLES.some((c) => c.v === current) ? current : 0} disabled={busy || why !== null}
                onChange={(e) => set(Number(e.target.value))}>
          {CYCLES.map((c) => <option key={c.v} value={c.v}>{c.label}</option>)}
        </Select>
      </Field>
      {limits && (
        <Field label="Stop after" value={over ? 'stopping…' : running ? `stops in ${spanText(leftMin)}` : undefined} className="mt-3">
          <Select value={stopH} disabled={busy || why !== null || current === 0} onChange={(e) => setStop(Number(e.target.value))}>
            {stops.map((o) => <option key={o.v} value={o.v}>{o.label}</option>)}
          </Select>
        </Field>
      )}
      <Hint className="mt-3">
        {current ? (
          <><strong className="text-accent">Uses more battery:</strong> every change is a full 20–60 s refresh — {perDay} a
            day. An hour or longer is kindest to the batteries.</>
        ) : 'Off: pictures change only with the button or from here.'}
        {' '}It waits while a phone is connected{inCycle !== null ? (inCycle < 2 ? ', and needs two or more slots in it' : '')
          : used < 2 ? ', and needs two or more filled slots' : ''}.
        {limits && ' While it sleeps (Smart Power) it pauses — unless it has a time limit, which keeps the tag awake until it stops.'}
      </Hint>
      {why && <p className="mt-2 text-[12px] text-muted">{why}</p>}
    </Card>
  )
}

/** The options of a list, with a stored value not in it added as it is. */
const withValue = (list: { v: number; label: string }[], v: number) => (list.some((t) => t.v === v) ? list : [...list, { v, label: spanText(v) }])

/**
 * A stored slot's options (gallery sub OPTS): in auto-cycle or left out (a
 * press still brings it up), its own time on screen, and where a press goes.
 * With `comeBack` (INFO features bit6) and another slot picked, Come back
 * after; without it, a time a left-out slot has is sent back as read and said
 * in the hint. Each change goes to the tag at once; the NFC tap byte is kept.
 */
function SlotOptions({ slot, o, slots, cycleOn, comeBack, disabled, onSave }: {
  slot: number; o: SlotOpts; slots: GallerySlot[]
  /** Auto-cycle is on: only then does a slot's own time on screen count. */
  cycleOn: boolean
  /** The tag takes a come-back time. */
  comeBack: boolean
  disabled: boolean
  onSave: (slot: number, next: SlotOpts, done: string) => void
}) {
  const n = slot + 1
  /* Every other stored slot; a target since emptied stays listed as it is. */
  const targets = slots.filter((s) => s.slot !== slot && (s.used || s.slot === o.press))
  const label = (list: { v: number; label: string }[], t: number) => list.find((x) => x.v === t)?.label.toLowerCase() ?? spanText(t)
  const picked = o.press !== SLOT_NEXT
  const oldHint = comeBack ? null : o.out && o.timeMin > 0 ? `Goes back after ${spanText(o.timeMin)} on this firmware. Update to 0.45.`
    : picked ? 'Come back after needs firmware 0.45.' : null
  return (
    <div className="space-y-3 border-t border-line pt-4">
      <Switch checked={!o.out} disabled={disabled} label="In auto-cycle" hint={o.out ? 'A press still brings it up.' : undefined}
              onChange={(v) => onSave(slot, { ...o, out: !v, timeMin: 0 }, v ? `Slot ${n} is in auto-cycle.` : `Slot ${n} is left out of auto-cycle.`)} />
      {!o.out && (
        <>
          <Field label="Time on screen">
            <Select value={o.timeMin} disabled={disabled}
                    onChange={(e) => {
                      const t = Number(e.target.value)
                      onSave(slot, { ...o, timeMin: t }, t ? `Slot ${n} stays ${label(CYCLE_TIMES, t)} in auto-cycle.` : `Slot ${n} takes the shared time.`)
                    }}>
              {withValue(CYCLE_TIMES, o.timeMin).map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}
            </Select>
          </Field>
          {!cycleOn && <Hint className="-mt-1">Only while auto-cycle is on.</Hint>}
        </>
      )}
      <Field label="A press goes to">
        <Select value={o.press} disabled={disabled}
                onChange={(e) => {
                  const t = Number(e.target.value)
                  onSave(slot, { ...o, press: t, backMin: t === SLOT_NEXT ? 0 : o.backMin },
                    t === SLOT_NEXT ? `A press on slot ${n} shows the next slot.` : `A press on slot ${n} shows slot ${t + 1}.`)
                }}>
          <option value={SLOT_NEXT}>Next slot</option>
          {targets.map((s) => <option key={s.slot} value={s.slot}>Slot {s.slot + 1}{s.used ? '' : ' (empty)'}</option>)}
        </Select>
      </Field>
      {picked && comeBack && (
        <Field label="Come back after">
          <Select value={o.backMin} disabled={disabled}
                  onChange={(e) => {
                    const t = Number(e.target.value)
                    onSave(slot, { ...o, backMin: t }, t ? `Slot ${n} comes back after ${label(COME_BACK, t)}.` : `Slot ${o.press + 1} stays.`)
                  }}>
            {withValue(COME_BACK, o.backMin).map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}
          </Select>
        </Field>
      )}
      {oldHint && <Hint className="-mt-1">{oldHint}</Hint>}
    </div>
  )
}

