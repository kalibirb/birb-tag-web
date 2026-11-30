/**
 * Save link (Slots): a stored slot's NFC link changed without the picture
 * being made again.
 *
 * No command changes only a slot's link: it rides on WRITE_START's tail
 * (live-spec 2.15), which erases the slot's header unit (its live layout, and
 * on the 2.66" and 2.9" the frame's tail), and the slot reads empty until
 * WRITE_END takes the whole frame again under the CRC-32 WRITE_START named.
 * So the slot is stored again: the very frame it holds (findSlotFrame), its
 * live layout as READ_LIVE reads it back, and the new link. Its slot options
 * are NVM3's, not the slot's, and stay.
 *
 * The check that the slot holds that frame, the live layout's read and
 * WRITE_START are one transaction (OdLink.galleryStoreIf), and so is the
 * LIST after WRITE_END: a Replace or a Clear pressed meanwhile goes before or
 * after the lot.
 *
 * A store that fails partway leaves the slot empty. It is tried once more;
 * failing again, the bytes stay (SlotLinkError.job, and `keep`: in IndexedDB,
 * written before WRITE_START so a reload still has them) for the next Save link.
 */
import { crc32, type GallerySlot } from './protocol.ts'
import { validateLayout } from './live.ts'
import { PANELS, type Panel } from './panel.ts'
import { getFrame, putFrame } from './cache.ts'
import { frameFromPreview, type FrameWant, type Pixels } from './slotframe.ts'
import type { OdLink } from './transport.ts'

/** What Save link needs of the transport: OdLink's own calls. */
export type SlotLinkTransport = Pick<OdLink, 'gallerySlot' | 'galleryStoreIf' | 'galleryInfo' | 'writeNfcUrl'>

/** A slot's picture while its link is saved: what puts it back. */
export interface SlotLinkJob {
  slot: number
  frame: Uint8Array
  /** Its live layout as READ_LIVE gave it; null for a plain slot. */
  live: Uint8Array | null
  /** The link it was being saved with. */
  url: string
}

/** The store failed, twice: the slot is (or may be) empty, and `job` puts it back. */
export class SlotLinkError extends Error {
  readonly job: SlotLinkJob
  constructor(message: string, job: SlotLinkJob) {
    super(message)
    this.name = 'SlotLinkError'
    this.job = job
  }
}

/** The check said no, before WRITE_START: nothing to try again. */
class Refused extends Error {}

export interface SlotLinkResult {
  /** The slot as LIST reads it after the store. */
  slot: GallerySlot
  /** The NFC chip: written with the new link (the slot is on screen), that
   *  write failed (the chip takes it when the slot is next shown), or left
   *  as it is (not on screen, or the link removed: the firmware leaves the
   *  chip too when it shows a slot without one). */
  nfc: 'written' | 'failed' | 'untouched'
}

/** The widest live box on any panel: a layout read back is only checked for
 *  sense here -- the tag took it once. */
const LIVE_WIDEST = Math.max(...PANELS.map((p) => p.liveMaxWidth))

/**
 * Store `frame` in `slot` again with `url` (empty: no link). The slot must
 * hold that frame, by LIST's CRC, when the store starts -- or be empty with
 * `kept` the job of a failed store of it. A live layout that won't read back
 * stops it before WRITE_START. `keep` is told the job just before
 * WRITE_START, and null once nothing needs putting back. `onScreen`: the page
 * thinks the slot is on screen, for when INFO can't say afterwards.
 */
export async function saveSlotLink(t: SlotLinkTransport, a: {
  slot: number; frame: Uint8Array; url: string; kept?: SlotLinkJob | null; onScreen?: boolean
  keep?: (job: SlotLinkJob | null) => Promise<void>
}): Promise<SlotLinkResult> {
  const { slot, frame, url } = a
  const n = slot + 1
  const want = crc32(frame)
  const keep = async (job: SlotLinkJob | null) => { try { await a.keep?.(job) } catch { /* best effort */ } }
  /** The job, once a check has passed: a WRITE_START may have gone. */
  const made: { job: SlotLinkJob | null } = { job: null }

  /* Run inside the store's transaction, on what the slot holds then. */
  const check = (kept: SlotLinkJob | null) => async (now: GallerySlot | null, readLive: () => Promise<Uint8Array | null>) => {
    if (!now) throw new Refused(`This tag has no slot ${n}.`)
    let live: Uint8Array | null = null
    if (now.used) {
      if (now.crc32 !== want) throw new Refused(`Slot ${n} holds another picture now.`)
      if (now.live) {
        live = await readLive().catch(() => null)
        if (!live || validateLayout(live, LIVE_WIDEST)) throw new Refused(`Slot ${n}'s live text didn't read back, so nothing was changed.`)
      }
    } else if (kept && kept.slot === slot && crc32(kept.frame) === want) {
      live = kept.live                        // a store of it that failed: its own bytes back
    } else {
      throw new Refused(`Slot ${n} is empty now.`)
    }
    made.job = { slot, frame, live, url }
    await keep(made.job)                      // before WRITE_START: a reload still finds it
    return live
  }
  const store = (kept: SlotLinkJob | null) => t.galleryStoreIf(slot, frame, url, check(kept))

  let after: GallerySlot | null
  try {
    after = await store(a.kept ?? null)
  } catch (e1) {
    if (e1 instanceof Refused) throw e1
    try {
      after = await store(made.job ?? a.kept ?? null)
    } catch (e) {
      // A picture there -- its own, refused before WRITE_START, say, or one
      // stored since: only the link wasn't saved, and there's nothing to put back.
      const now = await t.gallerySlot(slot).catch(() => null)
      if (now?.used || !made.job) {
        if (now?.used) await keep(null)
        throw e
      }
      throw new SlotLinkError(now
        ? `Slot ${n} is empty now: Save link puts its picture back.`
        : `Slot ${n} may be empty now: Save link puts its picture back.`, made.job)
    }
  }
  const job = made.job!

  // As LIST read it in the store's own transaction; again, if that read failed.
  const got = after ?? await t.gallerySlot(slot)
  if (!got?.used) throw new SlotLinkError(`Slot ${n} is empty now: Save link puts its picture back.`, job)
  await keep(null)                            // a picture there: nothing to put back
  if (got.crc32 !== want || got.url !== url || got.live !== !!job.live) throw new Error(`Slot ${n} didn't keep the new link. Try again.`)

  /* On screen now: the chip gets the link now too, as the tag writes it when
   * it shows the slot (the same URI record), so a tap works without a
   * repaint. INFO says what is on screen as it stands. */
  let nfc: SlotLinkResult['nfc'] = 'untouched'
  if (url) {
    const info = await t.galleryInfo().catch(() => null)
    if (info ? info.currentSlot === slot : !!a.onScreen) {
      nfc = await t.writeNfcUrl(url).then(() => 'written' as const, () => 'failed' as const)
    }
  }
  return { slot: got, nfc }
}

/**
 * The jobs still wanted, as the slot list reads now: one whose slot holds
 * another picture goes, and so does one whose slot holds its picture with
 * its link -- stored after all. Its own picture with another link is a list
 * read from before its WRITE_START, or a store that never began: kept, and
 * Slots offers it only while the slot is empty.
 */
export function jobsWanted<J extends Pick<SlotLinkJob, 'slot' | 'frame' | 'url'>>(jobs: Record<number, J>, list: GallerySlot[]): Record<number, J> {
  const out: Record<number, J> = {}
  for (const j of Object.values(jobs)) {
    const s = list.find((x) => x.slot === j.slot)
    if (s?.used && (s.crc32 !== crc32(j.frame) || s.url === j.url)) continue
    out[j.slot] = j
  }
  return out
}

/** Where a slot's frame can come from, besides the frame cache. */
export interface FrameSources {
  /** Create's picture as it is now. */
  design?: Uint8Array | null
  /** The slot's preview (lib/cache.ts), a PNG data URL. */
  preview?: string | null
}

/**
 * A stored slot's exact frame, from what this browser has, or null:
 * Create's picture when its CRC is the slot's, the frame cache, else the
 * preview made back into it -- which is kept in the frame cache then.
 * Whatever it comes from, its CRC-32 and length are the slot's.
 */
export async function findSlotFrame(want: FrameWant, panel: Panel, src: FrameSources): Promise<Uint8Array | null> {
  const design = src.design
  if (design && design.length === want.frameBytes && crc32(design) === want.crc32) return design
  const cached = await getFrame(want.crc32, want.frameBytes)
  if (cached) return cached
  const px = src.preview ? await decodePng(src.preview) : null
  const made = px ? frameFromPreview(px, want, panel) : null
  if (made) await putFrame(made)
  return made
}

/** A PNG data URL's pixels as they are in the file -- no colour management,
 *  no premultiplying -- or null. Decoded from the URL itself: the site's
 *  CSP lets fetch() reach only its own origin. */
export async function decodePng(dataUrl: string): Promise<Pixels | null> {
  try {
    const m = /^data:image\/png;base64,(.*)$/.exec(dataUrl)
    if (!m) return null
    const bin = atob(m[1])
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
    try {
      const c = document.createElement('canvas')
      c.width = bmp.width; c.height = bmp.height
      const g = c.getContext('2d', { willReadFrequently: true })
      if (!g) return null
      g.drawImage(bmp, 0, 0)
      return g.getImageData(0, 0, bmp.width, bmp.height)
    } finally { bmp.close() }
  } catch { return null }
}
