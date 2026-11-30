/**
 * Each slot's design, kept in this browser so it can go back in the editor:
 * the tag holds only the picture. Per tag and slot, as a design file's text,
 * with the CRC-32 of the frame it was saved with.
 *
 * It's offered only while the tag's list says the slot holds that very frame,
 * live or not as stored (offersDesign), so a slot changed some other way offers
 * nothing rather than the wrong design. A mismatch forgets nothing: a failed
 * Save can leave a slot empty for a while and put the same frame back.
 *
 * In an IndexedDB database of its own, each use closing its connection, for
 * the reasons in cache.ts. Two stores written in one transaction: a design is
 * up to 16 MB, so the slot list reads only `meta`.
 *
 * Best effort: a private window, blocked site data or no room keeps nothing,
 * and that must never get in the way of a slot's save. Bounded to the newest
 * DESIGNS_KEPT and DESIGNS_BYTES in all; "newest" is an order, not a time.
 */
const DB = 'birb-tag-designs'
/** [tag, slot] -> KeptDesign. */
const META = 'meta'
/** [tag, slot] -> the design's text. */
const TEXT = 'text'
export const DESIGNS_KEPT = 48
export const DESIGNS_BYTES = 256 * 2 ** 20
/** How long a browser gets to open the store: the slot list waits on it, and one that never answers mustn't empty it. */
const OPEN_MS = 3000

export interface KeptDesign {
  /** The CRC-32 of the frame it was saved with. */
  crc: number
  /** That frame was stored with a live layout. */
  live: boolean
  /** Its place in the order kept, the highest the newest. */
  n: number
  /** What its text takes to store (textBytes). */
  size: number
}
export type DesignKey = [tag: string, slot: number]
/** A record as read: anything can be in a browser's storage. */
export interface DesignRow { key: DesignKey; value: unknown }

/** Whose kept designs these are: the tag's chip id (INFO rev 6), else this
 *  browser's id for the device -- never its name, which two tags may share. */
export const designTag = (chipId: string | null | undefined, device: string | null | undefined): string | null =>
  (chipId ? `id.${chipId}` : device ? `dev.${device}` : null)

/** Every key this tag's designs can be under: one kept before its chip id was known has its device's. */
export const designTags = (chipId: string | null | undefined, device: string | null | undefined): string[] =>
  [designTag(chipId, null), designTag(null, device)].flatMap((t) => (t ? [t] : []))

const asKept = (v: unknown): KeptDesign | null => {
  const d = v as Partial<KeptDesign> | null | undefined
  return d && Number.isInteger(d.crc) && Number.isInteger(d.n) && Number.isInteger(d.size) ? { crc: d.crc!, live: d.live === true, n: d.n!, size: d.size! } : null
}

/** What a text takes to store: a browser keeps a string at one byte a
 *  character, until one character above U+00FF makes it two for all of them. */
export const textBytes = (text: string): number => (/[\u0100-\uffff]/.test(text) ? text.length * 2 : text.length)

/**
 * Keeping a design of `size` bytes under `key`, with `rows` all there are: its
 * record, in place of any under that key, and the keys that go for the rest
 * to fit -- what isn't a record, then the oldest. It stays, whatever its size.
 */
export function placeDesign(rows: DesignRow[], key: DesignKey, crc: number, live: boolean, size: number): { kept: KeptDesign; gone: DesignKey[] } {
  const others = rows.filter((r) => r.key[0] !== key[0] || r.key[1] !== key[1])
  const good = others.flatMap((r) => { const d = asKept(r.value); return d ? [{ key: r.key, d }] : [] })
  const kept = { crc, live, n: Math.max(0, ...good.map((r) => r.d.n)) + 1, size }
  let bytes = size
  const over = good.sort((a, b) => b.d.n - a.d.n).filter((r, i) => { bytes += r.d.size; return i + 1 >= DESIGNS_KEPT || bytes > DESIGNS_BYTES })
  return { kept, gone: [...others.filter((r) => !asKept(r.value)), ...over].map((r) => r.key) }
}

/** Text with no record of its own: the bounds don't see it, so nothing else would remove it. */
export function strayTexts(texts: DesignKey[], records: DesignKey[]): DesignKey[] {
  const known = new Set(records.map((k) => JSON.stringify(k)))
  return texts.filter((k) => !known.has(JSON.stringify(k)))
}

/** Whether the design kept for this slot is of the picture the tag's list says it holds. */
export const offersDesign = (kept: Record<number, KeptDesign>, s: { slot: number; used: boolean; crc32: number; live: boolean }): boolean =>
  s.used && kept[s.slot]?.crc === s.crc32 && kept[s.slot].live === s.live

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1)
    let late = false
    const giveUp = setTimeout(() => { late = true; rej(new Error('Design store not answering.')) }, OPEN_MS)
    r.onupgradeneeded = () => {
      const db = r.result
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META)
      if (!db.objectStoreNames.contains(TEXT)) db.createObjectStore(TEXT)
    }
    r.onsuccess = () => {
      clearTimeout(giveUp)
      const db = r.result
      if (late) { db.close(); return }
      db.onversionchange = () => db.close()
      res(db)
    }
    r.onerror = () => { clearTimeout(giveUp); rej(r.error) }
    r.onblocked = () => { clearTimeout(giveUp); rej(new Error('Design store blocked.')) }
  })
}

/** Run `fn` in one transaction over both stores; resolves once it has committed. */
async function inTx(mode: IDBTransactionMode, fn: (meta: IDBObjectStore, text: IDBObjectStore) => void): Promise<void> {
  const db = await open()
  try {
    await new Promise<void>((res, rej) => {
      const t = db.transaction([META, TEXT], mode)
      t.oncomplete = () => res()
      t.onerror = () => rej(t.error)
      t.onabort = () => rej(t.error ?? new Error('Not kept.'))
      fn(t.objectStore(META), t.objectStore(TEXT))
    })
  } finally { db.close() }
}

/** Every record of this tag's. A function: a browser without IndexedDB must still load this module. */
const ofTag = (tag: string) => IDBKeyRange.bound([tag, 0], [tag, 255])

let askedToStay = false
/** Once: ask the browser not to clear this when it's short of room. Kept whatever it answers. */
function askToStay() {
  if (askedToStay) return
  askedToStay = true
  try { void navigator.storage.persist().catch(() => {}) } catch { /* not offered here */ }
}

/** Keep this slot's design, in place of the one it had, the oldest beyond the
 *  bounds going in the same transaction. False if it couldn't be kept. */
export async function keepDesign(tag: string, slot: number, crc: number, text: string, live: boolean): Promise<boolean> {
  const key: DesignKey = [tag, slot]
  try {
    await inTx('readwrite', (meta, texts) => {
      const keys = meta.getAllKeys(), values = meta.getAll(), textKeys = texts.getAllKeys()
      textKeys.onsuccess = () => {
        const rows = keys.result.map((k, i): DesignRow => ({ key: k as DesignKey, value: values.result[i] }))
        const { kept, gone } = placeDesign(rows, key, crc, live, textBytes(text))
        for (const k of strayTexts(textKeys.result as DesignKey[], keys.result as DesignKey[])) texts.delete(k)
        meta.put(kept, key)
        texts.put(text, key)
        for (const k of gone) { meta.delete(k); texts.delete(k) }
      }
    })
    askToStay()
    return true
  } catch { return false }
}

/** The designs kept for this tag, by slot, without their text; {} when none, or no IndexedDB. */
export async function keptDesigns(tag: string): Promise<Record<number, KeptDesign>> {
  const out: Record<number, KeptDesign> = {}
  try {
    await inTx('readonly', (meta) => {
      const c = meta.openCursor(ofTag(tag))
      c.onsuccess = () => {
        const at = c.result
        if (!at) return
        const d = asKept(at.value)
        if (d) out[(at.primaryKey as DesignKey)[1]] = d
        at.continue()
      }
    })
  } catch { return {} }
  return out
}

/** The text kept for this slot, or null: none, or not of the frame with this
 *  CRC-32 any more. A record of that frame with no text to read goes. */
export async function readDesign(tag: string, slot: number, crc: number): Promise<string | null> {
  try {
    let got: unknown = null, ours = false
    await inTx('readonly', (meta, texts) => {
      const m = meta.get([tag, slot])
      m.onsuccess = () => {
        if (asKept(m.result)?.crc !== crc) return
        ours = true
        const t = texts.get([tag, slot])
        t.onsuccess = () => { got = t.result }
      }
    })
    if (typeof got === 'string') return got
    if (ours) await dropDesign(tag, slot)
    return null
  } catch { return null }
}

/** This slot's design goes: it was cleared, can't be read, or the slot holds a picture whose design couldn't be kept. Best effort. */
export async function dropDesign(tag: string, slot: number): Promise<void> {
  try { await inTx('readwrite', (meta, texts) => { meta.delete([tag, slot]); texts.delete([tag, slot]) }) } catch { /* ignore */ }
}

/** Every design of this tag's goes: a factory reset. By its chip id and its device id alike. Best effort. */
export async function forgetDesigns(chipId: string | null, device: string | null): Promise<void> {
  for (const tag of designTags(chipId, device)) {
    try { await inTx('readwrite', (meta, texts) => { meta.delete(ofTag(tag)); texts.delete(ofTag(tag)) }) } catch { /* ignore */ }
  }
}
