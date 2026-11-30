/**
 * Met (live-spec 2.20), as the Met tab shows it: the tags a tag met, one row
 * each, from its log's entries, a CSV of them, and the copy of the log this
 * browser keeps per tag, so the table shows offline and a sync asks the tag
 * only for newer entries.
 *
 * Names and messages come from other people's tags: they are only ever
 * shown as plain text (protocol.ts metText already turned anything but
 * printable ASCII into U+FFFD), and a CSV cell that a spreadsheet would take
 * for a formula is defused (csvCell).
 */
import type { MetEntry, MetKeyState, MetState } from './protocol.ts'
import { tagKeyId, type TagRef } from './tagkeys.ts'

/* ------------------------------------------------------------------ table */
/** A tag met, over every time it was logged. */
export interface MetRow {
  /** Its fingerprint, 16 hex digits: who it is, whatever it calls itself. */
  fp: string
  /** Its name and message when last logged. */
  name: string
  message: string
  /** Its address when last logged (most significant byte first). */
  addr: string
  /** UTC seconds; null when every time was logged with the tag's clock unset. */
  firstMet: number | null
  lastMet: number | null
  /** How many times it was logged. */
  times: number
  /** The strongest signal logged, dBm. */
  bestRssi: number
  /** Where its newest entry sorts among all of them (log generation, then
   *  seq): the order they were logged in. */
  newest: number
}

/** An entry as this browser keeps it: with the log generation it came from
 *  (MetLog.gen), since a log that starts over (a factory reset, say) numbers
 *  its entries from the start again. */
export interface MetLogEntry extends MetEntry { gen: number }

/** An entry's place in the order they were logged, across generations. */
const order = (e: MetLogEntry) => e.gen * 2 ** 32 + e.seq

/** One row per fingerprint. An entry logged while the tag's clock wasn't set
 *  counts, but has no time. */
export function metTable(entries: readonly MetLogEntry[]): MetRow[] {
  const rows = new Map<string, MetRow>()
  for (const e of [...entries].sort((a, b) => order(a) - order(b))) {
    const r = rows.get(e.fp)
    if (!r) {
      rows.set(e.fp, {
        fp: e.fp, name: e.name, message: e.message, addr: e.addr, firstMet: e.time, lastMet: e.time,
        times: 1, bestRssi: e.rssi, newest: order(e),
      })
      continue
    }
    r.name = e.name; r.message = e.message; r.addr = e.addr; r.newest = order(e)
    r.times++
    r.bestRssi = Math.max(r.bestRssi, e.rssi)
    if (e.time !== null) {
      r.firstMet = r.firstMet === null ? e.time : Math.min(r.firstMet, e.time)
      r.lastMet = r.lastMet === null ? e.time : Math.max(r.lastMet, e.time)
    }
  }
  return [...rows.values()]
}

export type MetSortKey = 'name' | 'message' | 'first' | 'last' | 'times' | 'rssi'

/** Rows in the order a column asks for; a row with no time goes last either
 *  way, and ties keep the order they were logged in (newest first). */
export function sortMetRows(rows: readonly MetRow[], key: MetSortKey, desc: boolean): MetRow[] {
  const dir = desc ? -1 : 1
  const text = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })
  const time = (a: number | null, b: number | null) => (a === null ? (b === null ? 0 : 1) : b === null ? -1 : dir * (a - b))
  const cmp = (a: MetRow, b: MetRow): number => {
    switch (key) {
      case 'name': return dir * text(a.name, b.name)
      case 'message': return dir * text(a.message, b.message)
      case 'first': return time(a.firstMet, b.firstMet)
      case 'last': return time(a.lastMet, b.lastMet)
      case 'times': return dir * (a.times - b.times)
      case 'rssi': return dir * (a.bestRssi - b.bestRssi)
    }
  }
  return [...rows].sort((a, b) => cmp(a, b) || b.newest - a.newest)
}

/** A fingerprint as people read it: four groups of four hex digits. */
export const fpText = (fp: string) => (fp.match(/.{1,4}/g) ?? []).join(' ')
/** Its first eight digits, for beside a name. */
export const fpShort = (fp: string) => fpText(fp.slice(0, 8))
/** Its last four digits, for the corner of its own pass. */
export const fpTail = (fp: string) => fp.slice(-4)

/** A signal in words, by the Range choices: close, the same room, further. */
export function metSignal(rssi: number): string {
  return rssi >= -65 ? 'close' : rssi >= -75 ? 'same room' : 'further'
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const pad2 = (n: number) => String(n).padStart(2, '0')

/** When, in this browser's time zone: "Thu 25 Sep 14:32" this year, "25 Sep
 *  2025 14:32" before. */
export function metWhen(utc: number, nowMs = Date.now()): string {
  const d = new Date(utc * 1000)
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  return d.getFullYear() === new Date(nowMs).getFullYear()
    ? `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${hm}`
    : `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()} ${hm}`
}

/** The same for a spreadsheet: "2026-09-25 14:32" (this browser's time zone). */
export function metStamp(utc: number): string {
  const d = new Date(utc * 1000)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/* --------------------------------------------------------- the settings */
/* The choices My BirB Pass (panes/Met.tsx) and setting up a tag
 * (components/Setup.tsx) both offer, so the two never differ. */

/** How often it listens, in minutes (0: only after a double press). */
export const MET_EVERY: readonly { v: number; label: string }[] = [{ v: 0, label: 'Double press only' }, { v: 5, label: '5 min' },
  { v: 10, label: '10 min' }, { v: 15, label: '15 min' }, { v: 30, label: '30 min' }, { v: 60, label: '1 hour' }]
/** A listening interval the tag has and the chips don't, in words. */
export const metEveryText = (v: number) => (v % 60 === 0 ? (v === 60 ? '1 hour' : `${v / 60} hours`) : `${v} min`)
/** An interval as "every …" says it: "every hour", "every 5 min". */
export const metGapText = (v: number) => (v === 60 ? 'hour' : metEveryText(v))
/** The chips' value for Pass Auto: the tag picks how often it listens. */
export const MET_AUTO = -1
/** How close a tag must be to be logged: the weakest signal, dBm. */
export const MET_RANGE: readonly { v: number; label: string }[] = [{ v: -65, label: 'Close' }, { v: -75, label: 'Same room' }, { v: -90, label: 'Anywhere' }]

/** What Pass is, a paragraph each: above its switch when setting up a tag. */
export const MET_INTRO: readonly string[] = [
  'BirB Pass is a background process that exchanges your name and a short message securely with other BirB Tags. '
    + 'It also lets you be on the Leaderboard for events/cons that have a BirB Event Hotspot.',
  'Turn this on if you would like others to get your name and a short message.',
]
/** Pass's switch, on the Pass tab and in setup. */
export const MET_SWITCH = 'Turn on BirB Pass'
/** Under Pass's switch, on: only what stops it working as it should, else
 *  null. A tag that isn't certified still logs certified tags at its timed
 *  listens (a double press listens only once it's certified) but has nothing
 *  to send. `met` null: not read yet. `every`: its interval, or MET_AUTO. */
export function metOnHint(met: Pick<MetState, 'issuer' | 'certified'> | null, cantMeet: boolean, every: number): string | null {
  return met && !met.issuer ? "On, but this firmware has no issuer key: it can't log or send anything."
    : cantMeet ? "On, but it can't meet tags: see below."
      : !met || met.certified ? null
        : every === 0 ? "On, but it listens only after a double press, and a double press listens only once it's certified: until then it logs nobody."
          : 'On: it listens for other BirB tags now and then and logs the certified ones, but sends nothing until it is certified itself.'
}

/** Listening only after a double press, on a tag that isn't certified. */
export const MET_PRESS_DEAD = "Until it's certified a double press doesn't listen, so it logs nobody: pick a timed listen for it to log the certified tags it hears."

/** A choice's list with the tag's own value in it, when it has one this page doesn't offer. */
export function withCurrent(opts: readonly { v: number; label: string }[], v: number, label: (v: number) => string): { v: number; label: string }[] {
  return opts.some((o) => o.v === v) ? [...opts] : [...opts, { v, label: label(v) }]
}

/** Whether other tags can tell it's genuine, from what MET says (MET_KEY
 *  says the same, and more, once it's read). */
export function metKeyStateOf(s: Pick<MetState, 'issuer' | 'certified' | 'fp'>): MetKeyState {
  return !s.issuer ? 'noIssuer' : s.certified ? 'certified' : s.fp ? 'uncertified' : 'none'
}

/** A key state that needs doing something: certified needs no words. */
export type MetKeyTrouble = Exclude<MetKeyState, 'certified'>

/** Each of those in words: how bad (a tone), a title and a line. */
export const MET_KEY_TEXT: Record<MetKeyTrouble, { tone: 'warn' | 'err'; title: string; body: string }> = {
  none: { tone: 'warn', title: 'No key yet', body: "It has no key of its own, so other tags can't log it. Whoever programs your tags gives it a key and a certificate. It still logs the certified tags it hears at its timed listens." },
  uncertified: { tone: 'warn', title: 'Key without a certificate', body: "Its key has no valid certificate, so other tags won't log it. Whoever programs your tags can certify it. It still logs the certified tags it hears at its timed listens." },
  noIssuer: { tone: 'err', title: 'No issuer in this firmware', body: "This firmware was built without an issuer key, so the tag can't check other tags or be checked: Pass logs nobody. A firmware with the issuer key built in fixes it." },
}

/* -------------------------------------------------------------------- CSV */
/** One CSV cell. Text from another tag could start a formula in a
 *  spreadsheet (=, +, -, @, a tab or a carriage return first) -- also after
 *  a ';', where a spreadsheet set to split on ';' starts a cell: it gets a
 *  ' there so it stays text. Then it is quoted when it holds a comma, a ';',
 *  a quote or a line break. Numbers this page made go as they are. */
export function csvCell(v: string | number): string {
  if (typeof v === 'number') return String(v)
  const safe = v.replace(/(^|;)(?=[=+\-@\t\r])/g, "$1'")
  return /[",;\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** The table as CSV, a row per tag met, times in this browser's time zone
 *  (blank when the tag's clock wasn't set). */
export function metCsv(rows: readonly MetRow[]): string {
  const head = ['Name', 'Fingerprint', 'Message', 'First met', 'Last met', 'Times met', 'Best signal (dBm)']
  const lines = [head, ...rows.map((r) => [
    r.name, r.fp, r.message, r.firstMet === null ? '' : metStamp(r.firstMet), r.lastMet === null ? '' : metStamp(r.lastMet), r.times, r.bestRssi,
  ])]
  return lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n'
}

/* ------------------------------------------------------ this browser's copy */
/** What this browser keeps of a tag's Met log. */
export interface MetLog {
  v: 1
  /** The log's generation: bumped when the tag's seq went back (its log
   *  started over), so entries numbered again are kept apart. */
  gen: number
  /** Every entry of this generation below it is here, or gone from the tag
   *  before this browser could keep it: a sync asks from it. */
  nextSeq: number
  entries: MetLogEntry[]
  /** When this browser last synced it (Date.now()), 0 = never. */
  syncedAt: number
}

export const emptyMetLog = (): MetLog => ({ v: 1, gen: 0, nextSeq: 0, entries: [], syncedAt: 0 })

/** What a sync did: the log as it is now, the entries it added, how many the
 *  tag had already let go of before this browser could keep them (its log is
 *  full and keeps the newest), and how many newer ones didn't come (a read
 *  cut short: the next sync asks for them again). */
export interface MetSync { log: MetLog; added: number; missed: number; unread: number }

/** The same entry: a log that started over has another at that seq (another
 *  time, tag or signal). */
const sameEntry = (a: MetEntry, b: MetEntry) =>
  a.seq === b.seq && a.time === b.time && a.rssi === b.rssi && a.fp === b.fp && a.addr === b.addr && a.name === b.name && a.message === b.message

/**
 * Bring this browser's copy up to date from the tag. `state` is the tag's MET
 * reply; `read(since)` fetches every entry from seq `since` on. A log that
 * started over (a factory reset) gets a new generation and the old entries
 * stay: its seq went back, or the newest entry kept here reads back as
 * another. So while the tag still has that entry, a sync reads from it;
 * otherwise from the copy's next seq.
 */
export async function syncMetLog(log: MetLog | null, state: Pick<MetState, 'firstSeq' | 'nextSeq' | 'logAvailable'>,
                                 read: (since: number) => Promise<MetEntry[]>): Promise<MetSync> {
  const restart = (l: MetLog): MetLog => ({ ...l, gen: l.gen + 1, nextSeq: 0 })
  let base = log ?? emptyMetLog()
  if (state.nextSeq < base.nextSeq) base = restart(base)
  if (!state.logAvailable) return { log: { ...base, syncedAt: Date.now() }, added: 0, missed: 0, unread: 0 }
  let got: MetEntry[] | null = null
  const last = base.entries.reduce<MetLogEntry | null>((n, e) => (e.gen === base.gen && (!n || e.seq > n.seq) ? e : n), null)
  if (last && state.firstSeq <= last.seq && last.seq < state.nextSeq) {
    got = await read(last.seq)
    // Only an entry at that very seq tells: none (a read cut short) says nothing.
    if (got[0]?.seq === last.seq && !sameEntry(got[0], last)) { base = restart(base); got = null }
  }
  if (state.nextSeq === base.nextSeq) return { log: { ...base, syncedAt: Date.now() }, added: 0, missed: 0, unread: 0 }
  const missed = base.nextSeq < state.firstSeq && base.entries.length + base.nextSeq > 0 ? state.firstSeq - base.nextSeq : 0
  got ??= await read(base.nextSeq)
  const have = new Set(base.entries.filter((e) => e.gen === base.gen).map((e) => e.seq))
  const fresh = got.filter((e) => e.seq >= base.nextSeq && !have.has(e.seq)).map((e) => ({ ...e, gen: base.gen }))
  // Held: everything up to the newest that came, and whatever the tag no
  // longer has -- not what it has but didn't send.
  const top = Math.max(fresh.reduce((n, e) => Math.max(n, e.seq + 1), base.nextSeq), state.firstSeq)
  return {
    // Nothing came: the same entries, so a page built on them isn't built again.
    log: { ...base, nextSeq: top, entries: fresh.length ? [...base.entries, ...fresh] : base.entries, syncedAt: Date.now() },
    added: fresh.length,
    missed,
    unread: Math.max(0, state.nextSeq - top),
  }
}

/* IndexedDB, a database of its own ('birb-met'), not the previews' (cache.ts):
 * opening that one at a new version would wait on any tab still holding the
 * old one. Best effort, like the previews: a private window or blocked site
 * data makes IndexedDB throw, and then the table is only what's on the tag. */
const DB = 'birb-met'
const STORE = 'logs'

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

/** Where a tag's copy lives: by its chip id when that can be known, else by
 *  its name (lib/tagkeys.ts), as everything else kept per tag. */
export function metLogKey(t: TagRef): string | null {
  const id = tagKeyId(t)
  return id ? `id.${id}` : t.name ? `name.${t.name}` : null
}

/** A copy that reads back as what was stored, or null. */
function usable(v: unknown): MetLog | null {
  const l = v as Partial<MetLog> | null | undefined
  return l && l.v === 1 && Array.isArray(l.entries) && typeof l.nextSeq === 'number' && typeof l.gen === 'number'
    ? { v: 1, gen: l.gen, nextSeq: l.nextSeq, entries: l.entries, syncedAt: typeof l.syncedAt === 'number' ? l.syncedAt : 0 }
    : null
}

/** This browser's copy of a tag's log, or null (none, or no IndexedDB). */
export async function loadMetLog(t: TagRef): Promise<MetLog | null> {
  const key = metLogKey(t)
  if (!key || typeof indexedDB === 'undefined') return null
  try { return usable(await tx('readonly', (s) => s.get(key))) } catch { return null }
}

/** Keep it (best effort: never breaks a sync). */
export async function saveMetLog(t: TagRef, log: MetLog): Promise<void> {
  const key = metLogKey(t)
  if (!key || typeof indexedDB === 'undefined') return
  try { await tx('readwrite', (s) => s.put(log, key)) } catch { /* ignore */ }
}

/** Forget it: a factory reset, or Clear the log. Under the chip id and the
 *  name alike, as tagkeys.ts forgetTagData does. */
export async function forgetMetLog(name: string | null, chipId?: string | null): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  const keys = [metLogKey({ name, chipId }), name ? `name.${name}` : null].filter((k): k is string => !!k)
  for (const key of new Set(keys)) {
    try { await tx('readwrite', (s) => s.delete(key)) } catch { /* ignore */ }
  }
}
