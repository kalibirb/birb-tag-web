/**
 * My templates: designs kept to start from again, or to pass on. A template IS
 * a design file's text (lib/designfile.ts): Share gives a .birb, and Add from
 * file takes one. They're this browser's, for every tag in it, and nothing of
 * them is read or shown until a PIN is in (components/TemplatePicker.tsx).
 *
 * What's in one is what's passed on, so it never holds pictures of the design,
 * a tag's own link, an image's file name or a photo's metadata.
 *
 * Two IndexedDB stores, written in one transaction: a template is up to 16 MB,
 * so the list reads only `meta`. Someone chose each of these, so none goes by
 * itself: past TEMPLATES_KEPT or TEMPLATES_BYTES a new one is refused.
 * "Newest" is an order, not a time.
 */
import { changeQr, type QrItem } from './compose.ts'
import {
  DesignFileError, MAX_DESIGN_FILE_BYTES, NewerDesignError, baseName, cleanName, encodeDesign, parseDesign, type DesignDoc, type DesignImage,
} from './designfile.ts'
import { MAX_IMAGE_SIDE, decodeFile, encodeImage } from './image.ts'
import { stripImageMetadata } from './imagemeta.ts'
import { DEFAULT_PANEL, displaySize, panelByKey, type Size } from './panel.ts'
import { textBytes } from './slotdesign.ts'
import { TEMPLATE_QR } from './templates.ts'

const DB = 'birb-tag-templates'
/** n -> a MyTemplate without its n. */
const META = 'meta'
/** n -> the design file's text. */
const TEXT = 'text'
/** In `meta`, the highest n ever given: a number is never used twice, so a tile left on screen in another tab can't act on a later template. */
const LAST = 'last'
export const TEMPLATES_KEPT = 48
export const TEMPLATES_BYTES = 256 * 2 ** 20
/** The longest name, as a design file holds it. */
export const TEMPLATE_NAME_MAX = 80
/** How long a browser gets to open the store: the Templates tab waits on it, and one that never answers mustn't hold anything up. */
const OPEN_MS = 3000
/** How long a transaction gets: a template's whole text can be in it, on a slow phone. */
const TX_MS = 10_000

/** What a tile needs: all of this is in `meta`. */
export interface MyTemplate {
  /** Its place in the order kept, the highest the newest. */
  n: number
  name: string
  /** What its text takes to store (textBytes). */
  size: number
  /** The screen it's for. */
  width: number
  height: number
  /** The tag picture, as a PNG data URL. */
  thumb: string
}
/** A record as read: anything can be in a browser's storage. */
export interface TemplateRow { key: unknown; value: unknown }

const PNG_URL = 'data:image/png;base64,'
const asTemplate = ({ key, value }: TemplateRow): MyTemplate | null => {
  const t = value as Partial<MyTemplate> | null | undefined
  return t && Number.isSafeInteger(key) && typeof t.name === 'string' && Number.isInteger(t.size) && t.size! >= 0 && Number.isInteger(t.width) && Number.isInteger(t.height)
    && typeof t.thumb === 'string' && t.thumb.startsWith(PNG_URL)
    ? { n: key as number, name: t.name, size: t.size!, width: t.width!, height: t.height!, thumb: t.thumb } : null
}

/** The records there are as a list, newest first; what isn't a record is skipped. */
export const templateList = (rows: TemplateRow[]): MyTemplate[] => rows.flatMap((r) => asTemplate(r) ?? []).sort((a, b) => b.n - a.n)

/** The key for a new template of `size` bytes among `rows`, all there are, or null when it's over a bound: none of them goes for it. */
export function placeTemplate(rows: TemplateRow[], size: number): number | null {
  const good = templateList(rows)
  if (good.length >= TEMPLATES_KEPT || good.reduce((all, t) => all + t.size, size) > TEMPLATES_BYTES) return null
  const top = Math.max(0, ...rows.map((r) => (r.key === LAST ? r.value : r.key)).filter((n): n is number => Number.isSafeInteger(n)))
  return top < Number.MAX_SAFE_INTEGER ? top + 1 : null
}

/** A tag's own link, any tag's, on either site: every form that opens it
 *  (lib/taglink.ts) or that the app prints (no https://), alone or among other words. */
const TAG_LINK = /(^|[^\w./-])(?:https?:\/\/)?(?:www\.)?(?:birbtag\.com|birb\.best\/tag)\/?(?:index\.html)?(?:\?[^#\s"'<>]*)?#[^\s"'<>]+/gi

/** QR codes as a template has them: a tag's own link becomes the site, as the
 *  built-in templates have it, so passing one on gives away no tag's name and
 *  sends nobody's scans to that tag. The same list when there's none. */
export function plainQrs(qrs: QrItem[], W: number, H: number): QrItem[] {
  const plain = qrs.map((q) => {
    const text = q.text.replace(TAG_LINK, `$1${TEMPLATE_QR}`)
    return text === q.text ? q : changeQr(q, { text }, W, H)
  })
  return plain.some((q, i) => q !== qrs[i]) ? plain : qrs
}

/** What an image is called in a template: a camera's file name carries a date, and a phone's can carry more. */
export const templateImageName = (blank: boolean | undefined) => (blank ? 'Photo' : 'Picture')

/** The screen a template is for. */
export const templateScreen = (doc: Pick<DesignDoc, 'orientation' | 'panel'>): Size => displaySize(doc.orientation, panelByKey(doc.panel) ?? DEFAULT_PANEL)

/** An image of a file as a template keeps it, or null if this browser can't open it. */
async function plainImage(im: DesignImage): Promise<DesignImage | null> {
  let bitmap: ImageBitmap | undefined
  try {
    bitmap = await decodeFile(new Blob([im.bytes], { type: im.type }))
    const bytes = stripImageMetadata(im.bytes, im.type) as Uint8Array<ArrayBuffer> | null   // a new buffer
    return bytes ? { ...im, bytes } : { ...im, ...await encodeImage(bitmap, MAX_IMAGE_SIDE, 0.92) }
  } catch { return null } finally { bitmap?.close() }
}

/** A file's images as a template keeps them (Add from file): only real pictures,
 *  as nobody could see what else is passed on, without their metadata
 *  (lib/imagemeta.ts), or redrawn where that can't be read. `lost`: how many it left out. */
export async function templateImages(doc: DesignDoc): Promise<{ doc: DesignDoc; lost: number }> {
  const images: DesignImage[] = []
  /** Where each ended up: `stack` names them by their place. */
  const at: number[] = []
  for (const im of doc.images) {
    const kept = await plainImage(im)
    at.push(kept ? images.length : -1)
    if (kept) images.push(kept)
  }
  const stack = doc.stack?.flatMap(([kind, n]): NonNullable<DesignDoc['stack']> => (kind !== 'image' ? [[kind, n]] : at[n] < 0 ? [] : [[kind, at[n]]]))
  return { doc: { ...doc, images, ...(stack ? { stack } : {}) }, lost: doc.images.length - images.length }
}

/** Nothing that a template could hold, as Save as template sees it. */
export const nothingIn = (doc: DesignDoc) =>
  !doc.images.length && !doc.strokes.length && !doc.boxes.length && !doc.qrs.length && !doc.icons?.length && doc.background === 'white'

/** What's kept of a design file (Add from file): only what the parser accepted, without the pictures of it the file brought. */
export function templateFrom(doc: DesignDoc, fileName: string): { text: string; name: string; swapped: boolean } {
  const { width, height } = templateScreen(doc)
  const qrs = plainQrs(doc.qrs, width, height)
  const name = cleanName(doc.name || baseName(fileName), TEMPLATE_NAME_MAX) || 'Template'
  const text = encodeDesign({ ...doc, name, qrs, images: doc.images.map((im) => ({ ...im, name: templateImageName(im.blank) })), render: null })
  return { text, name, swapped: qrs !== doc.qrs }
}

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1)
    let late = false
    const giveUp = setTimeout(() => { late = true; rej(new Error('Template store not answering.')) }, OPEN_MS)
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
    r.onblocked = () => { clearTimeout(giveUp); rej(new Error('Template store blocked.')) }
  })
}

/** Run `fn` in one transaction over both stores; resolves once it has committed.
 *  One that doesn't finish is called off, so what's said of it is what happened. */
async function inTx(mode: IDBTransactionMode, fn: (meta: IDBObjectStore, text: IDBObjectStore) => void): Promise<void> {
  const db = await open()
  try {
    await new Promise<void>((res, rej) => {
      const t = db.transaction([META, TEXT], mode)
      const giveUp = setTimeout(() => {
        rej(new Error('Template store not answering.'))
        try { t.abort() } catch { /* finished just now */ }
      }, TX_MS)
      t.oncomplete = () => { clearTimeout(giveUp); res() }
      t.onerror = () => { clearTimeout(giveUp); rej(t.error) }
      t.onabort = () => { clearTimeout(giveUp); rej(t.error ?? new Error('Not kept.')) }
      fn(t.objectStore(META), t.objectStore(TEXT))
    })
  } finally { db.close() }
}

let askedToStay = false
/** Once: ask the browser not to clear these when it's short of room. Kept whatever it answers. */
function askToStay() {
  if (askedToStay) return
  askedToStay = true
  try { void navigator.storage.persist().catch(() => {}) } catch { /* not offered here */ }
}

/** Keep a template. 'full' over a bound; 'failed' if this browser couldn't. Nothing's kept then. */
export async function keepTemplate(t: Omit<MyTemplate, 'n' | 'size'>, text: string): Promise<'kept' | 'full' | 'failed'> {
  const size = textBytes(text)
  let kept = false as boolean
  try {
    await inTx('readwrite', (meta, texts) => {
      const keys = meta.getAllKeys(), values = meta.getAll()
      values.onsuccess = () => {
        const n = placeTemplate(keys.result.map((key, i) => ({ key, value: values.result[i] })), size)
        if (n === null) return
        meta.put({ ...t, size }, n)
        meta.put(n, LAST)
        texts.put(text, n)
        kept = true
      }
    })
  } catch { return 'failed' }
  if (!kept) return 'full'
  askToStay()
  return 'kept'
}

/** Every template, newest first, without their text; null if they couldn't be read. */
export async function listTemplates(): Promise<MyTemplate[] | null> {
  try {
    let rows: TemplateRow[] = []
    await inTx('readonly', (meta) => {
      const keys = meta.getAllKeys(), values = meta.getAll()
      values.onsuccess = () => { rows = keys.result.map((key, i) => ({ key, value: values.result[i] })) }
    })
    return templateList(rows)
  } catch { return null }
}

/** A template's text and what's in it, for Use and Share. Throws what to say when it can't be read. */
export async function readTemplate(n: number) {
  let text: unknown, gone = false
  try {
    await inTx('readonly', (meta, texts) => {
      const m = meta.get(n), t = texts.get(n)
      t.onsuccess = () => { text = t.result; gone = m.result === undefined && text === undefined }
    })
  } catch { throw new Error("This browser couldn't read that template.") }
  if (gone) throw new Error('That template has gone.')     // removed in another tab
  try {
    if (typeof text !== 'string' || text.length > MAX_DESIGN_FILE_BYTES) throw new DesignFileError('Damaged.')
    return { text, ...parseDesign(text) }
  } catch (e) {
    if (e instanceof NewerDesignError) throw e
    throw new Error('That template is damaged.')
  }
}

/** A template goes, from both stores. False if it couldn't. */
export async function removeTemplate(n: number): Promise<boolean> {
  try {
    await inTx('readwrite', (meta, texts) => { meta.delete(n); texts.delete(n) })
    return true
  } catch { return false }
}
