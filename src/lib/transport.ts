/**
 * BLE transport for the BirB Tag.
 *
 * Design constraints that shape this file, all from the firmware:
 *
 *  - Strictly stop-and-wait. Every operation is one write then one awaited
 *    reply, so the lock must span the WHOLE round trip. Locking only the write
 *    lets a settings save fired mid-upload interleave and corrupt both.
 *  - Reply echo bytes are NOT unique. 0x73 is both RESP_LED_ACTIVATE_ACK and
 *    RESP_DIRECT_WRITE_REFRESH_SUCCESS, and CONFIG_READ answers one request
 *    with up to 22 frames all echoing 0x40. So: one waiter slot plus a FIFO of
 *    already-arrived frames, matched by predicate. Never a Map<opcode,resolver>.
 *  - The device blocks inside its direct-write END handler for up to 60 s of
 *    panel refresh BEFORE acking. Wire order is: our 0x72 -> silence -> [00 72]
 *    -> [00 73]. Write nothing in that window.
 *  - The tag closes the link itself: 5 minutes after it opened until it is
 *    unlocked on the owner's own PIN, then (INFO flags bit6) after 5 minutes
 *    without a command, or 30 minutes after it opened. Never send
 *    keep-alives: an idle page lets go of the tag. reconnect() brings the
 *    link back to the kept tag (LinkState.tag), unlocked with this page's PIN:
 *    through the same BluetoothDevice while the browser still knows it, else
 *    through the chooser from a click (see forgotten()).
 *  - Single client: advertising stops while connected, so a stale connection or
 *    a second tab makes the tag invisible in the chooser.
 *  - A tag can be out of sight for a minute: it pauses advertising for every
 *    20-60 s paint. Connects keep trying for that long, and a tag that doesn't
 *    answer is woken with a double press of its button, which never changes
 *    its picture.
 */
import { LEGACY_NAME_PREFIX, TAG_NAME_PREFIX, tagIdFrom, tagNameFor } from './bootscreen.ts'
import { isIOS } from './platform.ts'
import {
  CMD, GATT, OTA, STATUS, TIMEOUT, NFC_SUB, GAL_SUB, GAL_CHUNK, GAL_ERR, GAL_LIVE, PIN_DIGITS, NFC_LINK_MAX,
  type Frame, type FirmwareVersion, type GalleryInfo, type GallerySlot, type HaState, type Msd, type TagTime,
  haAdvertName, haPayload, parseHaReply,
  type MetEntry, type MetKey, type MetSettings, type MetState, MET_READ_MAX,
  metPayload, parseMetReply, metReadPayload, parseMetRead, metKeyPayload, parseMetKeyReply,
  type Caps041, type CycleState, type PowerState, CAPS_UNKNOWN, CYCLE_KEEP, NEEDS_041, cycleSetPayload, galleryErrorText, metSetPayload,
  parseCycleState, parsePowerReply, powerPayload, type PassLed, parsePassLedReply, passLedPayload,
  NEEDS_043, type OptsFlags, type SlotOpts, type TagOpts, optsPayload, parseOptsReply,
  encodeFrame, decodeFrame, assertAck, assertFrame, pushChunks, planConfigWrite, nfcUriPayload,
  parseGalleryInfo, parseGallerySlot, parseMsd, crc32, unlockNeedsNewPin,
  parseTimeReply, parseReadLive, parseReadSlot, timePayload, writeLivePayloads, parseFirmwareVersion, dfuRefusal,
  orientPayload, parseOrientReply, factoryResetPayload, factoryResetRefusal, PIN,
  namePayload, parseNameReply, TAG_NAME_RE,
} from './protocol.ts'
import type { Rot } from './live.ts'

export type { FirmwareVersion } from './protocol.ts'

export type LinkPhase = 'idle' | 'connecting' | 'ready' | 'busy' | 'lost'

/** Why a link went without being asked to: 'cap' the tag's limit on how long
 *  a link stays open, 'idle' its limit on a quiet owner's link (both the tag
 *  closing it on time), 'reboot' a reboot() in flight, 'lost' anything else
 *  (out of range, batteries, a crash). */
export type LinkDrop = 'cap' | 'idle' | 'lost' | 'reboot'

/** What reconnect() came to: 'owner' back and unlocked; 'locked' up, waiting
 *  for the PIN to be typed; 'other' a different tag picked in the chooser
 *  that found the tag again -- this work ended, the link is up on that tag,
 *  which wants its own PIN; 'failed' not back (LinkState says why). */
export type ReconnectResult = 'owner' | 'locked' | 'other' | 'failed'

/** Finding the work tag again when the browser has forgotten it
 *  (LinkState.pickAgain): the chooser is 'open' for it, it needs a 'tap' to
 *  open, or it was closed without the tag ('missed'). */
export type PickAgain = 'open' | 'tap' | 'missed'

export interface LinkState {
  phase: LinkPhase
  /** True once the session PIN has been accepted, or if the tag has none. */
  unlocked: boolean
  /** Unlocked with the random PIN on the tag's screen (a new tag, or a
   *  factory reset): the tag allows only SET_PIN until the owner picks their own. */
  mustChangePin: boolean
  deviceName: string | null
  /** ms since connect, for the 5-minute cap. */
  sessionMs: number
  error: string | null
  progress: { label: string; done: number; total: number } | null
  /** The tag this page is working with: set once a link is unlocked on the
   *  owner's own PIN, and kept when the link drops, across reboot() and a
   *  firmware update. Cleared by disconnect(), factoryReset() or picking
   *  another tag. `id` is the browser's device id. */
  tag: { id: string; name: string } | null
  /** reconnect() is running (phase stays 'connecting' meanwhile). */
  reconnecting: boolean
  /** A connect (pick()'s or reconnect()'s) is waiting for the tag to answer:
   *  when it started and when it gives up (Date.now() ms), so a page can
   *  offer a way out. null otherwise. */
  connectWait: { since: number; until: number } | null
  /** Why the last link went (LinkDrop); null while a link is up, after a
   *  close this page asked for, or before any link. */
  drop: LinkDrop | null
  /** Bumped each time a new link becomes the owner's (unlocked on the owner's
   *  own PIN, by hand or by reconnect()), so readings taken on an older link
   *  can be told from fresh ones. 0 before the first. */
  epoch: number
  /** The browser has forgotten the work tag's device (forgotten()), so only
   *  its chooser finds it again, and that opens only from a click. 'open': it
   *  is up for the tag now; 'tap': one tap on Reconnect, or on anything that
   *  talks to the tag, opens it; 'missed': it was closed without the tag.
   *  null otherwise. */
  pickAgain: PickAgain | null
}

/** The tag's link limits and the reconnect's pacing, in ms. Mutable so tests
 *  can run them quickly. */
export const LINK_TIMING = {
  /** A link not unlocked on the owner's own PIN (any link, without INFO flags
   *  bit6) closes this long after it opened. */
  capMs: 300_000,
  /** INFO flags bit6: the owner's link closes after this long without a
   *  command... */
  idleMs: 300_000,
  /** ...or this long after it opened, whichever comes first. */
  ceilingMs: 1_800_000,
  /** How close to a limit a drop must come to count as the tag's timeout:
   *  the tag's clocks start a little before ours (connect latency) or after
   *  (a command queued behind a refresh). */
  slackMs: 10_000,
  /** One connect attempt, cancelled after this: Chrome's connect() can wait
   *  forever. */
  connectMs: 15_000,
  /** Between connect attempts. The tag may be painting for 20-60 s with its
   *  advertising paused. */
  retryMs: 1_500,
  /** How long the connect after pick()'s chooser keeps trying: long enough
   *  for a tag that was just told to paint to finish (Chrome on Android and
   *  Windows gives up on one connect well before that). */
  pickMs: 45_000,
  /** A drop this soon after reboot() is the reboot. */
  rebootMs: 5_000,
  /** How long the reply to a request that timed out may still come: one
   *  sent during a paint is answered after it (20-60 s). */
  lateMs: 75_000,
  /** A slot's return paints by itself over the owner's idle link, the tag
   *  deaf for 20-60 s (OdLink.inBackWindow). From this long before the due
   *  time INFO gave (back_left_min, rounded up)... */
  backEarlyMs: 60_000,
  /** ...until this long after it, or after the last request sent since (the
   *  tag waits for 3 s of quiet), a request gets a paint's time to answer. */
  backLateMs: 75_000,
  /** Chrome on macOS drops a device from its cache 180 s after a scan last
   *  heard it (see forgotten()). On a Mac, a reconnect clicked this long after
   *  the chooser last found the tag opens the chooser straight away, rather
   *  than a connect that can only fail. */
  forgetMs: 170_000,
  /** How long after a click the page may still open the chooser: Chrome's
   *  transient user activation lasts 5 s (requestDevice() needs it). */
  gestureMs: 5_000,
}

/** Dev: a stand-in for the browser's chooser, for the devices it owns (the
 *  simulated tag's, sim/device.ts simChooser), so finding a forgotten tag
 *  again can be tried against the simulator. */
export interface DevChooser {
  owns(device: BluetoothDevice): boolean
  request(options: RequestDeviceOptions): Promise<BluetoothDevice>
}

/** Manufacturer data company id in the tag's advert (OpenDisplay's MSD). */
const COMPANY_ID = 0x2446

/** Whether the chooser may filter by manufacturer data. Not on an iPhone or
 *  iPad (lib/platform.ts: an iPad may call itself a Mac): Web Bluetooth there comes from a
 *  stand-in app like Bluefy, whose parser can't read a manufacturerData filter
 *  ("request payload could not be parsed") and then never answers -- so the
 *  retry without it would never come. */
function mfrFilters(): boolean {
  return !isIOS()
}

/** What a connect or reconnect that never reached the tag says: what to do. A
 *  double press wakes the tag for a minute without changing its picture
 *  (a single press shows the next one). UNREACHABLE_SHORT is
 *  just what happened, for a page that says what to do beside it. */
export const UNREACHABLE_SHORT = "Couldn't reach the tag."
export const UNREACHABLE = `${UNREACHABLE_SHORT} Double-press its button to wake it, then try again.`
/** Smart Power: a tag that sleeps sends nothing until a
 *  press wakes it. What the page says instead of the wake hint when the tag
 *  is probably asleep (OdLink.probablyAsleep). */
export const ASLEEP_TIP = "It's probably asleep (Smart Power). Double-press its button (two blue blinks) to wake it, then try again."
export const UNREACHABLE_ASLEEP = `${UNREACHABLE_SHORT} ${ASLEEP_TIP}`

/** What ensureOnline() says when the tag has to be found in the chooser
 *  again (LinkState.pickAgain): an action can't go ahead until it is.
 *  `asleep`: the tag is probably asleep (Smart Power), so a closed list says so. */
export function pickAgainText(kind: PickAgain, name: string, asleep = false): string {
  switch (kind) {
    case 'open': return `Pick ${name} in the list.`
    case 'tap': return `This browser lost track of ${name} while it was disconnected. Tap Reconnect, then pick ${name} in the list.`
    case 'missed': return asleep ? `${name} wasn't picked in the list. ${ASLEEP_TIP}`
      : `${name} wasn't picked in the list. Not there? Double-press its button so it shows up (two blue blinks), then tap Reconnect.`
  }
}

/** A name as the browser reports it, up to its first NUL: a Mac or an iPhone
 *  may have kept it padded, or with the tail of the name before it
 *  ("BlueJayBirb40"). */
export function cleanName(n: string | null | undefined): string | null {
  const c = (n ?? '').split('\u0000')[0].trim()
  return c || null
}

const hx = (n: number) => `0x${n.toString(16).padStart(2, '0')}`
/** FF <cmd> A1/A2: the tag wants the PIN (it gates every read). */
const pinNack = (f: Frame) =>
  f.len === 3 && ((f.status === STATUS.NACK && (f.data[0] === PIN.REQUIRED || f.data[0] === PIN.CHANGE_REQUIRED))
    // OpenDisplay's "authenticate first", which a tag with Home Assistant
    // access on sends for the config: locked, as far as this page goes.
    || (f.status === STATUS.ACK && f.data[0] === 0xfe))

/** The gallery sub a 0x78 reply answers, where it says: an ack's first byte,
 *  a NACK's second (FF 78 err sub). Null for the 3-byte refusals (A1, A2,
 *  FE), which don't say, and for any other reply. */
const replySub = (f: Frame): number | null => {
  if (f.echo !== (CMD.GALLERY & 0xff)) return null
  const s = f.status === STATUS.NACK ? (f.len >= 4 ? f.data[1] : undefined) : f.data[0]
  return s !== undefined && s < 0x80 ? s : null
}

/** What onDisconnected hands a pending waiter: never a real frame. */
const DISCONNECTED: Frame = { status: 0xff, echo: 0, data: new Uint8Array([0xde]), len: 3 }

/** Where this browser remembers a tag's name, by its address. */
const NAME_KEY_PREFIX = 'birb.name.'
const nameKey = (d: BluetoothDevice) => `${NAME_KEY_PREFIX}${d.id}`

/** A remembered name, and whether the tag itself said it (INFO rev 6, a NAME
 *  reply) or only the browser. `chipId`:
 *  the six hex digits INFO rev 6 gave for that tag, so a link that names the
 *  tag one way (its default name, or a name its owner chose) can offer the
 *  other too. */
export interface NameMemo { name: string; fromTag: boolean; chipId?: string }

function parseMemo(raw: string | null): NameMemo | null {
  if (!raw) return null
  if (!raw.startsWith('{')) return { name: raw, fromTag: false }
  try {
    const m = JSON.parse(raw) as Partial<NameMemo>
    if (typeof m.name !== 'string' || !m.name) return null
    const chipId = typeof m.chipId === 'string' && /^[0-9A-F]{6}$/.test(m.chipId) ? m.chipId : undefined
    return { name: m.name, fromTag: m.fromTag === true, ...(chipId ? { chipId } : {}) }
  } catch { return null }
}

function readMemo(d: BluetoothDevice): NameMemo | null {
  try { return parseMemo(localStorage.getItem(nameKey(d))) } catch { return null }
}

function writeMemo(d: BluetoothDevice, m: NameMemo) {
  try { localStorage.setItem(nameKey(d), m.fromTag ? JSON.stringify(m) : m.name) } catch { /* ignore */ }
}

/** Every name this browser remembers for a tag, one per address it has seen
 *  (none in a private window, or with storage blocked). */
export function nameMemos(): NameMemo[] {
  const out: NameMemo[] = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(NAME_KEY_PREFIX)) continue
      const m = parseMemo(localStorage.getItem(key))
      if (m) out.push(m)
    }
  } catch { /* private window, blocked storage */ }
  return out
}

/** The chip id this browser heard a tag give (INFO rev 6), by its device id,
 *  or null: what the page keeps about a tag (lib/tagkeys.ts) is found by it
 *  before this link's INFO is in. */
export function rememberedChipId(deviceId: string): string | null {
  try { return parseMemo(localStorage.getItem(`${NAME_KEY_PREFIX}${deviceId}`))?.chipId ?? null } catch { return null }
}

/** The most names a tag link's chooser filters on: a tag's own names
 *  and the ones this browser heard for it, in a short list. Their twins for
 *  Home Assistant's window (haAdvertName) come on top. */
const LINK_NAMES_MAX = 8

/** OD + a chip id: a tag's old default name. */
const isLegacyName = (name: string) => name.startsWith(LEGACY_NAME_PREFIX) && tagIdFrom(name) !== null

/** The chooser's filters for the tag a tag's link names: the name given, its
 *  chip id's default names (BirBTag + id, and the old OD + id), and what this
 *  browser learned from the tag itself (INFO rev 6). A Mac or an iPhone
 *  matches the name it kept for the address, other browsers the name the tag
 *  advertises now, so a link to a renamed tag finds it either way. The name
 *  given is matched as a prefix too (a Mac may keep a renamed tag's name with
 *  the tail of the one before it, see cleanName); that filter also asks for
 *  the tag's manufacturer data (`mfr`), or a link to "K" would list every
 *  device starting with K. pick() drops it for a browser that refuses the
 *  member. Then each name but an OD one again as Home Assistant's window has
 *  it (haAdvertName), exact: a tag in that window advertises as nothing
 *  else. Empty for no name and no id. */
function linkFilters(t: { name?: string | null; id?: string | null }, mfr = true): BluetoothLEScanFilter[] {
  const memos = nameMemos().filter((m) => m.fromTag && m.chipId && TAG_NAME_RE.test(m.name))
  const ids = new Set<string>()
  if (t.id) ids.add(t.id)
  if (t.name) for (const m of memos) if (m.name === t.name) ids.add(m.chipId!)
  const names = new Set<string>()
  if (t.name) names.add(t.name)
  for (const id of ids) {
    names.add(tagNameFor(id))
    names.add(`${LEGACY_NAME_PREFIX}${id}`)
  }
  for (const m of memos) if (ids.has(m.chipId!)) names.add(m.name)
  // The name given is also kept as an exact filter, first: the usual link is
  // the tag's default name from its own QR code, and an exact name needs
  // nothing from the advert but the name.
  const kept = [...names].slice(0, LINK_NAMES_MAX)
  const twins = kept.filter((name) => !isLegacyName(name)).map(haAdvertName).filter((name) => !kept.includes(name))
  return [
    ...kept.flatMap((name): BluetoothLEScanFilter[] => (name !== t.name ? [{ name }]
      : [{ name }, mfr ? { namePrefix: name, manufacturerData: [{ companyIdentifier: COMPANY_ID }] } : { namePrefix: name }])),
    ...twins.map((name) => ({ name })),
  ]
}

/** A tag's own name. What the tag last said wins: a Mac, an iPhone or Windows
 *  keeps reporting the name it first saw for an address, so after a rename
 *  device.name is stale. Otherwise the browser's name, remembered by id. */
function tagName(d: BluetoothDevice): string | null {
  const memo = readMemo(d)
  if (memo?.fromTag) return memo.name
  const n = cleanName(d.name)
  // "OTA" is the AppLoader (a browser may keep showing it after); "BirBTag" +
  // fewer than six hex digits is a name cut short: keep the full one seen before.
  if (n && n !== OTA.name && !/^BirBTag[0-9A-F]{0,5}$/i.test(n)) {
    writeMemo(d, { name: n, fromTag: false })
    return n
  }
  return memo?.name ?? n
}

/** A reply the tag didn't send in time. The message is for a toast; `what`
 *  and `ms` say which and after how long. It keeps "timed out": Slots tells
 *  a tag without the gallery by it (isTagTimeout is the better test). */
export class TagTimeout extends Error {
  what: string
  ms: number
  constructor(what: string, ms: number) {
    super('The tag timed out. Try again.')
    this.name = 'TagTimeout'
    this.what = what
    this.ms = ms
  }
}
export const isTagTimeout = (e: unknown): e is TagTimeout => e instanceof TagTimeout

/** An erase that certainly didn't happen: the tag refused it, or was never
 *  asked. Any other failure leaves that unknown: it may be the reply that was
 *  lost. */
export class NotErased extends Error {}

/** Run an erase, then `forget` what this browser keeps of what it took. A
 *  lost reply doesn't mean it wasn't erased, so that forgets too. A refusal
 *  doesn't: the tag has it all still, and is asked again. */
export async function eraseThenForget(erase: () => Promise<void>, forget: () => Promise<unknown>): Promise<void> {
  try { await erase() } catch (e) {
    if (!(e instanceof NotErased)) await forget()
    throw e
  }
  await forget()
}

/** Errors unlock() throws for the tag's "wrong PIN, or locked out" NACK. */
const wrongPin = (e: unknown) => (e as { wrongPin?: boolean } | null)?.wrongPin === true
/** connect()'s errors that trying again can't fix: the tag is in its
 *  AppLoader (an update has to be finished first), or a Mac or an iPhone kept
 *  an old copy of its services (only a Bluetooth restart clears it). */
const inBootloader = (e: unknown) => (e as { inBootloader?: boolean } | null)?.inBootloader === true
const staleCopy = (e: unknown) => (e as { staleServices?: boolean } | null)?.staleServices === true
/** The device picked has neither the tag's service nor its AppLoader's: most
 *  likely another device whose name matched. A plain Error, not the
 *  NotFoundError behind it, so nothing takes it for a chooser that found
 *  nothing (hooks/useConnect.ts). */
const notTag = (e: unknown) => (e as { notTag?: boolean } | null)?.notTag === true
const NOT_A_TAG = "That device isn't a BirB Tag: it doesn't have the tag's Bluetooth service. Connect again and choose the tag's name in the list."
/** How many times reconnect() meets the AppLoader before it stops: leaving an
 *  AppLoader whose old app is whole boots that app, so the next try may find
 *  it back. */
const BOOTLOADER_TRIES = 3

/** Wait `ms`, or less if `signal` fires. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return }
    const done = () => { clearTimeout(t); signal.removeEventListener('abort', done); resolve() }
    const t = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

/** macOS and iOS: CoreBluetooth. It keeps a copy of a device's services (and
 *  name) per address, and in Chrome its write-without-response has no
 *  back-pressure (lib/ota.ts). */
export function appleBluetooth(): boolean {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent ?? '' : ''
  return /Macintosh|Mac OS X|iPhone|iPad/.test(ua)
}

/** What to do when Apple's copy of the tag's services is from an older
 *  firmware: the pipe then fails to open, or to take its first write,
 *  typically with "GATT operation not permitted". Only a Bluetooth restart
 *  clears that copy. */
export function staleServicesAdvice(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent ?? '' : ''
  return /iPhone|iPad/.test(ua)
    ? "This iPhone kept an old copy of the tag's Bluetooth services from before a firmware change. Turn Bluetooth off "
      + 'and on in Settings, then connect again.'
    : "This Mac kept an old copy of the tag's Bluetooth services from before a firmware change. Turn the Mac's "
      + 'Bluetooth off and on (or run: sudo pkill bluetoothd), then connect again.'
}

const errName = (e: unknown) => (e as { name?: string } | null)?.name ?? ''
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))
/** "GATT operation not permitted.": what a write or a CCCD write to a handle
 *  that is something else now looks like. */
const notPermitted = (e: unknown) => errName(e) === 'NotSupportedError' || /not permitted/i.test(errMsg(e))
/** The chooser ran, or can't run at all, so asking again would only show it
 *  twice: nothing picked or the user closed it (NotFoundError, or a message
 *  that says cancelled), no user gesture (SecurityError, NotAllowedError), or
 *  stopped (AbortError). */
const chooserAnswered = (e: unknown) =>
  ['NotFoundError', 'SecurityError', 'NotAllowedError', 'AbortError'].includes(errName(e)) || /cancel/i.test(errMsg(e))
/** The chooser was closed without a device: cancelled, or nothing picked
 *  (Chrome says the same for both, and for a list that stayed empty). */
const chooserClosed = (e: unknown) =>
  (errName(e) === 'NotFoundError' && /cancel/i.test(errMsg(e))) || errName(e) === 'AbortError'

/**
 * The browser has forgotten the device: Chrome's DEVICE_NO_LONGER_IN_RANGE,
 * a NetworkError "Bluetooth Device is no longer in range.".
 *
 * Chrome on macOS drops a device from its cache 180 s after it last heard it
 * advertise, unless it is paired or connected, and in stable Chrome only the
 * chooser scans. The tag's own closes come 5 minutes or more after the
 * chooser, so every gatt.connect() on the kept BluetoothDevice then fails at
 * once with this, whatever the tag does. Chrome on Android can drop one the
 * same way. Only the chooser brings it back, so the reconnect stops and the
 * chooser opens from the next click (reconnect()).
 *
 * Deliberately narrow (this name and these words): an ordinary NetworkError
 * is still tried again.
 */
export const forgotten = (e: unknown) => errName(e) === 'NetworkError' && /no longer in range/i.test(errMsg(e))

/** A failed connect that another try may fix: the tag not reached (this
 *  page's timeout, or the browser's connect failing) or a link that dropped
 *  as it came up. Not the tag waiting in its bootloader, Apple's stale copy
 *  of its services, a device without the tag's service, a refused
 *  permission, or a device the browser has forgotten (forgotten()). */
const retryable = (e: unknown) =>
  !inBootloader(e) && !staleCopy(e) && !notTag(e) && !forgotten(e)
  && !['NotFoundError', 'SecurityError', 'NotAllowedError'].includes(errName(e))

/**
 * Chrome on macOS, which forgets a device 3 minutes after it last heard it
 * (forgotten()). By the user agent or the client hints' platform, not
 * navigator.platform alone (Node reports "MacIntel" too); a touch screen
 * rules out an iPad asking for the desktop site. Used only to open the
 * chooser without the doomed direct connect first, and for what the
 * reconnect bar says.
 */
export function macBluetooth(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent ?? ''
  const hint = (navigator as { userAgentData?: { platform?: string } }).userAgentData?.platform ?? ''
  const mac = /Macintosh|Mac OS X/.test(ua) || hint === 'macOS'
  return mac && !/iPhone|iPad|iPod/.test(ua) && (navigator.maxTouchPoints ?? 0) <= 1
}

/** The page still has the transient user activation a click gives, where
 *  the browser says (navigator.userActivation, Chrome 72+); unknown: true,
 *  and requestDevice() itself refuses with a SecurityError when it hasn't. */
function activationLive(): boolean {
  if (typeof navigator === 'undefined') return false
  return (navigator as { userActivation?: { isActive?: boolean } }).userActivation?.isActive ?? true
}

export class OdLink {
  private device: BluetoothDevice | null = null
  private chr: BluetoothRemoteGATTCharacteristic | null = null
  private queue: Frame[] = []
  private waiter: ((f: Frame) => void) | null = null
  /** Replies still owed to requests that timed out, each until `until`. The
   *  tag answers a request sent during a paint only after it (20-60 s,
   *  live-spec 2.13), and a slot's return paints by itself over an idle link.
   *  Taken for the next request's reply, a late one would answer
   *  every later request with the one before's (every gallery reply echoes
   *  0x78), so onNotify drops it. `sub`: a gallery request's, which its
   *  reply names. */
  private owed: { match: (f: Frame) => boolean; sub: number | null; until: number }[] = []
  /** The gallery sub of the last write, or null for another command: a
   *  gallery reply naming another sub answers an earlier request. */
  private sentSub: number | null = null
  /** A slot's return pending on this page's tag, as its last INFO
   *  said: when it is due at the latest (Date.now() ms; INFO rounds its
   *  minutes up), and the last request sent since it could have started.
   *  null: none pending, or no INFO has said. A press on the tag starts one
   *  no INFO has said yet: settle() covers changes whatever this says. */
  private back: { deviceId: string; due: number; last: number } | null = null
  /** The last write went while that return could be painting
   *  (inBackWindow): its reply gets a paint's time. */
  private sentInBack = false
  private chain: Promise<unknown> = Promise.resolve()
  private connectedAt = 0
  private listeners = new Set<(s: LinkState) => void>()
  /** The PIN this connection unlocked with, kept only to refuse "changing" the
   *  random PIN to itself. Never stored anywhere. */
  private unlockPin: string | null = null
  /** The PIN that last unlocked (or was set on) a tag in this page session,
   *  and which tag. Memory only, never stored: it lets a firmware update
   *  unlock the tag again after its reboot. Forgotten as soon as the tag
   *  refuses it (unlock()). */
  private pinMemo: { deviceId: string; pin: string } | null = null
  /** ENTER_DFU or FACTORY_RESET in flight: the tag closing the link is
   *  expected, not 'lost'. */
  private dropExpected = false
  /** A write went through on this link: a stale copy of the services shows
   *  on the first one. */
  private wrote = false
  /** The tag this page works with (LinkState.tag) and its BluetoothDevice,
   *  kept for reconnect(): the chooser can't be shown without a click. */
  private work: { device: BluetoothDevice; name: string } | null = null
  /** This link was unlocked on the owner's own PIN. */
  private ownerLink = false
  /** When this page last sent a command on the owner's link: the tag counts
   *  its idle time from there (it never hears from a quiet page). */
  private lastActive = 0
  /** What the tag's INFO said, by device id: its chip id (for its default
   *  name) and whether it closes the owner's link on idleness (flags bit6). */
  private fwInfo: { deviceId: string; chipId: string | null; idle: boolean } | null = null
  /** Smart Power as the tag last said it (INFO or a POWER reply),
   *  by device id, and when this page asked it to sleep now: whether a tag
   *  that doesn't answer is probably asleep (probablyAsleep). Kept when the
   *  link goes, and through disconnect(): Sleep now disconnects. */
  private powerMemo: { deviceId: string; power: PowerState; sleptAt: number | null } | null = null
  /** What the tag on this link can do (`v041`: INFO features bit3, a MET
   *  reply of ver 3 or a CYCLE reply with 0.41's tail), by the link's
   *  characteristic: a new link, even to the same tag, asks again (it may
   *  have been updated since). An INFO that couldn't be read leaves it unset
   *  (Caps041 'unknown'). `v043`: INFO features bit4, null until an INFO on
   *  this link said either way; `v045` its bit6. */
  private linkCaps: { chr: BluetoothRemoteGATTCharacteristic; v041: boolean; v043: boolean | null; v045: boolean | null } | null = null
  /** How long a frame the tag on this link takes (its INFO: the 2.6" and the
   *  2.9" panel differ), by the link's characteristic: a new link, even to
   *  the same tag, asks again. */
  private linkFrame: { chr: BluetoothRemoteGATTCharacteristic; bytes: number } | null = null
  /** When reboot() last asked for a reset: the drop that follows is that. */
  private rebootAt = 0
  /** A connect attempt this page is cancelling itself: its disconnect event
   *  is not a drop. */
  private cancelling: BluetoothDevice | null = null
  /** The running reconnect(), for single flight, and its stop switch. */
  private reconnectRun: Promise<ReconnectResult> | null = null
  private reconnectStop: AbortController | null = null
  /** Bumped when this page takes the link somewhere else (disconnect(), a new
   *  pick, a reconnect stopped): a reconnect() or pick() still unwinding must
   *  not write over that. */
  private gen = 0
  /** Why the last reconnect() gave up, when retrying can't help (connect()'s
   *  inBootloader / staleCopy errors): ensureOnline() says it instead of
   *  "not reached". */
  private reconnectBlocked: string | null = null
  /** The stop switch of the connect after pick()'s chooser: disconnect()
   *  and the next pick end it, between attempts too. */
  private pickStop: AbortController | null = null
  /** The firmware version a device last reported (FIRMWARE_VERSION, open
   *  before the PIN): whether new batteries keep its PIN (0.31) decides what
   *  a refused automatic unlock says. */
  private fwVersion: { deviceId: string; major: number; minor: number } | null = null
  /** When a click last asked for a reconnect (reconnect() or ensureOnline()
   *  with `gesture`): the chooser may open within LINK_TIMING.gestureMs of
   *  it, also from a reconnect that was already running. */
  private gestureAt = 0
  /** The device the chooser last returned, and when: its scan had just heard
   *  it, which is what keeps Chrome on a Mac from forgetting it (forgotten()). */
  private heard: { id: string; at: number } | null = null
  /** Dev: the chooser for simulated devices (setDevChooser()). */
  private devChooser: DevChooser | null = null
  /** Bumped by every connect(): one that connectBounded() stopped waiting
   *  for is told apart from the attempt after it, if it ever comes up. */
  private connectToken = 0

  private state: LinkState = {
    phase: 'idle', deviceName: null, sessionMs: 0, error: null, progress: null,
    unlocked: false, mustChangePin: false, tag: null, reconnecting: false, drop: null, epoch: 0, connectWait: null,
    pickAgain: null,
  }

  // ------------------------------------------------------------------ state
  subscribe(fn: (s: LinkState) => void): () => void {
    this.listeners.add(fn)
    fn(this.state)
    return () => this.listeners.delete(fn)
  }

  getState(): LinkState { return this.state }

  private set(patch: Partial<LinkState>) {
    this.state = { ...this.state, ...patch }
    for (const l of this.listeners) l(this.state)
  }

  get sessionElapsedMs(): number {
    return this.connectedAt ? Date.now() - this.connectedAt : 0
  }

  // ------------------------------------------------------------- connection
  static supported(): boolean {
    return typeof navigator !== 'undefined' && 'bluetooth' in navigator
  }

  /** Dev: the chooser to use for the devices `c` owns (DevChooser), or none. */
  setDevChooser(c: DevChooser | null) { this.devChooser = c }
  /** `device` (default: this link's) is a simulated tag's: a dev chooser owns it. */
  isSimulated(device?: BluetoothDevice | null): boolean {
    const d = device ?? this.device
    return !!d && !!this.devChooser?.owns(d)
  }

  /**
   * Must be reached from a real user gesture. Transient activation is a
   * timestamp window (~5 s in Chrome), not a token awaits consume, so an await
   * of something *fast* beforehand is fine - just nothing slow.
   *
   * `target`: only this tag, from its link (QR code, NFC): its six-hex id (a
   * string), its name, or both (linkFilters).
   *
   * The connect after the chooser keeps trying for LINK_TIMING.pickMs, with
   * LinkState.connectWait set meanwhile, then says what to do (UNREACHABLE).
   * It stops on `signal` or disconnect().
   */
  async pick(target: string | { name?: string | null; id?: string | null } | null = null,
             { signal }: { signal?: AbortSignal } = {}): Promise<void> {
    this.stopReconnect()
    this.assertNotConnected()
    if (!OdLink.supported()) {
      throw new Error(
        'Web Bluetooth is unavailable. On iPhone or iPad, open this page in Bluefy: ' +
        'Safari does not support it and every iOS browser is WebKit.',
      )
    }
    const t = typeof target === 'string' ? { id: target } : target ?? {}
    // disconnect() or another pick meanwhile takes the link: this one then
    // only unwinds, leaving the state to them.
    const gen = ++this.gen
    this.set({ phase: 'connecting', error: null })
    let device: BluetoothDevice
    try {
      // The 0x2446 service UUID is in the SCAN RESPONSE only (the 31-byte adv
      // PDU is full), so a services filter relies on the platform merging scan
      // response data - true on Android and desktop Chrome. Keep a namePrefix
      // arm as fallback, and declare optionalServices or getPrimaryService
      // throws SecurityError (a namePrefix filter grants no service access).
      // OTA.service too: permissions are granted per chooser call, and the
      // firmware update reconnects to this same device in its AppLoader
      // (lib/ota.ts), which needs that service allowed already.
      // Names: BirBTag + id (the whole name is in the scan response), the old
      // OD + id, or whatever the owner chose, which the name prefixes miss: the
      // manufacturer data arm finds those from the advertising PDU itself. A
      // browser that refuses manufacturerData is asked again without it
      // (requestDevice).
      const mfr = mfrFilters()
      const named = linkFilters(t, mfr)
      const basic: BluetoothLEScanFilter[] = [{ services: [GATT.service] }, { namePrefix: TAG_NAME_PREFIX }, { namePrefix: LEGACY_NAME_PREFIX }]
      device = named.length
        ? await this.requestDevice(named, named.some((f) => f.manufacturerData) ? linkFilters(t, false) : undefined)
        : mfr ? await this.requestDevice([...basic, { manufacturerData: [{ companyIdentifier: COMPANY_ID }] }], basic)
          : await this.requestDevice(basic)
      if (gen !== this.gen) throw new Error('Connection attempt cancelled.')
    } catch (e) {
      if (gen === this.gen) this.set({ phase: 'idle', error: (e as Error).message })
      throw e
    }
    await this.connectPicked(device, gen, signal)
  }

  /** Connect to a device obtained some other way than the chooser, as pick()
   *  does after it: patiently, with LinkState.connectWait. The simulated tag
   *  (sim/connect.ts) comes in here. `chosen`: the device stands for one a
   *  chooser just returned, so a later reconnect on a Mac may open the
   *  chooser first (macForgot()). */
  async attachPatiently(device: BluetoothDevice, { signal, chosen }: { signal?: AbortSignal; chosen?: boolean } = {}): Promise<void> {
    this.stopReconnect()
    this.assertNotConnected()
    if (chosen) this.heard = { id: device.id, at: Date.now() }
    const gen = ++this.gen
    this.set({ phase: 'connecting', error: null })
    await this.connectPicked(device, gen, signal)
  }

  /** The connect after the chooser (or attachPatiently). A link that came up
   *  but couldn't be used is closed: the tag doesn't advertise while it is
   *  connected. */
  private async connectPicked(device: BluetoothDevice, gen: number, signal?: AbortSignal): Promise<void> {
    try {
      await this.connectPatiently(device, gen, signal)
    } catch (e) {
      this.dropHalfOpen(device)
      if (gen === this.gen) this.set({ phase: 'idle', error: (e as Error).message })
      throw e
    }
  }

  /** pick()'s connect: attempts bounded by connectMs, every retryMs until
   *  pickMs is up, while LinkState.connectWait says so. What retrying can't
   *  fix (retryable()) is thrown at once, and so is a stop (`signal`,
   *  disconnect(), another pick). Not reached in time: UNREACHABLE. */
  private async connectPatiently(device: BluetoothDevice, gen: number, signal?: AbortSignal): Promise<void> {
    this.pickStop?.abort()
    const stop = new AbortController()
    const onAbort = () => stop.abort()
    if (signal?.aborted) stop.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    this.pickStop = stop
    const since = Date.now()
    const until = since + LINK_TIMING.pickMs
    this.set({ connectWait: { since, until } })
    try {
      for (;;) {
        this.useDevice(device)
        try {
          await this.connectBounded(device, stop.signal, Math.max(1, Math.min(LINK_TIMING.connectMs, until - Date.now())))
          return
        } catch (e) {
          this.dropHalfOpen(device)
          if (stop.signal.aborted || gen !== this.gen) throw new Error('Connection attempt cancelled.', { cause: e })
          if (!retryable(e)) throw e
          if (Date.now() + LINK_TIMING.retryMs >= until) throw new Error(this.unreachable(device.id), { cause: e })
        }
        await pause(LINK_TIMING.retryMs, stop.signal)
        if (stop.signal.aborted || gen !== this.gen) throw new Error('Connection attempt cancelled.')
      }
    } finally {
      signal?.removeEventListener('abort', onAbort)
      if (this.pickStop === stop) this.pickStop = null
      if (gen === this.gen) this.set({ connectWait: null })
    }
  }

  /** The chooser, or with `fallback` when the browser refuses `filters`. A
   *  browser that doesn't know a filter member (manufacturerData) refuses the
   *  whole request before showing anything: Chrome sees an empty filter and
   *  throws a TypeError, and a polyfill (Bluefy, beacio on iOS) may say
   *  NotSupportedError, or throw straight away. The click still counts
   *  (requestDevice only checks it, and the refusal comes first), so ask
   *  again with the fallback -- but never after the chooser was shown and
   *  closed.
   *
   *  `forDevice`: finding that device again (reconnect()) -- the dev chooser
   *  stands in for the browser's when it owns it. The device returned was
   *  just heard by the chooser's scan (LINK_TIMING.forgetMs). */
  private async requestDevice(filters: BluetoothLEScanFilter[], fallback?: BluetoothLEScanFilter[],
                              forDevice?: BluetoothDevice): Promise<BluetoothDevice> {
    const optionalServices = [GATT.service, OTA.service]
    const dev = forDevice && this.devChooser?.owns(forDevice) ? this.devChooser : null
    const ask = (f: BluetoothLEScanFilter[]) =>
      dev ? dev.request({ filters: f, optionalServices }) : navigator.bluetooth.requestDevice({ filters: f, optionalServices })
    let device: BluetoothDevice | null = null
    if (fallback) {
      try {
        device = await ask(filters)
      } catch (e) {
        if (chooserAnswered(e)) throw e
      }
    }
    device ??= await ask(fallback ?? filters)
    this.heard = { id: device.id, at: Date.now() }
    return device
  }

  /** Connect to a device obtained some other way than the chooser, once --
   *  the tests and the firmware update's reconnects hand one in here.
   *  Everything after this is the same code path as a real tag. */
  async attach(device: BluetoothDevice): Promise<void> {
    this.assertNotConnected()
    this.useDevice(device)
    try {
      await this.connect()
    } catch (e) {
      this.dropHalfOpen(device)
      this.set({ phase: 'idle', error: (e as Error).message })
      throw e
    }
  }

  /** The device the next connect() is for. The one it replaces stops
   *  reporting its drops here; a different tag from the one this page was
   *  working with ends that work (and its automatic unlock). */
  private useDevice(device: BluetoothDevice) {
    const old = this.device
    if (old && old !== device) {
      try { old.removeEventListener('gattserverdisconnected', this.onDisconnected) } catch { /* noop */ }
    }
    this.device = device
    if (this.work && this.work.device.id !== device.id) {
      this.work = null
      this.set({ tag: null, drop: null, pickAgain: null })
    } else if (this.work) {
      this.work = { ...this.work, device }
    }
  }

  /** After a failed connect: let go of the device and any link that came up.
   *  Only if it is still this link's device: a cancelled reconnect unwinds
   *  after the user may have picked another. */
  private dropHalfOpen(d: BluetoothDevice | null) {
    try { d?.removeEventListener('gattserverdisconnected', this.onDisconnected) } catch { /* noop */ }
    try { if (d?.gatt?.connected) d.gatt.disconnect() } catch { /* noop */ }
    if (this.device !== d) return
    try { this.chr?.removeEventListener('characteristicvaluechanged', this.onNotify) } catch { /* noop */ }
    this.device = null
    this.chr = null
    this.connectedAt = 0
  }

  /** One link at a time: a second connect must not replace a live device. */
  private assertNotConnected() {
    const p = this.state.phase
    if (p === 'connecting' || p === 'ready' || p === 'busy') throw new Error('Already connected, or connecting.')
  }

  async connect(): Promise<void> {
    const device = this.device
    if (!device) throw new Error('no device chosen yet')
    const token = ++this.connectToken
    /** connectBounded() stopped waiting for this attempt (a newer one took
     *  its place), or the page moved on to another device meanwhile. */
    const superseded = () => token !== this.connectToken || this.device !== device
    this.set({ phase: 'connecting', error: null, deviceName: tagName(device) })

    device.addEventListener('gattserverdisconnected', this.onDisconnected)

    const server = await device.gatt!.connect()
    if (superseded()) throw this.leftBehind(device)
    // The tag's link timers start about now, not after discovery.
    const opened = Date.now()
    let svc: BluetoothRemoteGATTService
    try {
      svc = await server.getPrimaryService(GATT.service)
    } catch (e) {
      if (superseded()) throw this.leftBehind(device)
      // No 0x2446: is it the tag's AppLoader (an update was interrupted, or
      // is waiting)? Say so, keeping the error's name for callers that check it.
      if ((e as DOMException).name === 'NotFoundError') {
        const ota = await server.getPrimaryService(OTA.service).then(() => 'yes', (x: unknown) => (errName(x) === 'NotFoundError' ? 'no' : '?'))
        if (ota === 'yes') {
          throw Object.assign(new DOMException(
            'This tag is in its bootloader (it shows up as "OTA"): its firmware update has to be finished first.',
            'NotFoundError'), { inBootloader: true })
        }
        // Neither service: not a tag at all (a name prefix can match anything).
        if (ota === 'no') throw Object.assign(new Error(NOT_A_TAG, { cause: e }), { notTag: true })
      }
      throw e
    }
    if (superseded()) throw this.leftBehind(device)
    let chr: BluetoothRemoteGATTCharacteristic
    try {
      chr = await svc.getCharacteristic(GATT.characteristic)
      if (superseded()) throw this.leftBehind(device)
      chr.addEventListener('characteristicvaluechanged', this.onNotify)
      await chr.startNotifications()
    } catch (e) {
      if (superseded()) throw this.leftBehind(device)
      // On a Mac or an iPhone, with the link still up: its copy of the
      // services is from an older firmware.
      if (appleBluetooth() && device.gatt?.connected) {
        throw Object.assign(new Error(staleServicesAdvice(), { cause: e }), { staleServices: true })
      }
      throw e
    }
    // Replaced meanwhile (disconnect(), another pick, a newer attempt): this
    // link is nobody's -- or the newer attempt's, on the same device, which
    // shares the listener (EventTarget adds a listener once).
    if (superseded()) {
      if (this.device !== device) {
        try { chr.removeEventListener('characteristicvaluechanged', this.onNotify) } catch { /* noop */ }
      }
      throw this.leftBehind(device)
    }
    // Dropped while it came up: onDisconnected leaves that to this connect
    // (it is not a link yet), so fail it here rather than report it ready.
    if (!device.gatt?.connected) {
      try { chr.removeEventListener('characteristicvaluechanged', this.onNotify) } catch { /* noop */ }
      throw new Error('Tag disconnected.')
    }

    this.chr = chr
    this.queue = []
    this.waiter = null
    this.owed = []
    this.wrote = false
    this.connectedAt = opened
    this.unlockPin = null
    this.ownerLink = false
    this.rebootAt = 0                          // a new link: the next drop is not that reboot
    this.set({ phase: 'ready', deviceName: tagName(device), sessionMs: 0, unlocked: false, mustChangePin: false, drop: null, pickAgain: null })
  }

  /** A connect() nothing waits for any more. A link it brought up is let go
   *  -- unless the page is still on that device, where a newer attempt is
   *  using it (the browser answers both connects with the same link). */
  private leftBehind(device: BluetoothDevice): Error {
    if (this.device !== device) {
      try { device.removeEventListener('gattserverdisconnected', this.onDisconnected) } catch { /* noop */ }
      try { if (device.gatt?.connected) device.gatt.disconnect() } catch { /* noop */ }
    }
    return new Error('Connection attempt cancelled.')
  }

  private onDisconnected = (ev?: Event) => {
    const d = (ev?.target ?? null) as BluetoothDevice | null
    // A device this link has moved on from, or a connect this page is
    // cancelling itself: not a drop.
    if (d && (d !== this.device || d === this.cancelling)) return
    // A link still coming up (connect() hasn't finished) that drops is a
    // failed connect, which connect() reports and pick() or reconnect() try
    // again: saying 'lost' meanwhile would end the wait on the page (and free
    // its Connect buttons) while they go on.
    if (this.state.phase === 'connecting') return
    const drop = this.dropReason()
    this.chr = null
    this.connectedAt = 0
    const pending = this.waiter
    this.waiter = null
    // Entering the bootloader, or wiping itself: the tag closes the link
    // itself, possibly before its echo was read. Keep the queue;
    // enterBootloader() / factoryReset() finish the detach.
    if (this.dropExpected) { pending?.(DISCONNECTED); return }
    // Disconnect clears the device's session, long-write buffer, chunked config
    // and chunked NFC state, and aborts any in-flight display write. There is
    // no resume: a drop mid-upload costs a full 16.5 KB re-send.
    this.queue = []
    this.owed = []
    this.ownerLink = false
    pending?.(DISCONNECTED)
    this.set({ phase: 'lost', progress: null, error: 'Tag disconnected.', unlocked: false, mustChangePin: false, drop })
  }

  /** Why the link just went, from how long it was open and how long this page
   *  was quiet, against the tag's limits (LINK_TIMING). */
  private dropReason(): LinkDrop {
    const now = Date.now()
    if (now - this.rebootAt < LINK_TIMING.rebootMs) return 'reboot'
    if (!this.connectedAt) return 'lost'
    const open = now - this.connectedAt
    const near = (ms: number, limit: number) => ms >= limit - LINK_TIMING.slackMs
    const idleFw = !!this.fwInfo && this.fwInfo.deviceId === this.device?.id && this.fwInfo.idle
    if (this.ownerLink && idleFw) {
      if (near(open, LINK_TIMING.ceilingMs)) return 'cap'
      return near(now - this.lastActive, LINK_TIMING.idleMs) ? 'idle' : 'lost'
    }
    return near(open, LINK_TIMING.capMs) ? 'cap' : 'lost'
  }

  private onNotify = (ev: Event) => {
    const dv = (ev.target as BluetoothRemoteGATTCharacteristic).value
    if (!dv) return
    let f: Frame
    try {
      f = decodeFrame(new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength))
    } catch { return }
    this.noteInfo(f)
    if (this.stale(f)) return
    const w = this.waiter
    if (w) { this.waiter = null; w(f) } else { this.queue.push(f) }
  }

  /** Any INFO the tag answers, a late one too: whether a slot's return is
   *  pending, and in how many minutes, as things stood then. */
  private noteInfo(f: Frame) {
    if (f.status !== STATUS.ACK || replySub(f) !== GAL_SUB.INFO || !this.device) return
    let info: GalleryInfo
    try { info = parseGalleryInfo(f.data) } catch { return }
    this.back = info.canComeBack && info.backSlot !== null && info.backLeftMin > 0
      ? { deviceId: this.device.id, due: Date.now() + info.backLeftMin * 60_000, last: 0 } : null
  }

  /** A request sent now may wait behind a slot's return: on the
   *  owner's link (one that never unlocked holds it off until it closes),
   *  from LINK_TIMING.backEarlyMs before the due time INFO gave until
   *  backLateMs after it, or after the last request sent meanwhile -- which
   *  this one now is. What it adds to settle(): a read on its own (a list,
   *  the Pass log) isn't reported failed when INFO said a return was due. */
  private inBackWindow(): boolean {
    const b = this.back, now = Date.now()
    if (!b || !this.ownerLink || b.deviceId !== this.device?.id) return false
    if (now < b.due - LINK_TIMING.backEarlyMs || now > Math.max(b.due, b.last) + LINK_TIMING.backLateMs) return false
    b.last = now
    return true
  }

  /** A reply to no request still waiting: one owed (a request that timed
   *  out), or a gallery reply naming another sub than the last write's. */
  private stale(f: Frame): boolean {
    const sub = replySub(f)
    if (this.owed.length) {
      const now = Date.now()
      this.owed = this.owed.filter((o) => o.until > now)
      const i = this.owed.findIndex((o) => o.match(f) && (sub === null || o.sub === null || o.sub === sub))
      if (i >= 0) { this.owed.splice(i, 1); return true }
    }
    return sub !== null && this.sentSub !== null && sub !== this.sentSub
  }

  /** Close the link and end the work with this tag: no reconnect, and the
   *  session PIN is forgotten. Stops a reconnect() in flight, and the connect
   *  of a pick() still waiting. */
  async disconnect(): Promise<void> {
    this.stopReconnect()
    this.pickStop?.abort()
    this.pickStop = null
    this.gen++
    const d = this.device
    this.device = null
    this.chr = null
    this.connectedAt = 0
    this.queue = []
    this.waiter = null
    this.owed = []
    this.back = null
    try { d?.removeEventListener('gattserverdisconnected', this.onDisconnected) } catch { /* noop */ }
    // Also when not connected yet: gatt.disconnect() aborts a connect() still
    // waiting (a pick's, after the chooser), which could otherwise wait forever.
    try { d?.gatt?.disconnect() } catch { /* noop */ }
    this.unlockPin = null
    this.pinMemo = null
    this.work = null
    this.ownerLink = false
    this.set({
      phase: 'idle', deviceName: null, sessionMs: 0, progress: null, error: null, unlocked: false, mustChangePin: false,
      tag: null, reconnecting: false, drop: null, connectWait: null, pickAgain: null,
    })
  }

  /** The PIN that unlocked a tag in this page session (memory only), or null.
   *  Survives enterBootloader() and a dropped link; cleared by disconnect(),
   *  and when the tag refuses it. */
  get sessionPin(): string | null { return this.pinMemo?.pin ?? null }

  /** sessionPin, but only if it was used on this device. */
  sessionPinFor(device: BluetoothDevice): string | null {
    return this.pinMemo && this.pinMemo.deviceId === device.id ? this.pinMemo.pin : null
  }

  private rememberPin(pin: string) {
    if (this.device) this.pinMemo = { deviceId: this.device.id, pin }
  }

  /** This link is now the owner's: the work tag is this one, and the epoch
   *  moves on the first time for each link. */
  private becameOwner() {
    const d = this.device
    if (!d) return
    this.lastActive = Date.now()
    // Back on the owner's link: the tag is awake, whatever Sleep now asked.
    if (this.powerMemo?.deviceId === d.id) this.powerMemo = { ...this.powerMemo, sleptAt: null }
    const epoch = this.ownerLink ? this.state.epoch : this.state.epoch + 1
    this.ownerLink = true
    const name = this.state.deviceName ?? tagName(d) ?? cleanName(d.name) ?? 'BirB Tag'
    this.work = { device: d, name }
    this.set({ tag: { id: d.id, name }, epoch })
  }

  /** The tag said its own name (INFO rev 6, a NAME reply): show it, keep it
   *  for this address ahead of what the browser reports, with the chip id
   *  INFO gave (so a tag's link naming it either way finds it, see
   *  linkFilters), and use it for the work tag. */
  private adoptName(name: string) {
    const d = this.device
    if (!d) return
    const memo = readMemo(d)
    const chipId = (this.fwInfo?.deviceId === d.id ? this.fwInfo.chipId : null) ?? memo?.chipId
    if (!memo || memo.name !== name || !memo.fromTag || memo.chipId !== chipId) {
      writeMemo(d, { name, fromTag: true, ...(chipId ? { chipId } : {}) })
    }
    const patch: Partial<LinkState> = {}
    if (this.state.deviceName !== name) patch.deviceName = name
    if (this.work && this.work.device.id === d.id && this.work.name !== name) {
      this.work = { ...this.work, name }
      patch.tag = { id: d.id, name }
    }
    if (Object.keys(patch).length) this.set(patch)
  }

  // -------------------------------------------------------------- reconnect
  /**
   * Bring the link to the work tag (LinkState.tag) back, after the tag closed
   * it, a reboot, or a drop: the same BluetoothDevice, no chooser, while the
   * browser still knows it. Each connect is abandoned after
   * LINK_TIMING.connectMs and retried every retryMs for up to `budgetMs`.
   * Stops on `signal` or disconnect().
   *
   * Once the browser has forgotten the device (forgotten()) only the chooser
   * brings it back. With `gesture` (called straight from a click) it opens in
   * that click's time, filtered to this tag, and on a Mac without the doomed
   * connect first (macForgot()). The same tag picked: the work goes on.
   * Another tag picked: this work ends and that tag asks for its own PIN
   * ('other'). Without a click, or with the chooser closed, it stops with
   * LinkState.pickAgain saying what is needed. One chooser per reconnect.
   *
   * Once connected it unlocks ONCE with this page's PIN for that tag. A wrong
   * PIN is forgotten and gives 'locked', never retried automatically: each
   * wrong PIN spends one of the tag's five tries. 'locked' too when there is
   * no PIN to use, or the tag is on its random PIN; the link is then up,
   * waiting for the PIN to be typed. 'owner': back, unlocked, epoch bumped.
   * 'failed': no work tag, not reached, stopped, or what retrying can't fix
   * (the reason as the error).
   *
   * Single flight: a second call while one runs gets the same promise (its
   * options ignored, except `gesture`: a click counts for the run it starts
   * or joins, never a later one).
   */
  reconnect(opts: { signal?: AbortSignal; budgetMs?: number; gesture?: boolean } = {}): Promise<ReconnectResult> {
    if (opts.gesture) this.gestureAt = Date.now()
    if (this.reconnectRun) return this.reconnectRun
    const run = this.runReconnect(opts).finally(() => {
      if (this.reconnectRun === run) this.reconnectRun = null
      this.gestureAt = 0                       // the click was for this run, not a later one
    })
    this.reconnectRun = run
    return run
  }

  private async runReconnect({ signal, budgetMs = 90_000 }: { signal?: AbortSignal; budgetMs?: number }): Promise<ReconnectResult> {
    this.reconnectBlocked = null
    const work = this.work
    if (!work) return 'failed'
    let device = work.device
    const s = this.state
    if (s.phase === 'ready' || s.phase === 'busy') {
      if (this.device?.id !== device.id) return 'failed'
      if (s.unlocked && !s.mustChangePin) return 'owner'
      return this.unlockOnce(device)
    }
    if (s.phase === 'connecting') return 'failed'           // a pick or attach is under way
    const stop = new AbortController()
    const onAbort = () => stop.abort()
    if (signal?.aborted) return 'failed'
    signal?.addEventListener('abort', onAbort, { once: true })
    this.reconnectStop = stop
    const gen = this.gen
    const mine = () => gen === this.gen
    const since = Date.now()
    let deadline = since + budgetMs
    // The cheap direct connect goes first (a forgotten device fails it in
    // milliseconds, well inside the click's time) -- except, from a click on
    // a Mac, when the chooser last found the tag longer ago than Chrome keeps
    // a device: that connect can only fail, so straight to the chooser.
    let findAgain = this.mayChoose() && this.macForgot(device)
    this.set({ reconnecting: true, phase: 'connecting', error: null, deviceName: work.name, connectWait: { since, until: deadline } })
    try {
      let blocked: unknown = null
      let bootloader = 0
      /** What the browser said: it forgot the tag, or why its chooser didn't open. */
      let said: unknown = null
      let chose = false
      let closed = false
      for (;;) {
        if (stop.signal.aborted) break
        if (findAgain) {
          // One chooser per reconnect, and only in a click's time.
          if (chose || !this.mayChoose()) break
          chose = true
          const found = await this.chooseAgain(work)
          if (stop.signal.aborted || !mine()) break
          if ('closed' in found) { closed = true; break }
          if ('refused' in found) { said = found.refused; break }
          if (found.device.id !== work.device.id) {
            // Another tag: this work ends (useDevice), and the link goes to
            // that tag, which asks for its own PIN. Nothing is sent to it.
            this.set({ reconnecting: false, pickAgain: null })
            try {
              await this.connectPicked(found.device, gen, stop.signal)
              return 'other'
            } catch { return 'failed' }
          }
          // The same tag, just heard: it connects now -- patiently, as after
          // pick()'s chooser, in case it has started a paint since.
          device = found.device
          findAgain = false
          said = null
          deadline = Date.now() + LINK_TIMING.pickMs
          this.set({ pickAgain: null, connectWait: { since: Date.now(), until: deadline } })
          continue
        }
        try {
          await this.openOnce(device, stop.signal)
        } catch (e) {
          if (stop.signal.aborted) break
          // Forgotten: another connect fails the same way until the chooser
          // has found the tag again.
          if (forgotten(e)) { said = e; findAgain = true; continue }
          if (staleCopy(e) || notTag(e) || (inBootloader(e) && ++bootloader >= BOOTLOADER_TRIES)) { blocked = e; break }
          if (Date.now() + LINK_TIMING.retryMs >= deadline) break
          await pause(LINK_TIMING.retryMs, stop.signal)
          continue
        }
        const r = await this.unlockOnce(device)
        return r
      }
      // Not reached, or stopped. After disconnect() or a new pick the link is
      // theirs; otherwise it is still lost, and the work tag kept.
      if (mine()) {
        this.reconnectBlocked = blocked ? errMsg(blocked) : null
        const stopped = stop.signal.aborted
        if (findAgain) {
          // Closed without the tag now, or before with no chooser shown since:
          // it wasn't in the list. Otherwise one tap opens it.
          const missed = closed || (!chose && s.pickAgain === 'missed')
          this.set({ phase: 'lost', pickAgain: missed ? 'missed' : 'tap', error: stopped || !said || missed ? null : errMsg(said) })
        } else {
          this.set({ phase: 'lost', pickAgain: null, error: stopped ? null : this.reconnectBlocked ?? this.unreachable(work.device.id) })
        }
      }
      return 'failed'
    } finally {
      signal?.removeEventListener('abort', onAbort)
      if (this.reconnectStop === stop) this.reconnectStop = null
      if (mine()) this.set({ reconnecting: false, connectWait: null })
    }
  }

  /** A click asked for the reconnect running now (`gesture`) within the
   *  time its transient activation lasts, so the chooser may open; where
   *  the browser says (navigator.userActivation), it decides. */
  private mayChoose(): boolean {
    return Date.now() - this.gestureAt <= LINK_TIMING.gestureMs && activationLive()
  }

  /** On a Mac, the chooser last found this tag longer ago than Chrome keeps
   *  a device it doesn't hear (LINK_TIMING.forgetMs), so with the link down
   *  a direct connect can only fail. Not known (the device came some other
   *  way, or since a page reload): false, and the connect finds out. */
  private macForgot(device: BluetoothDevice): boolean {
    return macBluetooth() && this.heard?.id === device.id && Date.now() - this.heard.at > LINK_TIMING.forgetMs
  }

  /** The chooser, filtered to the work tag, to find it again (reconnect()):
   *  the device picked (the same tag, or another), or why none was --
   *  `closed` without one (cancelled, or the tag not in the list), `refused`
   *  (no click to show it for after all, no Bluetooth). */
  private async chooseAgain(work: { device: BluetoothDevice; name: string }):
      Promise<{ device: BluetoothDevice } | { closed: unknown } | { refused: unknown }> {
    this.set({ pickAgain: 'open', connectWait: null })
    if (!OdLink.supported() && !this.devChooser?.owns(work.device)) {
      return { refused: new Error('This browser has no Bluetooth to find the tag with.') }
    }
    const d = work.device
    const chipId = (this.fwInfo?.deviceId === d.id ? this.fwInfo.chipId : null) ?? readMemo(d)?.chipId ?? tagIdFrom(work.name)
    // Its name now, and the name the browser keeps for its address -- on a
    // Mac possibly an older one, which is the one its list shows.
    const kept = cleanName(d.name)
    const names = [work.name, ...(kept && kept !== work.name && kept !== OTA.name ? [kept] : [])]
    const filtersFor = (mfr: boolean) => {
      const seen = new Set<string>()
      return names.flatMap((name) => linkFilters({ name, id: chipId }, mfr)).filter((f) => {
        const k = JSON.stringify(f)
        return !seen.has(k) && !!seen.add(k)
      })
    }
    const filters = filtersFor(mfrFilters())
    try {
      return { device: await this.requestDevice(filters, filters.some((f) => f.manufacturerData) ? filtersFor(false) : undefined, d) }
    } catch (e) {
      return chooserClosed(e) ? { closed: e } : { refused: e }
    }
  }

  /** One connect to `device` for reconnect(), bounded as connectBounded(). */
  private async openOnce(device: BluetoothDevice, signal: AbortSignal): Promise<void> {
    this.useDevice(device)
    try {
      await this.connectBounded(device, signal)
    } catch (e) {
      this.dropHalfOpen(device)
      throw e
    }
  }

  /** connect() to `device` (this link's device by now), bounded: after `ms`
   *  or on `signal` it is cancelled (gatt.disconnect(), not reported as a
   *  drop) and no longer waited for. Chrome's connect() can wait forever, and
   *  even a disconnect() may not cancel it; connect() lets go of a link such
   *  an attempt brings up later (superseded). Out of time: UNREACHABLE;
   *  stopped: "Connection attempt cancelled.". */
  private async connectBounded(device: BluetoothDevice, signal?: AbortSignal, ms = LINK_TIMING.connectMs): Promise<void> {
    if (signal?.aborted) throw new Error('Connection attempt cancelled.')
    const ended: { why: 'time' | 'stop' | null } = { why: null }
    let timer: ReturnType<typeof setTimeout> | undefined
    let onAbort: (() => void) | undefined
    const bound = new Promise<never>((_, reject) => {
      const cancel = (reason: 'time' | 'stop') => {
        if (ended.why) return
        ended.why = reason
        this.connectToken++                    // whatever it does now, nobody waits for it
        this.cancelling = device
        try { device.gatt?.disconnect() } catch { /* noop */ }
        reject(new Error(reason === 'time' ? this.unreachable(device.id) : 'Connection attempt cancelled.'))
      }
      timer = setTimeout(() => cancel('time'), ms)
      onAbort = () => cancel('stop')
      signal?.addEventListener('abort', onAbort, { once: true })
    })
    try {
      await Promise.race([this.connect(), bound])
      if (this.cancelling === device) throw new Error('Connection attempt cancelled.')
    } catch (e) {
      if (ended.why === 'time') throw new Error(this.unreachable(device.id), { cause: e })
      if (ended.why === 'stop' || signal?.aborted) throw new Error('Connection attempt cancelled.', { cause: e })
      throw e
    } finally {
      clearTimeout(timer)
      if (onAbort) signal?.removeEventListener('abort', onAbort)
      if (this.cancelling === device) this.cancelling = null
    }
  }

  /** The one automatic UNLOCK of a reconnect (see reconnect()). A wrong PIN
   *  makes unlock() forget it, so it is never sent again by itself. */
  private async unlockOnce(device: BluetoothDevice): Promise<ReconnectResult> {
    const pin = this.sessionPinFor(device)
    if (!pin) return 'locked'
    try {
      await this.unlock(pin)
    } catch (e) {
      if (wrongPin(e)) {
        this.set({ error: await this.refusedPinText(device) })
        return 'locked'
      }
      // No answer: a link still up just needs the PIN typed.
      return this.state.phase === 'ready' ? 'locked' : 'failed'
    }
    return this.state.mustChangePin ? 'locked' : 'owner'
  }

  /** Why the PIN this page remembered may have stopped working, by what the
   *  tag runs (0.31 and later: new batteries keep the owner's PIN; 0.43 and
   *  later: the owner may have hidden it from three presses, which INFO tells
   *  only after the PIN). Either way the tag may instead have locked itself
   *  after five wrong tries, which answers UNLOCK exactly as a wrong PIN
   *  does. The version is open before the PIN: read on this link, else the
   *  last one this device gave. */
  private async refusedPinText(device: BluetoothDevice): Promise<string> {
    try { await this.firmwareVersion() } catch { /* the link went, or no answer */ }
    const v = this.fwVersion?.deviceId === device.id ? this.fwVersion : null
    const lockable = v && (v.major > 0 || v.minor >= 43)
    return v && (v.major > 0 || v.minor >= 31)
      ? "The PIN this page remembered didn't unlock the tag: it was changed (from another phone, or by a factory reset), or the tag locked itself after five wrong tries — then take its batteries out and put them back, and your PIN stays. Enter the tag's PIN — three presses of its button show it on its screen"
        + (lockable ? ' (if you hid it there, new batteries do).' : '.')
      : "The PIN this page remembered didn't unlock the tag (new batteries bring a new PIN before firmware 0.31, and clear a lock after five wrong tries). Enter the PIN on its screen — three presses of its button show it."
  }

  /** Stop a running reconnect(), leaving the link to whoever called. */
  private stopReconnect() {
    if (!this.reconnectStop) return
    this.reconnectStop.abort()
    this.reconnectStop = null
    this.gen++
    this.set({ reconnecting: false, connectWait: null })
    if (this.state.phase === 'connecting') this.set({ phase: 'lost' })
    // Its chooser was up: the tag still has to be found in it.
    if (this.state.pickAgain === 'open') this.set({ pickAgain: 'tap' })
  }

  /**
   * Before a command: make sure the link to the work tag is up and unlocked
   * on the owner's PIN, reconnecting if it isn't. Resolves at once when it is,
   * or when this page has no work tag (the command then fails as usual).
   * `gesture`: called straight from a click (reconnect()). Throws what stands
   * in the way: the PIN to type, the tag to pick in the chooser
   * (pickAgainText()), another tag picked, UNREACHABLE, or why retrying
   * can't help.
   */
  async ensureOnline(opts: { signal?: AbortSignal; budgetMs?: number; gesture?: boolean } = {}): Promise<void> {
    const work = this.work
    if (!work) return
    const s = this.state
    if ((s.phase === 'ready' || s.phase === 'busy') && s.unlocked && !s.mustChangePin && this.device?.id === work.device.id) return
    const r = await this.reconnect(opts)
    if (r === 'owner') return
    if (r === 'locked') throw new Error("Enter the tag's PIN to continue.")
    if (r === 'other') {
      throw new Error(`That's ${this.state.deviceName ?? 'another tag'}, not ${work.name}: enter its PIN to use it, or pick ${work.name} again.`)
    }
    const again = this.state.pickAgain
    const asleep = this.probablyAsleep(work.device.id)
    throw new Error(again ? pickAgainText(again, work.name, asleep) : this.reconnectBlocked ?? this.unreachable(work.device.id))
  }

  /**
   * Smart Power: the tag with this device id is probably
   * asleep -- its INFO (or a POWER reply) said Smart Power is on and Home
   * Assistant access doesn't hold it awake, and this page either asked it to
   * sleep now, or last used it on the owner's link longer ago than its sleep
   * timeout. Only a guess: a press on the tag, or a Pass meeting, keeps it
   * awake too, unseen here. False for a tag whose INFO hasn't said.
   */
  probablyAsleep(deviceId: string | null | undefined): boolean {
    const m = this.powerMemo
    if (!deviceId || !m || m.deviceId !== deviceId || !m.power.on || m.power.haHold) return false
    return m.sleptAt !== null || Date.now() - this.lastActive > m.power.sleepMin * 60_000
  }

  /** What a connect that never reached the tag says: UNREACHABLE, or, for a
   *  tag that is probably asleep, that a press wakes it. */
  private unreachable(deviceId: string | null | undefined): string {
    return this.probablyAsleep(deviceId) ? UNREACHABLE_ASLEEP : UNREACHABLE
  }

  /** The tag on this link said what it can do (INFO, POWER, MET): kept by
   *  its device id for probablyAsleep, and by the link for the new forms. */
  private notePower(power: PowerState | null, sleptAt?: number | null) {
    const d = this.device
    if (!d) return
    if (!power) { if (this.powerMemo?.deviceId === d.id) this.powerMemo = null; return }
    const was = this.powerMemo?.deviceId === d.id ? this.powerMemo.sleptAt : null
    this.powerMemo = { deviceId: d.id, power, sleptAt: sleptAt !== undefined ? sleptAt : power.sleepNow ? was ?? Date.now() : null }
  }

  /** Whether this link's tag has 0.41's Smart Power, Pass Auto and
   *  auto-cycle limit: 'yes' when its INFO said so (features bit3), or its
   *  MET (ver 3) or CYCLE reply (with the tail) on this link; 'no' when INFO
   *  on this link answered without bit3 -- asked now (INFO, inside a
   *  transaction) if nothing on this link has said yet. Never POWER itself:
   *  older firmware is never probed. 'unknown' when INFO couldn't be read (no
   *  answer, or refused): then nothing in an older form goes either. */
  private async linkV041(): Promise<Caps041> {
    const l = this.linkCaps
    if (l && this.chr && l.chr === this.chr) return l.v041 ? 'yes' : 'no'
    try {
      await this.send(CMD.GALLERY, [GAL_SUB.INFO])
      const f = await this.expect(this.echo(CMD.GALLERY & 0xff), TIMEOUT.ordinary, 'gallery info')
      if (f.status !== STATUS.ACK) return 'unknown'
      const info = parseGalleryInfo(f.data)
      this.noteCaps(info.canSmartPower, info.canSlotOptions, info.canComeBack)
      this.notePower(info.power)
      return info.canSmartPower ? 'yes' : 'no'
    } catch { return 'unknown' }
  }

  /** Whether this link's tag has 0.43's setup lock and slot options (OPTS):
   *  'yes' when its INFO on this link said so (features bit4), 'no' when it
   *  answered without it -- asked now (INFO, inside a transaction) if no
   *  INFO on this link has said. Never OPTS itself: older firmware is never
   *  probed. 'unknown' when INFO couldn't be read. */
  private async linkV043(): Promise<Caps041> {
    const l = this.linkCaps
    if (l && this.chr && l.chr === this.chr && l.v043 !== null) return l.v043 ? 'yes' : 'no'
    try {
      await this.send(CMD.GALLERY, [GAL_SUB.INFO])
      const f = await this.expect(this.echo(CMD.GALLERY & 0xff), TIMEOUT.ordinary, 'gallery info')
      if (f.status !== STATUS.ACK) return 'unknown'
      const info = parseGalleryInfo(f.data)
      this.noteCaps(info.canSmartPower, info.canSlotOptions, info.canComeBack)
      this.notePower(info.power)
      return info.canSlotOptions ? 'yes' : 'no'
    } catch { return 'unknown' }
  }

  /** What the tag on this link said it can do: 0.41's forms (true once
   *  anything said so), and from an INFO 0.43's and 0.45's (`v043`, `v045`,
   *  as it said). */
  private noteCaps(v041: boolean, v043?: boolean, v045?: boolean) {
    if (!this.chr) return
    const was = this.linkCaps?.chr === this.chr ? this.linkCaps : null
    this.linkCaps = { chr: this.chr, v041: v041 || !!was?.v041, v043: v043 ?? was?.v043 ?? null, v045: v045 ?? was?.v045 ?? null }
  }

  /**
   * Send ENTER_DFU and hand the device over for a firmware update (lib/ota.ts).
   * Needs an unlocked link; refusals come back as clear errors and leave the
   * link as it was. On success the tag has acked and closes the link itself,
   * then resets into its AppLoader ("OTA", same address): the device is
   * detached from this link without the 'lost' flow -- phase 'idle', no error
   * -- and returned, possibly still connected for a moment. `acked`: the
   * tag's [00 51] was seen, so it is certainly resetting.
   *
   * No echo within 1.5 s, or the link dropping first, counts as entered, as in
   * scripts/ble_ota.py: the AppLoader reconnect then tells for sure. So does a
   * write that fails as the link goes: the tag may reset before the write
   * response, and a browser may report the failed write before the drop.
   */
  async enterBootloader(): Promise<{ device: BluetoothDevice; acked: boolean }> {
    return this.change(async () => {
      const device = this.device
      if (!device || !this.chr) throw new Error('Connect to the tag first.')
      this.dropExpected = true
      let acked = false
      try {
        try {
          await this.send(CMD.ENTER_DFU)
        } catch (e) {
          // Only a failure with the link still up a moment later, and no ack
          // from the tag meanwhile, is a real one.
          const dropped = await this.linkDrops(device, TIMEOUT.dfuEcho)
          if (!dropped && !this.queue.some(this.echo(CMD.ENTER_DFU & 0xff))) throw e
        }
        const f = await this.expect(this.echo(CMD.ENTER_DFU & 0xff), TIMEOUT.dfuEcho, 'bootloader entry', false).catch(() => null)
        const refused = f && dfuRefusal(f)
        if (refused) throw new Error(refused)
        acked = f !== null
      } catch (e) {
        this.dropExpected = false
        if (!this.chr) {                        // refused, and the link went too
          this.queue = []
          this.set({ phase: 'lost', progress: null, error: 'Tag disconnected.' })
        }
        throw e
      }
      this.dropExpected = false
      this.detach(device)
      return { device, acked }
    })
  }

  /** Let go of a device the tag is closing the link to on purpose (update
   *  mode, a wipe): phase 'idle', no error -- never the 'lost' flow. The work
   *  tag stays (a firmware update comes back to it). */
  private detach(device: BluetoothDevice) {
    try { device.removeEventListener('gattserverdisconnected', this.onDisconnected) } catch { /* noop */ }
    try { this.chr?.removeEventListener('characteristicvaluechanged', this.onNotify) } catch { /* noop */ }
    this.device = null
    this.chr = null
    this.connectedAt = 0
    this.queue = []
    this.waiter = null
    this.owed = []
    this.unlockPin = null
    this.ownerLink = false
    this.set({ phase: 'idle', deviceName: null, sessionMs: 0, progress: null, error: null, unlocked: false, mustChangePin: false, drop: null, pickAgain: null })
  }

  /**
   * Wipe the tag (gallery FACTORY_RESET, INFO rev 4; needs the owner's own
   * PIN): every slot with its NFC link and live text, the stored orientation,
   * auto-cycle, the name (back to BirBTag + its id), the clock and the PIN.
   * The tag acks at once, closes the link, wipes from its main loop and
   * resets onto a fresh random PIN on its boot screen, like a new tag; its
   * configuration is kept. Refusals (locked, busy, older firmware) come back
   * as clear errors (NotErased) and leave the link as it was. On success the
   * link is detached without the 'lost' flow, and this page ends its work
   * with the tag and forgets its session PIN and the name it kept for it.
   */
  async factoryReset(): Promise<void> {
    return this.eraseChange(async () => {
      const device = this.device
      if (!device || !this.chr) throw new NotErased('Connect to the tag first.')
      this.dropExpected = true
      let f: Frame
      try {
        await this.send(CMD.GALLERY, factoryResetPayload())
        f = await this.expect(this.echo(CMD.GALLERY & 0xff), TIMEOUT.ordinary, 'erase request')
        const refused = factoryResetRefusal(f)
        if (refused) throw f.status === STATUS.NACK ? new NotErased(refused) : new Error(refused)
      } catch (e) {
        this.dropExpected = false
        if (!this.chr) {                        // the link went, with no answer seen
          this.queue = []
          this.set({ phase: 'lost', progress: null,
            error: 'The link dropped before the tag answered. Connect again: if the tag shows a new PIN, it was erased.' })
        }
        throw e
      }
      // The tag closes the link itself; if it hasn't in a moment, close it here.
      await this.linkDrops(device, TIMEOUT.resetClose)
      this.dropExpected = false
      this.detach(device)
      try { if (device.gatt?.connected) device.gatt.disconnect() } catch { /* noop */ }
      if (this.pinMemo?.deviceId === device.id) this.pinMemo = null
      if (this.work?.device.id === device.id) { this.work = null; this.set({ tag: null }) }
      try { localStorage.removeItem(nameKey(device)) } catch { /* ignore */ }
    })
  }

  /** True once this link has dropped -- already, or within `ms`. */
  private linkDrops(device: BluetoothDevice, ms: number): Promise<boolean> {
    if (!this.chr || !device.gatt?.connected) return Promise.resolve(true)
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(t)
        device.removeEventListener('gattserverdisconnected', done)
        resolve(!this.chr || !device.gatt?.connected)
      }
      const t = setTimeout(done, ms)
      device.addEventListener('gattserverdisconnected', done)
    })
  }

  // ------------------------------------------------------------ primitives
  /** Serialise whole round trips, not individual writes. */
  private transaction<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn)
    this.chain = run.catch(() => undefined)
    return run
  }

  /** A round trip that changes the tag: a transaction, behind settle(). */
  private change<T>(fn: () => Promise<T>): Promise<T> {
    return this.transaction(async () => { await this.settle(); return fn() })
  }

  /** change() for an erase: what stops it before its frame goes is a NotErased. */
  private eraseChange<T>(fn: () => Promise<T>): Promise<T> {
    return this.transaction(async () => {
      try { await this.settle() } catch (e) { throw new NotErased((e as Error).message, { cause: e }) }
      return fn()
    })
  }

  /** The owner's link to a tag whose INFO on this link said it can come
   *  back: a slot's return, or a press, may paint over it by itself,
   *  the tag deaf for 20-60 s. */
  private paintsOver(): boolean {
    const l = this.linkCaps
    return this.ownerLink && !!this.chr && l?.chr === this.chr && l.v045 === true
  }

  /** Inside a transaction, before the first frame of a change (paintsOver):
   *  an INFO with a paint's time to answer. A paint the tag started by
   *  itself is waited out, not run into -- a request it holds past its 5 s
   *  is still run after it, a WRITE_START then erasing a slot -- and its
   *  reply says what return is pending (noteInfo). The change follows at
   *  once, and the tag paints a return only after 3 s of quiet on the link,
   *  so none starts under it (an upload's chunks keep it busy). */
  private async settle(): Promise<void> {
    if (!this.paintsOver()) return
    const f = await this.infoRound()
    if (f.status !== STATUS.ACK || !this.chr) return
    try { this.linkFrame = { chr: this.chr, bytes: parseGalleryInfo(f.data).frameBytes } } catch { /* the change goes all the same */ }
  }

  /** INFO, inside a transaction: on a link paintsOver() a paint's time to
   *  answer, else an ordinary reply's. */
  private async infoRound(): Promise<Frame> {
    await this.send(CMD.GALLERY, [GAL_SUB.INFO])
    return this.expect(this.echo(CMD.GALLERY & 0xff), this.paintsOver() ? TIMEOUT.refresh : TIMEOUT.ordinary, 'gallery info')
  }

  private async send(cmd: number, payload?: Uint8Array | number[]): Promise<void> {
    const chr = this.chr
    if (!chr) throw new Error('not connected')
    this.sentSub = cmd === CMD.GALLERY ? (payload?.[0] ?? null) : null
    this.sentInBack = this.inBackWindow()
    // With-response for every frame, including the 72 image chunks. The
    // protocol is already stop-and-wait so the extra ATT round trip costs ~2 s
    // across the whole upload against a 30-60 s refresh, and in exchange a
    // resolved promise means the write was confirmed rather than merely queued.
    try {
      await chr.writeValueWithResponse(encodeFrame(cmd, payload) as unknown as BufferSource)
    } catch (e) {
      // The first write on a link refused as "not permitted", on a Mac or an
      // iPhone, with the link still up: its copy of the services is from an
      // older firmware and every write would go to the wrong handle. Let go
      // of the link and say what fixes it.
      const device = this.device
      if (!this.wrote && this.chr === chr && appleBluetooth() && notPermitted(e) && device?.gatt?.connected) {
        const advice = staleServicesAdvice()
        this.abandon(device, advice)
        throw new Error(advice, { cause: e })
      }
      throw e
    }
    this.wrote = true
    // Past the tag's PIN gate on the owner's link: the tag counts it as
    // activity, which holds off its idle timeout.
    if (this.ownerLink) this.lastActive = Date.now()
  }

  /** Close a link that can't be used, and show why (phase 'idle', `error`). */
  private abandon(device: BluetoothDevice, error: string) {
    this.detach(device)
    try { if (device.gatt?.connected) device.gatt.disconnect() } catch { /* noop */ }
    this.set({ error })
  }

  /** Drain the FIFO first: the frame we want is often already here. A reply
   *  that doesn't come in time is owed (onNotify drops it when it does);
   *  `late` false where none is (a reset sends nothing) or where the caller
   *  clears what is left itself (CONFIG_READ's burst). A request sent while
   *  a return INFO said could be painting (inBackWindow) waits as long as
   *  for a paint, rather than being reported failed. */
  private expect(match: (f: Frame) => boolean, timeoutMs: number, what: string, late = true): Promise<Frame> {
    if (late && this.sentInBack) timeoutMs = Math.max(timeoutMs, TIMEOUT.refresh)
    const hit = this.queue.findIndex(match)
    if (hit >= 0) return Promise.resolve(this.queue.splice(hit, 1)[0])
    // The link dropped between our write and this wait: nothing will arrive.
    if (!this.chr) return Promise.reject(new Error(`disconnected while waiting for ${what}`))
    if (this.waiter) return Promise.reject(new Error(`concurrent expect (${what}) - transaction bug`))
    return new Promise<Frame>((resolve, reject) => {
      const t0 = Date.now()
      const timer = setTimeout(() => {
        this.waiter = null
        if (late) this.owed.push({ match, sub: this.sentSub, until: Date.now() + LINK_TIMING.lateMs })
        reject(new TagTimeout(what, Date.now() - t0))
      }, timeoutMs)
      this.waiter = (f) => {
        clearTimeout(timer)
        if (f.status === 0xff && f.len === 3 && f.data[0] === 0xde) {
          reject(new Error(`disconnected while waiting for ${what}`)); return
        }
        if (match(f)) resolve(f)
        else reject(new Error(`unexpected ${hx(f.status)}/${hx(f.echo)} while awaiting ${what}`))
      }
    })
  }

  private echo = (lo: number) => (f: Frame) => f.echo === lo

  /** One write, one awaited ack. */
  private async round(cmd: number, payload: Uint8Array | number[] | undefined,
                      timeoutMs: number, what: string): Promise<Frame> {
    await this.send(cmd, payload)
    const f = await this.expect(this.echo(cmd & 0xff), timeoutMs, what)
    assertAck(f, what)
    return f
  }

  // ------------------------------------------------------------ operations
  /** major.minor.patch and build id. Open: no PIN needed. */
  async firmwareVersion(): Promise<FirmwareVersion> {
    return this.transaction(async () => {
      const device = this.device
      const f = await this.round(CMD.FIRMWARE_VERSION, undefined, TIMEOUT.ordinary, 'firmware version')
      const v = parseFirmwareVersion(f.data)
      if (device) this.fwVersion = { deviceId: device.id, major: v.major, minor: v.minor }
      return v
    })
  }

  /** Unlock with the PIN from the tag's boot screen. Until then the tag
   *  answers nothing but the version, the battery reading and this. If it was
   *  the random PIN on its screen (a new tag or a factory reset),
   *  `mustChangePin` comes back true and only setPin() is allowed next. Five
   *  wrong attempts lock the tag until its batteries are pulled (reboots
   *  don't reset the count).
   *
   *  A refused session PIN is forgotten, whoever sent it: each automatic
   *  unlock sends the remembered PIN, and a wrong one must never be sent twice. */
  async unlock(pin: string): Promise<void> {
    const digits = pin.replace(/\D/g, '')
    if (digits.length !== PIN_DIGITS) throw new Error(`the PIN is ${PIN_DIGITS} digits`)
    return this.transaction(async () => {
      const device = this.device
      await this.send(CMD.UNLOCK, new TextEncoder().encode(digits))
      const f = await this.expect(this.echo(CMD.UNLOCK & 0xff), TIMEOUT.ordinary, 'unlock')
      // NACK 0x01 is the tag's "wrong PIN, or locked out". Anything else
      // (frame too long, ...) falls through to the generic handling.
      if (f.status === STATUS.NACK && f.data[0] === 0x01) {
        if (device && this.pinMemo?.deviceId === device.id && this.pinMemo.pin === digits) this.pinMemo = null
        // From 0.43 the owner may have hidden it from the triple tap; new batteries still show it.
        const v = device && this.fwVersion?.deviceId === device.id ? this.fwVersion : null
        const hidable = !v || v.major > 0 || v.minor >= 43
        throw Object.assign(new Error("That PIN didn't work. Triple-tap the tag's button to show the current one"
          + `${hidable ? ' (if you hid it, new batteries show it)' : ''} — five wrong tries locks the tag until its batteries are pulled.`),
          { wrongPin: true })
      }
      assertAck(f, 'unlock')
      this.unlockPin = digits
      this.rememberPin(digits)
      const mustChangePin = unlockNeedsNewPin(f)
      this.set({ unlocked: true, mustChangePin })
      if (!mustChangePin) this.becameOwner()
    })
  }

  /** Replace the PIN. The tag keeps it in flash, through reboots, updates and
   *  new batteries. The screen keeps showing the old PIN until something else
   *  is drawn, so the caller must tell the user what they just set. */
  async setPin(pin: string): Promise<void> {
    const digits = pin.replace(/\D/g, '')
    if (digits.length !== PIN_DIGITS) throw new Error(`the PIN is ${PIN_DIGITS} digits`)
    if (this.state.mustChangePin && digits === this.unlockPin) {
      throw new Error("Pick a different PIN from the one on the tag's screen.")
    }
    return this.change(async () => {
      await this.round(CMD.SET_PIN, new TextEncoder().encode(digits), TIMEOUT.ordinary, 'set PIN')
      this.unlockPin = digits
      this.rememberPin(digits)
      this.set({ mustChangePin: false })
      this.becameOwner()
    })
  }

  /** Read the tag's manufacturer data: die temperature, battery, liveness. */
  async readMsd(): Promise<Msd> {
    return this.transaction(async () => {
      const f = await this.round(CMD.READ_MSD, undefined, TIMEOUT.ordinary, 'read MSD')
      return parseMsd(f.data)
    })
  }

  /** Push one panel-native frame (packPanelNative(), for the tag's panel) and refresh. */
  async pushFrame(frame: Uint8Array, fast = false): Promise<void> {
    const chunks = pushChunks(frame)
    return this.change(async () => {
      // A frame for the other panel would go on the glass as noise: its length first.
      assertFrame(frame, await this.linkFrameBytes())
      this.set({ phase: 'busy', progress: { label: 'Preparing panel', done: 0, total: chunks.length } })
      try {
        // START takes NO payload. A payload of >=4 bytes silently becomes a
        // COMPRESSED start, which would then misparse every chunk.
        await this.round(CMD.DIRECT_WRITE_START, undefined, TIMEOUT.startAck, 'direct-write start')

        for (let i = 0; i < chunks.length; i++) {
          await this.round(CMD.DIRECT_WRITE_DATA, chunks[i], TIMEOUT.chunkAck, `chunk ${i + 1}/${chunks.length}`)
          this.set({ progress: { label: 'Sending image', done: i + 1, total: chunks.length } })
        }

        this.set({ progress: { label: 'Refreshing panel (up to 60s)', done: chunks.length, total: chunks.length } })
        await this.send(CMD.DIRECT_WRITE_END, [fast ? 1 : 0])

        // Device is now silent AND deaf for up to 60 s. Do not write.
        const end = await this.expect(this.echo(CMD.DIRECT_WRITE_END & 0xff), TIMEOUT.endAck, 'end ack')
        assertAck(end, 'direct-write end')

        const done = await this.expect(
          (f) => f.echo === (CMD.REFRESH_OK & 0xff) || f.echo === (CMD.REFRESH_TIMEOUT & 0xff),
          TIMEOUT.refresh, 'refresh result',
        )
        // 0x74 carries status 0x00, so assertAck would pass it. Check the echo.
        if (done.echo === (CMD.REFRESH_TIMEOUT & 0xff)) {
          throw new Error("The tag's screen didn't finish painting. Try again.")
        }
      } finally {
        this.set({ phase: this.chr ? 'ready' : 'lost', progress: null })
      }
    })
  }

  /** Read the stored config blob. Verifies chunk numbering: the device bursts
   *  up to 22 notifications with no pacing and silently drops frames when its
   *  tx buffer is exhausted. The app doesn't show it: Save device config saves
   *  it as a file, for setting up new tags (birb_issuer.py setup --config). */
  async readConfig(): Promise<Uint8Array | null> {
    return this.transaction(async () => {
      const lo = CMD.CONFIG_READ & 0xff
      // Frames left over from an earlier, failed burst would be read as this
      // reply's chunks: clear them first, and drain the rest of a failed one.
      this.queue = this.queue.filter((f) => f.echo !== lo)
      try {
        return await this.readConfigBurst(lo)
      } catch (e) {
        await new Promise((r) => setTimeout(r, 250))
        this.queue = this.queue.filter((f) => f.echo !== lo)
        throw e
      }
    })
  }

  private async readConfigBurst(lo: number): Promise<Uint8Array | null> {
    await this.send(CMD.CONFIG_READ)
    const first = await this.expect(this.echo(lo), TIMEOUT.configReadFirst, 'config chunk 0', false)

    // 4-byte NACK = NVM3 storage unavailable. 6-byte ACK with total 0 = no
    // stored config. py-opendisplay documents these backwards; they call for
    // opposite UI.
    if (pinNack(first)) assertAck(first, 'config read')
    if (first.status === STATUS.NACK) throw new Error('config read: device storage unavailable')
    if (first.data.length < 4) throw new Error(`config chunk 0 too short (${first.len} B)`)

    const total = first.data[2] | (first.data[3] << 8)
    if (total === 0) return null

    const out = new Uint8Array(total)
    let seen = 0
    let expectChunk = 0
    const take = (f: Frame, hdr: number) => {
      const n = f.data[0] | (f.data[1] << 8)
      if (n !== expectChunk) {
        throw new Error(`config read: chunk gap (got ${n}, expected ${expectChunk}) - retry`)
      }
      expectChunk++
      const body = f.data.subarray(hdr)
      out.set(body.subarray(0, Math.min(body.length, total - seen)), seen)
      seen += Math.min(body.length, total - seen)
    }
    take(first, 4)
    while (seen < total) {
      const f = await this.expect(this.echo(lo), TIMEOUT.configReadNext, `config chunk ${expectChunk}`, false)
      if (f.status === STATUS.NACK) throw new Error('config read: NACK mid-burst')
      take(f, 2)
    }
    return out
  }

  /**
   * Write a config blob.
   *
   * The device ACKs even when its own post-save reparse fails - the result is
   * logged and thrown away - so a clean ACK does NOT mean the config is valid.
   * Always read back and diff.
   */
  async writeConfig(config: Uint8Array): Promise<void> {
    const plan = planConfigWrite(config)
    return this.change(async () => {
      await this.round(CMD.CONFIG_WRITE, plan.first, TIMEOUT.configWrite, 'config write')
      for (let i = 0; i < plan.rest.length; i++) {
        await this.round(CMD.CONFIG_CHUNK, plan.rest[i], TIMEOUT.configWrite,
                         `config chunk ${i + 1}/${plan.rest.length}`)
      }
    })
  }

  /** Write a URI record to the NFC tag. Send the BARE url - the firmware adds
   *  the NDEF prefix byte 0x00 itself. At most NFC_LINK_MAX (80) bytes. */
  async writeNfcUrl(url: string): Promise<void> {
    const payload = nfcUriPayload(url)
    return this.change(async () => {
      await this.send(CMD.NFC, payload)
      const f = await this.expect(this.echo(CMD.NFC & 0xff), TIMEOUT.nfcCommit, 'NFC write')
      // Refusals in words (protocol.ts nfcErrorText). 0x02/0x03 also mean "NFC
      // disabled in config packet 0x2A", not necessarily a hardware fault.
      assertAck(f, 'NFC write')
      if (f.data[0] !== 0x81) throw new Error(`NFC write: unexpected sub-reply ${hx(f.data[0] ?? 0)}`)
    })
  }

  /** Read back whatever record is on the NFC tag. */
  async readNfc(): Promise<{ recType: number; data: Uint8Array } | null> {
    return this.transaction(async () => {
      await this.send(CMD.NFC, [NFC_SUB.READ])
      const f = await this.expect(this.echo(CMD.NFC & 0xff), TIMEOUT.nfcCommit, 'NFC read')
      if (pinNack(f)) assertAck(f, 'NFC read')
      if (f.status === STATUS.NACK) return null
      if (f.data[0] !== 0x80) return null
      const len = (f.data[2] << 8) | f.data[3]
      return { recType: f.data[1], data: new Uint8Array(f.data.subarray(4, 4 + len)) }
    })
  }

  /** Start an LED pattern. `flashConfig` is the 12-byte pattern payload. */
  async ledActivate(flashConfig: Uint8Array, instance = 0): Promise<void> {
    if (flashConfig.length !== 12) throw new Error(`LED config must be 12 B, got ${flashConfig.length}`)
    const payload = new Uint8Array(13)
    payload[0] = instance
    payload.set(flashConfig, 1)
    return this.change(async () => {
      await this.round(CMD.LED_ACTIVATE, payload, TIMEOUT.ordinary, 'LED activate')
    })
  }

  /** Stop the LED pattern. Unlike OpenEPaperLink, this genuinely works here:
   *  CMD_LED_STOP is implemented on the Silabs target (not on nRF52811). */
  async ledStop(instance = 0): Promise<void> {
    return this.change(async () => {
      await this.round(CMD.LED_STOP, [instance], TIMEOUT.ordinary, 'LED stop')
    })
  }

  // ---------------------------------------------------------------- gallery
  /** Capability + inventory. Safe to call on firmware without the gallery: an
   *  unknown opcode is SILENTLY DROPPED, so this times out rather than erroring
   *  usefully - treat a timeout as "no gallery support". */
  async galleryInfo(): Promise<GalleryInfo> {
    return this.transaction(async () => {
      // Behind a paint the tag started itself (paintsOver), its answer once that is over.
      const f = await this.infoRound()
      assertAck(f, 'gallery info')
      const info = parseGalleryInfo(f.data)
      // Rev 6 says the tag's own name, which beats what the browser reports.
      const d = this.device
      if (d) this.fwInfo = { deviceId: d.id, chipId: info.chipId, idle: info.idleTimeout }
      if (this.chr) this.linkFrame = { chr: this.chr, bytes: info.frameBytes }
      this.noteCaps(info.canSmartPower, info.canSlotOptions, info.canComeBack)
      this.notePower(info.power)
      if (info.name) this.adoptName(info.name)
      return info
    })
  }

  /** How long a frame the tag on this link takes, from its INFO on this link,
   *  read now if it hasn't said (inside a transaction); null when it can't
   *  say: locked, a gallery that isn't working, or firmware without one. */
  private async linkFrameBytes(): Promise<number | null> {
    const l = this.linkFrame
    if (l && l.chr === this.chr) return l.bytes > 0 ? l.bytes : null
    try {
      await this.send(CMD.GALLERY, [GAL_SUB.INFO])
      const f = await this.expect(this.echo(CMD.GALLERY & 0xff), TIMEOUT.ordinary, 'gallery info')
      if (f.status !== STATUS.ACK) return null
      const bytes = parseGalleryInfo(f.data).frameBytes
      if (this.chr) this.linkFrame = { chr: this.chr, bytes }
      return bytes > 0 ? bytes : null
    } catch { return null }
  }

  /**
   * Rename the tag (INFO rev 6, GalleryInfo.canRename), or with null go back
   * to its default, BirBTag + its chip id. Needs the owner's PIN. The name is
   * checked here as the tag checks it (protocol.ts tagNameProblem), so a bad
   * one fails before it is sent; asking for the tag's own default is sent as
   * the reset it amounts to. Resolves to the name now in effect, which this
   * page shows and remembers for the tag's address at once. The tag
   * advertises it as soon as the link closes; its boot screen, QR code and
   * NFC boot link use it the next time that screen is drawn.
   */
  async galleryName(name: string | null): Promise<{ name: string; custom: boolean }> {
    const d = this.device
    const chip = d && this.fwInfo?.deviceId === d.id ? this.fwInfo.chipId : null
    const payload = namePayload(name, chip ? tagNameFor(chip) : null)
    return this.change(async () => {
      await this.send(CMD.GALLERY, payload)
      const f = await this.expect(this.echo(CMD.GALLERY & 0xff), TIMEOUT.ordinary, 'rename the tag')
      assertAck(f, 'rename the tag')
      const r = parseNameReply(f.data)
      this.adoptName(r.name)
      return r
    })
  }

  /**
   * Home Assistant access (INFO rev 8): read it (no argument),
   * or turn it on or off. On, the tag makes a key -- or keeps the one it has
   * -- for Home Assistant's OpenDisplay integration to sign in with; it may
   * then read the config, put pictures on the screen (each kept in the last
   * slot, 12) and use the LED, and nothing else. Off, the key goes and that
   * slot is erased. With `button` (on only, where HaState.button isn't null),
   * also whether a single press is Home Assistant's. Needs the owner's PIN.
   */
  async galleryHomeAssistant(on?: boolean, button?: boolean): Promise<HaState> {
    return this.transaction(async () => {
      if (on !== undefined) await this.settle()
      await this.send(CMD.GALLERY, haPayload(on, button))
      const f = await this.expect(this.echo(CMD.GALLERY & 0xff), TIMEOUT.ordinary, 'Home Assistant access')
      assertAck(f, 'Home Assistant access')
      return parseHaReply(f.data)
    })
  }

  // -------------------------------------------------------------------- Met
  /**
   * Met (INFO rev 9): read its settings -- with the log's
   * bounds, the tag's clock and its fingerprint -- or, with `set`, change
   * them. Checked here as the tag checks them (protocol.ts
   * metSettingsProblem), so a bad value fails before it is sent. Needs the
   * owner's PIN; kept in the tag's own flash. `mode`: this save sets Auto or
   * a fixed interval (`set.auto`, 0.41's mode byte); without it the shorter
   * form goes, and the tag keeps the Auto it has (protocol.ts metSetPayload).
   */
  async metSettings(set?: MetSettings, opts: { mode?: boolean } = {}): Promise<MetState> {
    const what = set ? 'save the Pass settings' : 'read the Pass settings'
    return this.transaction(async () => {
      if (set) await this.settle()
      // The mode byte only to a tag that said, on this link, that it takes it:
      // an older one refuses the longer form. Asked only for a save that sets
      // the mode.
      const caps = set && opts.mode ? await this.linkV041() : undefined
      const withMode = !!opts.mode && caps === 'yes'
      await this.send(CMD.GALLERY, set ? metSetPayload(set, !!opts.mode, caps) : metPayload())
      const f = await this.expect(this.echo(CMD.GALLERY & 0xff), TIMEOUT.ordinary, what)
      if (withMode && f.status === STATUS.NACK && f.data[0] === GAL_ERR.LEN && f.data[1] === GAL_SUB.MET) {
        throw new Error(galleryErrorText(GAL_ERR.LEN, GAL_SUB.MET, true))
      }
      assertAck(f, what)
      const s = parseMetReply(f.data)
      if (s.ver >= 3) this.noteCaps(true)
      return s
    })
  }

  /**
   * Smart Power (INFO features bit3): read it (no argument),
   * or set it -- on or off, how long without use before it sleeps, and with
   * `sleepNow` sleep as soon as this link closes (the caller disconnects
   * then). Needs the owner's PIN; kept in the tag's own flash. Only for a
   * tag whose INFO said it can: older firmware is never asked.
   */
  async galleryPower(set?: { on: boolean; sleepMin: number; sleepNow?: boolean }): Promise<PowerState> {
    const payload = powerPayload(set)
    const what = set ? 'save the Smart Power setting' : 'read the Smart Power setting'
    return this.transaction(async () => {
      if (set) await this.settle()
      const caps = await this.linkV041()
      if (caps !== 'yes') throw new Error(caps === 'no' ? NEEDS_041 : CAPS_UNKNOWN)
      await this.send(CMD.GALLERY, payload)
      const f = await this.expect(this.echo(CMD.GALLERY & 0xff), TIMEOUT.ordinary, what)
      assertAck(f, what)
      const p = parsePowerReply(f.data)
      this.notePower(p, set?.sleepNow ? Date.now() : undefined)
      return p
    })
  }

  /**
   * Pass's LED flash (INFO features bit3): read it (no argument), or set it
   * -- on or off, and its colour (RGB332). A set with the flash on shows the
   * colour once, unless an LED pattern is running. Needs the owner's PIN;
   * kept in the tag's own flash. Only for a tag that said, on this link, that
   * it can: older firmware is never asked.
   */
  async galleryPassLed(set?: PassLed): Promise<PassLed> {
    const payload = passLedPayload(set)
    const what = set ? 'save the Pass LED setting' : 'read the Pass LED setting'
    return this.transaction(async () => {
      if (set) await this.settle()
      const caps = await this.linkV041()
      if (caps !== 'yes') throw new Error(caps === 'no' ? NEEDS_041 : CAPS_UNKNOWN)
      await this.send(CMD.GALLERY, payload)
      const f = await this.expect(this.echo(CMD.GALLERY & 0xff), TIMEOUT.ordinary, what)
      assertAck(f, what)
      return parsePassLedReply(f.data)
    })
  }

  /**
   * The setup lock and slot options (INFO features bit4): read them (no
   * argument), or set the lock (three presses don't show the setup screen)
   * or one slot's options: in auto-cycle or left out of it, where a press
   * goes, its time, and (features bit6) its come-back time. Checked here as
   * the tag checks them against its `slotCount` (protocol.ts slotOptsProblem),
   * in the form its INFO on this link said it takes: 9 bytes with bit6, else
   * 7, and a come-back time is then refused (NEEDS_045) before anything is
   * sent. Resolves to the whole table as the tag now has it. Needs the
   * owner's PIN; kept in the tag's own flash. Older firmware is never asked.
   */
  async galleryOpts(set?: OptsFlags | { slot: number; opts: SlotOpts }, slotCount?: number): Promise<TagOpts> {
    const what = set ? 'save the slot settings' : 'read the slot settings'
    return this.transaction(async () => {
      if (set) await this.settle()
      const caps = await this.linkV043()
      if (caps !== 'yes') throw new Error(caps === 'no' ? NEEDS_043 : CAPS_UNKNOWN)
      const l = this.linkCaps
      const payload = optsPayload(set, slotCount, !!l && l.chr === this.chr && l.v045 === true)
      await this.send(CMD.GALLERY, payload)
      const f = await this.expect(this.echo(CMD.GALLERY & 0xff), TIMEOUT.ordinary, what)
      assertAck(f, what)
      return parseOptsReply(f.data)
    })
  }

  /** The tag's options byte changed as `patch` says, every other bit kept as
   *  the tag has it now (read first): one switch never turns another off --
   *  the lock and quick paint share the byte. */
  async galleryOptsFlags(patch: { setupHidden?: boolean; quick?: boolean }): Promise<TagOpts> {
    const now = await this.galleryOpts()
    return this.galleryOpts({ setupHidden: patch.setupHidden ?? now.setupHidden, quick: patch.quick ?? now.quick })
  }

  /** One round trip of the Met log: whole entries from the first with a seq
   *  >= `since` (or the oldest the tag keeps), as many as fit in `max` bytes;
   *  none when there's nothing newer. Every entry's CRC is checked. */
  async metReadPage(since: number, max = MET_READ_MAX): Promise<MetEntry[]> {
    const payload = metReadPayload(since, max)
    return this.transaction(async () => {
      await this.send(CMD.GALLERY, payload)
      const f = await this.expect(this.echo(CMD.GALLERY & 0xff), TIMEOUT.ordinary, 'read the Pass log')
      assertAck(f, 'read the Pass log')
      return parseMetRead(f.data)
    })
  }

  /**
   * Every Met log entry from seq `since` on, a page per round trip -- paced
   * by the host, as galleryList is, so other requests can go between them.
   * `until` (the tag's next seq, from metSettings) only sizes the progress
   * shown for a long read; the read goes on until the tag has nothing newer.
   */
  async metRead(since: number, until?: number): Promise<MetEntry[]> {
    const out: MetEntry[] = []
    const total = until !== undefined ? until - since : 0
    // A progress card only for a read that takes a while: a few entries come
    // in one or two round trips.
    const show = total > 12
    let seq = since
    try {
      for (;;) {
        const page = (await this.metReadPage(seq)).filter((e) => e.seq >= seq)
        if (!page.length) break
        out.push(...page)
        seq = page[page.length - 1].seq + 1
        if (show) this.set({ progress: { label: 'Reading the Pass log', done: Math.min(total, seq - since), total } })
      }
    } finally {
      if (show) this.set({ progress: null })
    }
    return out
  }

  /** Erase the tag's Met log. Its settings and key stay, and its seq goes on
   *  from where it was. Refused while it paints (E_BUSY). */
  async metClear(): Promise<void> {
    return this.change(async () => {
      await this.round(CMD.GALLERY, [GAL_SUB.MET_CLEAR], TIMEOUT.metClear, 'clear the Pass log')
    })
  }

  /** The tag's Met key: none, certified, a key without a valid certificate, or
   *  no issuer key in its firmware; its address and public key. */
  async metKey(): Promise<MetKey> {
    return this.metKeyRound(metKeyPayload())
  }

  /** One MET_KEY round trip, whatever its payload says. This file only ever
   *  asks for the status: making a key and installing a certificate are the
   *  issuer's (the firmware's own tools; the simulator's tests send them). */
  async metKeyRound(payload: Uint8Array, what = 'read the Pass key'): Promise<MetKey> {
    if (payload[0] !== GAL_SUB.MET_KEY) throw new Error('not a MET_KEY request')
    return this.transaction(async () => {
      if (payload.length !== 2 || payload[1] !== 0) await this.settle()
      await this.send(CMD.GALLERY, payload)
      const f = await this.expect(this.echo(CMD.GALLERY & 0xff), TIMEOUT.metKey, what)
      assertAck(f, what)
      return parseMetKeyReply(f.data)
    })
  }

  /** Indexed one slot per call, so the host paces it. Deliberately not an
   *  unpaced burst: that is how CONFIG_READ silently drops frames when the
   *  device's tx buffer runs dry. */
  async galleryList(slotCount: number): Promise<GallerySlot[]> {
    const out: GallerySlot[] = []
    for (let i = 0; i < slotCount; i++) {
      const s = await this.gallerySlot(i)
      if (!s) break
      out.push(s)
    }
    return out
  }

  /** One slot's LIST: what it holds now, or null past the last slot. */
  async gallerySlot(i: number): Promise<GallerySlot | null> {
    return this.transaction(() => this.listRound(i))
  }

  /** LIST, inside a transaction. */
  private async listRound(i: number): Promise<GallerySlot | null> {
    await this.send(CMD.GALLERY, [GAL_SUB.LIST, i])
    const f = await this.expect(this.echo(CMD.GALLERY & 0xff), TIMEOUT.ordinary, `gallery slot ${i}`)
    assertAck(f, `gallery slot ${i}`)
    return parseGallerySlot(f.data)
  }

  /**
   * Store a frame in a slot. Costs NO panel refresh - nothing is displayed.
   * `live` is an encoded live-text layout (lib/live.ts encodeLayout): the tag
   * draws it over the frame whenever it shows this slot. Needs gallery rev 2;
   * without it the slot is stored plain (and any old layout is gone, because
   * WRITE_START erases it).
   */
  async galleryStore(slot: number, frame: Uint8Array, url = '', live?: Uint8Array): Promise<number> {
    assertFrame(frame)
    const liveParts = live && live.length ? writeLivePayloads(live) : []
    return this.change(() => this.storeRounds(slot, frame, url, async () => liveParts))
  }

  /**
   * Store a frame in a slot as galleryStore does, once `check` has passed on
   * what the slot holds now: LIST, and READ_LIVE when `check` asks for it,
   * then WRITE_START, all in one transaction -- nothing else this page sends
   * goes between the check and the erase (Slots' Save link, lib/slotlink.ts:
   * a Replace or a Clear pressed meanwhile runs before or after, and the
   * check sees it). `check` returns the live layout to store with the frame
   * (null: plain), or throws, and nothing is written. Resolves to the slot as
   * LIST reads it straight after, in the same transaction; null when that
   * read failed (the store itself went through).
   */
  async galleryStoreIf(slot: number, frame: Uint8Array, url: string,
    check: (now: GallerySlot | null, readLive: () => Promise<Uint8Array | null>) => Promise<Uint8Array | null>): Promise<GallerySlot | null> {
    assertFrame(frame)
    return this.change(async () => {
      await this.storeRounds(slot, frame, url, async () => {
        const live = await check(await this.listRound(slot), () => this.readLiveRounds(slot))
        return live && live.length ? writeLivePayloads(live) : []
      })
      return this.listRound(slot).catch(() => null)
    })
  }

  /** A store, inside a transaction: `before` runs first (nothing is written
   *  if it throws) and gives the live layout's WRITE_LIVE parts. */
  private async storeRounds(slot: number, frame: Uint8Array, url: string,
    before: () => Promise<{ payload: Uint8Array; end: number }[]>): Promise<number> {
    assertFrame(frame, await this.linkFrameBytes())
    const want = crc32(frame)
    // Slots are counted from 1 on screen.
    const label = `Storing in slot ${slot + 1}`
    this.set({ phase: 'busy', progress: { label, done: 0, total: frame.length } })
    try {
      // The URL rides along on WRITE_START; the device parks it in the slot's
      // padding and writes it to the NFC chip whenever this slot is shown.
      const url8 = url ? new TextEncoder().encode(url) : new Uint8Array(0)
      if (url8.length > NFC_LINK_MAX) throw new Error(`The link is ${url8.length} bytes; a slot keeps a link of at most ${NFC_LINK_MAX}.`)
      const liveParts = await before()
      const start = new Uint8Array(10 + url8.length)
      start[0] = GAL_SUB.WRITE_START; start[1] = slot
      new DataView(start.buffer).setUint32(2, frame.length, true)
      new DataView(start.buffer).setUint32(6, want, true)
      start.set(url8, 10)
      await this.round(CMD.GALLERY, start, TIMEOUT.ordinary, 'gallery write start')

      // The layout goes first, while the session is fresh: it is held in the
      // tag's RAM and committed at WRITE_END, before the header.
      for (const part of liveParts) {
        await this.send(CMD.GALLERY, part.payload)
        const f = await this.expect(this.echo(CMD.GALLERY & 0xff), TIMEOUT.ordinary, 'gallery live layout')
        if (f.status === STATUS.NACK && f.data[0] === GAL_ERR.SUB && f.data[1] === GAL_SUB.WRITE_LIVE) {
          throw new Error("this tag's firmware has no live text -- update it, or send the picture without live boxes")
        }
        assertAck(f, 'gallery live layout')
        const got = f.data.length >= 3 ? f.data[1] | (f.data[2] << 8) : -1
        if (got !== part.end) throw new Error(`gallery live layout: tag holds ${got} B, sent ${part.end}`)
      }

      for (let o = 0; o < frame.length; o += GAL_CHUNK) {
        const part = frame.subarray(o, Math.min(o + GAL_CHUNK, frame.length))
        const pl = new Uint8Array(1 + part.length)
        pl[0] = GAL_SUB.WRITE_DATA; pl.set(part, 1)
        // The ack's cursor counts bytes programmed to flash (whole 256 B
        // pages), so it lags what was sent until END. Progress only.
        const f = await this.round(CMD.GALLERY, pl, TIMEOUT.ordinary, `gallery chunk @${o}`)
        const cursor = new DataView(f.data.buffer, f.data.byteOffset).getUint32(1, true)
        this.set({ progress: { label, done: cursor, total: frame.length } })
      }

      await this.send(CMD.GALLERY, [GAL_SUB.WRITE_END])
      const end = await this.expect(this.echo(CMD.GALLERY & 0xff), TIMEOUT.nfcCommit, 'gallery write end')
      if (liveParts.length && end.status === STATUS.NACK && end.data[0] === GAL_ERR.LEN) {
        throw new Error('the tag refused the live-text layout; the slot is left empty')
      }
      assertAck(end, 'gallery write end')
      const got = new DataView(end.data.buffer, end.data.byteOffset).getUint32(1, true)
      if (got !== want) throw new Error(`stored CRC ${got.toString(16)} != sent ${want.toString(16)}`)
      return got
    } finally {
      this.set({ phase: this.chr ? 'ready' : 'lost', progress: null })
    }
  }

  /** Read a slot's live-text layout back (lib/live.ts decodeLayout), or null
   *  when the slot is empty or plain. Gallery rev 2; PIN-gated. */
  async readLive(slot: number): Promise<Uint8Array | null> {
    return this.transaction(() => this.readLiveRounds(slot))
  }

  /** READ_LIVE, inside a transaction. */
  private async readLiveRounds(slot: number): Promise<Uint8Array | null> {
    let out: Uint8Array | null = null
    let off = 0
    let total = -1
    do {
      await this.send(CMD.GALLERY, [GAL_SUB.READ_LIVE, slot, off])
      const f = await this.expect(this.echo(CMD.GALLERY & 0xff), TIMEOUT.ordinary, `live layout of slot ${slot}`)
      assertAck(f, `live layout of slot ${slot}`)
      const r = parseReadLive(f.data)
      if (r.slot !== slot || r.off !== off) {
        throw new Error(`live layout: asked for slot ${slot} @${off}, got slot ${r.slot} @${r.off}`)
      }
      if (total < 0) {
        total = r.total
        if (total === 0) return null
        if (total > GAL_LIVE.maxBytes) throw new Error(`live layout: tag reports ${total} B`)
        out = new Uint8Array(total)
      } else if (r.total !== total) {
        throw new Error('live layout changed while it was being read')
      }
      const n = Math.min(r.data.length, total - off)
      if (n <= 0) throw new Error(`live layout: no data at ${off} of ${total}`)
      out!.set(r.data.subarray(0, n), off)
      off += n
    } while (off < total)
    return out
  }

  /**
   * A slot's stored frame, read back (READ_SLOT, firmware 0.53), or null when
   * the slot is empty. One transaction, so nothing this page sends lands
   * between the chunks; the caller checks it against LIST's CRC. An older tag
   * answers E_SUB, which throws.
   */
  async galleryReadSlot(slot: number): Promise<Uint8Array | null> {
    return this.transaction(async () => {
      const label = `Reading slot ${slot + 1}`
      let out: Uint8Array | null = null
      let off = 0
      try {
        do {
          const req = new Uint8Array(6)
          req[0] = GAL_SUB.READ_SLOT; req[1] = slot
          new DataView(req.buffer).setUint32(2, off, true)
          await this.send(CMD.GALLERY, req)
          const f = await this.expect(this.echo(CMD.GALLERY & 0xff), TIMEOUT.ordinary, `slot ${slot + 1}'s picture`)
          assertAck(f, `slot ${slot + 1}'s picture`)
          const r = parseReadSlot(f.data)
          if (r.slot !== slot || r.off !== off) throw new Error(`slot picture: asked for slot ${slot} @${off}, got slot ${r.slot} @${r.off}`)
          if (!out) {
            if (r.total === 0) return null
            if (r.total > 0x8000) throw new Error(`slot picture: the tag reports ${r.total} B`)
            out = new Uint8Array(r.total)
          } else if (r.total !== out.length) {
            throw new Error('slot picture changed while it was being read')
          }
          const n = Math.min(r.data.length, out.length - off)
          if (n <= 0) throw new Error(`slot picture: no data at ${off} of ${out.length}`)
          out.set(r.data.subarray(0, n), off)
          off += n
          this.set({ progress: { label, done: off, total: out.length } })
        } while (off < out.length)
        return out
      } finally {
        if (off) this.set({ progress: null })
      }
    })
  }

  /** Set the tag's clock (and the local offset it formats times with). Needs
   *  the PIN. Returns the clock as the tag now reports it. Gallery rev 2. */
  async timeSet(utc: number, tzMin: number): Promise<TagTime> {
    const payload = timePayload({ utc, tzMin })
    return this.change(async () => {
      const f = await this.round(CMD.GALLERY, payload, TIMEOUT.ordinary, 'set tag clock')
      return parseTimeReply(f.data)
    })
  }

  /** Read the tag's clock. Needs the PIN; without it, INFO carries the same
   *  fields (GalleryInfo.utc / tzMin). Gallery rev 2. */
  async timeGet(): Promise<TagTime> {
    return this.transaction(async () => {
      const f = await this.round(CMD.GALLERY, timePayload(), TIMEOUT.ordinary, 'read tag clock')
      return parseTimeReply(f.data)
    })
  }

  /** Store which way up the tag is mounted (lib/live.ts rotOf), or forget it
   *  with null. Needs the PIN. Returns what the tag now holds. Gallery rev 3
   *  (GalleryInfo.storesOrientation); kept in the tag's own flash, so it works
   *  even when the gallery's isn't ready. */
  async galleryOrientation(rot: Rot | null): Promise<Rot | null> {
    const payload = orientPayload(rot)
    return this.change(async () => {
      await this.send(CMD.GALLERY, payload)
      const f = await this.expect(this.echo(CMD.GALLERY & 0xff), TIMEOUT.ordinary, 'save which way up')
      if (f.status === STATUS.NACK && f.data[1] === GAL_SUB.ORIENT) {
        if (f.data[0] === GAL_ERR.SUB) throw new Error("this tag's firmware can't keep which way up -- update it")
        if (f.data[0] === GAL_ERR.PROGRAM) throw new Error("the tag couldn't save which way up to its flash")
        if (f.data[0] === GAL_ERR.VALUE) throw new Error(`the tag refused orientation ${rot}`)
      }
      assertAck(f, 'save which way up')
      const got = parseOrientReply(f.data)
      if (got !== rot) throw new Error(`save which way up: the tag holds ${got ?? 'none'}, sent ${rot ?? 'none'}`)
      return got
    })
  }

  /** Auto-cycle (INFO rev 5): the tag shows its next stored picture every
   *  `minutes` (5..1440), 0 = off. Kept on the tag. With INFO features bit3
   *  (read on this link), a time limit too: `stopH` 0 none, 1..168 hours from
   *  now, CYCLE_KEEP (the default) the limit as it is. A tag whose INFO said
   *  it's older gets the 3-byte form, and a limit asked of it is refused here;
   *  one whose INFO couldn't be read gets nothing (protocol.ts
   *  cycleSetPayload). Resolves to what the tag set. */
  async galleryCycle(minutes: number, stopH: number = CYCLE_KEEP): Promise<CycleState> {
    return this.change(async () => {
      const caps = await this.linkV041()
      const v041 = caps === 'yes'
      await this.send(CMD.GALLERY, cycleSetPayload(minutes, stopH, caps))
      const f = await this.expect(this.echo(CMD.GALLERY & 0xff), TIMEOUT.ordinary, 'set auto-cycle')
      if (f.status === STATUS.NACK && f.data[1] === GAL_SUB.CYCLE) {
        if (f.data[0] === GAL_ERR.SUB) throw new Error("this tag's firmware can't cycle through slots -- update it to 0.29")
        if (f.data[0] === GAL_ERR.PROGRAM) throw new Error("the tag couldn't save the setting to its flash")
        if (f.data[0] === GAL_ERR.VALUE) throw new Error(`the tag refused ${minutes} min`)
        if (f.data[0] === GAL_ERR.LEN && v041) throw new Error(galleryErrorText(GAL_ERR.LEN, GAL_SUB.CYCLE, true))
      }
      assertAck(f, 'set auto-cycle')
      const got = parseCycleState(f.data)
      if (got.stopH !== null) this.noteCaps(true)          // 0.41's tail: it takes the new forms
      if (got.minutes !== minutes) throw new Error(`set auto-cycle: the tag holds ${got.minutes} min, sent ${minutes}`)
      return got
    })
  }

  /** Display a stored slot. 0xFF means next occupied. The device ACKs BEFORE
   *  the refresh, which then blocks its main loop for 20-60 s. */
  async galleryShow(slot: number): Promise<void> {
    return this.change(async () => {
      await this.round(CMD.GALLERY, [GAL_SUB.SHOW, slot], TIMEOUT.ordinary, 'gallery show')
    })
  }

  /**
   * Wait out a repaint the tag started on its own after an ack -- a gallery
   * SHOW. The refresh holds its main loop for 20-60 s, so a request sent now
   * is answered only once it's over: ask INFO until the tag
   * isn't busy. A quick "not busy" can come before the paint has even
   * started (the ack leaves first), so the tag counts as done when a reply
   * took long (it waited behind the paint), or when two replies a second
   * apart both say idle. True when done; false when the link went or
   * `maxMs` ran out (the caller keeps its own timeout then).
   */
  async awaitPaint(maxMs: number = TIMEOUT.refresh): Promise<boolean> {
    const until = Date.now() + maxMs
    let idleOnce = false
    while (Date.now() < until) {
      const asked = Date.now()
      let info: GalleryInfo
      try {
        info = await this.transaction(async () => {
          await this.send(CMD.GALLERY, [GAL_SUB.INFO])
          const f = await this.expect(this.echo(CMD.GALLERY & 0xff), Math.max(1_000, until - Date.now()), 'gallery info')
          assertAck(f, 'gallery info')
          return parseGalleryInfo(f.data)
        })
      } catch {
        return false
      }
      if (!info.busy && (idleOnce || Date.now() - asked > 3_000)) return true
      idleOnce = !info.busy
      await new Promise((r) => setTimeout(r, 1_000))
    }
    return false
  }

  async galleryErase(slot: number): Promise<void> {
    return this.eraseChange(async () => {
      if (!this.chr) throw new NotErased('not connected')
      await this.send(CMD.GALLERY, [GAL_SUB.ERASE, slot])
      const f = await this.expect(this.echo(CMD.GALLERY & 0xff), TIMEOUT.ordinary, 'gallery erase')
      try { assertAck(f, 'gallery erase') } catch (e) {
        throw f.status === STATUS.NACK ? new NotErased((e as Error).message, { cause: e }) : e
      }
    })
  }

  /** Restart the tag. The link drops ('reboot' in LinkState.drop); the tag
   *  keeps its PIN, so reconnect() brings it back unlocked. */
  async reboot(): Promise<void> {
    return this.change(async () => {
      this.rebootAt = Date.now()
      await this.send(CMD.REBOOT)
      // A reboot that happens sends nothing: the tag just resets, so a timeout
      // or a dropped link is success. What does come back is a refusal (PIN
      // required, or a new PIN required first), which must not read as success.
      const f = await this.expect(this.echo(CMD.REBOOT & 0xff), 400, 'reboot', false).catch(() => null)
      if (f) assertAck(f, 'reboot')
    })
  }
}

export const link = new OdLink()
