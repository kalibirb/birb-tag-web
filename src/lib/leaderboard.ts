/**
 * The event leaderboard's public file, leaderboard.json at the site's root:
 * which events each renamed tag went to, as the event beacon heard them.
 * Made from the beacons' logs; the page at /leaderboard/ (src/leaderboard)
 * shows it, and scripts/check-build.mjs refuses a build whose file fails
 * boardProblems().
 *
 *   { v: 1, updated: ISO time,
 *     events: [{ id, name, date: YYYY-MM-DD, tags: how many came }],   newest first
 *     people: [{ id, name, events: [event id, ...] }] }                most events first, then by name;
 *                                                                      each one's events in the order above
 *
 * A person is a tag: its id is a keyed hash of its Bluetooth address, never
 * the address. Only tags whose latest name is one their owner chose are in
 * it. No DOM here: Node runs the tests and the build check against it.
 */

export interface BoardEvent {
  /** 8 lowercase hex, made when the event was first imported. */
  id: string
  name: string
  /** YYYY-MM-DD. */
  date: string
  /** Tags the beacon heard there, renamed or not. */
  tags: number
}

export interface BoardPerson {
  /** 12 lowercase hex. */
  id: string
  /** The tag's name at the latest event it went to. */
  name: string
  /** Its events, in the order of the file's events. */
  events: string[]
}

export interface Board {
  v: 1
  updated: string
  events: BoardEvent[]
  people: BoardPerson[]
}

/** A tag's own name before its owner chose one: BirBTag and six hex digits. */
export const DEFAULT_NAME = /^BirBTag[0-9A-F]{6}$/i
/** A name as the tag takes it (lib/protocol.ts TAG_NAME_RE). */
export const TAG_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,15}$/
export const EVENT_NAME_MAX = 60
const EVENT_ID = /^[0-9a-f]{8}$/
const PERSON_ID = /^[0-9a-f]{12}$/
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/

/** Anything that could be a Bluetooth address: six hex pairs with a
 *  separator (7C:DF:A1:12:34:56, 7c-df-..., spaced), three dotted quads
 *  (7cdf.a112.3456), or twelve hex digits in a row. */
export function addressLike(s: string): boolean {
  return /(?:[0-9a-f]{2}[:\-. _]){5}[0-9a-f]{2}/i.test(s) || /[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}/i.test(s) || /[0-9a-f]{12}/i.test(s)
}

/** A real calendar day as YYYY-MM-DD. */
export function isDate(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

/** An event's name: 1-60 characters of printable text, no address. */
export function eventNameProblem(s: unknown): string | null {
  if (typeof s !== 'string' || !s.trim()) return 'it has no name'
  if (s !== s.trim()) return 'its name starts or ends with a space'
  if (s.length > EVENT_NAME_MAX) return `its name is over ${EVENT_NAME_MAX} characters`
  if (/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(s)) return 'its name has a control character'
  if (addressLike(s)) return 'its name looks like a Bluetooth address'
  return null
}


/** Most events first, then by name (case aside), then id. */
export function byRank(a: BoardPerson, b: BoardPerson): number {
  if (a.events.length !== b.events.length) return b.events.length - a.events.length
  const x = a.name.toLowerCase(), y = b.name.toLowerCase()
  if (x !== y) return x < y ? -1 : 1
  if (a.name !== b.name) return a.name < b.name ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

const keysAre = (o: object, keys: string[]) => {
  const k = Object.keys(o).sort()
  return k.length === keys.length && [...keys].sort().every((x, i) => x === k[i])
}
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** What's wrong with a leaderboard.json, if anything ([] when it's fine):
 *  its shape, every field, the order, no default names and nothing that
 *  looks like a Bluetooth address (the ids aside: they are hashes). */
export function boardProblems(json: unknown): string[] {
  const out: string[] = []
  const no = (s: string) => { if (out.length < 20) out.push(s) }
  if (!isObj(json)) return ['not a JSON object']
  if (!keysAre(json, ['v', 'updated', 'events', 'people'])) no('its fields are not v, updated, events, people')
  if (json.v !== 1) no('v is not 1')
  if (typeof json.updated !== 'string' || !ISO_TIME.test(json.updated)) no('updated is not an ISO time')
  if (!Array.isArray(json.events)) no('events is not a list')
  if (!Array.isArray(json.people)) no('people is not a list')
  const events: unknown[] = Array.isArray(json.events) ? json.events : []
  const people: unknown[] = Array.isArray(json.people) ? json.people : []
  const eventIds = new Set<string>()
  const attendance = new Map<string, number>()
  events.forEach((e, i) => {
    const at = `events[${i}]`
    if (!isObj(e) || !keysAre(e, ['id', 'name', 'date', 'tags'])) return no(`${at} is not {id, name, date, tags}`)
    if (typeof e.id !== 'string' || !EVENT_ID.test(e.id)) no(`${at}.id is not 8 hex`)
    else if (eventIds.has(e.id)) no(`${at}.id is there twice`)
    else eventIds.add(e.id)
    const bad = eventNameProblem(e.name)
    if (bad) no(`${at}: ${bad}`)
    if (!isDate(e.date)) no(`${at}.date is not YYYY-MM-DD`)
    if (!Number.isInteger(e.tags) || (e.tags as number) < 0) no(`${at}.tags is not a count`)
    const prev = events[i - 1]
    if (i > 0 && isObj(prev) && typeof prev.date === 'string' && typeof e.date === 'string' && prev.date < e.date) no(`${at} is out of order (newest first)`)
  })
  const personIds = new Set<string>()
  const order = events.map((e) => (isObj(e) ? e.id : null))
  people.forEach((p, i) => {
    const at = `people[${i}]`
    if (!isObj(p) || !keysAre(p, ['id', 'name', 'events'])) return no(`${at} is not {id, name, events}`)
    if (typeof p.id !== 'string' || !PERSON_ID.test(p.id)) no(`${at}.id is not 12 lowercase hex`)
    else if (personIds.has(p.id)) no(`${at}.id is there twice`)
    else personIds.add(p.id)
    if (typeof p.name !== 'string' || !TAG_NAME.test(p.name)) no(`${at}.name is not a tag name`)
    else if (DEFAULT_NAME.test(p.name)) no(`${at}.name is a default name`)
    else if (addressLike(p.name)) no(`${at}.name looks like a Bluetooth address`)
    if (!Array.isArray(p.events) || !p.events.length) return no(`${at}.events is not a list of events`)
    const seen = new Set<string>()
    for (const id of p.events) {
      if (typeof id !== 'string' || !eventIds.has(id)) no(`${at}.events names an event that isn't in events`)
      else if (seen.has(id)) no(`${at}.events has an event twice`)
      else { seen.add(id); attendance.set(id, (attendance.get(id) ?? 0) + 1) }
    }
    const evs: unknown[] = p.events
    if (evs.some((id, k) => k > 0 && order.indexOf(id) < order.indexOf(evs[k - 1]))) no(`${at}.events is out of order (newest first)`)
    const prev = people[i - 1]
    if (i > 0 && isObj(prev) && Array.isArray(prev.events) && typeof prev.name === 'string' && typeof prev.id === 'string'
      && byRank(prev as unknown as BoardPerson, p as unknown as BoardPerson) > 0) no(`${at} is out of order`)
  })
  for (const e of events) {
    if (isObj(e) && typeof e.id === 'string' && Number.isInteger(e.tags) && (attendance.get(e.id) ?? 0) > (e.tags as number)) {
      no(`event ${e.id} lists more people than its tags`)
    }
  }
  return out
}

/** The file's text checked as well as its JSON: nothing address-like
 *  anywhere in it, whatever the JSON says. */
export function boardTextProblems(text: string): string[] {
  let json: unknown
  try { json = JSON.parse(text) } catch { return ['not JSON'] }
  const out = boardProblems(json)
  if (/(?:[0-9a-f]{2}[:\-. _]){5}[0-9a-f]{2}/i.test(text) || /[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}/i.test(text)) out.push('it holds something like a Bluetooth address')
  return out
}

/** The file, checked: throws its first problem. */
export function parseBoard(json: unknown): Board {
  const bad = boardProblems(json)
  if (bad.length) throw new Error(`leaderboard.json: ${bad[0]}`)
  return json as Board
}

/** Places: the same count, the same place (1, 2, 2, 4). */
export function places(people: readonly BoardPerson[]): number[] {
  const out: number[] = []
  people.forEach((p, i) => { out.push(i > 0 && p.events.length === people[i - 1].events.length ? out[i - 1] : i + 1) })
  return out
}
