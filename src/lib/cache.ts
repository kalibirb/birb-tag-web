/**
 * Local preview cache, keyed by the frame's CRC-32 (the gallery protocol's
 * identity for a slot), so a slot LIST reports can show its picture without
 * reading 16,560 bytes back over BLE. It only knows pictures stored from this
 * browser.
 */
import { crc32 } from './protocol.ts'

const DB = 'birb-tag'
const STORE = 'previews'

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1)
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE)
    }
    r.onsuccess = () => res(r.result)
    r.onerror = () => rej(r.error)
  })
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await open()
  return new Promise<T>((res, rej) => {
    const r = fn(db.transaction(STORE, mode).objectStore(STORE))
    r.onsuccess = () => res(r.result as T)
    r.onerror = () => rej(r.error)
  })
}

/** Store a PNG data URL preview against a frame CRC. Best effort: IndexedDB
 *  throws in a private window or with blocked site data. */
export async function putPreview(crc32: number, dataUrl: string): Promise<void> {
  try { await tx('readwrite', (s) => s.put(dataUrl, crc32)) } catch { /* ignore */ }
}

export async function getPreview(crc32: number): Promise<string | null> {
  try { return (await tx<string | undefined>('readonly', (s) => s.get(crc32))) ?? null }
  catch { return null }
}

export async function getPreviews(crcs: number[]): Promise<Record<number, string>> {
  const out: Record<number, string> = {}
  for (const c of crcs) {
    const v = await getPreview(c)
    if (v) out[c] = v
  }
  return out
}

/* ------------------------------------------------------------------ frames */
/* The frames themselves, by CRC-32: the exact bytes of each picture stored
 * from this browser, so Save link (lib/slotlink.ts) can store the very same
 * frame again. The tag can't read a frame back, and the preview is only
 * sometimes enough to make one again (lib/slotframe.ts).
 *
 * In a database of its own: opening 'birb-tag' at a new version would wait on
 * every tab still holding it (open() above never closes its connections), with
 * getPreviews waiting behind it. Each use here closes its connection and gives
 * way to a newer version.
 *
 * Best effort. Bounded: the FRAMES_KEPT most recently stored or seen in a slot
 * list (touchFrames), about 2 MB at most. "Recently" is an order, not a time
 * (SEEN), so a clock change can't make a new frame look old; the numbers are in
 * a small store of their own, so renumbering doesn't rewrite the frames. */
const FRAMES_DB = 'birb-tag-frames'
/** CRC-32 -> the frame's bytes. */
const FRAMES = 'frames'
/** CRC-32 -> { n }: its place in the order kept, the highest the newest. */
const SEEN = 'seen'
/** [tag, slot] -> a Save link's job (lib/slotlink.ts): what puts a slot's
 *  picture back after a store of it failed. */
const JOBS = 'jobs'
export const FRAMES_KEPT = 64

interface Seen { n: number }

function openFrames(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(FRAMES_DB, 2)
    r.onupgradeneeded = (e) => {
      const db = r.result
      // Version 1 kept its frames another way: they go, and Save link makes them
      // again from the previews.
      if (e.oldVersion < 2) for (const name of Array.from(db.objectStoreNames)) db.deleteObjectStore(name)
      if (!db.objectStoreNames.contains(FRAMES)) db.createObjectStore(FRAMES)
      if (!db.objectStoreNames.contains(SEEN)) db.createObjectStore(SEEN).createIndex('n', 'n')
      if (!db.objectStoreNames.contains(JOBS)) db.createObjectStore(JOBS)
    }
    r.onsuccess = () => {
      const db = r.result
      db.onversionchange = () => db.close()
      res(db)
    }
    r.onerror = () => rej(r.error)
    r.onblocked = () => rej(new Error('Frame cache blocked.'))
  })
}

/** Run `fn` in one transaction over `stores`; resolves once it has committed. */
async function framesTx(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => void): Promise<void> {
  const db = await openFrames()
  try {
    await new Promise<void>((res, rej) => {
      const t = db.transaction(stores, mode)
      t.oncomplete = () => res()
      t.onerror = () => rej(t.error)
      t.onabort = () => rej(t.error ?? new Error('Not kept.'))
      fn(t)
    })
  } finally { db.close() }
}

/** The highest number in the order (0 for none), then `then` with it. */
function newest(seen: IDBObjectStore, then: (top: number) => void): void {
  const cur = seen.index('n').openCursor(null, 'prev')
  cur.onsuccess = () => then((cur.result?.value as Seen | undefined)?.n ?? 0)
}

/** Keep a frame (by its CRC-32) as the newest, the oldest beyond FRAMES_KEPT
 *  going in the same transaction. Best effort. */
export async function putFrame(frame: Uint8Array): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  const crc = crc32(frame)
  try {
    await framesTx([FRAMES, SEEN], 'readwrite', (t) => {
      const frames = t.objectStore(FRAMES), seen = t.objectStore(SEEN)
      newest(seen, (top) => {
        // A copy: a view would keep the whole buffer it is in.
        frames.put(frame.slice(), crc)
        seen.put({ n: top + 1 } satisfies Seen, crc)
        const count = seen.count()
        count.onsuccess = () => {
          let extra = count.result - FRAMES_KEPT
          if (extra <= 0) return
          const cur = seen.index('n').openKeyCursor()          // oldest first
          cur.onsuccess = () => {
            const c = cur.result
            if (!c || extra-- <= 0) return
            seen.delete(c.primaryKey)
            frames.delete(c.primaryKey)
            c.continue()
          }
        }
      })
    })
  } catch { /* ignore */ }
}

/** The frame kept under this CRC-32, or null: none, or one that isn't
 *  `frameBytes` long or doesn't check out against its CRC. */
export async function getFrame(crc: number, frameBytes: number): Promise<Uint8Array | null> {
  if (typeof indexedDB === 'undefined') return null
  try {
    let got: unknown
    await framesTx([FRAMES], 'readonly', (t) => {
      const r = t.objectStore(FRAMES).get(crc)
      r.onsuccess = () => { got = r.result }
    })
    return got instanceof Uint8Array && got.length === frameBytes && crc32(got) === crc ? got : null
  } catch { return null }
}

/** The slot list shows these CRCs: their frames become the newest, in the
 *  order given, so a frame a slot holds is never the one that goes. */
export async function touchFrames(crcs: number[]): Promise<void> {
  if (!crcs.length || typeof indexedDB === 'undefined') return
  try {
    await framesTx([SEEN], 'readwrite', (t) => {
      const seen = t.objectStore(SEEN)
      newest(seen, (top) => {
        for (const crc of new Set(crcs)) {
          const r = seen.getKey(crc)
          r.onsuccess = () => { if (r.result !== undefined) seen.put({ n: ++top } satisfies Seen, crc) }
        }
      })
    })
  } catch { /* ignore */ }
}

/* ---------------------------------------------------------- Save link jobs */
/* A Save link's job (lib/slotlink.ts SlotLinkJob) is kept here before its
 * WRITE_START, and goes once the slot holds its picture again: a store that
 * failed twice leaves the slot empty, and a reload or a closed tab must not
 * lose what puts it back. The frame is in the job: the frame cache may let it go. */

/** The parts of a SlotLinkJob kept here. */
export interface KeptJob { slot: number; frame: Uint8Array; live: Uint8Array | null; url: string }

const jobKey = (tag: string, slot: number) => [tag, slot]

/** A job read back, if it is one. */
function asJob(v: unknown): KeptJob | null {
  const j = v as Partial<KeptJob> | null | undefined
  return j && typeof j.slot === 'number' && j.frame instanceof Uint8Array && typeof j.url === 'string'
    && (j.live === null || j.live instanceof Uint8Array)
    ? { slot: j.slot, frame: j.frame, live: j.live, url: j.url } : null
}

/** Keep `job` for this tag's slot, over any it had. Best effort. */
export async function putLinkJob(tag: string, job: KeptJob): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  try {
    await framesTx([JOBS], 'readwrite', (t) => {
      t.objectStore(JOBS).put({ slot: job.slot, frame: job.frame.slice(), live: job.live?.slice() ?? null, url: job.url } satisfies KeptJob, jobKey(tag, job.slot))
    })
  } catch { /* ignore */ }
}

/** The slot has its picture (or another): its job goes. Best effort. */
export async function dropLinkJob(tag: string, slot: number): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  try { await framesTx([JOBS], 'readwrite', (t) => { t.objectStore(JOBS).delete(jobKey(tag, slot)) }) } catch { /* ignore */ }
}

/** Every job kept for this tag, by slot; {} when none, or no IndexedDB. */
export async function getLinkJobs(tag: string): Promise<Record<number, KeptJob>> {
  const out: Record<number, KeptJob> = {}
  if (typeof indexedDB === 'undefined') return out
  try {
    let got: unknown[] = []
    await framesTx([JOBS], 'readonly', (t) => {
      const r = t.objectStore(JOBS).getAll(IDBKeyRange.bound(jobKey(tag, 0), jobKey(tag, 255)))
      r.onsuccess = () => { got = r.result }
    })
    for (const v of got) {
      const j = asJob(v)
      if (j) out[j.slot] = j
    }
  } catch { /* nothing kept */ }
  return out
}

/** These pictures' previews and frames go, and the tag's Save link jobs:
 *  the demo tag's, when the demo ends. Best effort. */
export async function forgetFrames(crcs: number[], tag: string | null): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  for (const c of crcs) { try { await tx('readwrite', (s) => s.delete(c)) } catch { /* ignore */ } }
  try {
    await framesTx([FRAMES, SEEN, JOBS], 'readwrite', (t) => {
      for (const c of crcs) { t.objectStore(FRAMES).delete(c); t.objectStore(SEEN).delete(c) }
      if (tag) t.objectStore(JOBS).delete(IDBKeyRange.bound(jobKey(tag, 0), jobKey(tag, 255)))
    })
  } catch { /* ignore */ }
}
