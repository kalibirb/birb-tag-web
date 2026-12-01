/**
 * The pictures on a tag turned half a turn, when its way up changes by 180
 * degrees (Tag Settings, Which way up). The tag keeps finished frames and
 * never turns them, so each slot this browser has the frame of is stored
 * again turned, with its link, and its live layout's rot turned too (its
 * boxes are in view coordinates and stay). Slot options are NVM3's and stay.
 * A frame this browser doesn't have is read back from the tag (READ_SLOT,
 * firmware 0.53); an older tag leaves it as it is.
 *
 * As Save link does (lib/slotlink.ts), the check that the slot still holds
 * that frame, the live layout's read and WRITE_START are one transaction. A
 * store that fails partway is tried once more; failing again, `keep` gets the
 * job, so Slots can put the picture back.
 */
import { crc32, type GallerySlot } from './protocol.ts'
import { validateLayout, type Rot } from './live.ts'
import { PANELS, type Orientation, type Panel } from './panel.ts'
import { findSlotFrame, type SlotLinkJob } from './slotlink.ts'
import { getPreview, putFrame, putLinkJob, putPreview } from './cache.ts'
import { designTag, keepDesign, readDesign } from './slotdesign.ts'
import { frameToDataUrl } from '../sim/render.ts'
import type { OdLink } from './transport.ts'

export type SlotTurnTransport = Pick<OdLink, 'galleryList' | 'gallerySlot' | 'galleryStoreIf' | 'galleryInfo' | 'galleryShow' | 'galleryReadSlot'>

/** A change of way up that is half a turn: 0 and 2, or 1 and 3. */
export const isHalfTurn = (from: Rot, to: Rot): boolean => (from ^ to) === 2

/** A native frame half a turn round: pixel i of n goes to n-1-i (rows have
 *  no padding), so the bytes go in reverse and so do the four 2-bit pixels
 *  in each. */
export function turnFrame(frame: Uint8Array): Uint8Array {
  const out = new Uint8Array(frame.length)
  for (let i = 0, j = frame.length - 1; i < frame.length; i++, j--) {
    const b = frame[i]
    out[j] = ((b & 0x03) << 6) | ((b & 0x0c) << 2) | ((b & 0x30) >> 2) | ((b & 0xc0) >> 6)
  }
  return out
}

/** A live layout for the other way up: its rot byte (byte 1) half a turn on. */
export function turnLive(live: Uint8Array): Uint8Array {
  const out = live.slice()
  out[1] ^= 2
  return out
}

const LIVE_WIDEST = Math.max(...PANELS.map((p) => p.liveMaxWidth))

class Refused extends Error {}

export interface SlotTurnResult {
  /** Slots stored turned. */
  turned: number[]
  /** Slots whose frame this browser doesn't have: left as they are. */
  missing: number[]
  /** Slots that didn't turn, and why. */
  failed: { slot: number; error: string }[]
}

/**
 * Turn every used slot whose frame `frameOf` finds. `onTurned` hears each
 * slot stored turned (to keep its frame, preview and design under the new
 * CRC); `keep` gets the job of a store that failed twice. The slot on
 * screen is shown again, so the tag repaints it.
 */
export async function turnSlots(t: SlotTurnTransport, a: {
  slotCount: number
  frameOf: (s: GallerySlot) => Promise<Uint8Array | null>
  onTurned?: (s: GallerySlot, from: Uint8Array, to: Uint8Array) => Promise<void>
  keep?: (job: SlotLinkJob) => Promise<void>
}): Promise<SlotTurnResult> {
  const out: SlotTurnResult = { turned: [], missing: [], failed: [] }
  const shown = (await t.galleryInfo().catch(() => null))?.currentSlot ?? null
  const list = await t.galleryList(a.slotCount)
  for (const s of list.filter((x) => x.used)) {
    const n = s.slot + 1
    const from = await a.frameOf(s).catch(() => null)
    if (!from || crc32(from) !== s.crc32) { out.missing.push(s.slot); continue }
    const to = turnFrame(from)
    /** Set once a check has passed: a WRITE_START may have gone. */
    const made: { job: SlotLinkJob | null } = { job: null }
    const check = (again: boolean) => async (now: GallerySlot | null, readLive: () => Promise<Uint8Array | null>) => {
      let live: Uint8Array | null = null
      if (now?.used && now.crc32 === s.crc32) {
        if (now.live) {
          const l = await readLive().catch(() => null)
          if (!l || validateLayout(l, LIVE_WIDEST)) throw new Refused(`Slot ${n}'s live text didn't read back.`)
          live = turnLive(l)
        }
      } else if (again && made.job && !now?.used) {
        live = made.job.live                  // the first try left it empty: its own bytes back
      } else {
        throw new Refused(`Slot ${n} holds another picture now.`)
      }
      made.job = { slot: s.slot, frame: to, live, url: s.url }
      return live
    }
    try {
      let got: GallerySlot | null
      try {
        got = await t.galleryStoreIf(s.slot, to, s.url, check(false))
      } catch (e) {
        if (e instanceof Refused || !made.job) throw e
        // It may have gone through after all.
        const now = await t.gallerySlot(s.slot).catch(() => null)
        got = now?.used && now.crc32 === crc32(to) ? now : await t.galleryStoreIf(s.slot, to, s.url, check(true))
      }
      if (got && got.crc32 !== crc32(to)) throw new Error(`Slot ${n} didn't keep it.`)
      out.turned.push(s.slot)
      await a.onTurned?.(s, from, to).catch(() => { /* the picture is turned; only this browser's copy isn't */ })
    } catch (e) {
      const job = made.job
      if (job && !(e instanceof Refused)) await a.keep?.(job).catch(() => {})
      out.failed.push({ slot: s.slot, error: (e as Error).message })
    }
  }
  if (shown !== null && out.turned.includes(shown)) await t.galleryShow(shown)
  return out
}

/** turnSlots with this browser's copies: each frame from its caches
 *  (findSlotFrame), else read back from the tag, and each slot turned keeps
 *  its frame, preview and kept design under the new CRC. `orientation`: the
 *  way up it's turned to, for a preview this browser didn't have. The tag's
 *  chip id and this browser's device id key its designs and Save link jobs
 *  (designTag). */
export async function turnTagSlots(t: SlotTurnTransport, panel: Panel, slotCount: number,
  who: { chipId: string | null; device: string | null }, orientation: Orientation): Promise<SlotTurnResult> {
  const tag = designTag(who.chipId, who.device)
  /* Off after the first refusal: an older tag answers E_SUB every time. */
  let canRead = true
  return turnSlots(t, {
    slotCount,
    frameOf: async (s) => {
      const mine = await findSlotFrame({ crc32: s.crc32, frameBytes: panel.frameBytes }, panel, { preview: await getPreview(s.crc32) })
      if (mine || !canRead) return mine
      const read = await t.galleryReadSlot(s.slot).catch(() => { canRead = false; return null })
      if (!read || read.length !== panel.frameBytes || crc32(read) !== s.crc32) return null
      await putFrame(read)
      return read
    },
    onTurned: async (s, _from, to) => {
      const crc = crc32(to)
      await putFrame(to)
      // Drawn the way up it was seen, which is how the turned one is seen now.
      const png = await getPreview(s.crc32) ?? frameToDataUrl(to, orientation, panel)
      await putPreview(crc, png)
      const text = tag ? await readDesign(tag, s.slot, s.crc32) : null
      if (tag && text) await keepDesign(tag, s.slot, crc, text, s.live)
    },
    keep: async (job) => { await Promise.all([tag ? putLinkJob(tag, job) : null, putFrame(job.frame)]) },
  })
}

/** What to say once it's done; empty with nothing on the tag. */
export function turnMessage(r: SlotTurnResult): string {
  const list = (s: number[]) => s.map((i) => i + 1).join(', ')
  const k = r.turned.length, m = r.missing.length
  return [
    k ? `Turned ${k} ${k === 1 ? 'picture' : 'pictures'} on the tag to match.` : '',
    m ? `${m === 1 ? 'Slot' : 'Slots'} ${list(r.missing)} couldn't be read from the tag: send ${m === 1 ? 'it' : 'them'} again.` : '',
    ...r.failed.map((f) => `Slot ${f.slot + 1} didn't turn: ${f.error}`),
  ].filter(Boolean).join(' ')
}
