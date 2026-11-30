/**
 * The design in Create, kept in this browser so a reload, or a phone dropping
 * a background tab, doesn't lose it. Nothing about the tag goes with it: not
 * its PIN, its name or its readings.
 *
 * Each image is a record of its own that the design text names (encodeDraft),
 * written once, so an edit rewrites only the small text. Records no design
 * names any more go with the next save.
 *
 * Best effort: a private window or blocked site data keeps nothing, and that
 * must never get in the way of editing.
 */
const DB = 'birb-tag-draft'
const STORE = 'draft'
const DESIGN = 'design'
/** Set when a newer design couldn't be kept: the one kept is older than what was on screen. */
const STALE = 'stale'
const IMAGE = 'image:'
/** Every image record's key. A function: a browser without IndexedDB must still load this module. */
const images = () => IDBKeyRange.bound(IMAGE, `${IMAGE}\uffff`)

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

/** Run `fn` in one transaction; resolves once it has committed. */
async function inTx(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => void): Promise<void> {
  const db = await open()
  try {
    await new Promise<void>((res, rej) => {
      const t = db.transaction(STORE, mode)
      t.oncomplete = () => res()
      t.onerror = () => rej(t.error)
      t.onabort = () => rej(t.error ?? new Error('Not kept.'))
      fn(t.objectStore(STORE))
    })
  } finally { db.close() }
}

export interface KeptDraft {
  /** A design file's text; its images may name records (`image`). */
  text: string
  /** The bytes kept under an image's key, or null. */
  image: (key: string) => Uint8Array<ArrayBuffer> | null
  keys: string[]
  /** A newer design couldn't be kept, so this is an earlier one. */
  stale: boolean
}

export async function loadDraft(): Promise<KeptDraft | null> {
  try {
    let text: unknown = null, stale = false
    const bytes = new Map<string, Uint8Array<ArrayBuffer>>()
    await inTx('readonly', (s) => {
      const d = s.get(DESIGN)
      d.onsuccess = () => { text = d.result }
      const st = s.get(STALE)
      st.onsuccess = () => { stale = st.result === true }
      const c = s.openCursor(images())
      c.onsuccess = () => {
        const at = c.result
        if (!at) return
        const v: unknown = at.value
        if (v instanceof Uint8Array) bytes.set(String(at.key).slice(IMAGE.length), v as Uint8Array<ArrayBuffer>)
        at.continue()
      }
    })
    if (typeof text !== 'string') return null
    return { text, image: (k) => bytes.get(k) ?? null, keys: [...bytes.keys()], stale }
  } catch { return null }
}

/** Keep an image's bytes under `key`, for drafts to name. False if they couldn't be kept. */
export async function keepDraftImage(key: string, bytes: Uint8Array): Promise<boolean> {
  try { await inTx('readwrite', (s) => { s.put(bytes, IMAGE + key) }); return true } catch { return false }
}

/** Keep this design text as the draft and remove the image records it doesn't
 *  name (`keys`). False if it couldn't be kept; the last draft then stays. */
export async function saveDraft(text: string, keys: string[]): Promise<boolean> {
  const wanted = new Set(keys.map((k) => IMAGE + k))
  try {
    await inTx('readwrite', (s) => {
      s.put(text, DESIGN)
      s.delete(STALE)
      const r = s.getAllKeys(images())
      r.onsuccess = () => { for (const k of r.result) if (!wanted.has(String(k))) s.delete(k) }
    })
    return true
  } catch { return false }
}

/** Say that the kept draft is older than the design was: a newer one couldn't be kept. */
export async function markDraftStale(): Promise<void> {
  try { await inTx('readwrite', (s) => { s.put(true, STALE) }) } catch { /* nothing more to do */ }
}

/** Forget the draft and its images: Start fresh, or a factory reset. */
export async function clearDraft(): Promise<void> {
  try { await inTx('readwrite', (s) => { s.clear() }) } catch { /* nothing to forget */ }
}
