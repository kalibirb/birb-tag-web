/**
 * A simulated BirB Tag.
 *
 * It answers the same bytes the firmware does -- reply shapes, error codes,
 * gating, blocking windows and quirks taken from the firmware source -- so
 * the app's real transport and parsers run against it unchanged. No DOM in
 * here: it runs in the browser and in Node tests alike.
 *
 * Execution model, as on the chip: one thread. Every BLE write and every
 * main-loop job (button settle, gallery repaint, 5-minute cap, MSD refresh)
 * runs through one chain, so while a job blocks -- a refresh, an LED train,
 * a flash erase -- the tag is deaf and later writes queue behind it. Write
 * promises still resolve promptly; only the replies wait. Button edges are
 * interrupts: they are recorded immediately, even while the chain is blocked.
 *
 * Live text and the clock (the firmware's live spec): a slot may carry a layout the
 * tag draws over its frame (lib/live.ts renderLive, the same code the app's
 * preview uses) and redraws on a timer. The clock follows the firmware's
 * BURTC: it survives a reboot, an EM4 wake and DFU, and is lost when the
 * batteries come out. It is kept against Date.now(), so a page reload -- which
 * is not a reset -- finds it still counting.
 *
 * An update only changes the version the tag reports. The advertising
 * interval is shown (SimView.advFastUntil), not timed: a connect takes as
 * long either way.
 *
 * Met (Pass; live-spec 2.20, birb_meet.c): the tags near it come from
 * metNearby (certified neighbours or forgeries, made by sim/met.ts), and
 * their certificates and signatures are checked for real through WebCrypto
 * against the issuer key the firmware was built with (the simulator's own,
 * made at run time). The filter of tags met is two exact sets here, where the
 * firmware's Bloom filter may, rarely, take a tag it hasn't met for one it
 * has.
 *
 * Home Assistant's window (live-spec 2.19): the primary packet's 30 s swing
 * between the MSD and the whole name isn't modelled: a scan here hears both
 * at once. AUTHENTICATE can't be reached (0x0050 answers "not configured").
 *
 * Firmware update (0x0051): the tag resets into the Silicon Labs AppLoader,
 * advertising as "OTA" with only the OTA service (sim/device.ts switches the
 * GATT surface). The old app is overwritten from the first data write, so an
 * update that never completes leaves only the AppLoader, across a battery
 * pull too.
 */
import { MET_DEFAULTS, crc32, haAdvertName, OTA_ERRORS, type MetSettings } from '../lib/protocol.ts'
import { gblLength, gblVersionText, parseGbl } from '../lib/gbl.ts'
import { parseConfig, sampleConfigBlob } from '../lib/config.ts'
import { PANELS, PANEL_26, PANEL_29, PANEL_42, panelByKey, type Panel, type PanelKey } from '../lib/panel.ts'
import { LIVE, liveStrings, paintLowBattery, renderLive, validateLayout, type Readings, type Rot, type TagClock } from '../lib/live.ts'
import { renderBootScreen, whiteFrame } from './boot.ts'
import { bootUrl, tagNameFor } from '../lib/bootscreen.ts'
import {
  metAdvertBytes, metAdvertSigned, metCertOk, metCharsOk, metFingerprint, metSigOk, p256Generate, p256PairWorks, p256Sign, p256Verify,
  parseMetAdvert, certify, simIssuer, metCertMessage, SIM_SHA, type MetAdvert, type P256Pair, type SimIssuer, type SimMetTag,
} from './met.ts'

// ------------------------------------------------------------------ constants
/** BIRB_SLOT_COUNT: the most slots a tag has. */
const SLOTS = 12
/** Slots start above the NOR's low 128 KiB. A JEDEC capacity byte of
 *  0x10..0x1A is log2 of the size; any other is taken to be 256 KiB. */
const SLOT_AREA_BASE = 0x20000
const CAPACITY_FALLBACK = 0x40000
const capacityOf = (jedec: number[]) => (jedec[2] >= 0x10 && jedec[2] <= 0x1a ? 2 ** jedec[2] : CAPACITY_FALLBACK)
/** The NOR's erase unit, and a slot header (at stride - 64). */
const ERASE_UNIT = 0x1000
const HDR_SIZE = 64
/** A slot's link block: after the frame, never lower than 0x4100 (the
 *  layout 0x100 after it). */
const URL_OFF_MIN = 0x4100
/** BIRB_MET_RESERVE: the room a panel whose link block moved (the 4.2")
 *  leaves after its slots for the Met log and its filter, when the chip has
 *  room for a slot besides. A smaller chip keeps one slot's room instead. */
const MET_RESERVE = 0x20000

/** Where a slot's parts are and how many slots there are (birb_gallery_init).
 *  `ready` false: the gallery is off (no slots; NOR commands answer E_FLASH;
 *  no Met log). */
interface SlotGeo { stride: number; urlOff: number; liveOff: number; slots: number; ready: boolean }

/**
 * birb_gallery_init. The stride is whole erase units covering the frame, the
 * link and layout blocks and the header. The link block is at max(0x4100, the
 * frame rounded up to 256), the layout 0x100 after it.
 */
function slotGeometry(frameBytes: number, capacity: number): SlotGeo {
  const urlOff = Math.max(URL_OFF_MIN, Math.ceil(frameBytes / 256) * 256)
  const liveOff = urlOff + 0x100
  const body = Math.max(frameBytes, liveOff + LIVE_MAX)
  const stride = Math.ceil((body + HDR_SIZE) / ERASE_UNIT) * ERASE_UNIT
  const hdrOff = stride - HDR_SIZE
  const fits = frameBytes <= urlOff && liveOff + LIVE_MAX <= hdrOff && Math.floor(urlOff / ERASE_UNIT) === Math.floor(hdrOff / ERASE_UNIT)
  const room = Math.max(0, capacity - SLOT_AREA_BASE)
  let n = Math.floor(room / stride)
  if (urlOff > URL_OFF_MIN) {
    if (room >= MET_RESERVE + stride) n = Math.floor((room - MET_RESERVE) / stride)
    else if (n >= 2 && stride >= 2 * ERASE_UNIT) n -= 1   // a small chip: one slot's room for Met
  }
  const slots = fits && frameBytes > 0 ? Math.min(SLOTS, n) : 0
  return { stride, urlOff, liveOff, slots, ready: slots > 0 }
}
/** A slot's NFC link: 1..80 bytes, all of which LIST returns. A longer one
 *  reads as no link. */
const URL_MAX = 80
const MAX_FRAME = 244
/** The NFC chip's 15 addressable blocks: an NDEF record of at most 240 B,
 *  written and read; a READ reply carries at most 238 data bytes. */
const NFC_RECORD_MAX = 240
const NFC_REPLY_MAX = MAX_FRAME - 6
/** NVM3 0x0F4404: the owner's name for the tag, 1..16 of A-Z a-z 0-9 -. */
const NAME_MAX = 16
/** The owner's link closes after capMs idle, or this many capMs open (30 min
 *  against the 5-minute cap). */
const CEILING_CAPS = 6
/** The build the simulated tag runs until an update: the firmware it emulates. */
const FW = { major: 0, minor: 50, patch: 0, sha: SIM_SHA }
/** EMU RSTCAUSE bits the sim's resets set: power-on, the reset pin, an EM4
 *  wake, a software reset (SYSREQ), a brown-out (DVDDBOD). They add up until
 *  the app reads and clears them. */
const RST = { por: 0x01, pin: 0x02, em4: 0x04, sysreq: 0x40, bod: 0x80 } as const
/** Battery low (birb_batt.c): in the tag's own reading, mV (~2 % low,
 *  ~50-60 mV under a meter), and BURTC seconds. */
const BATT = { lowPaint: 2650, okPaint: 2750, lowRest: 2800, okRest: 2900, apartS: 300, quietS: 60 } as const
/** Its once-a-boot repaint: none; due (low by the rest rule); spent. */
const BATT_RP = { none: 0, due: 1, done: 2 } as const
/** Battery low's RAM (birb_batt.c): mV readings 0 for none, BURTC seconds
 *  null for none; `shown` is s_icon_shown, `glass` birb_gallery.c's
 *  s_icon_glass (the slot on screen's last paint carried the icon). */
interface Batt {
  low: boolean; rp: number; paintMv: number; restMv: number; loadS: number | null; restLowS: number | null; shown: boolean; glass: boolean
}
const battFresh = (): Batt => ({ low: false, rp: BATT_RP.none, paintMv: 0, restMv: 0, loadS: 0, restLowS: null, shown: false, glass: false })
/** Puya P25Q40H, 512 KiB: a real part. */
const JEDEC = [0x85, 0x60, 0x13]
/* AppLoader timing per data write (ms, before timeScale): an acknowledged
 * write costs a connection-interval round trip, an unacknowledged one less. */
const OTA_ACKED_MS = 12
const OTA_UNACKED_MS = 4
/** App area the AppLoader will write: 0x12000..0x58000. */
const OTA_MAX_IMAGE = 0x58000 - 0x12000 + 0x400
const GAL = {
  INFO: 0, LIST: 1, WRITE_START: 2, WRITE_DATA: 3, WRITE_END: 4, SHOW: 5, ERASE: 6,
  WRITE_LIVE: 7, TIME: 8, READ_LIVE: 9, ORIENT: 0x0a, FACTORY_RESET: 0x0b, CYCLE: 0x0c, NAME: 0x0d, HA: 0x0e,
  MET: 0x0f, MET_READ: 0x10, MET_CLEAR: 0x11, MET_KEY: 0x12, POWER: 0x13, PASS_LED: 0x14, OPTS: 0x15, READ_SLOT: 0x16,
} as const
/** The subs that need the NOR (the slots): E_FLASH with the gallery off. */
const NOR_SUBS: ReadonlySet<number> = new Set([GAL.LIST, GAL.WRITE_START, GAL.WRITE_DATA, GAL.WRITE_END, GAL.SHOW, GAL.ERASE, GAL.WRITE_LIVE, GAL.READ_LIVE, GAL.READ_SLOT])
const GAL_REV = 9                        // INFO's rev
/** What Home Assistant's OpenDisplay integration may send once signed in
 *  (opendisplay_pipe.c ha_cmd): the config, a picture, the LED. */
const isHaCmd = (cmd: number) => cmd === 0x0040 || (cmd >= 0x0070 && cmd <= 0x0076 && cmd !== 0x0074)
const ORIENT_NONE = 0xff                 // nothing stored (INFO, ORIENT reply), or forget it (request)
const LIVE_MAX = 256                     // layout blob cap
const READ_LIVE_MAX = 80                 // READ_LIVE data per reply
const READ_SLOT_MAX = 224                // READ_SLOT frame bytes per reply (0.53)
const TIME_MIN_UTC = 946_684_800         // 2000-01-01
const TZ_MAX = 900
const E = { SUB: 0, SLOT: 1, FLASH: 2, BUSY: 3, ERASE: 4, PROGRAM: 5, LEN: 6, CRC: 7, SESSION: 8, EMPTY: 9, VALUE: 0x0b } as const
const REQ_NONE = 0xfe      // SHOW 0xFF means "next"
const REQ_NEXT = 0xff
/* Button LED patterns. */
const LED_BLUE_ACK = [0xf1, 0x03, 0x0f, 0x00, 0, 0, 0, 0, 0, 0, 0x04, 0x00]
const LED_GRB_SWEEP = [0xf1, 0x1c, 0x0f, 0x00, 0xe0, 0x0f, 0x00, 0x03, 0x0f, 0x00, 0x01, 0x00]
/** The double press: blue ~170 ms, dark ~170 ms (colour 0 runs the PWM loop
 *  lit by nothing), blue ~170 ms, once. */
const LED_BLUE_TWICE = [0xf1, 0x03, 0x0f, 0x00, 0x00, 0x0f, 0x00, 0x03, 0x0f, 0x00, 0x00, 0x00]
/** Stealth on: red then blue, twice, ~0.7 s. */
const LED_STEALTH_ON = [0xf1, 0xe0, 0x0f, 0x00, 0x03, 0x0f, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00]
const LED_GREEN_THRICE = [0xf1, 0x1c, 0x0f, 0x00, 0x00, 0x0f, 0x00, 0x00, 0x00, 0x00, 0x02, 0x00]
/** A double press in stealth: one red blink, ~170 ms -- nothing to wake. */
const LED_RED_ONCE = [0xf1, 0xe0, 0x0f, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
/** The Pass flash (birb_meet.c pass_flash): six quick flashes of the chosen
 *  colour, ~1 s -- ~56 ms lit, ~112 ms dark; every delay zero, so it runs
 *  synchronously. */
const passFlashPattern = (colour: number) => [0xf1, colour, 0x05, 0x00, 0x00, 0x0a, 0x00, 0x00, 0x00, 0x00, 0x05, 0x00]
/** NVM3 0x0F440C: Pass's LED flash -- flags bit0 on -- and its colour
 *  (RGB332, not 0). Absent: off, green. */
export interface SimPassLed { flags: number; colour: number }
const PASS_LED_ON = 0x01
const PASS_LED_DEFAULT: SimPassLed = { flags: 0, colour: 0x1c }
/** The Pass LED setting from a save: what the tag would load from NVM3 --
 *  anything a PASS_LED set would refuse reads as nothing stored. */
function passLedFrom(v: SimPassLed | null | undefined): SimPassLed | null {
  const ok = !!v && Number.isInteger(v.flags) && v.flags >= 0 && (v.flags & ~PASS_LED_ON) === 0
    && Number.isInteger(v.colour) && v.colour >= 1 && v.colour <= 0xff
  return ok ? { flags: v.flags, colour: v.colour } : null
}
const hex2 = (b: number) => b.toString(16).toUpperCase().padStart(2, '0')
/** NVM3 0x0F440D: the setup lock and slot options. Version 1, 62 bytes: ver,
 *  the flags (bit0: three presses don't show the setup screen), then 12 slots
 *  of [sflags (bit0 left out of auto-cycle), press (0xFF the next stored
 *  slot), tap (reserved: 0xFF nothing, 0xFE next), time in minutes LE].
 *  Version 2, 86 bytes: the same 62, then 12 come-back times in minutes LE at
 *  `back`. The RAM table (`SimTag.opts`) is always the 86-byte layout; byte 0
 *  counts for nothing there. */
const OPT = {
  v1Len: 2 + 5 * 12, len: 2 + 7 * 12, back: 2 + 5 * 12, v1: 1, v2: 2,
  hide: 0x01, out: 0x01, next: 0xff, tapNone: 0xff, tapNext: 0xfe, timeMax: 1440, cycleMin: 5,
} as const
const OPT_ENTRY_DEFAULT = [0x00, OPT.next, OPT.tapNone, 0x00, 0x00]
/** The table with nothing stored: every slot in auto-cycle, a press to the
 *  next, no tap, no time, no come-back; the lock off. */
function optsDefault(): Uint8Array {
  const b = new Uint8Array(OPT.len)
  b[0] = OPT.v2
  for (let i = 0; i < 12; i++) b.set(OPT_ENTRY_DEFAULT, 2 + 5 * i)
  return b
}
const optsSame = (a: Uint8Array, b: Uint8Array) => a.every((x, i) => i === 0 || x === b[i])
const optsIsDefault = (b: Uint8Array) => optsSame(b, optsDefault())
/** The stored object from a save: its bytes as they are (any size or
 *  version: the loader decides), or null for none. */
function optsStoredFrom(v: unknown): Uint8Array | null {
  if (typeof v !== 'string' || v.length === 0 || v.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(v)) return null
  return Uint8Array.from(v.match(/../g)!, (h) => parseInt(h, 16))
}
/** opts_load: the RAM table from the stored object. Version 2 as stored;
 *  version 1 carries over all but a left-out slot's time, every come-back 0
 *  (`migrated`). Anything else: every default. Nothing is written. */
function optsLoad(stored: Uint8Array | null): { table: Uint8Array; migrated: boolean } {
  const t = optsDefault()
  if (stored && stored.length === OPT.len && stored[0] === OPT.v2) {
    t.set(stored.subarray(1), 1)
    return { table: t, migrated: false }
  }
  if (stored && stored.length === OPT.v1Len && stored[0] === OPT.v1) {
    t.set(stored.subarray(1), 1)
    for (let k = 0; k < 12; k++) if ((t[2 + 5 * k] & OPT.out) !== 0) { t[5 + 5 * k] = 0; t[6 + 5 * k] = 0 }
    return { table: t, migrated: true }
  }
  return { table: t, migrated: false }
}
/** HA option bit0: a single press is Home Assistant's. */
const HA_OPT_BUTTON = 0x01
/** birb_gallery.c TAP_GAP_*: the gap a gesture allows, from its last release
 *  to the next press, is 700 ms below three taps and 1100 ms from three, so
 *  stealth's fourth and fifth presses can come at an easy pace. The
 *  deep-sleep wake's window follows the short gap. */
const TAP_GAP_SHORT_MS = 700
const TAP_GAP_LONG_MS = 1100
const TAP_GAP_LONG_FROM = 3
/** tap()'s pace unless told otherwise: each press held 70 ms, releases 180 ms
 *  apart. */
const TAP_HOLD_MS = 70
const TAP_QUICK_MS = 180
/** humanTap(): a person's press and pace, release to release. */
const HUMAN_HOLD_MS = 110
const HUMAN_BRISK_MS = 300
const HUMAN_EASY_MS = 500
const HUMAN_EASY_LATE_MS = 850
/** birb_gallery.c RECALL_TAPS / STEALTH_TAPS: exactly three recall the boot
 *  screen and five toggle stealth. */
const RECALL_TAPS = 3
const STEALTH_TAPS = 5
/* Fast advertising (20-30 ms) boosts, opendisplay_ble.c: every boot and the
 * double press (settings.wakeMs, OD_ADV_WAKE_BOOST_MS), after a link
 * closes, and on every button edge (the button's MSD). A boost only ever
 * extends one already running. */
const RECONNECT_BOOST_MS = 30_000
const BUTTON_BOOST_MS = 3_000
/** NVM3 0x0F4405: the owner's PIN, six ASCII digits. */
const PIN_RE = /^[0-9]{6}$/
/** Met (live-spec 2.20). Its minutes and hours run at timeScale (metMs). */
const MET = {
  /** The log's NOR erase units, each 'B' 'M' 'E' 'T', unit_seq:u32LE and
   *  base_seq:u32LE (the seq of its first entry), then entries, never one
   *  across two units. */
  unit: 4096, unitHead: 12,
  /** An entry: 32 fixed bytes (live-spec's table) and its name and message: 108 at most. */
  entryFixed: 32, entryMax: 32 + NAME_MAX + 60,
  /** MET_READ: max at least the largest entry (a smaller one is raised to
   *  it), capped at MTU - 3 - 4 and at 232 -- the sim's link has the MTU the
   *  tag asks for, 247. */
  readMin: 32 + NAME_MAX + 60, readCap: Math.min(247 - 3 - 4, 232),
  /** A timed listen (longer than the 1 s adverts repeat at); a double
   *  press's listen, and its sending. */
  windowMs: 1100, pressListenMs: 30_000, pressSendMs: 60_000,
  /** A double press's swap kept for a link's close runs only this
   *  soon after the press (SWAP_DUE_S): later, the partner's is over. */
  swapDueMs: 60_000,
  /** How long a signature check takes (ms, before timeScale). */
  checkMs: 120,
  /** A failed check is remembered this long, by (address, advert). */
  failH: 8,
  /** Sending stops after 2 listens with nothing to send for. */
  quietStop: 2,
  /** (birb_meet.c): the filter's three 4 KiB units at the end of the Met
   *  area, which needs 2 more for the log; the first 192 addresses a listen
   *  hears, 96 of them at most from Met bits alone; 10 unmet adverts drawn,
   *  16 checks (20 after a double press). */
  filterUnits: 3, heardMax: 192, cands: 10, checks39: 16, checksPress: 20,
  /** Alert listening: a minute after the listen, 12 in a row at most, a run
   *  over after 2 quiet ones; a bucket of 12 back one every 5 minutes (2 after
   *  new batteries); 96 a day. */
  alertMs: 60_000, alertRun: 12, alertQuiet: 2, alertTokens: 12, alertTokensNew: 2, tokenMs: 5 * 60_000, alertDay: 96,
  /** Sending: 20 minutes a day for each tag not met that asks; 12 minutes
   *  after logging one; a 90 s courtesy burst for a met tag heard sending,
   *  twice an hour, once per tag per 6 h, 20 minutes a day; 4 h a day in all.
   *  A tag asking owes the sending until the next listen, 2,550 s at most. */
  partnerSendMs: 20 * 60_000, freshMs: 12 * 60_000, courtMs: 90_000, courtDayMs: 20 * 60_000, courtTagH: 6,
  sendDayMs: 4 * 3_600_000, owedMaxMs: 2_550_000,
} as const
/** A Met day: 24 h from when it began (scaled like every Met wait). */
const MET_DAY_MS = 86_400_000
/** Smart Power (birb_power.c). Minutes and hours at timeScale (metMs),
 *  the cycle's limit at liveMinuteMs. */
const PWR = {
  /** NVM3 0x0F440A's flags: bit0 Smart Power on, bit1 Pass Auto. */
  on: 0x01, auto: 0x02,
  /** POWER's flags: bit1 Home Assistant holds it awake, bit2 Sleep now. */
  ha: 0x02, sleepNow: 0x04,
  /** The sleep timeout's range and default, minutes. */
  sleepMin: 5, sleepMax: 10080, sleepDefault: 7200,
  /** A listen that finds a tag not met keeps it awake this long (the Pass hold). */
  holdMs: 2 * 3_600_000,
  /** At most this many wakes by Pass a Met day. */
  passWakes: 8,
  /** The auto-cycle limit, hours. */
  stopMax: 168,
} as const
/** Pass Auto: minutes between listens while busy (a tag not met heard,
 *  or a new meeting, in the last 2 h), in a crowd (4 tags or more in one
 *  listen in the last 2 h) and otherwise; and every listen while resting. */
const AUTO = { busy: 5, crowd: 15, quiet: 60, crowdTags: 4, recentMs: 2 * 3_600_000, restMin: 60 } as const
/** NVM3 0x0F440A: Smart Power's settings, Pass Auto's flag and the
 *  `every` it was turned on with, and the auto-cycle time limit -- the cycle
 *  minutes it was set for, its hours (0 none) and when it ends (Date.now() ms;
 *  the BURTC's up_s() on the chip). */
export interface SimPower { flags: number; sleepMin: number; autoEvery: number; cycleMin: number; cycleH: number; cycleUntil: number }
const POWER_DEFAULTS: SimPower = { flags: PWR.on, sleepMin: PWR.sleepDefault, autoEvery: 0, cycleMin: 0, cycleH: 0, cycleUntil: 0 }

/** The power settings from a save, as birb_power_init loads them: anything it
 *  couldn't read as its 16 bytes reads as the defaults, and a sleep timeout
 *  out of range as the default. */
function powerFrom(v: SimPower | null | undefined): SimPower {
  const int = (x: unknown, lo: number, hi: number) => typeof x === 'number' && Number.isInteger(x) && x >= lo && x <= hi
  const ok = !!v && int(v.flags, 0, 255) && int(v.sleepMin, 0, 0xffff) && int(v.autoEvery, 0, 0xffff) && int(v.cycleMin, 0, 0xffff)
    && int(v.cycleH, 0, 0xffff) && typeof v.cycleUntil === 'number' && Number.isFinite(v.cycleUntil)
  if (!ok) return { ...POWER_DEFAULTS }
  const sleepMin = v.sleepMin >= PWR.sleepMin && v.sleepMin <= PWR.sleepMax ? v.sleepMin : PWR.sleepDefault
  return { flags: v.flags, sleepMin, autoEvery: v.autoEvery, cycleMin: v.cycleMin, cycleH: v.cycleH, cycleUntil: v.cycleUntil }
}
/** The sim tag's public address, least significant byte first as the stack
 *  holds it: its chip id, then a Silicon Labs OUI (84:2E:14). */
const metAddrOf = (uid: number) => Uint8Array.of(uid & 0xff, (uid >> 8) & 0xff, (uid >> 16) & 0xff, 0x14, 0x2e, 0x84)

export type SimPhase = 'off' | 'booting' | 'advertising' | 'connected' | 'asleep' | 'bootloader'

export interface SimSettings {
  /** Panel refresh. The real panel takes 20-60 s. */
  refreshMs: number
  /** Connection timeout; the firmware's is 300,000. A link not unlocked on
   *  the owner's own PIN closes this long after it opened; the owner's after
   *  this long without a command, or 6x this long after it opened. */
  capMs: number
  /** Scale for the short blocking operations (flash erase, CRC pass...). */
  timeScale: number
  /** Next direct-write refresh reports a timeout (0x74). */
  failNextRefresh: boolean
  /** The cells as the tag reads them at rest, mV. */
  batteryMv: number
  /** How far they sag under a paint, mV (coin cells 150-300, more in the
   *  cold): a paint reads batteryMv less this. */
  paintSagMv: number
  tempC: number
  /** Real ms per tag minute, for testing live text: 60,000 is real time,
   *  1,000 runs the tag's clock and its refresh timer 60x fast. */
  liveMinuteMs: number
  /** The browser, not the tag: it keeps its copy of the app's services and
   *  name for the tag's address, like a Mac or an iPhone without Service
   *  Changed. Connected to the AppLoader, it still sees the app's services,
   *  so a firmware update stops at the bootloader; and it keeps reporting the
   *  first name it saw after a rename. */
  staleGatt: boolean
  /** The browser, not the tag: Chrome on a Mac, which drops a device from its
   *  cache 180 s after a scan last heard it advertise, unless it is connected
   *  -- and only its chooser scans. gatt.connect() on a forgotten device
   *  fails at once until a chooser finds it again (sim/device.ts). The 180 s
   *  scale with capMs (0.6 x), so the tag's timeout always outlasts them. */
  macForget: boolean
  /** Fast advertising after a boot, and a double press's minute; the
   *  firmware's is 60,000 (OD_ADV_WAKE_BOOST_MS). Shorter only for tests. */
  wakeMs: number
  /** How quiet an open link must be for a double press to close it:
   *  no authorised command, and not opened, within this long. The
   *  firmware's is 10,000 (OD_WAKE_QUIET_MS). Shorter only for tests. */
  wakeQuietMs: number
  /** The NOR fails the Pass filter's self-test: the tag can't meet -- no
   *  listening or sending, its Met bit off -- though its log still reads and
   *  clears. Found at boot; switching it applies at once. */
  metFilterFails: boolean
  /** How quiet the owner's link must be for a slot's return to paint
   *  over it: no authorised command within this long. The firmware's is
   *  3,000 (LINK_QUIET_MS). Shorter only for tests. */
  quietMs: number
  /** Home Assistant's window; the firmware's is 600,000
   *  (OD_HA_WINDOW_MS). Shorter only for tests. */
  haWindowMs: number
}

export const DEFAULT_SETTINGS: SimSettings = {
  refreshMs: 3000, capMs: 300_000, timeScale: 1, failNextRefresh: false, batteryMv: 2960, paintSagMv: 150, tempC: 23.5,
  liveMinuteMs: 60_000, staleGatt: false, macForget: false, wakeMs: 60_000, wakeQuietMs: 10_000, metFilterFails: false,
  quietMs: 3000, haWindowMs: 600_000,
}

/** `w` x `h`: the config's display size when it was stored (the header's
 *  width and height): a slot of another size reads as empty (hdr_valid).
 *  `stride`: the slot size it was stored with, which says where on the NOR
 *  it is (a slot of another stride is somewhere else: never read as one). */
interface Slot { frame: Uint8Array; crc: number; url: Uint8Array; live: Uint8Array | null; seq?: number; w: number; h: number; stride: number }
/** A slot in flash that doesn't read as one now (another size or stride):
 *  kept until something is written over it. `at`: its slot number. */
interface StaleSlot { at: number; s: Slot }
/** 20 KiB: the small panels' stride, and that of a save without one. */
const STRIDE_SMALL = 0x5000
/** The display as the firmware takes it from the config at boot: the
 *  gallery's size (the config's width x height) and frame length, the panel
 *  its driver table has for the config's panel id -- null for none -- and
 *  the glass fitted: the panel that size is. */
interface Geometry { w: number; h: number; frameBytes: number; driver: Panel | null; glass: Panel }
/** The app in flash: what FIRMWARE_VERSION reports. `ota` counts updates. */
interface SimFirmware { major: number; minor: number; patch: number; sha: string; ota: number }
const fwBefore = (a: { major: number; minor: number; patch: number }, b: { major: number; minor: number; patch: number }) =>
  a.major !== b.major ? a.major < b.major : a.minor !== b.minor ? a.minor < b.minor : a.patch < b.patch
interface Buram { pin: string; mustChange: boolean; fails: number; lockedOut: boolean }
/** BURTC + BURAM words 24..26: utc = base + seconds counted since `at`
 *  (Date.now() ms), at the simulation's clock rate. */
interface SimClock { base: number; at: number; tz: number }
/** The armed live refresh (RAM: gone on any reset). `key` stands for the
 *  firmware's CRC of the expanded strings; `due` is Date.now() ms. */
interface LiveArm { slot: number; key: string; period: number; due: number | null; pending: boolean }

/** A slot as a save keeps it. */
interface SavedSlot { frame: string; crc: number; url: string; live?: string; seq?: number; w?: number; h?: number; stride?: number }

/** What survives a page reload: the tag keeps running while the web page doesn't. */
export interface SimSnapshot {
  v: 1
  uid: number
  phase: SimPhase
  buram: Buram | null
  shown: boolean
  cur: number
  /** Absent `w`, `h` mean 184 x 360; absent `stride`, 20 KiB. Slot by slot
   *  at the stride of the config saved; `away`, slots in flash at another
   *  stride. */
  slots: (SavedSlot | null)[]
  away?: (SavedSlot & { at: number })[]
  /** The Met area's start when saved (the end of the slots): a boot that
   *  finds it moved (another screen) finds the log's units moved with it. */
  metEnd?: number | null
  screen: string
  nfc: { rec: number; data: string } | null
  config: string
  settings: SimSettings
  /** A gallery upload in progress: the firmware keeps it across a disconnect. */
  ws?: { slot: number; len: number; crc: number; url: string; buf: string; received: number; live?: string } | null
  clock?: SimClock | null
  /** The armed live refresh of the slot on screen. */
  liveArm?: LiveArm | null
  /** The installed firmware; absent = the sim's own build. */
  fw?: SimFirmware
  /** An update overwrote part of the app and never completed: only the
   *  AppLoader boots. */
  appBroken?: boolean
  /** NVM3: the stored orientation rot, 0..3; absent or null = none. */
  orient?: number | null
  /** NVM3 too: auto-cycle minutes, 0 = off. */
  cycle?: number
  /** NVM3 0x0F4404: the owner's name for the tag; absent or null = the
   *  default BirBTag + id. */
  name?: string | null
  /** RAM, kept only across a page reload: the NFC chip holds the boot link,
   *  and a rename still has to rewrite it. */
  nfcBoot?: { held: boolean; relink: boolean }
  /** NVM3 0x0F4405: the PIN the owner chose, kept through new batteries;
   *  absent or null = none. */
  ownerPin?: string | null
  /** BURAM word 27 holds stealth's value. Absent = off. */
  stealth?: boolean
  /** BURAM word 16: the glass shows the stealth screen. Absent = no. */
  stealthScreen?: boolean
  /** NVM3 0x0F4406: the Home Assistant key as hex; absent or null =
   *  access off. */
  ha?: string | null
  /** NVM3 0x0F4407: Home Assistant's options and the first two
   *  bytes of the key they were set for, [opts, key0, key1]; absent or null
   *  = none. */
  haOpts?: number[] | null
  /** NVM3 0x0F4408: Met's settings; absent or null = the defaults. */
  met?: MetSettings | null
  /** NVM3 0x0F4409: Met's key pair and its certificate, base64 (the
   *  private key as PKCS#8); absent or null = no key. */
  metKey?: { priv: string; pub: string; cert: string } | null
  /** The Met log on the NOR: its units, oldest first (unit_seq, its place in
   *  the area and entries, base64), the next unit_seq, and the seq the next
   *  entry gets. */
  metLog?: { next: number; unitSeq: number; units: { seq: number; pos?: number; entries: string[] }[] } | null
  /** The filter of tags met on the NOR: fingerprints and addresses as hex;
   *  absent or null = its headers don't check out, so the next boot makes it
   *  again from the log. */
  metFilter?: { fps: string[]; addrs: string[] } | null
  /** BURAM words 19..23: the Met day's counts, which a reset keeps;
   *  absent or null = a new day. */
  metDay?: MetDay | null
  /** NVM3 0x0F440A: Smart Power, Pass Auto and the auto-cycle time
   *  limit; absent, null or unreadable = the defaults (Smart Power on). */
  power?: SimPower | null
  /** NVM3 0x0F440C: Pass's LED flash; absent, null or unreadable =
   *  off, green. */
  passLed?: SimPassLed | null
  /** NVM3 0x0F440D: the setup lock and slot options, the stored object as
   *  hex (86 bytes of version 2, or 62 of version 1 until a set changes
   *  something); absent or null = none stored. One it can't read is kept and
   *  read as every default. */
  opts?: string | null
  /** RAM, kept only across a page reload: a return pending -- the slot that
   *  comes back (the slot a press was made on) and when (Date.now() ms). */
  back?: { home: number; at: number | null } | null
  /** BURAM words 17-18: the boots since a power-on, as the last boot left
   *  them (0: none that checks out); and RAM, kept only across a page reload:
   *  this boot's reset cause and count, its seconds up (`up` at `at`,
   *  Date.now() ms), and whether the last paint failed. Absent: none. */
  boots?: { word: number; cause: number; n: number; up: number; at: number; failed: boolean } | null
  /** RAM, kept only across a page reload: battery low as it stood. */
  batt?: Batt | null
}

/** The Met day (BURAM): when it began (Date.now() ms), what was sent in
 *  it and of that in courtesy bursts (real ms), its alert listens, and the
 *  bucket -- tokens as of `tokenAt`. */
export interface MetDay { start: number; sentMs: number; courtMs: number; alerts: number; tokens: number; tokenAt: number }

export interface SimStore { load(): SimSnapshot | null; save(s: SimSnapshot): void }

export interface SimView {
  phase: SimPhase
  /** The name it advertises now: the owner's, or its default. */
  name: string
  /** BirBTag + the six hex digits of its chip id. */
  defaultName: string
  /** The owner chose the name. */
  customName: boolean
  uid: number
  pin: string | null
  mustChange: boolean
  enforced: boolean
  fails: number
  lockedOut: boolean
  unlocked: boolean
  connectedAt: number | null
  /** Label of the blocking job in progress, e.g. "refreshing panel". */
  busy: string | null
  inputBlocked: boolean
  /** The glass fitted, which `screen` is a frame for. */
  panel: Panel
  screen: Uint8Array
  /** A panel refresh in progress: what it will show and when it started. */
  paint: { to: Uint8Array; startedAt: number; ms: number } | null
  led: string | null
  cur: number
  used: boolean[]
  urls: string[]
  nfcUrl: string | null
  log: string[]
  settings: SimSettings
  /** The tag clock when this view was made; it keeps running, so poll
   *  SimTag.clockNow() to show it. null = not set. */
  clock: TagClock | null
  /** Tag seconds per real second (1 = real time). */
  clockRate: number
  /** Slots that carry a live layout. */
  liveSlots: boolean[]
  /** The live slot on screen and its armed refresh; null = screen not live. */
  live: { slot: number; periodMin: number; due: number | null; pending: boolean } | null
  /** Timed live refreshes since this page loaded: repainted, and skipped
   *  because the text had not changed. */
  liveStats: { repaints: number; skips: number }
  /** A timed live repaint is running: the tag is not advertising. */
  liveRepainting: boolean
  /** FIRMWARE_VERSION as text, e.g. "0.50.0 (bg22-sim)". */
  fw: string
  /** The AppLoader, while phase is 'bootloader'; null otherwise. */
  ota: SimOtaView | null
  /** The orientation kept in NVM3 (rot 0..3), or null when none is. */
  orient: number | null
  /** Auto-cycle minutes kept in NVM3; 0 = off. */
  cycleMin: number
  /** When (Date.now()) the next auto-cycle step is due; null = off, or due
   *  now and held (phone connected, tag busy, PIN to change). */
  cycleDue: number | null
  /** An auto-cycle step is painting: the tag is not advertising. */
  cycleRepainting: boolean
  /** The NFC chip holds the boot link (the last NFC write was it). */
  nfcBootLink: boolean
  /** Out of range until then (Date.now() ms): no phone can reach it. */
  awayUntil: number | null
  /** The link was unlocked on the owner's own PIN: it closes on idleness. */
  ownerLink: boolean
  /** NVM3 holds the PIN in use: new batteries keep it. */
  pinKept: boolean
  /** Connectable advertising runs at the fast interval (20-30 ms) until then
   *  (Date.now() ms), whenever the tag is advertising; null = no boost. */
  advFastUntil: number | null
  /** A paint has connectable advertising paused. */
  advPaused: boolean
  /** A double press's minute runs until then (Date.now() ms): a timed
   *  live refresh or auto-cycle step that falls due waits for it. null = none. */
  wakeUntil: number | null
  /** A double press was made while a phone was connected: its minute starts
   *  when that link closes, and timed paints wait until then too. */
  wakeDue: boolean
  /** Stealth (five presses): no advertising set runs and no phone can
   *  connect until five presses again or new batteries. */
  stealth: boolean
  /** The glass shows the stealth screen, as the tag knows it: five presses
   *  ending stealth paint the setup screen. */
  stealthScreen: boolean
  /** Home Assistant access is on: haPush() can send it a picture. */
  ha: boolean
  /** Its button option is set for the key stored now: a single press
   *  is Home Assistant's, except in stealth. */
  haButton: boolean
  /** Presses Home Assistant heard as button_down / button_up, made with
   *  access on while the tag advertises at once. Best effort on a real tag:
   *  a quick tap's few adverts can be missed. */
  haHeard: number
  /** Met: where it stands and the tags near it. */
  met: SimMetView | null
  /** Smart Power: resting -- not advertising, no phone can connect,
   *  one Pass listen an hour; a press wakes it. Never the EM4 'asleep' phase. */
  resting: boolean
  /** Smart Power and the auto-cycle limit. */
  power: SimPowerView | null
  /** The setup lock and slot options. */
  opts: SimOptsView | null
  /** The last paint failed, so live text, auto-cycle and a return
   *  wait for a paint by hand (and Home Assistant's pictures are refused). */
  paintFailed: boolean
  /** The cells low (slot paints carry the icon), the last paint's lowest
   *  reading and the latest rest reading that counted (mV, 0 none), and the
   *  once-a-boot repaint due. */
  batt: { low: boolean; paintMv: number; restMv: number; repaintDue: boolean } | null
}

/** The setup lock and slot options on the simulated tag, for its panel. */
export interface SimOptsView {
  /** Three presses don't show the setup screen (one red blink instead). */
  setupHidden: boolean
  /** A slot's come-back time, and a return goes to the slot pressed from (always). */
  comeBack: boolean
  /** Each slot it has: left out of auto-cycle, where a press goes (null:
   *  the next), its time in minutes (0 none), its come-back time (minutes,
   *  0 none). */
  slots: { out: boolean; press: number | null; timeMin: number; backMin: number }[]
  /** A return pending: `to` the slot that comes back (the slot pressed
   *  from; it may have been emptied since), at `at` (Date.now() ms). */
  back: { to: number | null; at: number | null } | null
}

/** Smart Power on the simulated tag, for its panel. */
export interface SimPowerView {
  on: boolean
  /** Minutes without use before it rests. */
  sleepMin: number
  /** When the countdown runs out (Date.now() ms); null while resting, or off. */
  until: number | null
  /** Someone used it lately: live text and an auto-cycle without a time
   *  limit run only then (and awake). */
  attended: boolean
  /** Sleep now is pending: it rests once nothing holds it, the owner's link closed. */
  sleepNow: boolean
  /** Home Assistant access holds it awake. */
  haHold: boolean
  /** Why it doesn't rest now, while the countdown has run out; null otherwise. */
  held: string | null
  /** Pass Auto in effect, and the listen interval now (minutes, 0 none). */
  auto: boolean
  listenMin: number
  /** Wakes by Pass this Met day (8 at most). */
  passWakes: number
  /** The auto-cycle time limit: hours (0 none) and when it ends (Date.now() ms). */
  cycleH: number
  cycleUntil: number | null
}

/** Met on the simulated tag, for its panel. */
export interface SimMetView extends MetSettings {
  /** MET_KEY's state: no key, certified, a key without a valid certificate,
   *  or no issuer key built into this firmware. */
  key: 'none' | 'certified' | 'uncertified' | 'noIssuer'
  /** The issuer key this firmware was built with: the simulator's own,
   *  another one, or none. */
  issuer: 'sim' | 'other' | null
  /** A new key waits for its certificate. */
  pending: boolean
  /** The log's erase units; 0 = no log (fewer than 2 fit after the slots). */
  units: number
  /** Entries in the log, and the seq the next one gets. */
  entries: number
  nextSeq: number
  /** It wants to send its Met advert (a tag it hasn't logged is near, or a
   *  double press); nothing goes out while a phone is connected, painting or
   *  in stealth -- nor do INFO and MET say "sending" then. */
  sending: boolean
  /** A listen is running now. */
  listening: boolean
  /** When the next timed listen is due (Date.now() ms); null = none timed. */
  listenAt: number | null
  /** One is due but held: a phone connected, a paint, stealth. */
  held: boolean
  /** Tags near it now (until: Date.now() ms). */
  near: { label: string; rssi: number; until: number; fake: boolean; advert: boolean }[]
  /** What the last listen came to, in words. */
  last: string | null
  /** Each tag is logged once, until the log is cleared (always). */
  once: boolean
  /** It can't meet: no room for the filter (`noRoom`), or its memory
   *  failed the filter's self-test. The log still reads and clears. */
  cantMeet: boolean
  noRoom: boolean
  /** The tags in its filter of tags met, by key; null when it has no
   *  filter in order. */
  metTags: number | null
  /** Alert listening: the listen due next is one, alert listens left in
   *  this run, tokens in the bucket, and today's. */
  alert: { next: boolean; run: number; tokens: number; today: number } | null
  /** Why it sends now: a tag not met near, a tag just logged, a
   *  courtesy burst, a double press. */
  why: ('near' | 'logged' | 'courtesy' | 'press')[]
  /** The share of the day's 4 h of sending used. */
  sentToday: number | null
  /** The Met bit in its normal adverts now (MSD status bit3). */
  bit: boolean
  /** Pass's LED flash: on, its colour (RGB332), and how many times it
   *  flashed for a new pass since this sim tag was made. */
  passLed: { on: boolean; colour: number; flashes: number } | null
}

export interface SimOtaView {
  /** A phone is connected to the AppLoader. */
  connected: boolean
  /** 'idle': no update started on this connection; 'receiving' after 0x00;
   *  'verified': 0x03 accepted, boots it when the phone lets go; 'rejected'. */
  state: 'idle' | 'receiving' | 'verified' | 'rejected'
  /** Bytes received since the last 0x00. */
  received: number
  /** The old app is still whole (no data written): leaving boots it. */
  appIntact: boolean
  /** Why the last 0x03 was refused. */
  error: string | null
}

/** The AppLoader's side of a connection (sim/device.ts's OTA characteristics). */
export interface SimOtaLink {
  /** Control write (with response). Rejects with an Error carrying `code`
   *  (an AppLoader ATT error, see OTA_ERRORS) or `lost`. */
  control(bytes: Uint8Array): Promise<void>
  /** Data write. Without response it resolves once queued; a refusal then
   *  surfaces at 0x03, as on the real one. */
  data(bytes: Uint8Array, withResponse: boolean): Promise<void>
  close(): void
}

interface OtaConn {
  open: boolean
  closed: () => void
  started: boolean
  buf: Uint8Array
  len: number
  state: SimOtaView['state']
  /** A refused unacknowledged write: reported at 0x03. */
  fault: number | null
  /** Why the image was refused, once its END tag arrived. */
  refusal: number | null
  chain: Promise<void>
}

/** An error the AppLoader answers a write with. */
function attError(message: string, code?: number, lost = false): Error & { code?: number; lost: boolean } {
  return Object.assign(new Error(message), { code, lost })
}

function configUsable(c: Uint8Array): boolean {
  const d = parseConfig(c)
  return d.crcOk && d.packets[0]?.id === 0x01
}

export interface SimLink {
  /** Host -> tag. Resolves promptly, like an ATT write response. */
  write(bytes: Uint8Array): Promise<void>
  /** Host closes the link. */
  close(): void
}

/** A listen in progress: the Met adverts heard (by address and advert, the
 *  strongest signal of each) and the Met bits (by address). */
interface MetWindow {
  heard: Map<string, MetHeard>
  bits: Map<string, number>
  /** The addresses kept (the first 192), those ignored after them, and
   *  adverts outside the character rules, dropped as they came. */
  addrs: Set<string>
  dropped: Set<string>
  odd: Set<string>
  /** A timed listen, an alert one, or a double press's. */
  why: 'timer' | 'alert' | 'press'
  timer: ReturnType<typeof setTimeout> | null
}
interface MetHeard { addr: Uint8Array; addrHex: string; advert: MetAdvert; rssi: number; key: string; crc: number }

/** partner_t: a tag not met, by address -- its Met bit heard this listen, an
 *  advert of it not checked, keeping this tag sending until the next listen
 *  -- and its sending left today (real ms) since `from`. */
interface MetPartner { bit: boolean; unchk: boolean; charge: boolean; credit: number; from: number }

/** A Met log unit: its unit_seq, its place in the area (each new one after
 *  the last, round the log's units), its entries and the bytes they use. */
interface MetUnit { seq: number; pos: number; entries: Uint8Array[]; used: number }

const newMetDay = (now: number): MetDay =>
  ({ start: now, sentMs: 0, courtMs: 0, alerts: 0, tokens: MET.alertTokensNew, tokenAt: now })

/** A Met day from a save; anything odd reads as a new one. */
function metDayFrom(v: MetDay | null | undefined): MetDay | null {
  const n = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0
  return v && n(v.start) && n(v.sentMs) && n(v.courtMs) && n(v.alerts) && n(v.tokens) && n(v.tokenAt)
    ? { start: v.start, sentMs: v.sentMs, courtMs: v.courtMs, alerts: v.alerts, tokens: Math.min(MET.alertTokens, v.tokens), tokenAt: v.tokenAt } : null
}

/** The filter of tags met: fingerprints and public addresses as hex. */
interface MetFilter { fps: Set<string>; addrs: Set<string> }
const emptyMetFilter = (): MetFilter => ({ fps: new Set(), addrs: new Set() })

interface Conn {
  handle: number
  notify: (bytes: Uint8Array) => void
  closed: () => void
  open: boolean
}

// ------------------------------------------------------------------- helpers
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)))
/** Thrown inside a job whose tag was reset under it (batteries pulled, reboot). */
const ABORTED = new Error('aborted by reset')
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())
const te = new TextEncoder()
const td = new TextDecoder()
const hex = (n: number) => n.toString(16).toUpperCase().padStart(2, '0')

function b64(u: Uint8Array): string {
  let s = ''
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000))
  return btoa(s)
}
function unb64(s: string): Uint8Array {
  const bin = atob(s)
  const u = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i)
  return u
}
function u32le(n: number): number[] { return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff] }
function u16le(n: number): number[] { return [n & 0xff, (n >>> 8) & 0xff] }
function rd32le(p: Uint8Array, o: number): number { return (p[o] | (p[o + 1] << 8) | (p[o + 2] << 16) | (p[o + 3] << 24)) >>> 0 }
/** A write session's WRITE_LIVE buffer, optionally restored from a save. */
function liveBuf(saved?: string): { live: Uint8Array; liveLen: number } {
  const live = new Uint8Array(LIVE_MAX)
  const got = saved ? unb64(saved).subarray(0, LIVE_MAX) : new Uint8Array(0)
  live.set(got)
  return { live, liveLen: got.length }
}
/** period_min of a validated layout blob. */
const layoutPeriod = (b: Uint8Array) => b[2] | (b[3] << 8)

/** Whether the firmware's record builder (od_nfc_write_record_raw) makes a
 *  record from this data at all: not from nothing, and a well-known raw or
 *  MIME record's [type_len][type][payload] must hold its type. The endpoint
 *  answers FF 83 FF 03 otherwise, with the chip untouched. */
function nfcBuildable(rec: number, d: Uint8Array): boolean {
  if (d.length === 0) return false
  if (rec === 2 || rec === 3) return d.length >= (rec === 2 ? 2 : 3) && d[0] > 0 && 1 + d[0] <= d.length
  return true
}

/** The NDEF record a write of `n` data bytes makes (opendisplay_ble_nfc_record_len). */
function nfcRecordLen(rec: number, n: number): number {
  switch (rec) {
    case 0: return 7 + n              // header 3, 'T', status, "en"
    case 1: return 5 + n              // header 3, 'U', prefix 0x00
    case 2: case 3: return 2 + n      // [type_len][type][payload]: header 3 in place of type_len
    case 4: return n
    default: return 0
  }
}

/** A name's bytes as the firmware checks them: A-Z a-z 0-9 '-', not '-' first. */
function nameBytesOk(b: Uint8Array): boolean {
  if (b.length === 0 || b[0] === 0x2d) return false
  for (const c of b) {
    const ok = (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x2d
    if (!ok) return false
  }
  return true
}

/** Names the tag keeps for itself, ignoring case: OTA, BirBTag..., OD + six
 *  hex digits, six hex digits alone. */
function nameReserved(name: string): boolean {
  const n = name.toUpperCase()
  const hex6 = (x: string) => x.length === 6 && [...x].every((ch) => '0123456789ABCDEF'.includes(ch))
  return n === 'OTA' || n.startsWith('BIRBTAG') || (n.startsWith('OD') && hex6(n.slice(2))) || hex6(n)
}

/** RGB332 -> CSS, per opendisplay_led.c's PWM duty (blue has 4 levels). */
export function rgb332(c: number): string {
  const r = Math.round(255 * ((c >> 5) & 7) / 7)
  const g = Math.round(255 * ((c >> 2) & 7) / 7)
  const b = Math.round(255 * [0, 3 / 7, 5 / 7, 1][c & 3])
  return `rgb(${r}, ${g}, ${b})`
}

const LED_DARK = rgb332(0)

/** LED timeline: coloured flashes and dark gaps, per opendisplay_led.c. */
function ledSegments(p: number[]): { color: string | null; ms: number }[] | 'forever' | null {
  if ((p[0] & 0x0f) !== 1) return null
  const bright = (p[0] >> 4) + 1
  const flashMs = 0.7 * bright
  const groups = (p[10] + 1) & 0xff
  const one: { color: string | null; ms: number }[] = []
  for (let s = 0; s < 3; s++) {
    const c = p[1 + 3 * s], d = p[2 + 3 * s] >> 4, n = p[2 + 3 * s] & 0x0f, i = p[3 + 3 * s]
    for (let k = 0; k < n; k++) {
      one.push({ color: rgb332(c), ms: flashMs })
      if (d) one.push({ color: null, ms: d * 100 })
    }
    if (i) one.push({ color: null, ms: i * 100 })
  }
  if (groups === 255) return 'forever'
  const out: { color: string | null; ms: number }[] = []
  for (let g = 0; g < groups; g++) out.push(...one)
  // Merge back-to-back segments of one colour: a train of flashes reads as solid.
  const merged: { color: string | null; ms: number }[] = []
  for (const s of out) {
    const last = merged[merged.length - 1]
    if (last && last.color === s.color) last.ms += s.ms
    else merged.push({ ...s })
  }
  return merged
}

/** Whether a pattern ever waits on a delay (led_run_step): a gap after a
 *  group always, a loop's delay only after a flash -- so only with a count.
 *  One that doesn't runs to its end before the ACK. */
function ledWaits(p: number[]): boolean {
  return [0, 1, 2].some((g) => p[3 + 3 * g] !== 0 || ((p[2 + 3 * g] & 0x0f) !== 0 && (p[2 + 3 * g] >> 4) !== 0))
}

/** led_never_ends: a pattern that repeats for ever (repeats FE) and
 *  never waits never returns from led_run_step -- refused. */
function ledNeverEnds(p: number[]): boolean {
  return (p[0] & 0x0f) === 1 && p[10] === 0xfe && !ledWaits(p)
}

/** What a live repaint compares: the picture, the laid-out boxes and the
 *  expanded strings -- the firmware CRCs the same (live-spec section 5). */
function liveKey(frameCrc: number, blob: Uint8Array, strings: string[], icon: Rot | null = null): string {
  let h = frameCrc.toString(16) + ':'
  for (const b of blob) h += b.toString(16).padStart(2, '0')
  return `${h}\n${strings.join('\n')}${icon === null ? '' : `\nicon ${icon}`}`
}

/** Met's settings from a save: what the tag would load from NVM3 -- any
 *  value it would refuse reads as the defaults. */
function metSettingsFrom(v: MetSettings | null | undefined): MetSettings {
  const ok = !!v && typeof v.on === 'boolean' && Number.isInteger(v.every) && (v.every === 0 || (v.every >= 5 && v.every <= 240))
    && Number.isInteger(v.rssiMin) && v.rssiMin >= -100 && v.rssiMin <= -30 && Number.isInteger(v.remeetH) && v.remeetH >= 1 && v.remeetH <= 168
    && typeof v.message === 'string' && /^[\x20-\x7e]{0,60}$/.test(v.message)
  return ok ? { on: v.on, every: v.every, rssiMin: v.rssiMin, remeetH: v.remeetH, message: v.message } : { ...MET_DEFAULTS }
}

/** A Met log entry as the firmware writes it (live-spec 2.20's table):
 *  [A5][len][seq][time][rssi][addr_type][addr:6][fp:8][N][name][M][message]
 *  [crc32 of all before it]; len = 32 + N + M. */
function metEntryBytes(seq: number, time: number, rssi: number, addrType: number, addr: Uint8Array, fp: Uint8Array, name: string, message: string): Uint8Array {
  const n = te.encode(name), m = te.encode(message)
  const len = MET.entryFixed + n.length + m.length
  const b = new Uint8Array(len)
  b[0] = 0xa5; b[1] = len
  b.set(u32le(seq), 2); b.set(u32le(time), 6)
  b[10] = rssi & 0xff; b[11] = addrType
  b.set(addr, 12); b.set(fp, 18)
  b[26] = n.length; b.set(n, 27)
  b[27 + n.length] = m.length; b.set(m, 28 + n.length)
  b.set(u32le(crc32(b.subarray(0, len - 4))), len - 4)
  return b
}

const hexOf = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

// ====================================================================== tag
export class SimTag {
  readonly uid: number
  /** BirBTag + the chip id's six hex digits. */
  readonly defaultName: string
  private settings: SimSettings

  // non-volatile (flash / BURAM / the panel itself)
  private buram: Buram | null = null
  private slots: (Slot | null)[] = []
  /** Slots in flash stored at another display size or stride: invalid until
   *  the config is that size again (hdr_valid), kept as the NOR keeps them
   *  until something is written over them (clobber). */
  private stale: StaleSlot[] = []
  /** The display, taken from the config at boot (readGeometry). */
  private geo: Geometry
  /** The slots' layout on the NOR, from the display and the chip at boot (slotGeometry). */
  private sgeo!: SlotGeo
  /** The Met area's start the log was last read at (metEnd in a save). */
  private metEndSeen: number | null = null
  /** The NOR's JEDEC id. */
  private readonly jedec: number[]
  /** The slots there are: what fits on the chip at this screen's stride (0
   *  with the gallery off). */
  get slotCount(): number { return this.sgeo.slots }
  private screen: Uint8Array
  private nfc: { rec: number; data: Uint8Array } | null = null
  private config: Uint8Array
  private clock: SimClock | null = null           // BURTC: survives warm resets
  private fw: SimFirmware = { ...FW, ota: 0 }
  private orient: number | null = null           // NVM3 key 0x0F4403: survives everything
  private customName: string | null = null       // NVM3 key 0x0F4404: survives everything but FACTORY_RESET
  /** NVM3 key 0x0F4405: the PIN the owner chose, never a random one.
   *  Survives everything but FACTORY_RESET. */
  private ownerPin: string | null = null
  /** False from the first OTA data write until an image verifies: the reset
   *  vector is withheld, so only the AppLoader can boot. */
  private appIntact = true
  /** BURAM word 27 (opendisplay_ble.c s_stealth) holds stealth's value. A
   *  warm reset keeps it; a boot after a power loss clears it. */
  private stealthWord = false
  /** BURAM word 16 (opendisplay_display.cpp): the glass shows the stealth
   *  screen, so five presses ending stealth paint the setup screen. Set as a
   *  stealth screen's refresh starts (a reset during it counts), cleared once
   *  a picture or the setup screen has painted; a phone's picture whose
   *  refresh fails leaves it (the glass is unknown then, and the PIN is the
   *  safe one to paint). A brown-out BURAM held through keeps it, as the glass
   *  keeps its picture; BURAM lost forgets it (powerOn). */
  private stealthScreenWord = false
  /** NVM3 key 0x0F4406: the key Home Assistant signs in with; null =
   *  access off. */
  private haKey: Uint8Array | null = null
  /** NVM3 key 0x0F4407: its options, bound to the key they were set for by
   *  its first two bytes [opts, key0, key1] -- for any other key they read as
   *  0 (haOptsNow). Deleted after the key. null = none stored. */
  private haOpts: number[] | null = null
  /** SimView.haHeard. */
  private haHeard = 0
  /** Home Assistant's window (RAM): a plain "on" came over this link,
   *  so it opens at the close; and when it ends, 0 for none. */
  private haDue = false
  private haUntil = 0
  /** NVM3 0x0F4408: Met's settings. Survives everything but a factory reset. */
  private metSet: MetSettings = { ...MET_DEFAULTS }
  /** NVM3 0x0F4409: the key pair and its certificate. Survives a
   *  factory reset too: it belongs to the hardware. */
  private metKeyStore: (P256Pair & { cert: Uint8Array }) | null = null
  /** The issuer public key (65 B) this firmware was built with, or null for
   *  none; `metIssuerKind` says whose. Loaded at construction (metIssuerReady). */
  private metIssuer: Uint8Array | null = null
  private metIssuerKind: 'sim' | 'other' | null = null
  private metIssuerSeeded = false
  private readonly metIssuerReady: Promise<void>
  /** The Met log on the NOR: erase units, oldest first, each with its place
   *  in the area (the ring's, from 0); the next unit_seq; the next entry's seq,
   *  which goes on through a clear or a factory reset. */
  private metUnits: MetUnit[] = []
  private metUnitSeq = 0
  private metNext = 0
  /** The filter of tags met, on the NOR (null: its headers don't check out,
   *  so the next boot makes it again from the log); and BURAM's
   *  Met day, which a reset keeps and new batteries start again. */
  private metFilter: MetFilter | null = null
  private metDay: MetDay = newMetDay(Date.now())
  /** NVM3 0x0F440A: Smart Power, Pass Auto, the auto-cycle limit. */
  private pwr: SimPower = { ...POWER_DEFAULTS }
  /** NVM3 0x0F440C: Pass's LED flash; null = nothing stored (off, green). */
  private passLed: SimPassLed | null = null
  /** Pass flashes for a new pass since this sim tag was made (the panel's count). */
  private passFlashes = 0
  /** NVM3 0x0F440D: the stored object, as it is (86 bytes of version 2, 62
   *  of version 1, or something it reads as nothing); null = none. */
  private optsStored: Uint8Array | null = null
  /** The setup lock and slot options in RAM (opts_load at every boot), the
   *  86-byte layout. */
  private opts: Uint8Array = optsDefault()
  /** Stealth in force: no advertising set runs. */
  private get stealth(): boolean { return this.stealthWord }

  // volatile (lost on any reset)
  private phase: SimPhase = 'off'
  private shown = false
  private unlockedConn = 0
  private cur = 0xff
  private pending = REQ_NONE
  private galBusy = false
  private ws: {
    slot: number; len: number; crc: number; url: Uint8Array; buf: Uint8Array; received: number; conn: number
    /** The slot's next sequence number, read before WRITE_START's erase. */
    seq: number
    /** WRITE_LIVE bytes, committed at WRITE_END. */
    live: Uint8Array; liveLen: number
  } | null = null
  private dw: { buf: Uint8Array; written: number } | null = null
  private cfgWrite: { total: number; buf: number[]; chunks: number; expected: number } | null = null
  private nfcChunk: { rec: number; total: number; buf: number[]; conn: number } | null = null
  private rebootFlag = 1
  private msdLoop = 0
  private msd = new Uint8Array(16)
  private msdAt = 0
  private live: LiveArm | null = null
  private liveTimer: ReturnType<typeof setTimeout> | null = null
  private liveQueued = false
  /** Auto-cycle (NVM3, survives everything), its countdown and a due step. */
  private cycleMin = 0
  private cycleTimer: ReturnType<typeof setTimeout> | null = null
  private cycleDue = false
  private cycleQueued = false
  private cycleAt: number | null = null
  private cycleRepainting = false
  /** birb_gallery.c s_back_slot, s_back_at, s_jump: a return pending -- the
   *  slot that comes back (0xFF none), at backAt (Date.now() ms); and the
   *  queued show is a press's jump from this slot, which has a come-back
   *  time (0xFF none). The auto-cycle timer brings it back. */
  private backAt: number | null = null
  private backSlot = 0xff
  private jumpFrom = 0xff
  private liveRepainting = false
  private liveStats = { repaints: 0, skips: 0 }
  /** The last NFC write was the boot link; a rename rewrites it (from the
   *  main loop, once no phone is connected and nothing is busy). */
  private nfcBootLink = false
  private relinkDue = false
  private relinkQueued = false
  /** Fast advertising until then (Date.now() ms); a RAM timer, gone on reset. */
  private advBoostUntil = 0
  /** A paint by hand has connectable advertising paused. */
  private paintPaused = false
  /** The double press's minute (opendisplay_ble.c s_wake_on/s_wake_tick):
   *  timed paints wait until then (Date.now() ms). `wakeDue` (s_wake_due): one
   *  made while a phone was connected, whose minute starts at the close.
   *  `wakeTimer`: the main-loop pass that runs what the minute held. RAM. */
  private wakeUntil = 0
  private wakeDue = false
  private wakeTimer: ReturnType<typeof setTimeout> | null = null
  /** Met, RAM: checked at boot -- the key pair works and its certificate
   *  checks out -- and its fingerprint; a new key waiting for its
   *  certificate; failed checks by (address, advert), until when; the
   *  listens since it had cause to send; the countdown to the next listen,
   *  one due, one running, and what the last came to. */
  private metCertified = false
  private metFp: Uint8Array | null = null
  private metPending: P256Pair | null = null
  private metFailed = new Map<string, number>()
  private metQuiet = 0
  private metSendUntil = 0
  private metTimer: ReturnType<typeof setTimeout> | null = null
  private metAt: number | null = null
  private metDue = false
  private metWindow: MetWindow | null = null
  private metLast: string | null = null
  /** The world, not the tag: tags near it, until when (Date.now() ms). */
  private metNear: (SimMetTag & { until: number })[] = []
  /** Met, RAM: the tags not met that asked (partner_t, by address)
   *  and what each owes at the next listen, from when; the wish to send for them, the
   *  minutes after logging a tag, a courtesy burst, the bursts given (by
   *  address) and the last two; the alert run -- listens left, quiet ones in
   *  a row, the next listen's kind; the filter's self-test; what was on the
   *  air at the last look (metAccount), and the timers that end things. */
  private metPartners = new Map<string, MetPartner>()
  private metOwed = 0
  private metOwedAt = 0
  private metWant = false
  private metFreshUntil = 0
  private metCourtUntil = 0
  private metCourtGiven = new Map<string, number>()
  private metCourtAt: [number, number] = [-Infinity, -Infinity]
  private metRun = 0
  private metAQuiet = 0
  private metNextKind: 'timer' | 'alert' = 'timer'
  private metSelfTestFailed = false
  private metMark: { at: number; until: number } | null = null
  private metSendTimer: ReturnType<typeof setTimeout> | null = null
  private metSwapTimer: ReturnType<typeof setTimeout> | null = null
  /** 'Met checks' jobs queued and not done: a listen's checks still to come
   *  (s_scr), which rest must wait for. */
  private metChecks = 0
  /** Pass Auto, RAM: when a listen last found a tag not met (or
   *  logged one), and when one last heard a crowd -- long ago at boot. */
  private metUnmetAt = -Infinity
  private metCrowdAt = -Infinity

  /* Smart Power (birb_power.c), RAM: a reset boots awake. When the
   * countdown runs out (Date.now() ms); someone used it lately (live text and
   * an unlimited auto-cycle run only then); the Sleep-now latch; resting;
   * this Met day's wakes by Pass; the timer for the next deadline; a rest
   * pass queued; and the press that started the button's burst found it
   * resting (s_burst_rested). */
  private pwrUntil = 0
  private attended = true
  private sleepReq = false
  private sleepLink = false       // ... and the link that asked for it is still open
  private resting = false
  private passWakes = 0
  private pwrTimer: ReturnType<typeof setTimeout> | null = null
  private pwrQueued = false
  private burstRested = false

  // button (ISR state)
  private inputBlocked = false
  private btnArmed = false
  private btnDown = false
  private btnDownMs = 0
  /** birb_gallery.c s_btn_joins: the press in progress started within
   *  the open gesture's gap, judged at the press. */
  private btnJoins = false
  private btnLastMs = -1e9
  private taps = 0
  private lastTapMs = -1e9
  private longReq = false
  private tapTimer: ReturnType<typeof setTimeout> | null = null
  /** Woken from deep sleep by a press (birb_gallery_wake_guard): until
   *  a quiet wakeGuardMs() has passed, every edge is part of the wake.
   *  `wakeAt` is the last such edge (now() ms). */
  private wakeGuard = false
  private wakeAt = 0

  // LED
  private led: string | null = null
  private ledGen = 0
  private ledActive = false           // a phone's 0x73 pattern is running (firmware: the mode byte)
  private ledTimer: ReturnType<typeof setTimeout> | null = null

  // link
  private conn: Conn | null = null
  private otaConn: OtaConn | null = null
  private otaError: string | null = null
  private otaViewAt = 0
  private otaViewTimer: ReturnType<typeof setTimeout> | null = null
  private connectedAt: number | null = null
  private nextHandle = 1
  private capClosed = false
  /** The link was unlocked on the owner's own PIN (opendisplay_ble.c
   *  s_conn_owner), and when it was last active past the PIN gate. */
  private connOwner = false
  private activeAt = 0
  /** Out of range until then (Date.now() ms). */
  private awayUntil = 0
  /** EMU RSTCAUSE: every reset since the app last read it (RST). */
  private rstCause = 0
  /** BURAM words 17-18: the boots since a power-on, as the last boot wrote
   *  them; 0 when they don't check out (BURAM lost). */
  private bootWord = 0
  /** This boot as birb_auth_init saw it: the reset cause, its count, and
   *  BURTC's seconds since it -- `up` at `at` (Date.now() ms), counting at
   *  the clock's rate. null before the first boot. */
  private bootDiag: { cause: number; n: number; up: number; at: number } | null = null
  /** s_panel_failed: the last paint attempt failed (cleared as each one
   *  starts). It holds the timed paints and Home Assistant's. */
  private panelFailed = false
  /** A double press's swap waiting for the link open at the press to close. */
  private swapDue = false
  /** When that press was (Date.now(); its age at Met's time scale). */
  private swapAt = 0
  /** Battery low (birb_batt.c), RAM; the lowest reading of the paint
   *  in progress (null: none); its repaint queued. */
  private batt: Batt = battFresh()
  private paintLo: number | null = null
  private battQueued = false

  // machinery
  private chain: Promise<void> = Promise.resolve()
  private busyLabel: string | null = null
  private paint: SimView['paint'] = null
  /** The paint under way clears stealthScreenWord if it ends well: a save
   *  made meanwhile takes it as ended, as it takes its screen. */
  private paintClears = false
  private logLines: string[] = []
  private listeners = new Set<() => void>()
  private view!: SimView
  private tick: ReturnType<typeof setInterval> | null = null
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private generation = 0          // bumps on power loss: stale jobs bail out
  private store: SimStore
  /** What the job in flight will leave behind, so a page reload mid-refresh
   *  restores the finished state -- the real tag would have finished it. */
  private commit: { cur?: number; nfc?: { rec: number; data: Uint8Array }; live?: LiveArm | null } | null = null
  private disposed = false

  /** `jedec`: the NOR's JEDEC id, for trying other parts (not kept across a
   *  page reload); the P25Q40H by default. */
  constructor(store: SimStore, opts: { uid?: number; settings?: Partial<SimSettings>; jedec?: number[]; issuer?: Uint8Array | null } = {}) {
    this.store = store
    const snap = store.load()
    this.jedec = opts.jedec ?? JEDEC
    this.uid = snap?.uid ?? opts.uid ?? (Math.floor(Math.random() * 0xffffff) & 0xffffff)
    this.defaultName = tagNameFor(this.uid.toString(16).toUpperCase().padStart(6, '0'))
    this.settings = { ...DEFAULT_SETTINGS, ...snap?.settings, ...opts.settings }
    this.customName = this.storedName(snap?.name)
    // birb_prefs_pin: a wrong size or a non-digit reads as nothing stored.
    this.ownerPin = typeof snap?.ownerPin === 'string' && PIN_RE.test(snap.ownerPin) ? snap.ownerPin : null
    this.haKey = typeof snap?.ha === 'string' && /^[0-9a-f]{32}$/.test(snap.ha) ? Uint8Array.from(snap.ha.match(/../g)!, (h) => parseInt(h, 16)) : null
    this.haOpts = Array.isArray(snap?.haOpts) && snap.haOpts.length === 3 && snap.haOpts.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)
      ? [...snap.haOpts] : null
    // Met: its settings and key from NVM3, its log from the NOR, and
    // the issuer key the firmware was built with -- the simulator's own, made
    // at run time, unless the caller gives one (or none: null).
    this.metSet = metSettingsFrom(snap?.met)
    const mk = snap?.metKey
    if (mk) {
      const k = { priv: unb64(mk.priv), pub: unb64(mk.pub), cert: unb64(mk.cert) }
      if (k.pub.length === 33 && k.cert.length === 64 && k.priv.length > 32) this.metKeyStore = k
    }
    if (snap?.metLog) this.metLoadLog(snap.metLog)
    const mf = snap?.metFilter
    if (mf && Array.isArray(mf.fps) && Array.isArray(mf.addrs)) this.metFilter = { fps: new Set(mf.fps), addrs: new Set(mf.addrs) }
    this.metDay = metDayFrom(snap?.metDay) ?? this.metDay
    this.pwr = powerFrom(snap?.power)
    this.passLed = passLedFrom(snap?.passLed)
    this.optsStored = optsStoredFrom(snap?.opts)
    if (opts.issuer !== undefined) {
      this.metIssuer = opts.issuer
      this.metIssuerKind = opts.issuer ? 'other' : null
      this.metIssuerSeeded = true
      this.metIssuerReady = Promise.resolve()
    } else {
      this.metIssuerReady = simIssuer().then((i) => {
        if (this.metIssuerSeeded) return
        this.metIssuer = i.pub
        this.metIssuerKind = 'sim'
      }, () => { /* no WebCrypto: a build with no issuer */ })
    }
    const saved = snap ? unb64(snap.config) : null
    this.config = saved && configUsable(saved) ? saved : sampleConfigBlob()
    // A saved build older than this one loads as this one (flashed by cable);
    // a newer one (an update) stays.
    if (snap?.fw) this.fw = fwBefore(snap.fw, FW) ? { ...FW, ota: snap.fw.ota ?? 0 } : { ...snap.fw }
    // The table as the running build has it in RAM (a reload is not a boot:
    // no log, but the same table the boot made).
    this.opts = optsLoad(this.optsStored).table
    const o = snap?.orient
    this.orient = typeof o === 'number' && o >= 0 && o <= 3 ? o : null
    const cy = snap?.cycle
    this.cycleMin = typeof cy === 'number' && cy >= 5 && cy <= 1440 ? cy : 0
    this.appIntact = !snap?.appBroken
    this.geo = this.readGeometry()
    this.sgeo = this.readSlotGeometry()
    this.slots = new Array(this.slotCount).fill(null)
    this.metEndSeen = snap?.metEnd !== undefined ? snap.metEnd : this.metAreaEnd
    this.screen = whiteFrame(this.geo.glass)
    this.refreshView()
    if (snap) {
      // A page reload is not a reset: the tag kept running. Restore it as-is.
      this.buram = snap.buram
      this.shown = snap.shown
      this.cur = snap.cur
      const slotOf = (s: SavedSlot): Slot => ({
        frame: unb64(s.frame), crc: s.crc, url: te.encode(s.url), live: s.live ? unb64(s.live) : null, seq: s.seq,
        w: s.w ?? PANEL_26.nativeWidth, h: s.h ?? PANEL_26.nativeHeight, stride: s.stride ?? STRIDE_SMALL,
      })
      this.slots = []
      this.stale = [
        ...(Array.isArray(snap.slots) ? snap.slots : []).flatMap((s, at) => (s ? [{ at, s: slotOf(s) }] : [])),
        ...(Array.isArray(snap.away) ? snap.away : []).filter((s) => Number.isInteger(s?.at)).map((s) => ({ at: s.at, s: slotOf(s) })),
      ]
      this.sortSlots()
      const glass = unb64(snap.screen)
      if (glass.length === this.geo.glass.frameBytes) this.screen = glass
      this.nfc = snap.nfc && { rec: snap.nfc.rec, data: unb64(snap.nfc.data) }
      // A reload drops the link, and the firmware closes an upload on disconnect.
      this.ws = null
      this.clock = snap.clock ?? null
      this.nfcBootLink = !!snap.nfcBoot?.held
      this.relinkDue = this.nfcBootLink && !!snap.nfcBoot?.relink
      this.stealthWord = snap.stealth === true
      this.stealthScreenWord = snap.stealthScreen === true
      this.phase = !this.appIntact ? 'bootloader'
        : snap.phase === 'asleep' || snap.phase === 'bootloader' ? snap.phase : 'advertising'
      if (snap.liveArm && this.phase === 'advertising') {
        // The timer kept running while the page was away: a wake that fell due
        // meanwhile (or was in flight) is pending now.
        const a = { ...snap.liveArm }
        if (a.period > 0 && (a.due === null || a.due <= Date.now())) { a.pending = true; a.due = null }
        this.live = a
        this.scheduleLive()
      }
      // A come-back kept counting too: due now if its time came.
      const b = snap.back
      if (b && this.phase === 'advertising' && Number.isInteger(b.home)
        && b.home >= 0 && b.home < SLOTS && typeof b.at === 'number' && Number.isFinite(b.at)) {
        this.backSlot = b.home
        this.backAt = b.at
        this.cycleTimerFor(Math.max(0, b.at - Date.now()), b.at)
      }
      // The boot count (BURAM) and this boot's diagnostics, as they were.
      const bt = snap.boots
      const n = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0
      if (bt && n(bt.word) && n(bt.cause) && n(bt.n) && n(bt.up) && n(bt.at)) {
        this.bootWord = bt.word >>> 0
        this.bootDiag = bt.n > 0 ? { cause: bt.cause >>> 0, n: bt.n, up: bt.up, at: bt.at } : null
        this.panelFailed = bt.failed === true
      }
      const ba = snap.batt
      const mv = (x: unknown) => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= 0xffff
      const s0 = (x: unknown) => x === null || (typeof x === 'number' && Number.isFinite(x))
      if (ba && typeof ba.low === 'boolean' && (ba.rp === BATT_RP.none || ba.rp === BATT_RP.due || ba.rp === BATT_RP.done)
          && mv(ba.paintMv) && mv(ba.restMv) && s0(ba.loadS) && s0(ba.restLowS)) {
        this.batt = { low: ba.low, rp: ba.rp, paintMv: ba.paintMv, restMv: ba.restMv, loadS: ba.loadS, restLowS: ba.restLowS,
          shown: ba.shown === true, glass: ba.glass === true }
      }
      this.rebuildMsd()
      if (saved && saved !== this.config) this.log(`[SIM] the saved config (${saved.length} B) doesn't decode: replaced with the sample one`)
      this.log(`[SIM] restored ${this.name}, PIN ${this.buram?.pin ?? '-'}${this.buram?.mustChange ? ' (change pending)' : ''}`)
      this.refreshView()
      // Saved mid-boot (no PIN yet) or while off: start it properly.
      if (this.phase !== 'bootloader' && (!this.buram || snap.phase === 'off' || snap.phase === 'booting')) this.powerOn()
      // A reload isn't a reset, but what Met keeps in RAM the page didn't: work
      // it out again. Smart Power's RAM too: the page wakes a resting tag.
      else if (this.phase !== 'bootloader') {
        this.pwrInit(false)
        void this.run('Met', () => this.metBoot())
      }
    } else {
      this.powerOn()
    }
    this.tick = setInterval(() => this.maintenance(), 1000)
  }

  /** The tag's name: its owner's, else BirBTag + its id. */
  get name(): string { return this.customName ?? this.defaultName }
  /** What its adverts call it: its name, but for Home Assistant's window. */
  get advName(): string { return Date.now() < this.haUntil ? haAdvertName(this.name) : this.name }

  /** NVM3 0x0F4404 as loaded at boot: a bad length or character, or a
   *  reserved name, is ignored (the default is used) and logged. */
  private storedName(n: unknown): string | null {
    if (n === undefined || n === null) return null
    const b = typeof n === 'string' ? te.encode(n) : new Uint8Array(0)
    if (b.length >= 1 && b.length <= NAME_MAX && nameBytesOk(b) && !nameReserved(n as string)) return n as string
    this.log('[BIRB][NAME] stored name unusable: ignored, the default is used')
    return null
  }

  /** Stop everything; nothing is saved afterwards. */
  dispose() {
    this.disposed = true
    if (this.tick) clearInterval(this.tick)
    if (this.tapTimer) clearTimeout(this.tapTimer)
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null }
    this.clearLiveTimer()
    if (this.cycleTimer) { clearTimeout(this.cycleTimer); this.cycleTimer = null }
    this.ledStopTimers()
    if (this.otaViewTimer) { clearTimeout(this.otaViewTimer); this.otaViewTimer = null }
    if (this.wakeTimer) { clearTimeout(this.wakeTimer); this.wakeTimer = null }
    if (this.pwrTimer) { clearTimeout(this.pwrTimer); this.pwrTimer = null }
    this.metStop()
    this.generation++
  }

  /** Save now rather than after the debounce (page is going away). */
  flush() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; this.persist() }
  }

  // -------------------------------------------------------------- view/state
  subscribe(fn: () => void): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  getView(): SimView { return this.view }
  getSettings(): SimSettings { return this.settings }
  get currentPin(): string | null { return this.buram?.pin ?? null }

  setSettings(patch: Partial<SimSettings>) {
    const rate = patch.liveMinuteMs !== undefined && patch.liveMinuteMs !== this.settings.liveMinuteMs
    // Re-anchor the clock so a speed change doesn't make it jump.
    if (rate && this.clock) this.clock = { ...this.clock, base: this.utcExact(), at: Date.now() }
    if (rate && this.bootDiag) this.bootDiag = { ...this.bootDiag, up: this.upExact(), at: Date.now() }
    const selfTest = patch.metFilterFails !== undefined && patch.metFilterFails !== this.settings.metFilterFails
    this.settings = { ...this.settings, ...patch }
    if (selfTest) void this.run('Met self-test', () => this.metSelfTest())
    if (patch.batteryMv !== undefined || patch.tempC !== undefined) this.rebuildMsd()
    // A paint in progress reads the cells as they are now; else the
    // tag reads them at rest, from its main loop.
    if (this.paintLo !== null) this.paintLo = Math.min(this.paintLo, this.paintReading())
    if (patch.batteryMv !== undefined) void this.run(null, () => this.battRest())
    if (rate && this.live && this.live.period > 0 && !this.live.pending) this.armLive(this.live.slot, this.live.key, this.live.period)
    if (rate && this.cycleTimer) {
      if (this.backSlot !== 0xff) this.backArmFrom(this.backSlot)
      else this.armCycle()
    }
    this.changed()
  }

  private refreshView() {
    this.view = {
      phase: this.phase, name: this.name, defaultName: this.defaultName, customName: this.customName !== null, uid: this.uid,
      pin: this.buram?.pin ?? null, mustChange: !!this.buram?.mustChange, enforced: this.enabled(),
      fails: this.buram?.fails ?? 0, lockedOut: !!this.buram?.lockedOut,
      unlocked: !!this.conn && this.isUnlocked(this.conn.handle),
      connectedAt: this.connectedAt, busy: this.busyLabel, inputBlocked: this.inputBlocked,
      panel: this.geo.glass, screen: this.screen, paint: this.paint, led: this.led, cur: this.cur,
      used: this.slots.map((s) => !!s), urls: this.slots.map((s) => (s ? td.decode(s.url) : '')),
      nfcUrl: this.nfc && this.nfc.rec === 1 ? td.decode(this.nfc.data) : null,
      log: this.logLines, settings: this.settings,
      clock: this.clockNow(), clockRate: this.clockRate(),
      liveSlots: this.slots.map((s) => !!s?.live),
      live: this.live && { slot: this.live.slot, periodMin: this.live.period, due: this.live.due, pending: this.live.pending },
      liveStats: { ...this.liveStats },
      liveRepainting: this.liveRepainting,
      fw: this.fwText(),
      ota: this.phase !== 'bootloader' ? null : {
        connected: !!this.otaConn,
        state: this.otaConn?.state ?? 'idle',
        received: this.otaConn?.len ?? 0,
        appIntact: this.appIntact,
        error: this.otaError,
      },
      orient: this.orient,
      cycleMin: this.cycleMin,
      cycleDue: this.cycleAt,
      cycleRepainting: this.cycleRepainting,
      nfcBootLink: this.nfcBootLink,
      awayUntil: this.away ? this.awayUntil : null,
      ownerLink: !!this.conn && this.connOwner,
      pinKept: !!this.buram && this.ownerPin === this.buram.pin,
      advFastUntil: this.advBoostUntil > Date.now() ? this.advBoostUntil : null,
      advPaused: this.advPaused,
      wakeUntil: this.wakeUntil > Date.now() ? this.wakeUntil : null,
      wakeDue: this.wakeDue,
      stealth: this.stealth,
      stealthScreen: this.stealthScreenWord,
      ha: this.haOn(),
      haButton: this.haOn() && (this.haOptsNow() & HA_OPT_BUTTON) !== 0,
      haHeard: this.haHeard,
      met: this.metView(),
      resting: this.resting,
      power: this.powerView(),
      opts: this.optsView(),
      paintFailed: this.paintLatched(),
      batt: { low: this.batt.low, paintMv: this.batt.paintMv, restMv: this.batt.restMv, repaintDue: this.batt.rp === BATT_RP.due },
    }
  }

  private fwText() {
    return `${this.fw.major}.${this.fw.minor}.${this.fw.patch}${this.fw.sha ? ` (${this.fw.sha})` : ''}`
  }

  /** Refresh the view without scheduling a save (upload progress). */
  private notify() {
    this.refreshView()
    for (const l of this.listeners) l()
  }

  private changed() {
    this.metAccount()
    this.refreshView()
    for (const l of this.listeners) l()
    if (this.disposed) return
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.persist() }, 250)
  }

  private persist() {
    if (this.disposed) return
    const booting = this.phase === 'booting' && !!this.buram
    const nfc = this.commit?.nfc ?? this.nfc
    const w = this.ws
    try {
      this.store.save({
        v: 1, uid: this.uid, phase: booting ? 'advertising' : this.phase, buram: this.buram,
        shown: this.shown || booting, cur: this.commit?.cur ?? this.cur,
        ...this.savedSlots(),
        metEnd: this.metEndSeen,
        screen: b64(this.paint?.to ?? this.screen), nfc: nfc && { rec: nfc.rec, data: b64(nfc.data) },
        config: b64(this.config), settings: this.settings,
        ws: w && { slot: w.slot, len: w.len, crc: w.crc, url: b64(w.url), buf: b64(w.buf), received: w.received,
          live: b64(w.live.subarray(0, w.liveLen)) },
        clock: this.clock,
        liveArm: this.commit && 'live' in this.commit ? this.commit.live : this.live,
        fw: this.fw,
        ...(this.appIntact ? {} : { appBroken: true }),
        orient: this.orient,
        cycle: this.cycleMin,
        name: this.customName,
        nfcBoot: { held: this.nfcBootLink && !this.commit?.nfc, relink: this.relinkDue && !this.commit?.nfc },
        ownerPin: this.ownerPin,
        stealth: this.stealthWord,
        stealthScreen: this.stealthScreenWord && !(this.paint && this.paintClears),
        ha: this.haKey ? Array.from(this.haKey, (b) => b.toString(16).padStart(2, '0')).join('') : null,
        haOpts: this.haOpts ? [...this.haOpts] : null,
        met: { ...this.metSet },
        metKey: this.metKeyStore ? { priv: b64(this.metKeyStore.priv), pub: b64(this.metKeyStore.pub), cert: b64(this.metKeyStore.cert) } : null,
        metLog: { next: this.metNext, unitSeq: this.metUnitSeq, units: this.metUnits.map((u) => ({ seq: u.seq, pos: u.pos, entries: u.entries.map(b64) })) },
        metFilter: this.metFilter && { fps: [...this.metFilter.fps], addrs: [...this.metFilter.addrs] },
        metDay: { ...this.metDay },
        power: { ...this.pwr },
        passLed: this.passLed && { ...this.passLed },
        opts: this.optsStored ? hexOf(this.optsStored) : null,
        back: this.backSlot !== 0xff ? { home: this.backSlot, at: this.backAt } : null,
        boots: { word: this.bootWord, cause: this.bootDiag?.cause ?? 0, n: this.bootDiag?.n ?? 0, up: this.bootDiag?.up ?? 0,
          at: this.bootDiag?.at ?? 0, failed: this.panelFailed },
        batt: { ...this.batt },
      })
    } catch { /* storage full or blocked: the sim keeps running from memory */ }
  }

  private log(line: string) {
    this.logLines = [...this.logLines.slice(-79), line]
  }

  // ------------------------------------------------------------- execution
  /** Run a main-loop job. Jobs are strictly sequential: this IS the deafness. */
  private run(label: string | null, job: () => Promise<void> | void): Promise<void> {
    const gen = this.generation
    const next = this.chain.then(async () => {
      if (gen !== this.generation) return
      try { await job() } catch (e) {
        if (e !== ABORTED) this.log(`[SIM] ${label ?? 'job'} failed: ${(e as Error).message}`)
      }
    })
    this.chain = next.catch(() => undefined)
    return next
  }

  /** Sleep inside a job; abandon the job if the tag was reset meanwhile. */
  private async hold(ms: number) {
    const g = this.generation
    await sleep(ms)
    if (g !== this.generation) throw ABORTED
  }

  /** Block the (single) thread for `ms`, labelled for the UI. */
  private async block(ms: number, label: string) {
    const prev = this.busyLabel
    this.busyLabel = label
    this.changed()
    await this.hold(ms)
    this.busyLabel = prev
    this.changed()
  }

  private scaled(ms: number) { return ms * this.settings.timeScale }

  // ----------------------------------------------------------------- power
  /** Batteries in: a cold boot. BURAM is gone, so the PIN comes back from
   *  NVM3 if the owner chose one, else a new random one; failed tries and a
   *  lockout go; the clock is not set and stealth is off. With no valid app
   *  the bootloader starts the AppLoader instead. A brown-out BURAM held
   *  through (`keepBuram`) keeps the clock and the boot count; the rest of
   *  BURAM is taken as lost all the same, as the firmware takes it. */
  private powerOn(cause: number = RST.por, keepBuram = false) {
    this.buram = null
    if (!keepBuram) { this.clock = null; this.bootWord = 0 }
    this.stealthWord = false
    // boot_apply: the stealth screen's word outlives stealth, as the glass
    // does; with BURAM lost its magic fails.
    if (!keepBuram) this.stealthScreenWord = false
    this.metDay = newMetDay(Date.now())       // BURAM: Met's day starts again, the bucket at 2
    this.rstCause |= cause
    if (!this.appIntact) {
      this.resetVolatile()
      this.phase = 'bootloader'
      this.log('[BTL] no valid application: AppLoader advertising as "OTA"')
      this.changed()
      return
    }
    this.boot(true)
  }

  /** Pull the batteries and put them back. */
  powerCycle() {
    this.powerLoss('[SIM] batteries out ... and back in', RST.por, false)
  }

  /** A brown-out: the supply sagged far enough to reset the chip (on tired
   *  cells, a paint or the radio's peak). `keepBuram`: the backup domain held
   *  through it, so the clock and the boot count go on; else they start again
   *  (boots 1, no power-on in the cause). */
  brownOut(keepBuram = false) {
    this.powerLoss(`[SIM] brown-out${keepBuram ? ' (BURAM held)' : ' (BURAM lost)'}`, RST.bod, keepBuram)
  }

  private powerLoss(line: string, cause: number, keepBuram: boolean) {
    this.log(line)
    this.dropLink()
    this.dropOta()
    this.generation++                       // abandon queued jobs
    this.chain = Promise.resolve()
    this.busyLabel = null
    this.paint = null
    this.ledStopTimers(); this.led = null
    this.phase = 'off'
    this.changed()
    this.powerOn(cause, keepBuram)
  }

  private resetVolatile() {
    this.commit = null
    this.shown = false
    this.unlockedConn = 0
    this.cur = 0xff
    this.pending = REQ_NONE
    this.galBusy = false
    this.ws = null
    this.dw = null
    this.cfgWrite = null
    this.nfcChunk = null
    this.rebootFlag = 1
    this.msdLoop = 0
    this.inputBlocked = false
    this.btnArmed = false; this.btnDown = false; this.taps = 0; this.longReq = false
    if (this.tapTimer) { clearTimeout(this.tapTimer); this.tapTimer = null }
    this.ledStopTimers(); this.led = null
    this.disarmLive()
    this.liveQueued = false
    this.liveRepainting = false
    if (this.cycleTimer) { clearTimeout(this.cycleTimer); this.cycleTimer = null }
    this.cycleDue = false; this.cycleQueued = false; this.cycleAt = null; this.cycleRepainting = false
    this.backAt = null                                           // a return is RAM: any reset forgets it
    this.backSlot = 0xff; this.jumpFrom = 0xff
    // A RAM flag in the firmware: after a reset only a boot-screen paint sets it.
    this.nfcBootLink = false; this.relinkDue = false; this.relinkQueued = false
    this.advBoostUntil = 0; this.paintPaused = false
    this.wakeGuard = false
    this.wakeUntil = 0; this.wakeDue = false
    if (this.wakeTimer) { clearTimeout(this.wakeTimer); this.wakeTimer = null }
    this.haWindowEnd()
    // Met's RAM: the pending key, what was checked and logged, sending, the
    // countdown. The key's check and the logged tags are worked out again at
    // boot (metBoot).
    this.metStop()
    this.metCertified = false
    this.metPending = null
    this.metFailed.clear()
    this.metQuiet = 0; this.metSendUntil = 0
    this.metDue = false
    this.metPartners.clear(); this.metCourtGiven.clear(); this.metCourtAt = [-Infinity, -Infinity]
    this.metOwed = 0; this.metOwedAt = 0; this.metWant = false; this.metFreshUntil = 0; this.metCourtUntil = 0
    this.swapDue = false
    this.panelFailed = false                 // RAM: a reset clears the latch
    this.batt = battFresh()                  // ... and battery low (new cells are a power-on)
    this.paintLo = null
    this.battQueued = false
    this.metRun = 0; this.metAQuiet = 0; this.metNextKind = 'timer'
    this.metSelfTestFailed = false
    this.metMark = null
    this.metChecks = 0
    this.metUnmetAt = -Infinity
    this.metCrowdAt = -Infinity
    // Smart Power's RAM: a reset boots awake (pwrInit at the boot event).
    if (this.pwrTimer) { clearTimeout(this.pwrTimer); this.pwrTimer = null }
    this.resting = false
    this.attended = true
    this.sleepReq = this.sleepLink = false
    this.passWakes = 0
    this.pwrQueued = false
    this.burstRested = false
  }

  /** Home Assistant access in force: a key stored. */
  private haOn(): boolean { return this.haKey !== null }
  /** A single press is Home Assistant's: access on, the option set, and not
   *  in stealth, where nothing could hear it. */
  private haButton(): boolean { return this.haOn() && (this.haOptsNow() & HA_OPT_BUTTON) !== 0 && !this.stealth }
  /** birb_prefs_ha_opts: the options, for the key stored now only. */
  private haOptsNow(): number {
    const o = this.haOpts, k = this.haKey
    return o && k && o[1] === k[0] && o[2] === k[1] ? o[0] & HA_OPT_BUTTON : 0
  }
  /** Home Assistant's slot: the last one (slot 12; slot 8 on the 4.2");
   *  0xFF with the gallery off. */
  private get haSlot(): number { return this.sgeo.ready ? this.slotCount - 1 : 0xff }

  /** The last paint failed: timed paints (and Home Assistant's pictures)
   *  wait for that until a paint by hand works. */
  private paintLatched(): boolean { return this.panelFailed }

  /** The display as the firmware reads it from the config at boot
   *  (birb_gallery_init, opendisplay_display_panel): the config's size, the
   *  driver for its panel id (0x1C and 0x39 the 2.6", 0x1E the 2.9", 0x3A
   *  the 4.2"; none otherwise) and the glass that size
   *  is -- by its exact raster, either way round. */
  private readGeometry(): Geometry {
    const d = parseConfig(this.config).display
    const w = d?.widthPx ?? PANEL_26.nativeWidth, h = d?.heightPx ?? PANEL_26.nativeHeight
    const id = d?.panelId ?? 0
    const driver = id === 0x1c || id === 0x39 ? PANEL_26 : id === 0x1e ? PANEL_29 : id === 0x3a ? PANEL_42 : null
    const glass = PANELS.find((p) => p.nativeWidth === w && p.nativeHeight === h)
      ?? PANELS.find((p) => p.nativeWidth === h && p.nativeHeight === w) ?? PANEL_26
    return { w, h, frameBytes: Math.ceil((w * h) / 4), driver, glass }
  }

  /** birb_gallery_init's slot layout for the display read at boot (slotGeometry). */
  private readSlotGeometry(): SlotGeo {
    const g = slotGeometry(this.geo.frameBytes, capacityOf(this.jedec))
    if (!g.ready) this.log(`[BIRB][GAL] frame ${this.geo.frameBytes} B runs into the URL/layout; gallery disabled`)
    return g
  }

  /** Where slot `at` of `stride` starts on the NOR. */
  private slotBase(at: number, stride = this.sgeo.stride): number { return SLOT_AREA_BASE + at * stride }

  /** Something was erased or written over [lo, hi) of the NOR: slots in
   *  flash at another size or stride that lay there are gone. */
  private clobber(lo: number, hi: number) {
    this.stale = this.stale.filter(({ at, s }) => {
      const b = this.slotBase(at, s.stride)
      return b + s.stride <= lo || b >= hi
    })
  }
  /** WRITE_START, a kept Home Assistant picture, a seeded slot: the whole slot. */
  private clobberSlot(i: number) { const b = this.slotBase(i); this.clobber(b, b + this.sgeo.stride) }
  /** ERASE, Home Assistant off, factory reset: the slot's header unit (its link and layout too). */
  private clobberHeader(i: number) { const b = this.slotBase(i) + this.sgeo.stride; this.clobber(b - ERASE_UNIT, b) }

  /** hdr_valid at boot: slots stored at another size or stride go invalid
   *  (kept in flash), and ones stored at this size and stride come back. */
  private sortSlots() {
    const all: StaleSlot[] = [...this.slots.flatMap((s, at) => (s ? [{ at, s }] : [])), ...this.stale]
    this.slots = new Array(this.slotCount).fill(null)
    this.stale = []
    for (const r of all) {
      const ok = r.at < this.slotCount && r.s.stride === this.sgeo.stride && r.s.w === this.geo.w && r.s.h === this.geo.h && !this.slots[r.at]
      if (ok) this.slots[r.at] = r.s
      else this.stale.push(r)
    }
  }

  /** The slots as a save keeps them: by number at this stride (the ones that
   *  read and the ones of another size there), the rest in `away`. */
  private savedSlots(): Pick<SimSnapshot, 'slots' | 'away'> {
    const saved = (s: Slot): SavedSlot => ({
      frame: b64(s.frame), crc: s.crc, url: td.decode(s.url), ...(s.live ? { live: b64(s.live) } : {}), ...(s.seq ? { seq: s.seq } : {}),
      w: s.w, h: s.h, stride: s.stride,
    })
    const here = this.slots.map((v, i) => v ?? this.stale.find((r) => r.at === i && r.s.stride === this.sgeo.stride)?.s ?? null)
    const away = this.stale.filter((r) => r.s.stride !== this.sgeo.stride || r.at >= this.slotCount || here[r.at] !== r.s)
    return { slots: here.map((s) => s && saved(s)), ...(away.length ? { away: away.map((r) => ({ at: r.at, ...saved(r.s) })) } : {}) }
  }

  /** birb_gallery.c tap_gap_ms: how long after a gesture's last release,
   *  with `taps` in it so far, the next press still joins it. */
  private tapGapMs(taps: number): number {
    return taps >= TAP_GAP_LONG_FROM ? TAP_GAP_LONG_MS : TAP_GAP_SHORT_MS
  }

  /** The deep-sleep wake's window (WAKE_GUARD_MS): the short tap gap, so
   *  every double press it accepts stays part of the wake. */
  private wakeGuardMs(): number { return TAP_GAP_SHORT_MS }

  /** Reset handler + system-boot event. `cold` = power-on/brown-out; `em4` =
   *  woken from deep sleep (a reset with the EM4 cause). */
  private boot(cold: boolean, em4 = false) {
    this.resetVolatile()
    // birb_batt.c's quiet after a load counts BURTC, which a warm reset
    // leaves counting: a rest reading counts at once then.
    if (!cold) this.batt.loadS = null
    // birb_auth_init: RSTCAUSE read, then cleared, kept for INFO; the boot
    // counted in BURAM -- 1 after a power-on or with the words gone, else
    // one more -- and its seconds up start here.
    const cause = this.rstCause
    this.rstCause = 0
    const n = (cause & RST.por) === 0 && this.bootWord !== 0 ? this.bootWord + 1 : 1
    this.bootWord = n
    this.bootDiag = { cause, n, up: 0, at: Date.now() }
    this.log(`[BIRB] boot ${n} since power-on, reset cause 0x${cause.toString(16).toUpperCase()}`)
    this.optsReload()
    // birb_gallery_init and the display: the config as it is now. (The sim's
    // glass is whatever size its config says: one written for the other
    // size, then a reset, and it's that screen, blank.)
    this.geo = this.readGeometry()
    if (this.screen.length !== this.geo.glass.frameBytes) this.screen = whiteFrame(this.geo.glass)
    this.sgeo = this.readSlotGeometry()
    this.sortSlots()
    this.metMoved()
    this.phase = 'booting'
    // opendisplay_ble_on_boot: the press that woke the tag, and taps
    // straight after it, only wake it -- armed before the button is.
    if (em4) {
      this.wakeGuard = true
      this.wakeAt = now()
      this.log('[OD] woken from deep sleep: that press is the wake')
    }
    this.changed()
    this.run('boot', async () => {
      // birb_auth_init at the boot event: restore from BURAM; with none there
      // (power lost), the owner's PIN from NVM3; else a random one.
      let restored = false
      if (cold || !this.buram) {
        const kept = this.ownerPin
        if (kept) {
          // Enforced at once, nothing to change, the tries and a lockout gone.
          this.buram = { pin: kept, mustChange: false, fails: 0, lockedOut: false }
          this.shown = true
          restored = true
          this.log(`[BIRB][AUTH] owner's PIN ${kept} restored from flash`)
        } else {
          const pin = Array.from({ length: 6 }, () => Math.floor(Math.random() * 10)).join('')
          this.buram = { pin, mustChange: true, fails: 0, lockedOut: false }
          this.log(`[BIRB][AUTH] new PIN ${pin} (until the batteries come out)`)
        }
      } else {
        this.shown = !this.buram.mustChange
        restored = true
        this.log(`[BIRB][AUTH] PIN ${this.buram.pin} kept across reset${this.buram.mustChange ? ', change pending' : ''}`)
        // An owner's PIN only in BURAM: into NVM3 now, so new batteries
        // keep it too. Nothing when it is there.
        if (!this.buram.mustChange && this.ownerPin !== this.buram.pin) this.ownerPin = this.buram.pin
      }
      // boot_apply: skipped when the owner's own PIN was kept across a warm
      // reset. New batteries (any power-loss boot) paint the boot screen as
      // three presses would, with that PIN still enforced. The firmware's
      // brown-out guard (an NVM3 marker that skips the paint when the last one
      // never finished) is not modelled. In stealth a boot that paints paints
      // the stealth screen (paintBoot).
      const quiet = restored && !this.buram.mustChange && !cold
      if (quiet) this.log("[BIRB] owner's PIN kept: boot screen skipped")
      else {
        if (restored && cold) this.log("[BIRB] new batteries: the boot screen, the owner's PIN in force")
        await this.paintBoot()
      }
      this.rebuildMsd()
      this.phase = 'advertising'
      if (this.stealth) {
        // opendisplay_ble_on_boot: every set stays stopped, not even briefly
        // started, so there is no fast advertising to show either.
        this.log('[BIRB] stealth: not advertising')
      } else {
        // Someone is at the tag after any boot, and a phone likely looking.
        // Only fast advertising: unlike a double press, it holds no timed paint.
        this.boost(this.settings.wakeMs)
        this.log(`[OD] advertising as ${this.name} (fast for ${this.settings.wakeMs / 1000} s, then ~1 s while idle)`)
      }
      this.pwrInit(cold)
      this.armCycle()
      await this.metBoot()
      this.changed()
    })
  }

  /** Warm reset: reboot, EM4 wake, back from the bootloader. BURAM survives. */
  private warmReset(why: string) {
    this.log(`[SIM] reset (${why})`)
    // What RSTCAUSE says of it: an EM4 wake, the reset pin, or a software
    // reset -- a reboot, an update, a factory reset, the AppLoader's exit.
    this.rstCause |= why === 'EM4 wake' ? RST.em4 : why === 'reset pin' ? RST.pin : RST.sysreq
    this.dropLink()
    this.generation++
    this.chain = Promise.resolve()
    this.busyLabel = null
    this.paint = null
    this.boot(false, why === 'EM4 wake')
  }

  /** Fit another screen: the batteries come out, the glass is swapped for a
   *  blank one, the config is written as the OpenDisplay toolbox writes it
   *  for that panel, and the batteries go back in. Slots stored for another
   *  size stay in flash but read as empty until it's back, unless written
   *  over meanwhile. The Met log moves with the stride. */
  setScreen(key: PanelKey) {
    const panel = panelByKey(key) ?? PANEL_26
    if (panel.key === this.geo.glass.key) return
    this.config = sampleConfigBlob(panel)
    this.screen = whiteFrame(panel)
    this.log(`[SIM] fitted the ${panel.name} screen and wrote its config`)
    this.powerCycle()
  }

  /** A reset that keeps BURAM with no phone involved: the reset pin (a
   *  debugger, a cable flash) or a fault. The PIN, the clock and stealth
   *  survive it -- the only warm reset a tag in stealth can have, since a
   *  reboot, deep sleep and an update all need a link. */
  softReset() {
    if (this.phase === 'off' || this.phase === 'bootloader') return
    this.warmReset('reset pin')
  }

  /** Advertise at the fast interval for at least `ms` from now. In stealth
   *  nothing advertises, so there is nothing to speed up: leaving it
   *  starts the wake's own 60 s. */
  private boost(ms: number) {
    if (this.stealth || this.resting) return
    const until = Date.now() + ms
    if (until <= this.advBoostUntil) return
    this.advBoostUntil = until
    this.notify()
  }

  /** Connectable advertising at the fast interval right now. */
  get fastAdvertising(): boolean { return this.advertising && Date.now() < this.advBoostUntil }

  /** od_wake_start: the double press's minute begins now -- fast advertising,
   *  and the timed paints held (wakeHeld) -- with a main-loop pass when it
   *  ends, which runs whatever it held. A later one restarts it. */
  private wakeStart() {
    const ms = this.settings.wakeMs
    this.boost(ms)
    this.wakeUntil = Date.now() + ms
    if (this.wakeTimer) clearTimeout(this.wakeTimer)
    this.wakeTimer = setTimeout(() => { this.wakeTimer = null; this.changed(); this.liveKick() }, ms + 5)
  }

  /** opendisplay_ble_waking: a double press's minute is running, or waits
   *  for a phone to let go. Holds the timed paints only -- not a paint asked
   *  for by hand, nor the NFC relink. */
  private wakeHeld(): boolean { return this.wakeDue || Date.now() < this.wakeUntil }

  /** opendisplay_ble_wake(release), from a settled double press. With no
   *  phone connected the minute starts now; with one, advertising stays off
   *  until it lets go, so the minute starts at the close (onDisconnect). A
   *  link with nothing authorised on it, and not opened, within wakeQuietMs
   *  -- a forgotten tab, another phone, a stranger -- is closed by the tag
   *  when `release` (no upload open). A busier link is most likely the phone
   *  the press was for, so it is kept. The close is the stack's, after this
   *  pass (and its LED): a queued job. */
  private wakePress(release: boolean) {
    const c = this.conn
    if (!c) { this.wakeStart(); this.metPress(); return }
    this.wakeDue = true
    // The swap waits for the close too, when the link is all that holds it.
    if (this.metCertified && this.metCanListen(true)) {
      this.swapDue = true
      this.swapAt = Date.now()
      this.log("[BIRB][MET] double press: swap at the link's close")
    }
    if (release && !this.capClosed && now() - this.activeAt >= this.settings.wakeQuietMs) {
      this.capClosed = true                  // s_connection_timeout_close_requested: no second close from the timeout
      this.log(`[OD] double press: closing handle=${c.handle} sc=0x0000`)
      this.run('double press', () => { if (this.conn === c) this.dropLink() })
    }
  }

  /** opendisplay_ble_ha_window(false): Home Assistant's window is over, or
   *  won't open at this link's close. A reset does the same: it's RAM. */
  private haWindowEnd() { this.haDue = false; this.haUntil = 0 }

  /** opendisplay_ble_set_stealth, from five settled taps. On: every set
   *  stops, a double press's minute and Home Assistant's window are dropped,
   *  and a connected phone is let go, upload or not (the stack's close, after
   *  this pass and its LED). Off: a double press's wake with nobody
   *  connected. */
  private setStealth(on: boolean) {
    this.stealthWord = on
    if (!on) { this.wakeStart(); return }
    this.metCutWindow()                        // no listening and no sending in stealth
    this.metSendUntil = 0
    this.metHush()
    this.advBoostUntil = 0
    this.wakeUntil = 0
    this.wakeDue = false
    if (this.wakeTimer) { clearTimeout(this.wakeTimer); this.wakeTimer = null }
    this.haWindowEnd()
    const c = this.conn
    if (c) {
      this.capClosed = true                  // s_connection_timeout_close_requested: no second close from the timeout
      this.log(`[OD] stealth: closing handle=${c.handle} sc=0x0000`)
      this.run('stealth', () => { if (this.conn === c) this.dropLink() })
    }
  }

  /** Physical actions for the sim panel. Wake: a press -- from deep sleep a
   *  reset, from Smart Power's rest only a wake. */
  wake() {
    if (this.phase === 'asleep') this.warmReset('EM4 wake')
    else if (this.resting) void this.tap(1)
  }
  /** "Leave DFU": connect to the AppLoader and leave without sending
   *  anything, which boots the old app -- only while it is still whole. */
  leaveBootloader() {
    if (this.phase !== 'bootloader') return
    if (this.otaConn) { this.log('[SIM] a phone is connected to the AppLoader'); this.changed(); return }
    if (!this.appIntact) {
      this.log('[BTL] no valid application: only a complete update brings the tag back')
      this.changed()
      return
    }
    this.log('[SIM] connected to "OTA" and left without sending anything')
    this.warmReset('bootloader exit')
  }

  /** Reset into the AppLoader (ENTER_DFU). */
  private enterBootloader() {
    this.rstCause |= RST.sysreq               // the app's reset into the AppLoader; it reads none
    this.dropLink()
    this.generation++
    this.chain = Promise.resolve()
    this.busyLabel = null
    this.paint = null
    this.resetVolatile()
    this.phase = 'bootloader'
    this.otaError = null
    this.log('[BTL] AppLoader advertising as "OTA"')
    this.changed()
  }

  // ------------------------------------------------------------ AppLoader
  /** A central connects to the AppLoader. */
  otaConnect(closed: () => void): SimOtaLink {
    if (this.phase !== 'bootloader' || this.otaConn) throw new Error('Connection failed.')
    const c: OtaConn = { open: true, closed, started: false, buf: new Uint8Array(0), len: 0, state: 'idle', fault: null, refusal: null, chain: Promise.resolve() }
    this.otaConn = c
    this.log('[BTL] AppLoader: connected')
    this.changed()
    const lost = () => attError('GATT Server is disconnected.', undefined, true)
    return {
      control: async (bytes) => {
        await sleep(this.scaled(OTA_ACKED_MS))
        if (!c.open) throw lost()
        await c.chain                                   // after the data queued before it
        if (!c.open) throw lost()
        this.otaControl(c, bytes)
      },
      data: async (bytes, withResponse) => {
        if (!c.open) throw lost()
        if (bytes.length > 244) throw attError('Invalid attribute value length.')
        const job = c.chain.then(async () => {
          await sleep(this.scaled(withResponse ? OTA_ACKED_MS : OTA_UNACKED_MS))
          if (!c.open) throw lost()
          this.otaData(c, bytes)
        })
        c.chain = job.catch((e: { code?: number }) => { if (!withResponse && e.code !== undefined) c.fault ??= e.code })
        if (withResponse) await job
        else { await sleep(1); if (!c.open) throw lost() }
      },
      close: () => this.otaClosed(c, 'host'),
    }
  }

  private otaControl(c: OtaConn, bytes: Uint8Array) {
    const op = bytes[0]
    if (bytes.length !== 1) throw attError('Invalid attribute value length.')
    if (op === 0x00) {
      c.started = true
      c.len = 0
      c.fault = null
      c.refusal = null
      c.state = 'receiving'
      this.otaError = null
      this.log('[BTL] OTA start')
      this.changed()
      return
    }
    if (op === 0x03) {
      // The verdict: imageCompleted && imageVerified, decided when the END
      // tag arrived (otaData). The write response carries it.
      if (!c.started) throw attError(OTA_ERRORS[0x81], 0x81)
      const code = c.state === 'verified' ? null : c.fault ?? c.refusal ?? 0x80
      if (code === null) { this.log('[BTL] OTA end: image verified'); return }
      if (c.state !== 'rejected') this.otaRefuse(c, code, c.fault !== null ? OTA_ERRORS[code] ?? 'refused write' : `image incomplete (${c.len} B received)`)
      throw attError(OTA_ERRORS[code] ?? 'refused', code)
    }
    if (op === 0x04) {
      this.log('[BTL] OTA close requested')
      setTimeout(() => { if (c.open) { this.otaClosed(c, 'AppLoader'); c.closed() } }, this.scaled(20))
      return
    }
    throw attError(`reserved control opcode 0x${op.toString(16)}`)
  }

  private otaData(c: OtaConn, bytes: Uint8Array) {
    if (!c.started) throw attError(OTA_ERRORS[0x81], 0x81)
    if (c.state === 'verified' || c.state === 'rejected') return      // after END: ignored
    if (c.len + bytes.length > OTA_MAX_IMAGE) throw attError(OTA_ERRORS[0x83], 0x83)
    if (c.len + bytes.length > c.buf.length) {
      const grown = new Uint8Array(Math.max(c.buf.length * 2, 64 * 1024, c.len + bytes.length))
      grown.set(c.buf.subarray(0, c.len))
      c.buf = grown
    }
    c.buf.set(bytes, c.len)
    c.len += bytes.length
    if (this.appIntact) {
      // Pages are erased as they are written: the old app is gone from here on.
      this.appIntact = false
      this.log('[BTL] writing the new image over the app at 0x12000')
      this.changed()
    }
    // The chunk carrying the END tag: the parser checks the CRC and, if it
    // holds, writes the withheld reset vector -- the new app is valid now,
    // before 0x03 is even sent. A refusal answers this very write.
    const end = gblLength(c.buf.subarray(0, c.len))
    if (end !== null) {
      const info = parseGbl(c.buf.subarray(0, end))
      if (info.errors.length) {
        const code = info.errors.some((e) => /CRC/.test(e)) ? 0x80 : 0x84
        this.otaRefuse(c, code, info.errors[0])
        throw attError(OTA_ERRORS[code], code)
      }
      const n = this.fw.ota + 1
      this.fw = {
        ...(info.version > 1 ? { major: (info.version >>> 8) & 0xff, minor: info.version & 0xff, patch: 0 }
          : { major: this.fw.major, minor: this.fw.minor, patch: this.fw.patch }),
        sha: `${FW.sha}+ota${n > 1 ? n : ''}`, ota: n,
      }
      this.appIntact = true
      c.state = 'verified'
      this.log(`[BTL] image verified: ${end} B, GBL version ${gblVersionText(info.version)} -> boots ${this.fwText()} when the link drops`)
      this.changed()
      return
    }
    // Progress for the panel, at most every 100 ms, and once more at the end.
    if (now() - this.otaViewAt >= 100) { this.otaViewAt = now(); this.notify() }
    else if (!this.otaViewTimer) {
      this.otaViewTimer = setTimeout(() => { this.otaViewTimer = null; this.otaViewAt = now(); this.notify() }, 100)
    }
  }

  private otaRefuse(c: OtaConn, code: number, why: string) {
    c.state = 'rejected'
    c.refusal = code
    this.otaError = `0x${code.toString(16)}: ${why}`
    this.log(`[BTL] image refused (0x${code.toString(16)}): ${why}`)
    this.changed()
  }

  /** The AppLoader's link closed (either side): it resets. */
  private otaClosed(c: OtaConn, by: string) {
    if (this.otaConn !== c || !c.open) return
    c.open = false
    this.otaConn = null
    this.log(`[BTL] disconnected (${by})`)
    if (c.state === 'verified') {
      this.warmReset(`new firmware ${this.fwText()}`)
    } else if (this.appIntact) {
      this.log('[BTL] no data written: booting the old app')
      this.warmReset('bootloader exit')
    } else {
      this.log('[BTL] no valid application: staying in the AppLoader ("OTA")')
      this.changed()
    }
  }

  /** Power loss: the AppLoader link just goes, nothing is decided. */
  private dropOta() {
    const c = this.otaConn
    if (!c) return
    c.open = false
    this.otaConn = null
    c.closed()
  }

  // --------------------------------------------------------------- display
  /** How long a refresh takes here: the setting, for the 2.6" (and the 2.9",
   *  taken to be as quick), scaled by the glass's own (Panel.refreshS). */
  private refreshMs(): number {
    const k = this.geo.glass.refreshS / PANEL_26.refreshS
    return k === 1 ? this.settings.refreshMs : Math.round(this.settings.refreshMs * k)
  }

  /** `stealthScreen`: what the paint makes of stealthScreenWord --
   *  true for the stealth screen, false for a picture or the setup screen,
   *  null to leave it (a phone's picture whose refresh fails). */
  private async refreshPanel(to: Uint8Array, maxMs: number, stealthScreen: boolean | null = false): Promise<boolean> {
    // Each attempt starts with s_panel_failed cleared (direct_write_start,
    // boot_screen_paint); only a phone's direct write fails here (dwEnd).
    this.panelFailed = false
    // opendisplay_display_direct_write_start: no driver, no paint.
    if (!this.geo.driver) { this.log('[OD] dw start err setPanelType: no driver for the panel'); this.changed(); return false }
    const ms = Math.min(this.refreshMs(), maxMs)
    // The stealth screen counts as on the glass from the start of its
    // refresh: one cut short may have left it there, and painting the PIN is
    // the safe way to be wrong. The rest count once their refresh has worked.
    const word = stealthScreen
    if (word === true) this.stealthScreenWord = true
    this.paintClears = word === false
    this.paint = { to, startedAt: now(), ms }
    const prev = this.busyLabel
    this.busyLabel = 'refreshing panel'
    // birb_batt.c: the cells read after the panel's power-on and through the
    // refresh; the lowest is this paint's, a failed one's too.
    this.paintLo = this.paintReading()
    this.changed()
    await this.hold(ms)
    this.screen = to
    this.paint = null
    if (word === false) this.stealthScreenWord = false
    this.busyLabel = prev
    const lo = this.paintLo
    this.paintLo = null
    if (lo !== null) this.battPaint(Math.min(lo, this.paintReading()))
    this.changed()
    return true
  }

  private async paintBoot() {
    // boot_screen_paint: no driver for the config's panel, no paint at all.
    const panel = this.geo.driver
    if (!panel) { this.log('[OD] boot screen: this firmware has no driver for the panel'); this.changed(); return }
    // In stealth the stealth screen: no PIN, no QR code.
    const stealth = this.stealth
    const f = renderBootScreen(panel, { name: this.name, fw: `FW ${this.fw.major}.${this.fw.minor}.${this.fw.patch}`, pin: this.buram?.pin ?? null, stealth })
    // wait_for_refresh: up to 60 s, as every other paint.
    await this.refreshPanel(f, 60_000, stealth)
    // A random PIN counts as shown on the stealth screen too, though it isn't
    // on it: left unenforced, leaving stealth would open the tag to anyone.
    this.shown = true
    // Stealth: nothing to connect to, so the chip keeps what it had -- and
    // nfcBootLink keeps saying what that is, a rename's relink still due.
    if (stealth) { this.changed(); return }
    // boot_screen_tag_nfc(): after the refresh, the QR's link goes on the NFC
    // tag too. A slot shown later with its own link replaces it.
    const url = bootUrl(this.name)
    this.nfc = { rec: 1, data: te.encode(url) }
    this.nfcBootLink = true
    this.relinkDue = false
    this.log(`[BIRB] NFC set to: ${url}`)
    this.changed()
  }

  /** FACTORY_RESET, once its ack has had time to reach the phone: close the
   *  link, erase every slot, forget the orientation, auto-cycle, name, clock
   *  and PIN (BURAM and NVM3), and reset -- up like a new tag (fresh random
   *  PIN, boot screen, NFC link), named BirBTag + its id again. */
  private factoryWipe() {
    this.dropLink()
    for (let i = 0; i < this.slotCount; i++) this.clobberHeader(i)
    this.slots = new Array(this.slotCount).fill(null)
    this.orient = null
    this.cycleMin = 0
    this.customName = null
    this.clock = null
    this.buram = null
    this.ownerPin = null
    this.haKey = null                           // birb_prefs_forget: the Home Assistant key too
    this.haOpts = null                          // ...and its options after it
    // The Met log and settings; the key and certificate stay (they belong to
    // the hardware). The log starts over from seq 0, as birb_meet_factory_wipe
    // does (MET_CLEAR's count goes on; a host tells the two logs apart).
    this.metSet = { ...MET_DEFAULTS }
    this.metUnits = []
    this.metUnitSeq = 0
    this.metNext = 0
    // The filter too, its headers written again over nothing.
    if (this.metFroom) this.metFilter = emptyMetFilter()
    // birb_prefs_forget deletes 0x0F440A: Smart Power's defaults.
    this.pwr = { ...POWER_DEFAULTS }
    // ...and birb_meet_factory_wipe deletes 0x0F440C: the Pass flash off, green.
    this.passLed = null
    // birb_prefs_forget deletes 0x0F440D -- the lock off, every slot's
    // options back to the default.
    this.optsStored = null; this.opts = optsDefault()   // whatever its version
    this.log('[BIRB] factory reset: slots erased; orientation, auto-cycle, name, clock, slot options and PIN forgotten')
    this.warmReset('factory reset')
  }

  // ------------------------------------------------------------------ auth
  private enabled() { return !!this.buram && this.shown }
  private mustChange() { return this.enabled() && !!this.buram?.mustChange }
  private isUnlocked(c: number) { return !this.enabled() || (this.unlockedConn !== 0 && this.unlockedConn === c) }

  /** Only the version, the battery reading (broadcast anyway)
   *  and the unlock are open -- everything else, reads included, takes the
   *  owner's PIN. Closed by default, like birb_auth_cmd_needs_unlock. */
  private needsUnlock(cmd: number): boolean {
    return !(cmd === 0x0043 || cmd === 0x0044 || cmd === 0x0079)
  }

  // ------------------------------------------------------------------ link
  /** Connectable advertising: off while connected, while a paint has it
   *  paused, and in stealth. */
  get advertising() { return this.phase === 'advertising' && !this.advPaused && !this.stealth && !this.resting }
  /** A paint is running with connectable advertising paused, so a phone's
   *  scan finds the tag only after it (contract 5). A link already open
   *  stays. In stealth a paint pauses nothing. */
  get advPaused() { return !this.stealth && (this.liveRepainting || this.cycleRepainting || this.paintPaused) }

  /** A central connects. Throws like a failed GATT connect if we aren't
   *  advertising -- in stealth never: nothing can reach it. */
  connect(notify: (bytes: Uint8Array) => void, closed: () => void): SimLink {
    if (this.phase !== 'advertising' || this.conn || this.advPaused || this.away || this.stealth || this.resting) {
      throw new Error(this.away ? 'Connection failed: the tag is out of range.'
        : this.stealth ? 'Connection failed: the tag is in stealth mode.'
        : this.resting ? 'Connection failed: the tag is asleep (Smart Power).'
        : this.phase === 'asleep' ? 'Connection failed: the tag is asleep.'
        : this.phase === 'bootloader' ? 'Connection failed: the tag is in its bootloader.'
          : this.phase === 'booting' ? 'Connection failed: the tag is still booting.'
            : this.liveRepainting ? 'Connection failed: the tag is redrawing its live text.'
              : this.cycleRepainting ? 'Connection failed: the tag is changing to its next picture.'
                : this.paintPaused ? 'Connection failed: the tag is changing its picture.'
                  : 'Connection failed.')
    }
    const c: Conn = { handle: this.nextHandle, notify, closed, open: true }
    this.metCutWindow()                        // Met never listens with a link open: what it heard is checked
    this.conn = c
    this.phase = 'connected'
    this.connectedAt = now()
    this.capClosed = false
    this.connOwner = false
    this.activeAt = this.connectedAt
    this.rebootFlag = 0        // cleared, but the cached MSD keeps saying 1 until the next rebuild
    this.log(`[OD] connected handle=${c.handle}`)
    this.changed()
    return {
      write: async (bytes) => {
        if (!c.open) throw new Error('GATT Server is disconnected.')
        const copy = bytes.slice()
        this.run(null, async () => {
          if (!c.open) return
          const g = this.generation
          await this.dispatch(c, copy)
          if (g === this.generation) await this.process()
        })
        await sleep(3)
        // A link that dropped while the write was in flight fails the write,
        // as Web Bluetooth does -- otherwise the host waits out its timeout.
        if (!c.open) throw new Error('GATT Server is disconnected.')
      },
      close: () => {
        if (!c.open) return
        c.open = false
        this.run('disconnect', () => this.onDisconnect(c, 'host'))
      },
    }
  }

  /** The tag drops the link (cap, reboot, sleep, DFU, power), or the radio
   *  loses it (out of range). */
  private dropLink(by: 'tag' | 'lost' = 'tag') {
    const c = this.conn
    if (!c) return
    c.open = false
    this.onDisconnect(c, by)
    c.closed()
  }

  private onDisconnect(c: Conn, by: 'host' | 'tag' | 'lost') {
    if (this.conn !== c) return
    const owner = this.connOwner
    this.conn = null
    this.sleepLink = false         // Sleep now's link gone: later use counts again
    this.connectedAt = null
    this.connOwner = false
    this.unlockedConn = 0
    this.dw = null                 // display_abort: the panel keeps its old image
    this.cfgWrite = null
    this.nfcChunk = null
    // The firmware closes a half-finished upload on disconnect (else it would
    // block live refreshes forever).
    this.ws = null
    if (this.phase === 'connected') this.phase = 'advertising'
    this.rebuildMsd()
    this.battLoad()                // the cells after a link: no rest reading for a minute
    // A double press while this link was open: its minute starts now, however
    // the link closed. Its Met swap couldn't run with a link open, so it is
    // kept for now (swapDue: the pass's metKick, after this).
    const woke = this.wakeDue
    if (woke) { this.wakeDue = false; this.wakeStart() }
    // A plain "on" over this link: Home Assistant's window runs from here,
    // however the link closed. Stealth dropped it first (setStealth),
    // and one that landed after that goes here.
    if (this.haDue) {
      this.haDue = false
      if (!this.stealth) {
        this.haUntil = Date.now() + this.settings.haWindowMs
        this.log(`[OD] Home Assistant window: advertising as ${this.advName} for ${this.settings.haWindowMs / 1000} s`)
      }
    }
    // In stealth no boost and no restart: the link closing was the point
    // (setStealth, or a connect that crossed the stop). Only the owner's link
    // is boosted -- nobody comes back for one that never unlocked -- and not
    // once Sleep now was asked for.
    const boosted = this.phase === 'advertising' && !this.stealth && owner && !this.sleepReq
    if (boosted) this.boost(RECONNECT_BOOST_MS)
    this.log(`[OD] disconnected (${by === 'lost' ? 'link lost' : by})${this.phase !== 'advertising' || this.stealth ? ''
      : woke ? `: fast advertising for ${this.settings.wakeMs / 1000} s, the double press's minute` : boosted ? ': fast advertising for 30 s' : ''}`)
    this.changed()
    // The main loop runs birb_gallery_process on its next pass: a gesture
    // deferred by the aborted direct write settles now, not next session.
    if (this.phase === 'advertising' && (this.taps > 0 || this.longReq || this.pending !== REQ_NONE)) {
      this.run(null, () => this.process())
    }
    this.liveKick()                // a live refresh held while connected runs now
  }

  private send(c: Conn, bytes: number[]) {
    if (!c.open) return
    c.notify(Uint8Array.from(bytes))
  }

  // --------------------------------------------------------------- main loop
  private maintenance() {
    const c = this.conn
    const why = this.phase === 'connected' && c && !this.capClosed ? this.linkExpired() : null
    if (c && why) {
      // Checked from the main loop, so a blocking job (a refresh) holds it off.
      this.capClosed = true
      this.run('cap', () => {
        if (this.conn !== c) return
        this.log(`[OD] connection timeout (${why}): closing`)
        this.dropLink()
      })
    }
    if ((this.phase === 'advertising' || this.phase === 'connected') && now() - this.msdAt >= 30_000) {
      this.run(null, () => { this.rebuildMsd(); this.battRest() })
    }
    this.metAccount()                          // a day that ends turns the Met bit back on
    this.liveKick()
  }

  /** Why the open link is due to close (opendisplay_ble.c
   *  od_connection_expired), or null while it may stay. */
  private linkExpired(): string | null {
    if (this.connectedAt === null) return null
    const t = now(), cap = this.settings.capMs
    if (!this.connOwner) return t - this.connectedAt >= cap ? "not unlocked on the owner's PIN" : null
    if (t - this.connectedAt >= cap * CEILING_CAPS) return 'open too long'
    return t - this.activeAt >= cap ? 'idle' : null
  }

  /** Authorised activity on the owner's link (opendisplay_ble_note_activity):
   *  an unlock or new PIN, or any command past the PIN gate. The first makes
   *  it the owner's link. */
  private noteActivity(c: Conn) {
    if (this.conn !== c) return
    this.activeAt = now()
    // Smart Power: the owner's traffic is use -- but not on the link that
    // asked for Sleep now, so the page's last reads can't cancel it.
    if (!(this.sleepReq && this.sleepLink)) this.pwrActivity()
    if (!this.connOwner) {
      this.connOwner = true
      this.log(`[OD] owner's link: closes after ${this.settings.capMs / 1000} s idle or ${this.settings.capMs * CEILING_CAPS / 60_000} min open`)
      this.changed()
    }
  }

  private rebuildMsd() {
    const m = new Uint8Array(16)
    m[0] = 0x46; m[1] = 0x24
    m[13] = Math.max(0, Math.min(255, Math.trunc((this.settings.tempC + 40) * 2)))
    const v10 = Math.min(511, Math.floor(this.settings.batteryMv / 10))
    m[14] = v10 & 0xff
    // Status bit3: Met on, certified and able to take part now (metBit) -- a
    // listening tag's cue that a Met tag is near.
    m[15] = ((v10 >> 8) & 1) | (this.rebootFlag << 1) | (this.metBit() ? 0x08 : 0) | ((this.msdLoop & 0x0f) << 4)
    this.msdLoop = (this.msdLoop + 1) & 0xff
    this.msd = m
    this.msdAt = now()
  }

  // ---------------------------------------------------------------- dispatch
  private async dispatch(c: Conn, f: Uint8Array) {
    if (f.length < 2) return
    const lo = f[1]
    if (f.length > MAX_FRAME) { this.send(c, [0xff, lo, 0xfe]); return }
    const cmd = (f[0] << 8) | f[1]
    const p = f.subarray(2)

    if (cmd === 0x0050) { this.send(c, [0x00, 0x50, 0x03]); return }  // security not configured

    if (cmd === 0x0079) { this.unlock(c, p); return }
    if (cmd === 0x007a && this.isUnlocked(c.handle)) { this.setPin(p, c); return }

    if (this.needsUnlock(cmd)) {
      const why = !this.isUnlocked(c.handle) ? 0xa1 : this.mustChange() ? 0xa2 : 0
      // With Home Assistant access on: what Home Assistant sends is asked
      // for its key (OpenDisplay's auth-required), as it would be.
      if (why === 0xa1 && this.haOn() && isHaCmd(cmd)) { this.send(c, [0x00, lo, 0xfe]); return }
      if (why) { this.send(c, [0xff, lo, why]); return }
    }
    // Past the gate on a link unlocked on the owner's own PIN: activity,
    // whatever the command then answers (the version and battery reads too).
    if (this.isUnlocked(c.handle) && !this.mustChange()) this.noteActivity(c)

    switch (cmd) {
      case 0x0043: {
        const sha = te.encode(this.fw.sha)
        this.send(c, [0x00, 0x43, this.fw.major, this.fw.minor, sha.length, ...sha, this.fw.patch])
        return
      }
      case 0x0044: this.send(c, [0x00, 0x44, ...this.msd]); return
      case 0x0040: this.configRead(c); return
      case 0x0041: case 0x0042: this.configWrite(c, cmd, p); return
      case 0x000f:
        this.log('[OD] reboot')
        await this.block(this.scaled(100), 'rebooting')
        this.warmReset('CMD_REBOOT')
        return
      case 0x0051:
        // Ack, close the link, reset with the BOOTLOAD reason: the AppLoader.
        // The main-loop pass after the close rewrites a rename's NFC boot
        // link first: the reset after the update paints nothing.
        this.send(c, [0x00, 0x51])
        this.dropLink()
        await this.relinkNow()
        this.log('[OD] DFU: entering bootloader')
        this.enterBootloader()
        return
      case 0x0052: this.send(c, [0xff, 0x52, 0x00, 0x00]); return
      case 0x0053:
        this.send(c, [0x00, 0x53])
        this.dropLink()
        // As before a DFU: the wake from EM4 is a reset that paints nothing.
        // A phone that got in meanwhile is closed first, as the firmware's
        // pending-sleep pass does.
        await this.relinkNow()
        this.dropLink()
        this.log('[OD] deep sleep (EM4): wakes on the button or an NFC field')
        this.ledStopTimers(); this.led = null
        this.disarmLive()                       // EM4: no timers until the wake (a reset)
        if (this.wakeTimer) { clearTimeout(this.wakeTimer); this.wakeTimer = null }
        this.phase = 'asleep'
        this.changed()
        return
      case 0x0073: await this.ledActivateCmd(c, p); return
      case 0x0075: this.ledStopCmd(c, p); return
      case 0x0083: await this.nfcCmd(c, p); return
      case 0x0070: await this.dwStart(c, p); return
      case 0x0071: this.dwData(c, p); return
      case 0x0072: await this.dwEnd(c); return
      case 0x0076: case 0x0077: this.send(c, [0xff, lo, 0x07, 0x00]); return
      case 0x0078: await this.gallery(c, p); return
      default:
        this.log(`[OD] unknown opcode 0x${hex(f[0])}${hex(f[1])}: dropped`)
    }
  }

  // ------------------------------------------------------------------ PIN
  private unlock(c: Conn, p: Uint8Array) {
    const b = this.buram
    if (!this.enabled() || !b) { this.send(c, [0x00, 0x79, 0x00]); this.noteActivity(c); return }
    if (b.lockedOut) { this.log('[BIRB][AUTH] locked out; pull the batteries'); this.send(c, [0xff, 0x79, 0x01]); return }
    if (p.length !== 6) { this.send(c, [0xff, 0x79, 0x01]); return }
    if (td.decode(p) !== b.pin) {
      b.fails++
      this.log(`[BIRB][AUTH] wrong PIN (${b.fails}/5)`)
      if (b.fails >= 5) { b.lockedOut = true; this.log('[BIRB][AUTH] too many attempts -- locked until the batteries come out') }
      this.send(c, [0xff, 0x79, 0x01])
      this.changed()
      return
    }
    b.fails = 0
    this.unlockedConn = c.handle
    this.log(`[BIRB][AUTH] unlocked${b.mustChange ? '; new PIN required' : ''}`)
    this.send(c, [0x00, 0x79, b.mustChange ? 0xa2 : 0x00])
    if (!b.mustChange) this.noteActivity(c)
    this.changed()
  }

  private setPin(p: Uint8Array, c: Conn) {
    const s = td.decode(p)
    const ok = p.length === 6 && /^[0-9]{6}$/.test(s) && !(this.buram?.mustChange && s === this.buram.pin)
    if (!ok) { this.send(c, [0xff, 0x7a, 0x01]); return }
    this.buram = { pin: s, mustChange: false, fails: 0, lockedOut: false }
    this.shown = true
    // Into NVM3 too (written only when it differs), so new batteries keep it.
    this.ownerPin = s
    this.log('[BIRB][AUTH] PIN replaced by the user (kept through new batteries)')
    this.send(c, [0x00, 0x7a, 0x00])
    this.noteActivity(c)
    this.changed()
  }

  // --------------------------------------------------------------- config
  private configRead(c: Conn) {
    const cfg = this.config
    const len = cfg.length
    if (len === 0) { this.send(c, [0x00, 0x40, 0, 0, 0, 0]); return }
    this.send(c, [0x00, 0x40, 0x00, 0x00, len & 0xff, len >> 8, ...cfg.subarray(0, 94)])
    let n = 1
    for (let o = 94; o < len; o += 96, n++) {
      this.send(c, [0x00, 0x40, n & 0xff, n >> 8, ...cfg.subarray(o, Math.min(o + 96, len))])
    }
  }

  private configWrite(c: Conn, cmd: number, p: Uint8Array) {
    const ack = (ok: boolean) => this.send(c, [ok ? 0x00 : 0xff, cmd & 0xff, 0x00, 0x00])
    const commit = (bytes: number[]) => {
      this.config = Uint8Array.from(bytes)
      this.cfgWrite = null
      this.ledStopTimers(); this.led = null      // reload memsets the RAM LED pattern
      this.log(`[OD] config saved (${bytes.length} B)`)
      this.changed()
    }
    if (cmd === 0x41) {
      if (p.length === 0) return
      if (p.length <= 200) { commit(Array.from(p)); ack(true); return }
      const total = p.length === 201 ? 201 : (p[0] | (p[1] << 8))
      const body = p.length === 201 ? Array.from(p.subarray(0, 200)) : Array.from(p.subarray(2, 2 + Math.min(200, total)))
      if (total === 0 || total > 2048) { this.cfgWrite = null; ack(false); return }
      if (body.length >= total) { commit(body.slice(0, total)); ack(true); return }
      this.cfgWrite = { total, buf: body, chunks: 1, expected: 1 + Math.ceil((total - body.length) / 200) }
      ack(true)
      return
    }
    const s = this.cfgWrite
    if (!s) { ack(false); return }
    if (p.length === 0) return
    if (p.length > 200 || s.buf.length + p.length > 2048 || s.chunks >= 20) { this.cfgWrite = null; ack(false); return }
    s.buf.push(...p); s.chunks++
    if (s.chunks >= s.expected) commit(s.buf)
    ack(true)
  }

  // ------------------------------------------------------------------ LED
  private ledStopTimers() {
    this.ledGen++
    this.ledActive = false
    if (this.ledTimer) { clearTimeout(this.ledTimer); this.ledTimer = null }
  }

  /** Colour 0 still runs a flash's PWM loop (the tag is as busy), lit by
   *  nothing: the double press's dark gap. */
  private setLed(color: string | null) { this.led = color === LED_DARK ? null : color; this.changed() }

  /**
   * Play a pattern. A zero-delay train (the button's acks, or a 0x73 pattern
   * with no delays) runs to completion inside the current job: the tag is
   * blocked, as in led_run_step. Anything with gaps is stepped cooperatively
   * (see ledBackground).
   */
  private async playLed(p: number[], blocking: boolean) {
    this.ledStopTimers()
    this.setLed(null)
    const segs = ledSegments(p)
    if (segs === null) return
    const forever = segs === 'forever'
    const list = forever ? ledSegments([...p.slice(0, 10), 0x00, 0x00]) as { color: string | null; ms: number }[] : segs
    if (blocking && !forever) {
      const g0 = this.generation
      const gen = this.ledGen
      const prev = this.busyLabel
      this.busyLabel = 'LED'
      for (const s of list) {
        if (g0 !== this.generation) throw ABORTED
        if (gen !== this.ledGen) break
        this.setLed(s.color)
        await this.hold(s.ms)
      }
      this.busyLabel = prev
      if (gen === this.ledGen) this.setLed(null)
      return
    }
    if (blocking) this.log('[SIM] LED pattern repeating forever, never waiting: the firmware would hang in led_run_step')
    this.ledBackground(list, forever)
  }

  /** The firmware's LED engine steps from the main loop: a flash is a short
   *  blocking PWM burst, a gap is a timer that only sets a flag. So each flash
   *  runs as a job on the chain -- a refresh or a flash erase holds it back and
   *  the LED stays dark meanwhile -- and each gap is a timer. */
  private ledBackground(segs: { color: string | null; ms: number }[], loop: boolean) {
    // Nothing to show (no group with a count or a gap): nothing runs here.
    if (!segs.length) { this.ledActive = false; return }
    const gen = this.ledGen
    this.ledActive = true
    let i = 0
    const step = () => {
      if (gen !== this.ledGen) return
      if (i >= segs.length) {
        if (!loop) { this.ledActive = false; this.setLed(null); return }
        i = 0
      }
      const s = segs[i++]
      if (s.color) {
        const color = s.color
        this.run(null, async () => {
          if (gen !== this.ledGen) return
          this.setLed(color)
          await sleep(s.ms)
          if (gen !== this.ledGen) return
          this.setLed(null)
          step()
        })
      } else {
        this.ledTimer = setTimeout(() => { this.ledTimer = null; step() }, s.ms)
      }
    }
    step()
  }

  private async ledActivateCmd(c: Conn, p: Uint8Array) {
    if (p.length === 0) { this.send(c, [0xff, 0x73, 0x01, 0x00]); return }
    if (p[0] !== 0) { this.send(c, [0xff, 0x73, 0x02, 0x00]); return }
    const pat = p.length >= 13 ? Array.from(p.subarray(1, 13)) : null
    // One that would never end is refused, before the stop -- a pattern
    // running goes on.
    if (pat && ledNeverEnds(pat)) {
      this.log('[SIM] LED pattern refused (NACK 03): it would never end')
      this.send(c, [0xff, 0x73, 0x03, 0x00])
      return
    }
    // Firmware stops any running pattern first (clearing its mode byte), so a
    // short payload stops the old pattern and starts nothing.
    this.ledStopTimers()
    this.setLed(null)
    if (pat) await this.playLed(pat, !ledWaits(pat))   // one that never waits completes BEFORE the ACK
    this.send(c, [0x00, 0x73, 0x00, 0x00])
  }

  private ledStopCmd(c: Conn, p: Uint8Array) {
    if (this.ledActive && p.length >= 1 && p[0] !== 0) { this.send(c, [0xff, 0x75, 0x02, 0x00]); return }
    this.ledStopTimers()
    this.setLed(null)
    this.send(c, [0x00, 0x75, 0x00, 0x00])
  }

  // ------------------------------------------------------------------ NFC
  private async nfcCmd(c: Conn, p: Uint8Array) {
    const nack = (err: number) => this.send(c, [0xff, 0x83, 0xff, err])
    if (p.length === 0) { nack(0x01); return }
    const sub = p[0]
    const commit = async (rec: number, data: Uint8Array) => {
      await this.block(this.scaled(60 + 10 * Math.ceil((data.length + 8) / 16)), 'writing NFC')
      this.nfc = { rec, data: data.slice() }
      this.nfcBootLink = false                  // a phone's record now: a rename leaves it alone
      this.relinkDue = false
      this.log(`[OD][NFC] wrote ${rec === 1 ? `URI ${td.decode(data)}` : `record type ${rec} (${data.length} B)`}`)
      this.changed()
    }
    if (sub === 0x00) {
      // Any record the chip's 15 blocks hold (240 B); the reply carries at most
      // 238 data bytes, so only a raw record of 239-240 B comes back cut.
      await this.block(this.scaled(62 + 4), 'reading NFC')
      const r = this.nfc
      if (!r || r.data.length === 0 || nfcRecordLen(r.rec, r.data.length) > NFC_RECORD_MAX) { nack(0x02); return }
      const out = r.data.subarray(0, NFC_REPLY_MAX)
      this.send(c, [0x00, 0x83, 0x80, r.rec, out.length >> 8, out.length & 0xff, ...out])
      return
    }
    if (sub === 0x01) {
      if (p.length < 4) { nack(0x01); return }
      const rec = p[1], len = (p[2] << 8) | p[3]
      if (len + 4 > p.length) { nack(0x01); return }
      if (rec > 4) { nack(0x05); return }
      // Refused before the chip is touched, with the code a chunked START gets.
      if (nfcRecordLen(rec, len) > NFC_RECORD_MAX) { nack(0x06); return }
      // A record the builder can't make touches nothing either: a rename's
      // relink still stands.
      if (!nfcBuildable(rec, p.subarray(4, 4 + len))) { nack(0x03); return }
      await commit(rec, p.subarray(4, 4 + len))
      this.send(c, [0x00, 0x83, 0x81])
      return
    }
    if (sub === 0x10) {
      if (p.length < 4) { nack(0x01); return }
      const rec = p[1], total = (p[2] << 8) | p[3]
      if (rec > 4) { nack(0x05); return }
      // Refused at START, before any data, when the record could not fit.
      if (total === 0 || total > NFC_RECORD_MAX || nfcRecordLen(rec, total) > NFC_RECORD_MAX) { nack(0x06); return }
      this.nfcChunk = { rec, total, buf: [], conn: c.handle }
      this.send(c, [0x00, 0x83, 0x82])
      return
    }
    if (sub === 0x11) {
      const s = this.nfcChunk
      if (!s || s.conn !== c.handle) { nack(0x07); return }
      if (p.length < 2) { nack(0x01); return }
      if (s.buf.length + p.length - 1 > s.total) { this.nfcChunk = null; nack(0x08); return }
      s.buf.push(...p.subarray(1))
      this.send(c, [0x00, 0x83, 0x82])
      return
    }
    if (sub === 0x12) {
      const s = this.nfcChunk
      if (!s || s.conn !== c.handle) { nack(0x07); return }
      if (s.buf.length !== s.total) { nack(0x09); return }
      this.nfcChunk = null
      const data = Uint8Array.from(s.buf)
      if (!nfcBuildable(s.rec, data)) { nack(0x03); return }
      await commit(s.rec, data)
      this.send(c, [0x00, 0x83, 0x81])
      return
    }
    nack(0x04)
  }

  // ---------------------------------------------------------- direct write
  private async dwStart(c: Conn, p: Uint8Array) {
    if (p.length >= 4) {
      // Compressed start: only the size check is simulated; the app never sends it.
      this.dw = null
      this.log('[SIM] compressed direct-write start is not simulated')
      this.send(c, [0xff, 0x70])
      return
    }
    this.dw = null
    this.panelFailed = false                   // direct_write_start: a new attempt
    // opendisplay_display_direct_write_start: setPanelType fails without a driver.
    if (!this.geo.driver) { this.log('[OD] dw start err setPanelType: no driver for the panel'); this.changed(); this.send(c, [0xff, 0x70]); return }
    await this.block(this.scaled(150), 'panel init')
    this.dw = { buf: new Uint8Array(this.geo.frameBytes), written: 0 }
    this.changed()
    this.send(c, [0x00, 0x70])
  }

  private dwData(c: Conn, p: Uint8Array) {
    const d = this.dw
    if (!d || p.length === 0) { this.send(c, [0xff, 0x71]); return }
    const n = Math.min(p.length, d.buf.length - d.written)
    if (n > 0) { d.buf.set(p.subarray(0, n), d.written); d.written += n }
    this.send(c, [0x00, 0x71])
  }

  private async dwEnd(c: Conn) {
    const d = this.dw
    if (!d || d.written < d.buf.length) { this.send(c, [0xff, 0x72]); return }
    const fail = this.settings.failNextRefresh
    if (fail) this.settings = { ...this.settings, failNextRefresh: false }
    this.log('[OD] direct write: refreshing')
    // The phone's picture replaces the slot on screen: no current slot, and no
    // live refresh may paint over it.
    this.cur = 0xff
    this.batt.glass = false
    this.disarmLive()
    // One whose refresh fails leaves stealthScreenWord as it was: the glass
    // is unknown then.
    await this.refreshPanel(d.buf, 73_000, fail ? null : false)
    // The refresh timed out: s_panel_failed, which INFO reports (its diag
    // bit0) and holds the timed paints for until a paint by hand works.
    if (fail) this.panelFailed = true
    this.dw = null
    // birb_gallery_on_direct_write: the phone's picture ends a return.
    if (this.returnPending()) { this.backEnd(); this.armCycle() }
    this.changed()
    this.send(c, [0x00, 0x72])
    this.send(c, [0x00, fail ? 0x74 : 0x73])
  }

  // ---------------------------------------------------------------- gallery
  private galleryBusy() { return this.galBusy || this.dw !== null }
  private validMask() { return this.slots.reduce((m, s, i) => (s ? m | (1 << i) : m), 0) }

  /** The next stored slot after `from`, wrapping; with `cycle` only
   *  one in auto-cycle. 0xFF: none. */
  private nextSlot(from: number, cycle: boolean): number {
    for (let k = 1; k <= this.slotCount; k++) {
      const i = (from + k) % this.slotCount
      if (this.slots[i] && !(cycle && this.optOut(i))) return i
    }
    return 0xff
  }

  private request(slot: number): boolean {
    this.jumpFrom = 0xff                       // SHOW, the hold and a press all come here; a press's jump says so after
    if (this.validMask() === 0) return false
    if (slot === REQ_NEXT) {
      const n = this.nextSlot(this.cur === 0xff ? this.slotCount - 1 : this.cur, false)
      if (n === 0xff) return false
      this.pending = n
      return true
    }
    if (slot >= this.slotCount || !this.slots[slot]) return false
    this.pending = slot
    return true
  }

  private async gallery(c: Conn, p: Uint8Array) {
    const nack = (err: number, sub: number) => this.send(c, [0xff, 0x78, err, sub])
    if (p.length === 0) { nack(0x00, 0xff); return }
    const sub = p[0]
    // birb_gallery_command: with the gallery off, what needs the NOR answers E_FLASH.
    if (!this.sgeo.ready && NOR_SUBS.has(sub)) { nack(E.FLASH, sub); return }
    switch (sub) {
      case GAL.INFO: {
        // flags bit5: an owner-chosen name; bit6: the owner's link closes on
        // idleness (always set).
        const flags = (this.sgeo.ready ? 1 : 0) | 2 | (this.ws ? 4 : 0) | (this.galleryBusy() ? 8 : 0) | (this.clock ? 0x10 : 0)
          | (this.customName !== null ? 0x20 : 0) | 0x40 | (this.haOn() ? 0x80 : 0)
        const m = this.validMask()
        const tz = this.clock?.tz ?? 0
        const period = this.live && this.live.slot === this.cur ? this.live.period : 0
        const nm = te.encode(this.name)
        // After the name: the panel's native raster (0 x 0 without a driver)
        // and its ink order -- both Solum panels take them as drawn -- then
        // the Home Assistant slot.
        const d = this.geo.driver
        const panel = [...u16le(d?.nativeWidth ?? 0), ...u16le(d?.nativeHeight ?? 0), 0, this.haSlot]
        // Then the features (bit0 Home Assistant, bit1 an issuer built in,
        // bit2 certified, bit3 Smart Power, bit4 slot options, bit6 come-back,
        // bit7 diagnostics), Met's flags (bit0 on, bit1 sending, bit2 the log,
        // bit3 can't meet, bit4 Auto) and the seq the next log entry gets.
        panel.push(0x01 | (this.metIssuer ? 0x02 : 0) | (this.metCertified ? 0x04 : 0) | 0x08 | 0x10 | 0x40 | 0x80,
          (this.metSet.on ? 0x01 : 0) | (this.metSendingNow() ? 0x02 : 0) | (this.metUnitCount ? 0x04 : 0) | (this.metCantMeet() ? 0x08 : 0)
            | (this.autoOn() ? 0x10 : 0),
          ...u32le(this.metNext))
        // Then the power flags, the sleep timeout, the auto-cycle limit and
        // the minutes left of it -- 51 + name bytes.
        panel.push(this.pwrFlags(), ...u16le(this.pwr.sleepMin), ...u16le(this.pwr.cycleH), ...u16le(this.cycleLeftMin()))
        // Then the options byte, the slot that comes back (0xFF none counting
        // down) and the minutes until it does -- 55 + name bytes.
        panel.push(this.optsFlags(), this.backSlot, ...u16le(this.backLeftMin()))
        // Then this boot's reset cause, the boots since a power-on, the
        // seconds since this boot, the diag flags (bit0: the last paint
        // failed; bit1: the cells low) and the last paint's lowest reading --
        // 70 + name bytes.
        const b = this.bootDiag
        panel.push(...u32le(b?.cause ?? 0), ...u32le(b?.n ?? 0), ...u32le(Math.floor(this.upExact())),
          (this.panelFailed ? 0x01 : 0x00) | (this.batt.low ? 0x02 : 0x00), ...u16le(this.batt.paintMv))
        this.send(c, [0x00, 0x78, 0x00, GAL_REV, flags, this.slotCount, this.sgeo.stride / 1024, ...u32le(this.geo.frameBytes),
          this.cur, m & 0xff, m >> 8, ...this.jedec,
          ...u32le(this.utcNow()), tz & 0xff, (tz >> 8) & 0xff, period & 0xff, period >> 8, this.orient ?? ORIENT_NONE,
          this.cycleMin & 0xff, this.cycleMin >> 8,
          (this.uid >> 16) & 0xff, (this.uid >> 8) & 0xff, this.uid & 0xff, nm.length, ...nm, ...panel])
        return
      }
      case GAL.LIST: {
        if (p.length < 2) { nack(E.LEN, 0x01); return }
        const i = p[1]
        if (i >= this.slotCount) { this.send(c, [0x00, 0x78, 0x01, 0xff]); return }
        const s = this.slots[i]
        if (!s) { this.send(c, [0x00, 0x78, 0x01, i, 0x00, ...new Array(10).fill(0)]); return }
        // Whole, as stored; a link over 80 B reads as none (its header flag
        // stays set).
        const url = s.url.length <= URL_MAX ? s.url : new Uint8Array(0)
        const hflags = 0x01 | (s.url.length ? 0x02 : 0) | (s.live ? 0x04 : 0)
        this.send(c, [0x00, 0x78, 0x01, i, 0x01, ...u32le(s.crc), ...u32le(s.seq ?? 1), hflags, url.length, ...url])
        return
      }
      case GAL.WRITE_START: {
        if (p.length < 10) { nack(E.LEN, sub); return }
        if (this.galleryBusy()) { nack(E.BUSY, sub); return }
        const slot = p[1]
        if (slot >= this.slotCount) { nack(E.SLOT, sub); return }
        const len = rd32le(p, 2)
        if (len !== this.geo.frameBytes) { nack(E.LEN, sub); return }
        // Checked before anything is armed: a refused start opens no session
        // and leaves the slot as it was.
        const url = p.subarray(10)
        if (url.length > URL_MAX) { nack(E.LEN, sub); return }
        // Read before the erase, as the firmware does: 1 over an empty slot, old + 1 over a picture.
        const seq = ((this.slots[slot]?.seq ?? (this.slots[slot] ? 1 : 0)) + 1) >>> 0 || 1
        this.slots[slot] = null                   // header unit erased (layout too): LIST shows it empty now
        this.clobberSlot(slot)                    // and its frame's units as they're written
        await this.block(this.scaled(45), 'erasing flash')
        this.ws = { slot, len, crc: rd32le(p, 6), url: url.slice(), buf: new Uint8Array(len), received: 0, conn: c.handle, seq, ...liveBuf() }
        this.changed()
        this.send(c, [0x00, 0x78, 0x02])
        return
      }
      case GAL.WRITE_DATA: {
        const w = this.ws
        if (!w || w.conn !== c.handle) { nack(E.SESSION, sub); return }
        const data = p.subarray(1)
        const programmed = Math.floor(w.received / 256) * 256
        if (data.length === 0 || programmed + data.length > w.len) { nack(E.LEN, sub); return }
        const room = w.len - w.received
        w.buf.set(data.subarray(0, Math.max(0, Math.min(room, data.length))), w.received)
        w.received += data.length
        // The ack carries bytes PROGRAMMED (whole 256-byte pages), not received.
        this.send(c, [0x00, 0x78, 0x03, ...u32le(Math.floor(Math.min(w.received, w.len) / 256) * 256)])
        return
      }
      case GAL.WRITE_END: {
        const w = this.ws
        if (!w || w.conn !== c.handle) { nack(E.SESSION, sub); return }
        this.ws = null
        await this.block(this.scaled(300), 'verifying flash')
        if (w.received !== w.len) { this.changed(); nack(E.PROGRAM, sub); return }
        const got = crc32(w.buf)
        if (got !== w.crc) { this.changed(); nack(E.CRC, sub); return }
        let live: Uint8Array | null = null
        if (w.liveLen > 0) {
          live = w.live.slice(0, w.liveLen)
          const bad = validateLayout(live, LIVE.widest)
          if (bad) { this.log(`[BIRB][LIVE] layout refused: ${bad}`); this.changed(); nack(E.LEN, sub); return }
        }
        this.slots[w.slot] = { frame: w.buf, crc: got, url: w.url, live, seq: w.seq, w: this.geo.w, h: this.geo.h, stride: this.sgeo.stride }
        this.log(`[BIRB][GAL] slot ${w.slot} stored crc=${got.toString(16)}${w.url.length ? ` url=${td.decode(w.url)}` : ''}${live ? ` live=${live.length}B` : ''}`)
        this.changed()
        this.send(c, [0x00, 0x78, 0x04, ...u32le(got)])
        return
      }
      case GAL.SHOW: {
        if (p.length < 2) { nack(E.LEN, sub); return }
        if (this.galleryBusy()) { nack(E.BUSY, sub); return }
        if (!this.request(p[1])) { nack(E.EMPTY, sub); return }
        this.send(c, [0x00, 0x78, 0x05, p[1]])
        return                                  // the repaint runs in process(), after this
      }
      case GAL.ERASE: {
        if (p.length < 2) { nack(E.LEN, sub); return }
        if (this.galleryBusy() || this.ws) { nack(E.BUSY, sub); return }
        const slot = p[1]
        if (slot >= this.slotCount) { nack(E.SLOT, sub); return }
        await this.block(this.scaled(45), 'erasing flash')
        this.slots[slot] = null
        this.clobberHeader(slot)
        this.log(`[BIRB][GAL] slot ${slot} erased`)
        await this.optsClearSlot(slot)          // Its options back to the default
        this.backDrop(slot)                     // The slot that would come back is gone
        this.changed()
        this.send(c, [0x00, 0x78, 0x06, slot])
        return
      }
      case GAL.WRITE_LIVE: {
        const w = this.ws
        if (!w || w.conn !== c.handle) { nack(E.SESSION, sub); return }
        if (p.length < 2) { nack(E.LEN, sub); return }
        const off = p[1], data = p.subarray(2)
        if (off !== w.liveLen || w.liveLen + data.length > LIVE_MAX) { nack(E.LEN, sub); return }
        w.live.set(data, off)
        w.liveLen += data.length
        this.send(c, [0x00, 0x78, 0x07, w.liveLen & 0xff, w.liveLen >> 8])
        return
      }
      case GAL.TIME: {
        if (p.length >= 7) {
          const utc = rd32le(p, 1)
          const tz = ((p[5] | (p[6] << 8)) << 16) >> 16
          if (utc < TIME_MIN_UTC || tz < -TZ_MAX || tz > TZ_MAX) { nack(E.LEN, sub); return }
          this.clock = { base: utc, at: Date.now(), tz }
          if (this.live && this.live.period > 0 && !this.live.pending) this.armLive(this.live.slot, this.live.key, this.live.period)
          this.log(`[BIRB][CLOCK] set ${new Date(utc * 1000).toISOString().slice(0, 19)}Z, UTC${tz < 0 ? '-' : '+'}${Math.abs(tz)} min`)
          this.changed()
        } else if (p.length !== 1) { nack(E.LEN, sub); return }
        const tz = this.clock?.tz ?? 0
        this.send(c, [0x00, 0x78, 0x08, this.clock ? 1 : 0, ...u32le(this.utcNow()), tz & 0xff, (tz >> 8) & 0xff])
        return
      }
      case GAL.READ_LIVE: {
        if (p.length < 3) { nack(E.LEN, sub); return }
        const slot = p[1], off = p[2]
        if (slot >= this.slotCount) { nack(E.SLOT, sub); return }
        const b = this.slots[slot]?.live ?? new Uint8Array(0)
        const part = off < b.length ? b.subarray(off, off + READ_LIVE_MAX) : new Uint8Array(0)
        this.send(c, [0x00, 0x78, 0x09, slot, off, b.length & 0xff, b.length >> 8, ...part])
        return
      }
      case GAL.READ_SLOT: {
        // [16][slot][off:u32LE]: the frame as stored, from off (0.53).
        if (p.length !== 6) { nack(E.LEN, sub); return }
        const slot = p[1], off = (p[2] | (p[3] << 8) | (p[4] << 16) | (p[5] << 24)) >>> 0
        if (slot >= this.slotCount) { nack(E.SLOT, sub); return }
        const f = this.slots[slot]?.frame ?? new Uint8Array(0)
        const part = off < f.length ? f.subarray(off, off + READ_SLOT_MAX) : new Uint8Array(0)
        this.send(c, [0x00, 0x78, 0x16, slot, ...u32le(off), ...u32le(f.length), ...part])
        return
      }
      case GAL.ORIENT: {
        // NVM3, not the gallery flash: never E_FLASH or E_BUSY. Written only
        // when the value changes (flash wear); FF deletes the object.
        if (p.length !== 2) { nack(E.LEN, sub); return }
        const rot = p[1]
        if (rot > 3 && rot !== ORIENT_NONE) { nack(E.VALUE, sub); return }
        const next = rot === ORIENT_NONE ? null : rot
        if (next !== this.orient) {
          await this.block(this.scaled(20), 'writing NVM3')
          this.orient = next
          this.log(next === null ? '[BIRB][ORIENT] forgotten' : `[BIRB][ORIENT] stored rot ${next}`)
          this.changed()
        }
        this.send(c, [0x00, 0x78, 0x0a, this.orient ?? ORIENT_NONE])
        return
      }
      case GAL.CYCLE: {
        // [0C][minutes LE]: 0 = off, else 5..1440. NVM3: no NOR needed. Also
        // [0C][minutes][stop_h LE] -- 0 no time limit, 1..168 hours from now,
        // FFFF the limit as it is -- and the 3-byte form clears a limit;
        // minutes 0 clears one too.
        if (p.length !== 3 && p.length !== 5) { nack(E.LEN, sub); return }
        const m = p[1] | (p[2] << 8)
        if (m !== 0 && (m < 5 || m > 1440)) { nack(E.VALUE, sub); return }
        const stop = p.length === 5 ? p[3] | (p[4] << 8) : 0
        if (stop > PWR.stopMax && stop !== 0xffff) { nack(E.VALUE, sub); return }
        const changed = m !== this.cycleMin
        if (changed) {
          await this.block(this.scaled(20), 'writing NVM3')
          this.cycleMin = m
          this.log(`[BIRB][PREFS] auto-cycle ${m} min (0 = off)`)
        }
        // Only a new period starts the countdown again (a limit alone doesn't).
        if (changed) this.armCycle()
        const was = this.pwr
        const keep = stop === 0xffff && m !== 0
        const next: SimPower = keep ? { ...was, cycleMin: was.cycleH ? m : was.cycleMin }
          : m === 0 || stop === 0 ? { ...was, cycleMin: m, cycleH: 0, cycleUntil: 0 }
            : { ...was, cycleMin: m, cycleH: stop, cycleUntil: Date.now() + stop * 60 * this.settings.liveMinuteMs }
        if (JSON.stringify(next) !== JSON.stringify(was)) {
          if (!changed) await this.block(this.scaled(20), 'writing NVM3')
          this.pwr = next
          if (next.cycleH !== was.cycleH || next.cycleUntil !== was.cycleUntil) {
            this.log(next.cycleH ? `[BIRB][PREFS] auto-cycle stops in ${next.cycleH} h` : '[BIRB][PREFS] auto-cycle: no time limit')
          }
        }
        this.armPower()
        const h = this.pwr.cycleH
        this.send(c, [0x00, 0x78, 0x0c, m & 0xff, m >> 8, ...u16le(h), ...u16le(this.cycleLeftMin())])
        this.changed()
        return
      }
      case GAL.POWER: {
        // Smart Power: [13] read, [13][flags][sleep_min LE] set --
        // bit0 on, bit2 Sleep now (needs it on, Home Assistant access off
        // and no auto-cycle time limit running); any other bit, or a timeout
        // outside 5..10080, E_VALUE. NVM3: no NOR needed. Reply
        // [13][flags][sleep_min].
        if (p.length !== 1) {
          if (p.length !== 4) { nack(E.LEN, sub); return }
          const f = p[1], sm = p[2] | (p[3] << 8)
          if ((f & ~(PWR.on | PWR.sleepNow)) !== 0 || sm < PWR.sleepMin || sm > PWR.sleepMax
            || ((f & PWR.sleepNow) !== 0 && ((f & PWR.on) === 0 || this.haOn() || this.limitRunning()))) { nack(E.VALUE, sub); return }
          const flags = (this.pwr.flags & ~PWR.on) | (f & PWR.on)
          if (flags !== this.pwr.flags || sm !== this.pwr.sleepMin) {
            await this.block(this.scaled(20), 'writing NVM3')
            this.pwr = { ...this.pwr, flags, sleepMin: sm }
            this.log(`[BIRB][PWR] Smart Power ${f & PWR.on ? `on: rests after ${sm} min without use` : 'off'}`)
          }
          if (f & PWR.sleepNow) {
            this.sleepReq = true
            this.sleepLink = true
            this.attended = false
            this.log('[BIRB][PWR] sleep now: rests once this link closes')
          } else {
            this.pwrActivity()                  // the new timeout applies at once
          }
          this.armPower()
          this.changed()
        }
        this.send(c, [0x00, 0x78, GAL.POWER, this.pwrFlags(), ...u16le(this.pwr.sleepMin)])
        return
      }
      case GAL.PASS_LED: {
        // Pass's LED flash (birb_meet_command): [14] read, [14][flags]
        // [colour] set -- flags bit0 on, any other bit E_VALUE; colour 0 (no
        // light) E_VALUE; any other length E_LEN. NVM3: no NOR needed, written
        // only on a change. Reply [14][flags][colour]; a set with the flash on
        // then shows the colour once, unless an LED pattern is running.
        let preview = false
        if (p.length !== 1) {
          if (p.length !== 3) { nack(E.LEN, sub); return }
          const f = p[1], colour = p[2]
          if ((f & ~PASS_LED_ON) !== 0 || colour === 0) { nack(E.VALUE, sub); return }
          const cur = this.passLedNow()
          if (f !== cur.flags || colour !== cur.colour) {
            await this.block(this.scaled(20), 'writing NVM3')
            this.passLed = { flags: f, colour }
            this.log(`[BIRB][MET] pass flash ${f & PASS_LED_ON ? `on, colour ${hex2(colour)}` : 'off'}`)
            this.changed()
          }
          preview = (f & PASS_LED_ON) !== 0
        }
        const now = this.passLedNow()
        this.send(c, [0x00, 0x78, GAL.PASS_LED, now.flags, now.colour])
        if (preview) await this.passFlash('preview')
        return
      }
      case GAL.HA: {
        // [0E] read, [0E][01] on, [0E][00] off, [0E][01][opts] on with its
        // options.
        const opts = p.length === 3 && p[1] === 1 && (p[2] & ~HA_OPT_BUTTON) === 0 ? p[2] : null
        if (p.length > 3 || (p.length === 3 && opts === null) || (p.length >= 2 && p[1] > 1)) { nack(E.VALUE, sub); return }
        if (p.length >= 2 && p[1] === 1) {
          if (!this.haKey) {
            this.haKey = crypto.getRandomValues(new Uint8Array(16))
            this.log('[BIRB][HA] on')
          }
          if (opts !== null && opts !== this.haOptsNow()) {
            await this.block(this.scaled(20), 'writing NVM3')
            this.haOpts = opts === 0 ? null : [opts, this.haKey![0], this.haKey![1]]
          }
          if (p.length === 2) this.haDue = true   // the button's 3-byte form opens no window
        } else if (p.length === 2) {
          if (this.galleryBusy() || this.ws) { nack(E.BUSY, sub); return }
          await this.block(this.scaled(45), 'erasing flash')
          if (this.sgeo.ready) {
            this.slots[this.haSlot] = null; this.clobberHeader(this.haSlot)
            await this.optsClearSlot(this.haSlot); this.backDrop(this.haSlot)
          }
          if (this.cur === this.haSlot) this.cur = 0xff
          this.haKey = null
          this.haOpts = null                    // the key, then its options
          this.haWindowEnd()
          this.log('[BIRB][HA] off')
        }
        const k = this.haKey
        this.send(c, [0x00, 0x78, GAL.HA, k ? 1 : 0, this.haSlot, ...(k ?? []), ...(k ? [this.haOptsNow()] : [])])
        this.changed()
        return
      }
      case GAL.MET: case GAL.MET_READ: case GAL.MET_CLEAR: case GAL.MET_KEY: {
        // Met (live-spec 2.20).
        await this.metCmd(c, p)
        return
      }
      case GAL.OPTS: {
        // The setup lock and slot options (live-spec 2.22): [15] read,
        // [15][FF][flags] the lock, [15][slot][sflags][press][tap][time LE]
        // [back LE] one slot's, 9 bytes. NVM3: no NOR needed, never E_FLASH
        // or E_BUSY; written only on a change, deleted when all is back to the
        // default. Every form answers the whole table, then every slot's back.
        const count = this.slotCount
        const setLen = 9
        if (p.length !== 1 && !(p.length === 3 && p[1] === 0xff) && p.length !== setLen) { nack(E.LEN, sub); return }
        const next = this.opts.slice()
        const slot = p.length === setLen ? p[1] : -1
        if (p.length === 3) {
          if ((p[2] & ~OPT.hide) !== 0) { nack(E.VALUE, sub); return }
          next[1] = p[2]
        } else if (p.length === setLen) {
          if (slot >= count) { nack(E.SLOT, sub); return }
          const sf = p[2], press = p[3], tap = p[4], t = p[5] | (p[6] << 8), b = p[7] | (p[8] << 8)
          const target = (x: number) => x < count && x !== slot
          const out = (sf & OPT.out) !== 0
          if ((sf & ~OPT.out) !== 0 || (press !== OPT.next && !target(press)) || (tap < OPT.tapNext && !target(tap))
            || t > OPT.timeMax || (!out && t > 0 && t < OPT.cycleMin)
            || (out && t !== 0) || b > OPT.timeMax || (b !== 0 && press === OPT.next)) { nack(E.VALUE, sub); return }
          next.set([sf, press, tap, t & 0xff, t >> 8], 2 + 5 * slot)
          next.set([b & 0xff, b >> 8], OPT.back + 2 * slot)
        }
        if (await this.optsStore(next)) {
          const b = slot >= 0 ? this.optBack(slot) : 0
          this.log(slot < 0 ? `[BIRB][PREFS] three presses: the setup screen ${(next[1] & OPT.hide) !== 0 ? 'hidden' : 'shown'}`
            : `[BIRB][PREFS] slot ${slot}: ${this.optOut(slot) ? 'left out of auto-cycle' : 'in auto-cycle'}, a press to ${
              this.optPress(slot) === OPT.next ? 'the next' : `slot ${this.optPress(slot)}`}${b ? ` (back after ${b} min)` : ''}, ${this.optTime(slot)} min`)
        }
        // A set never touches a pending return (it applies from the next
        // press); the slot on screen's countdown again from now, which waits
        // while a return is pending (armCycle).
        if (slot >= 0 && slot === this.cur) this.armCycle()
        this.changed()
        const o = this.opts
        this.send(c, [0x00, 0x78, GAL.OPTS, o[1], count, ...o.subarray(2, 2 + 5 * count), ...o.subarray(OPT.back, OPT.back + 2 * count)])
        return
      }
      case GAL.NAME: {
        // [0D] read, [0D][len][name] set, [0D][00] back to the default. NVM3,
        // not the gallery flash: works without the NOR. Written only when the
        // value changes; the reset deletes the object.
        let next: string | null = this.customName
        if (p.length === 2 && p[1] === 0) {
          next = null
        } else if (p.length !== 1) {
          const n = p[1]
          if (n < 1 || n > NAME_MAX || p.length !== 2 + n) { nack(E.LEN, sub); return }
          const b = p.subarray(2)
          if (!nameBytesOk(b)) { nack(E.VALUE, sub); return }
          const asked = td.decode(b)
          // Its own default, in any case, is the reset; any other reserved name is refused.
          if (asked.toUpperCase() === this.defaultName.toUpperCase()) next = null
          else if (nameReserved(asked)) { nack(E.VALUE, sub); return }
          else next = asked
        }
        if (next !== this.customName) {
          await this.block(this.scaled(20), 'writing NVM3')
          this.customName = next
          this.log(next === null ? `[BIRB][NAME] back to ${this.defaultName}` : `[BIRB][NAME] stored ${next}`)
          // The GAP name and the scan response change at once; nobody hears
          // the advert until the phone lets go.
          this.log(`[OD] GAP name: ${this.name}`)
          // The boot screen keeps the old name until it is drawn again; the
          // NFC chip, if it holds the boot link, is rewritten once the phone
          // has gone.
          if (this.nfcBootLink) this.relinkDue = true
          this.changed()
        }
        const nm = te.encode(this.name)
        this.send(c, [0x00, 0x78, 0x0d, this.customName !== null ? 1 : 0, nm.length, ...nm])
        return
      }
      case GAL.FACTORY_RESET: {
        // [0B]['W']['I']['P']['E'], owner's PIN (gated above). Works without
        // the NOR, like the firmware: the wipe skips what isn't there.
        if (p.length !== 5) { nack(E.LEN, sub); return }
        if (td.decode(p.subarray(1)) !== 'WIPE') { nack(E.VALUE, sub); return }
        if (this.galleryBusy() || this.ws) { nack(E.BUSY, sub); return }
        this.send(c, [0x00, 0x78, 0x0b])
        this.log('[BIRB] factory reset: wiping once the link is closed')
        const gen = this.generation
        setTimeout(() => { if (gen === this.generation) this.factoryWipe() }, this.scaled(300))
        return
      }
      default: nack(E.SUB, sub)
    }
  }

  private async showSlot(n: number) {
    const s = this.slots[n]
    // show_slot: connectable advertising paused from the header check
    // to the end of the refresh, whoever asked for the paint; a phone already
    // connected keeps its link. The NFC write after it advertises again.
    this.pauseForPaint(true)
    try {
      await this.block(this.scaled(265), 'checking slot')
      if (!s || crc32(s.frame) !== s.crc) { this.log(`[BIRB][GAL] slot ${n} header/CRC invalid; refusing to paint`); return }
      await this.block(this.scaled(265), 'streaming slot')
      // A live slot: its boxes are drawn over the frame as it streams, and the
      // refresh timer is armed with what was drawn. With the cells low, the
      // low-battery icon on top.
      const r = this.readings(), clk = this.clockNow(), icon = this.iconRot(s)
      const arm: LiveArm | null = s.live
        ? { slot: n, key: liveKey(s.crc, s.live, liveStrings(s.live, r, clk), icon), period: layoutPeriod(s.live), due: null, pending: false }
        : null
      let out = s.live ? renderLive(s.frame, s.live, r, clk, this.geo.driver ?? this.geo.glass) : s.frame
      if (icon !== null) out = paintLowBattery(out === s.frame ? s.frame.slice() : out, icon, this.geo.driver!)
      // A link over the limit reads as none: the chip is left as it is.
      const link = s.url.length > 0 && s.url.length <= URL_MAX
      const mine = { cur: n, nfc: link ? { rec: 1, data: s.url.slice() } : undefined, live: arm }
      this.commit = mine
      try {
        await this.refreshPanel(out, 73_000)
        this.batt.glass = icon !== null
        if (icon !== null) this.battShown()
        this.cur = n
        if (arm) this.armLive(n, arm.key, arm.period)
        else this.disarmLive()
        this.log(`[BIRB][GAL] showing slot ${n}${arm ? ` (live: ${arm.period ? `every ${arm.period} min` : 'on show only'})` : ''}`)
        this.pauseForPaint(false)
        if (link) {
          await this.block(this.scaled(100), 'writing NFC')
          this.nfc = { rec: 1, data: s.url.slice() }
          this.nfcBootLink = false
          this.relinkDue = false
        }
      } finally {
        if (this.commit === mine) this.commit = null
      }
    } finally {
      this.pauseForPaint(false)
    }
    this.changed()
  }

  /** opendisplay_ble_adv_pause around a paint the timed flags don't cover:
   *  every paint pauses connectable advertising. In stealth there is nothing
   *  to pause (and never a phone to back off for). */
  private pauseForPaint(on: boolean) {
    if (this.paintPaused === on || (on && this.stealth)) return
    this.paintPaused = on
    if (on) this.metCutWindow()                // birb_meet_pause: no listening across a paint
    this.changed()
  }

  /** birb_gallery_process: settle a gesture, then run a queued repaint. */
  private async process() {
    await this.settle()
    if (this.pending === REQ_NONE || this.galBusy) { this.liveKick(); return }
    const n = this.pending
    this.pending = REQ_NONE
    this.galBusy = true
    this.inputBlocked = true
    const prev = this.cur
    await this.showSlot(n)
    this.unblockAndDrain()
    this.galBusy = false
    // A press's jump from a slot with a come-back time arms the return to it,
    // counted from the end of this paint; any other show by hand ends a
    // pending return, and the countdown starts again for what it showed. A
    // show that failed changes nothing.
    const from = this.jumpFrom
    this.jumpFrom = 0xff
    if (this.cur === n) {
      this.backEnd()
      if (from !== 0xff && from === prev && this.optBack(from) !== 0) this.backArmFrom(from)
      else this.armCycle()
    } else if (this.backSlot === 0xff) this.armCycle()
    this.changed()
    this.liveKick()
  }

  // ------------------------------------------------------------ auto-cycle
  /** (Re)start the countdown; a tag minute is settings.liveMinuteMs of real
   *  time. A slot in auto-cycle with a time of its own stays that long (the
   *  shared period after any other, the boot screen or a phone's picture);
   *  and while a return is pending it has the timer: the cycle waits for it
   *  (a period changed meanwhile applies from the return). A slot left out
   *  of auto-cycle on screen (by hand, or by a return) stops it until the
   *  next show. */
  private armCycle() {
    if (this.returnPending()) return
    if (this.cycleTimer) { clearTimeout(this.cycleTimer); this.cycleTimer = null }
    this.cycleDue = false
    this.cycleAt = null
    if (!this.cycleMin) return
    if (this.cur < this.slotCount && this.optOut(this.cur)) return
    const own = this.cur < this.slotCount && !this.optOut(this.cur) ? this.optTime(this.cur) : 0
    this.cycleTimerFor((own || this.cycleMin) * this.settings.liveMinuteMs)
  }

  /** The auto-cycle timer, `ms` from now (at `at`): due then, and a main-loop pass. */
  private cycleTimerFor(ms: number, at = Date.now() + ms) {
    this.cycleAt = at
    this.cycleTimer = setTimeout(() => {
      this.cycleTimer = null
      this.cycleDue = true
      this.cycleAt = null
      this.changed()
      this.liveKick()
    }, ms)
  }

  /** A due step waits like a live refresh (the double press's minute too) --
   *  and while a random PIN (a new tag's or a factory reset's) is on the
   *  glass, while it rests, or nobody used it lately unless the cycle has a
   *  time limit. A return waits for less (backHeld). */
  private cycleHeld(): boolean {
    if (this.paintLatched()) return true             // the last paint failed -- due, and waiting for one by hand
    if (this.backSlot !== 0xff) return this.backHeld()
    return this.liveHeld() || this.wakeHeld() || this.mustChange() || this.powerHeld('cycle')
  }

  /** What holds a due return (back_go): gallery work, a settling gesture,
   *  the double press's minute with no phone connected, and a link until it
   *  is quiet (linkWait). Not rest, nobody using the tag, a random PIN or
   *  stealth. */
  private backHeld(): boolean { return this.backHeldBesidesLink() || this.linkWait() > 0 }
  private backHeldBesidesLink(): boolean {
    return (this.phase !== 'advertising' && this.phase !== 'connected') || this.galleryBusy() || this.ws !== null
      || this.inputBlocked || this.busyLabel !== null || this.pending !== REQ_NONE || this.taps > 0 || this.btnDown || this.longReq
      || (this.wakeHeld() && !this.conn)
  }
  /** opendisplay_ble_link_wait_ms: 0 with no link; Infinity for a link
   *  not unlocked on the owner's PIN; else how long until the owner's link
   *  has been quiet for settings.quietMs (0: it has). */
  private linkWait(): number {
    if (!this.conn) return 0
    if (!this.connOwner) return Infinity
    return Math.max(0, this.settings.quietMs - (now() - this.activeAt))
  }
  /** back_go's recheck: a due return held only by the owner's link
   *  not yet quiet -- the timer again for the rest of the quiet, so the
   *  return comes then with no other event to wake the loop. */
  private backRecheck() {
    if (this.backSlot === 0xff || !this.cycleDue || this.backHeldBesidesLink()) return
    const w = this.linkWait()
    if (w <= 0 || !Number.isFinite(w)) return
    if (this.cycleTimer) { clearTimeout(this.cycleTimer); this.cycleTimer = null }
    this.cycleDue = false
    this.cycleTimerFor(Math.ceil(w))
  }

  /** A due step: the next stored slot in auto-cycle (one already up:
   *  nothing). With a return pending, the slot that comes back instead, and
   *  the countdown from there -- that slot's own time or the period -- so a
   *  rotation picks up where it left off. At rest it paints with nothing to
   *  back off for, and wakes nothing. */
  private cycleKick() {
    if (!this.cycleDue || this.cycleQueued) return
    if (this.cycleHeld()) { this.backRecheck(); return }
    this.cycleQueued = true
    this.run('auto-cycle', async () => {
      this.cycleQueued = false
      if (!this.cycleDue) return
      if (this.cycleHeld()) { this.backRecheck(); return }
      this.cycleDue = false
      const back = this.returnPending()
      const n = !this.sgeo.ready ? 0xff
        : back ? (this.backSlot < this.slotCount && this.slots[this.backSlot] ? this.backSlot : 0xff)
          : this.nextSlot(this.cur === 0xff ? this.slotCount - 1 : this.cur, true)
      if (n !== 0xff && n !== this.cur) {
        // Like a live refresh: connectable advertising paused while it paints.
        // A return paints at rest too, waking nothing -- and over the owner's
        // quiet link, which it never backs off for.
        if (!back) this.log(`[BIRB][GAL] auto-cycle: slot ${n}`)
        this.galBusy = true
        this.inputBlocked = true
        this.cycleRepainting = !(back && (this.resting || this.conn !== null))
        this.metCutWindow()
        try { await this.showSlot(n) } finally { this.cycleRepainting = false }
        this.unblockAndDrain()
        this.galBusy = false
      }
      // A return ends here, painted or not: a panel that failed is tried
      // twice more at most, and a slot that doesn't check out never again.
      if (back) {
        if (n !== 0xff) this.log(`[BIRB][GAL] back to slot ${n}`)
        this.backEnd()
      }
      this.armCycle()
      this.changed()
    })
  }

  // ---------------------------------------------------------- slot options
  /* birb_gallery.c's accessors: each slot's entry in the RAM table, the
   * default for a slot past 12. Values as stored; only sflags bit0, press,
   * time and back count. */
  private optsFlags(): number { return this.opts[1] }
  private optOut(n: number): boolean { return n >= 0 && n < SLOTS && (this.opts[2 + 5 * n] & OPT.out) !== 0 }
  private optPress(n: number): number { return n >= 0 && n < SLOTS ? this.opts[3 + 5 * n] : OPT.next }
  private optTime(n: number): number { return n >= 0 && n < SLOTS ? this.opts[5 + 5 * n] | (this.opts[6 + 5 * n] << 8) : 0 }
  /** opt_back: slot `n`'s come-back time, minutes; 0 none, past the table. */
  private optBack(n: number): number {
    return n >= 0 && n < SLOTS ? this.opts[OPT.back + 2 * n] | (this.opts[OPT.back + 2 * n + 1] << 8) : 0
  }

  /** opts_load at a boot: the RAM table from the stored object. */
  private optsReload() {
    const { table, migrated } = optsLoad(this.optsStored)
    this.opts = table
    if (migrated) this.log('[BIRB][GAL] slot options from 0.43: no come-back times yet')
  }

  /** opts_store: `next` becomes the table when it differs, and the object is
   *  written as version 2, or deleted when it is back to the default. Nothing
   *  is written when nothing changes, so a version 1 object stays as it is.
   *  Whether it wrote. */
  private async optsStore(next: Uint8Array): Promise<boolean> {
    if (optsSame(next, this.opts)) return false
    await this.block(this.scaled(20), 'writing NVM3')
    this.opts = next
    this.optsStored = optsIsDefault(next) ? null : Uint8Array.of(OPT.v2, ...next.subarray(1))
    return true
  }

  /** opts_clear_slot (ERASE, Home Assistant off): slot `n`'s entry (and its
   *  come-back time) back to the default, written only if it wasn't already. */
  private async optsClearSlot(n: number) {
    if (n >= SLOTS) return
    const next = this.opts.slice()
    next.set(OPT_ENTRY_DEFAULT, 2 + 5 * n)
    next.set([0, 0], OPT.back + 2 * n)
    if (await this.optsStore(next)) this.log(`[BIRB][PREFS] slot ${n}: options back to the default`)
  }

  /** A return is pending. */
  private returnPending(): boolean { return this.backSlot !== 0xff }

  /** back_arm: come back to slot `from` after its come-back time,
   *  from now -- on the auto-cycle timer, so the rotation waits meanwhile. */
  private backArmFrom(from: number) {
    if (this.cycleTimer) { clearTimeout(this.cycleTimer); this.cycleTimer = null }
    this.cycleDue = false
    this.cycleAt = null
    const m = this.optBack(from)
    const ms = m * this.settings.liveMinuteMs
    this.backSlot = from
    this.backAt = Date.now() + ms
    this.log(`[BIRB][GAL] back to slot ${from} in ${m} min`)
    this.cycleTimerFor(ms, this.backAt)
  }

  /** ERASE, or Home Assistant off, of slot `n`: the slot that would come
   *  back ends the return. The slot on screen starts the countdown again: if
   *  it was left out, it had stopped it. */
  private backDrop(n: number) {
    if (n === this.backSlot) { this.backEnd(); this.armCycle() }
    else if (n === this.cur) this.armCycle()
  }

  /** INFO's back_left_min: tag minutes until the return, rounded up -- at
   *  least 1 while one counts down (due and waiting too), at most a day; 0
   *  none. */
  private backLeftMin(): number {
    if (this.backAt === null) return 0
    return Math.min(OPT.timeMax, Math.max(1, Math.ceil((this.backAt - Date.now()) / this.settings.liveMinuteMs)))
  }

  /** back_end: no return pending. */
  private backEnd() {
    this.backSlot = 0xff
    this.backAt = null
  }

  /** For the panel. */
  private optsView(): SimOptsView {
    return {
      setupHidden: (this.optsFlags() & OPT.hide) !== 0,
      comeBack: true,
      slots: Array.from({ length: this.slotCount }, (_, i) => ({
        out: this.optOut(i), press: this.optPress(i) === OPT.next ? null : this.optPress(i), timeMin: this.optTime(i), backMin: this.optBack(i),
      })),
      back: this.backSlot !== 0xff ? { to: this.backSlot, at: this.backAt } : null,
    }
  }

  // ------------------------------------------------------------ live text
  /** Tag seconds per real second: the live-minute setting speeds up the
   *  clock and the refresh timer together. */
  private clockRate() { return 60_000 / Math.max(1, this.settings.liveMinuteMs) }

  /** Tag clock, fractional seconds since 1970 UTC; 0 when not set. */
  private utcExact(): number {
    const c = this.clock
    return c ? c.base + ((Date.now() - c.at) / 1000) * this.clockRate() : 0
  }
  private utcNow(): number { return Math.floor(this.utcExact()) }
  /** birb_clock_boot_s: BURTC's seconds since this boot, at the clock's
   *  rate; 0 before the first boot. */
  private upExact(): number {
    const d = this.bootDiag
    return d ? d.up + ((Date.now() - d.at) / 1000) * this.clockRate() : 0
  }

  /** The tag clock now (BURTC seconds), or null when it isn't set. */
  clockNow(): TagClock | null {
    return this.clock ? { utc: this.utcNow(), tzMin: this.clock.tz } : null
  }

  /** What the renderer samples: the MSD's temperature byte and 9-bit battery. */
  private readings(): Readings {
    return { raw: this.msd[13], v10: ((this.msd[15] & 1) << 8) | this.msd[14] }
  }

  private clearLiveTimer() {
    if (this.liveTimer) { clearTimeout(this.liveTimer); this.liveTimer = null }
  }

  private disarmLive() {
    this.clearLiveTimer()
    this.live = null
  }

  /** Remember what was drawn and arm the one-shot timer: the next multiple
   *  of P minutes of local time when the clock is set, else P minutes on. */
  private armLive(slot: number, key: string, period: number) {
    let due: number | null = null
    if (period > 0) {
      const p = period * 60
      let secs = p
      if (this.clock) {
        const local = this.utcExact() + this.clock.tz * 60
        secs = p - (((local % p) + p) % p)
        if (secs <= 0) secs = p
      }
      due = Date.now() + (secs * 1000) / this.clockRate() + 2
    }
    this.live = { slot, key, period, due, pending: false }
    this.scheduleLive()
  }

  private scheduleLive() {
    this.clearLiveTimer()
    const l = this.live
    if (!l || l.due === null || l.pending) return
    this.liveTimer = setTimeout(() => this.liveFire(), Math.max(0, l.due - Date.now()))
  }

  private liveFire() {
    this.liveTimer = null
    const l = this.live
    if (!l) return
    l.pending = true
    l.due = null
    this.changed()
    this.liveKick()
  }

  /** Contract 5: a wake stays pending while a phone is connected, a write
   *  session or a direct write is open, or anything is busy. (The timed
   *  paints also wait for a double press's minute, wakeHeld; the NFC relink,
   *  which shares these holds, doesn't.) */
  private liveHeld(): boolean {
    return this.phase !== 'advertising' || this.conn !== null || this.ws !== null || this.dw !== null
      || this.galleryBusy() || this.inputBlocked || this.busyLabel !== null || this.pending !== REQ_NONE
      || this.taps > 0 || this.btnDown || this.longReq
  }

  /** A main-loop pass: run a pending wake if nothing holds it. */
  private liveKick() {
    if (this.live?.pending && !this.liveQueued && !this.liveHeld() && !this.wakeHeld() && !this.powerHeld('live') && !this.paintLatched()) {
      this.liveQueued = true
      this.run('live refresh', async () => {
        this.liveQueued = false
        await this.liveRefresh()
      })
    }
    this.cycleKick()                         // queued behind it, as the firmware's pass runs it second
    this.battKick()                          // then battery low's repaint
    this.relinkKick()
    this.metKick()
    this.powerKick()                         // last, as birb_power_process ends the firmware's pass
  }

  /** After a rename: the NFC chip still holds the old name's boot link, so
   *  write the new one, from the main loop, once no phone is connected and
   *  nothing is busy (the same holds as a live refresh). */
  private relinkKick() {
    // In stealth no boot link is written: it stays due until stealth ends.
    if (!this.relinkDue || this.relinkQueued || this.liveHeld() || this.stealth) return
    this.relinkQueued = true
    this.run('NFC relink', async () => {
      this.relinkQueued = false
      if (!this.liveHeld()) await this.relinkNow()
    })
  }

  /** od_nfc_relink: the write itself, once no phone is connected and no
   *  upload is open. Also run straight before ENTER_DFU and deep sleep take
   *  the tag down, as the firmware's main loop does. */
  private async relinkNow() {
    if (!this.relinkDue || this.conn || this.galleryBusy() || this.stealth) return
    this.relinkDue = false
    if (!this.nfcBootLink) return
    await this.block(this.scaled(100), 'writing NFC')
    const url = bootUrl(this.name)
    this.nfc = { rec: 1, data: te.encode(url) }
    this.log(`[BIRB] NFC boot link rewritten: ${url}`)
    this.changed()
  }

  private async liveRefresh() {
    const l = this.live
    if (!l || !l.pending || this.liveHeld() || this.wakeHeld() || this.powerHeld('live') || this.paintLatched()) return   // stays pending; retried on the next pass
    const s = this.slots[l.slot]
    if (this.cur !== l.slot || !s || !s.live) {              // erased, or rewritten plain, meanwhile
      this.log(`[BIRB][LIVE] slot ${l.slot} has no layout any more: timer off`)
      this.disarmLive()
      this.changed()
      return
    }
    // The icon counts as part of what is on the glass: it repaints
    // when the icon comes or goes, the strings unchanged.
    const r = this.readings(), clk = this.clockNow(), icon = this.iconRot(s)
    const strings = liveStrings(s.live, r, clk)
    const key = liveKey(s.crc, s.live, strings, icon)
    const period = layoutPeriod(s.live)
    if (key === l.key) {
      this.liveStats.skips++
      this.armLive(l.slot, key, period)
      this.changed()
      return
    }
    // Stop connectable advertising, repaint the slot (no NFC rewrite), then
    // advertise again.
    const out = renderLive(s.frame, s.live, r, clk, this.geo.driver ?? this.geo.glass)
    if (icon !== null) paintLowBattery(out, icon, this.geo.driver!)
    l.pending = false
    l.key = key
    this.liveRepainting = true
    this.metCutWindow()
    this.galBusy = true
    this.inputBlocked = true
    this.log(`[BIRB][LIVE] slot ${l.slot}: ${strings.join(' | ')}`)
    try {
      await this.block(this.scaled(265), 'checking slot')
      await this.block(this.scaled(265), 'streaming slot')
      await this.refreshPanel(out, 73_000)
      this.batt.glass = icon !== null
      if (icon !== null) this.battShown()
    } finally {
      this.liveRepainting = false
    }
    this.liveStats.repaints++
    this.unblockAndDrain()
    this.galBusy = false
    this.armLive(l.slot, key, period)
    this.changed()
  }

  // ---------------------------------------------------- battery low
  /** What a paint reads the cells as (opendisplay_ble_avdd_mv), mV. */
  private paintReading(): number { return Math.max(0, Math.round(this.settings.batteryMv - this.settings.paintSagMv)) }

  /** birb_batt_load: a paint, a Pass listen or a link -- no rest reading
   *  counts for BATT.quietS after it. */
  private battLoad() { this.batt.loadS = this.upExact() }

  /** birb_batt_paint: a paint ended, a failed one too; mv its lowest. */
  private battPaint(mv: number) {
    this.battLoad()
    if (mv === 0) return
    this.log(`[BIRB][BATT] paint: lowest ${mv} mV`)
    this.batt.paintMv = mv
    if (mv < BATT.lowPaint) this.battSet(true, false)
    else this.battJudgeOk()
  }

  /** birb_batt_rest: the advert's battery value just read, at rest -- none
   *  while resting or in stealth (no advert is built), and none counts under
   *  a link (a load itself) or BATT.quietS after a load. Two at most 2800,
   *  BATT.apartS apart with none above between, make it low. */
  private battRest() {
    if (this.resting || this.stealth || (this.phase !== 'advertising' && this.phase !== 'connected')) return
    const t = this.upExact(), b = this.batt
    if (this.conn) { b.loadS = t; return }
    if (b.loadS !== null && t - b.loadS < BATT.quietS) return
    const mv = this.readings().v10 * 10
    b.restMv = mv
    if (mv > BATT.lowRest) { b.restLowS = null; this.battJudgeOk() }
    else if (b.restLowS === null) b.restLowS = t
    else if (t - b.restLowS >= BATT.apartS) {
      this.battSet(true, true)
      // The slot on screen once more, once a boot -- also when a paint found
      // low first: that paint carries no icon (drawn before its readings).
      if (b.rp === BATT_RP.none && !b.shown) { b.rp = BATT_RP.due; this.liveKick() }
    }
    this.changed()
  }

  /** Not low: the last measured paint and the latest counted rest reading both up. */
  private battJudgeOk() {
    if (this.batt.paintMv >= BATT.okPaint && this.batt.restMv >= BATT.okRest) this.battSet(false, false)
  }

  /** set_low: low now, the icon not on the glass since; no longer low
   *  before the repaint ran, it isn't wanted. */
  private battSet(low: boolean, rest: boolean) {
    const b = this.batt
    if (low === b.low) return
    b.low = low
    if (low) b.shown = false
    else if (b.rp === BATT_RP.due) b.rp = BATT_RP.none
    this.log(`[BIRB][BATT] ${low ? 'low' : 'no longer low'} (${rest ? 'at rest' : 'a paint'}): paint ${b.paintMv} mV, rest ${b.restMv} mV`)
    this.changed()
  }

  /** birb_batt_shown: a slot paint carried the icon, or the repaint was let go. */
  private battShown() {
    this.batt.shown = true
    if (this.batt.rp === BATT_RP.due) this.batt.rp = BATT_RP.done
  }

  /** s_live_geom: frames are the panel's native 2 bpp raster. */
  private liveGeom(): boolean {
    const d = this.geo.driver
    return !!d && this.geo.w * this.geo.h === d.nativeWidth * d.nativeHeight && this.geo.frameBytes === d.frameBytes
  }

  /** The way up slot s's paint draws the low-battery icon (live-spec 4.1):
   *  the stored ORIENT, else the slot's layout's rot, else 0; null with the
   *  cells not low, or off the native raster. */
  private iconRot(s: Slot): Rot | null {
    if (!this.batt.low || !this.liveGeom()) return null
    if (this.orient !== null) return this.orient as Rot
    return s.live && validateLayout(s.live, LIVE.widest) === null ? (s.live[1] as Rot) : 0
  }

  /** What holds battery low's repaint: besides what holds a return, any link
   *  or a double press's minute -- a paint under a link holds the host's
   *  requests 20-60 s, and nothing makes the icon urgent. */
  private battHeld(): boolean {
    return !this.liveGeom() || this.cur >= this.slotCount || !this.slots[this.cur] || this.paintLatched() || this.resting || this.stealth
      || this.backHeldBesidesLink() || this.conn !== null || this.wakeHeld()
  }

  /** Low by the rest rule (birb_gallery_process): the slot on screen once
   *  more, so the icon shows on a tag that seldom paints. Once a boot: any
   *  slot paint before it shows the icon instead, a slot on screen that
   *  carries it already spends it unpainted, and a repaint is spent however
   *  it ends. */
  private battKick() {
    if (this.batt.rp !== BATT_RP.due || this.battQueued || this.battHeld()) return
    this.battQueued = true
    this.run('battery low', async () => {
      this.battQueued = false
      if (this.batt.rp !== BATT_RP.due || this.battHeld()) return
      const n = this.cur
      if (this.batt.glass) {
        this.log(`[BIRB][GAL] battery low: slot ${n} shows it already`)
      } else {
        this.log(`[BIRB][GAL] battery low: slot ${n} again`)
        this.galBusy = true
        this.inputBlocked = true
        this.metCutWindow()
        await this.showSlot(n)
        this.unblockAndDrain()
        this.galBusy = false
      }
      this.battShown()
      this.changed()
    })
  }

  // --------------------------------------------------------------- button
  /** A button edge, as the GPIO interrupt sees it. */
  buttonEdge(pressed: boolean) {
    const t = now()
    if (this.phase === 'asleep' && pressed) { this.wake(); return }
    if (this.phase !== 'advertising' && this.phase !== 'connected') return
    this.boost(BUTTON_BOOST_MS)          // every edge goes out in the MSD, advertised fast (not in stealth)
    // Home Assistant hears the press in that MSD (upstream's button byte) --
    // only while the tag advertises it at once.
    if (pressed && this.haOn() && this.advertising && !this.away) { this.haHeard++; this.changed() }
    if (this.inputBlocked) { this.btnArmed = false; return }
    // Woken from deep sleep by a press: its release, and every edge
    // within wakeGuardMs() of the last such edge, are the wake and nothing
    // else. Each restarts the window; the first press after a quiet window
    // ends the guard and counts as usual.
    if (this.wakeGuard) {
      if (!pressed || t - this.wakeAt < this.wakeGuardMs()) {
        this.wakeAt = t
        this.btnArmed = false
        this.btnDown = pressed
        this.btnLastMs = t
        return
      }
      this.wakeGuard = false
    }
    if (t - this.btnLastMs < 30) { this.btnDown = pressed; return }   // firmware: keep the level mirror
    this.btnLastMs = t
    if (pressed) {
      this.btnDownMs = t; this.btnArmed = true; this.btnDown = true
      // Whether this press joins the gesture is judged now, from the last
      // release, so holding it a little longer can't drop the taps before it.
      this.btnJoins = t - this.lastTapMs < this.tapGapMs(this.taps)
      if (this.tapTimer) { clearTimeout(this.tapTimer); this.tapTimer = null }
      // Smart Power: a press is use (s_press_pending), and the press that
      // starts a burst notes whether the tag was resting: whatever the burst
      // comes to, it wakes it (settle) -- even if Pass woke it meanwhile.
      if (this.taps === 0 || !this.btnJoins) this.burstRested = this.resting
      if (!this.resting) this.pwrActivity()     // at rest only the gesture's wake is use (a bounce isn't)
      return
    }
    this.btnDown = false
    const armed = this.btnArmed
    this.btnArmed = false
    const held = t - this.btnDownMs
    // A hold of any length on a resting tag, 8 s and more too, wakes it.
    if (armed && held >= 1500 && (held < 8000 || this.burstRested || this.resting)) {
      this.taps = 0; this.longReq = true
      this.run(null, () => this.process())
      return
    }
    if (armed && held < 1500) {
      // Further from the last tap than the gesture so far allows (measured to
      // this tap's press): a new one.
      if (!this.btnJoins) this.taps = 0
      this.taps = Math.min(255, this.taps + 1)
      this.lastTapMs = t
    }
    if (this.taps > 0) {
      if (this.tapTimer) clearTimeout(this.tapTimer)
      this.tapTimer = setTimeout(() => { this.tapTimer = null; this.run(null, () => this.process()) }, this.tapGapMs(this.taps) + 5)
    } else {
      this.liveKick()      // an ignored release: nothing to settle, so a held refresh can run
    }
  }

  private unblockAndDrain() {
    this.taps = 0; this.longReq = false; this.btnDown = false; this.btnArmed = false
    this.inputBlocked = false
    if (this.tapTimer) { clearTimeout(this.tapTimer); this.tapTimer = null }
  }

  private async settle() {
    if (this.galleryBusy()) return
    const longp = this.longReq
    this.longReq = false
    let taps = 0
    if (this.taps > 0 && !this.btnDown && now() - this.lastTapMs >= this.tapGapMs(this.taps)) { taps = this.taps; this.taps = 0 }

    // Smart Power: a burst that began on a resting tag only wakes it --
    // two blue blinks and the minute's fast advertising -- whatever it was:
    // a tap, three, four, six, a hold. Two taps also go on to the double
    // press (its Met swap); five to stealth (on: the gate cleared, nothing
    // advertised).
    if ((this.burstRested || this.resting) && (taps > 0 || longp)) {
      this.burstRested = false
      this.pwrWake('press')
      if (taps !== 2 && taps !== STEALTH_TAPS) {
        this.log('[BIRB][GAL] woke from rest')
        this.wakeStart()
        this.inputBlocked = true
        this.changed()
        await this.playLed(LED_BLUE_TWICE, true)
        this.pending = REQ_NONE
        this.unblockAndDrain()
        this.changed()
        return
      }
    }

    let setup = false
    if (taps === STEALTH_TAPS) {
      // Stealth (live-spec 2.18): nothing repainted (but off over the
      // stealth screen, below) -- the slot, the live timer and auto-cycle
      // carry on, radio-free. Five, not fewer: no everyday gesture falls into
      // it.
      const on = !this.stealth
      // Off with the stealth screen on the glass: the setup screen follows,
      // as three presses paint it, so whoever turned it off can connect. Over
      // a picture nothing is repainted. (The station record, which ends here
      // the same way, isn't modelled.)
      setup = !on && this.stealthScreenWord
      this.log(`[BIRB][GAL] 5 taps: stealth ${on ? 'on' : 'off'}`)
      if (setup) {
        // The firmware starts the set again only once this gesture is over:
        // nothing is sent before the PIN is on the glass. Paused
        // before stealth ends, so not even that moment advertises. (The sim
        // advertises from stealth's end otherwise, through the green blinks.)
        this.stealthWord = false
        this.pauseForPaint(true)
      }
      this.setStealth(on)
      this.inputBlocked = true
      this.changed()
      await this.playLed(on ? LED_STEALTH_ON : LED_GREEN_THRICE, true)
      this.unblockAndDrain()
      this.changed()
      if (!setup) return
    }
    // Exactly three (four, and six or more, do nothing), or the five above.
    // In stealth the stealth screen (paintBoot).
    if (setup || taps === RECALL_TAPS) {
      // The owner hid it -- one red blink, nothing painted, in stealth
      // too; the queued show, the timers and a return carry on. Not while a
      // random PIN is in force: a new or wiped tag can always show its PIN.
      if ((this.optsFlags() & OPT.hide) !== 0 && !this.mustChange()) {
        this.log('[BIRB][GAL] 3 taps: the setup screen is hidden')
        this.inputBlocked = true
        this.changed()
        await this.playLed(LED_RED_ONCE, true)
        if (setup) this.pauseForPaint(false)   // the set starts after the blink
        this.unblockAndDrain()
        this.changed()
        return
      }
      this.log(`[BIRB][GAL] ${taps} taps: recalling the boot screen`)
      this.galBusy = true
      this.inputBlocked = true
      this.changed()
      await this.playLed(LED_GRB_SWEEP, true)
      if (this.dw === null) {
        this.pauseForPaint(true)               // like any paint
        try { await this.paintBoot() } finally { this.pauseForPaint(false) }
        this.cur = 0xff
        this.disarmLive()
        this.backEnd()                         // it ends a return
        this.armCycle()                        // the boot screen stays up a whole period
      }
      // After five presses: advertising again, and opendisplay_ble_wake(false)
      // again -- the minute from now, not from before the paint.
      if (setup) { this.pauseForPaint(false); this.wakeStart() }
      this.pending = REQ_NONE
      this.unblockAndDrain()
      this.galBusy = false
      this.changed()
      return
    }
    if (taps === 1) {
      // Home Assistant has the single press -- it hears it in the
      // advertising, as every press -- and the picture stays.
      // No LED: a blink holds the firmware's main loop, and a press made
      // meanwhile would reach the advertising with its down and up merged.
      if (this.haButton()) {
        this.log("[BIRB][GAL] 1 tap: Home Assistant's")
        this.changed()
        return
      }
      // The slot on screen may send the press to a slot of its own choosing
      // -- while that one is stored; else the next. A jump to that slot from
      // one with a come-back time comes back to it (process, after the paint).
      const t = this.cur < this.slotCount ? this.optPress(this.cur) : OPT.next
      const to = t < this.slotCount && t !== this.cur && this.slots[t] ? t : REQ_NEXT
      if (this.request(to)) {
        if (to !== REQ_NEXT && this.optBack(this.cur) !== 0) this.jumpFrom = this.cur
        this.inputBlocked = true
        await this.playLed(LED_BLUE_ACK, true)
      }
      return
    }
    if (taps === 2) {
      // Wake (live-spec 2.17): easy to find for a minute. Nothing repainted,
      // and a timed paint that falls due waits for the minute. With a phone
      // connected the minute starts when its link closes, and a quiet link is
      // let go (wakePress), not mid-upload. In stealth there is nothing to
      // wake: one red blink says why. The blinks first, then the radio, so
      // the LED's busy loop doesn't overlap the swap's listen and sends.
      const stealth = this.stealth
      this.log(`[BIRB][GAL] 2 taps: ${stealth ? 'stealth, no wake' : 'wake'}`)
      this.inputBlocked = true
      this.changed()
      await this.playLed(stealth ? LED_RED_ONCE : LED_BLUE_TWICE, true)
      if (!stealth) this.wakePress(this.ws === null)
      this.unblockAndDrain()
      this.changed()
      return
    }
    if (taps > 0) {
      // Four, or six or more -- nothing, and no LED: a stealth toggle
      // that came out one short or long leaves the tag as it was.
      this.log(`[BIRB][GAL] ${taps} taps: nothing`)
      this.changed()
      return
    }
    if (longp) {
      const first = this.slots.findIndex(Boolean)
      if (first >= 0 && this.request(first)) {
        this.inputBlocked = true
        await this.playLed(LED_BLUE_ACK, true)
      }
    }
  }

  /** Press the button `times` times, through the same ISR path: tap(2) is
   *  the double press, tap(5) stealth on or off. On a sleeping tag the
   *  first press is the wake. `gaps` is the pace, release to next release in
   *  ms -- one number for every gap, or one per gap (the last repeats) -- and
   *  each press is held `holdMs`. humanTap() presses as a person does. */
  async tap(times = 1, gaps: number | readonly number[] = TAP_QUICK_MS, holdMs = TAP_HOLD_MS) {
    let released = 0
    for (let i = 0; i < times; i++) {
      if (i > 0) {
        const gap = typeof gaps === 'number' ? gaps : gaps[Math.min(i - 1, gaps.length - 1)] ?? TAP_QUICK_MS
        // Timed from the last release, so a late timer doesn't stretch the pace.
        await sleep(released + gap - holdMs - now())
      }
      this.buttonEdge(true); await sleep(holdMs)
      this.buttonEdge(false); released = now()
    }
  }

  /** The pace a person presses `times` times at, release to release (ms):
   *  the panel's gesture buttons. A double or triple press is brisk. Five
   *  are counted, and slow down as they go: ~500 ms up to the third tap and
   *  then ~850 ms before the fourth and fifth (inside 700 and 1100 ms). */
  humanPace(times: number): number[] {
    const easy = times > RECALL_TAPS
    return Array.from({ length: Math.max(0, times - 1) }, (_, i) =>
      !easy ? HUMAN_BRISK_MS : i + 1 >= TAP_GAP_LONG_FROM ? HUMAN_EASY_LATE_MS : HUMAN_EASY_MS)
  }

  /** tap() at a person's pace (humanPace), each press held ~110 ms: the
   *  panel's x2, x3 and x5. */
  humanTap(times: number) { return this.tap(times, this.humanPace(times), HUMAN_HOLD_MS) }
  async longPress() {
    this.buttonEdge(true); await sleep(1650); this.buttonEdge(false)
  }

  /** Carry the tag out of range for `ms`: the link is lost (the radio's
   *  supervision timeout, not a close), and a phone can't connect until it is
   *  back. A connect meanwhile waits, as a real one does. */
  outOfRange(ms: number) {
    this.awayUntil = Date.now() + ms
    this.log(`[SIM] out of range for ${Math.round(ms / 100) / 10} s`)
    this.dropLink('lost')
    this.changed()
    setTimeout(() => { if (!this.disposed) { this.log('[SIM] back in range'); this.changed() } }, ms + 5)
  }

  /** Out of range (outOfRange()). */
  get away(): boolean { return Date.now() < this.awayUntil }

  /**
   * Home Assistant sends a picture, as its OpenDisplay integration does once
   * signed in with the key (the handshake itself isn't simulated): the direct
   * write paints it, and the tag keeps it in Home Assistant's slot
   * (birb_gallery_keep_*), which is then the slot on screen. `frame`: this
   * panel's.
   */
  async haPush(frame: Uint8Array): Promise<string | null> {
    if (!this.haOn()) return 'Home Assistant access is off'
    if (this.conn) return 'the tag has a connection: Home Assistant waits for it to close'
    if (this.phase !== 'advertising' || this.stealth || this.resting || this.away) return "Home Assistant can't reach the tag"
    if (frame.length !== this.geo.frameBytes) return "the picture isn't this tag's size"
    // Refused at its start while the last paint failed, the panel left
    // off and the kept picture as it was, until a paint by hand works.
    if (this.paintLatched()) {
      this.log("[OD] Home Assistant's picture refused: the last paint failed")
      this.changed()
      return 'the last paint failed: refused until a paint by hand works'
    }
    const slot = this.haSlot, keep = this.sgeo.ready, g = this.generation
    let err: string | null = null
    await this.run('Home Assistant', async () => {
      this.log('[SIM] Home Assistant connects, signs in with its key and sends a picture')
      // keep_begin: the slot reads empty from here; the stream paints and keeps it.
      const seq = keep ? ((this.slots[slot]?.seq ?? (this.slots[slot] ? 1 : 0)) + 1) >>> 0 || 1 : 0
      if (keep) { this.slots[slot] = null; this.clobberSlot(slot) }
      this.pauseForPaint(true)
      try {
        const ok = await this.refreshPanel(frame, 73_000)
        if (g !== this.generation) { err = 'the tag lost power'; return }
        if (!ok) { err = "the panel didn't paint"; return }
        this.cur = 0xff
        this.disarmLive()
        if (this.returnPending()) { this.backEnd(); this.armCycle() }   // on_direct_write ends a return
        if (!keep) return                       // no gallery: painted, not kept
        this.slots[slot] = { frame: frame.slice(), crc: crc32(frame), url: new Uint8Array(0), live: null, seq, w: this.geo.w, h: this.geo.h, stride: this.sgeo.stride }
        this.cur = slot                         // keep_end: a slot on screen again
        this.batt.glass = false                 // Home Assistant's picture as written
        this.log(`[BIRB][GAL] slot ${slot} stored, crc ${crc32(frame).toString(16)} (Home Assistant's)`)
      } finally {
        this.pauseForPaint(false)
        this.changed()
      }
    })
    return err
  }

  /** A phone's NFC field: wakes a sleeping tag, and reads whatever it holds. */
  nfcTap(): string | null {
    if (this.phase === 'asleep') this.wake()
    return this.nfc ? td.decode(this.nfc.data) : null
  }

  // ------------------------------------------------------------ Smart Power
  /** Smart Power is on: NVM3's flags bit0. */
  private smartOn(): boolean { return (this.pwr.flags & PWR.on) !== 0 }

  /** Pass Auto in effect: the flag, Met on, and still the `every` it
   *  was turned on with (an app may have changed it since). */
  private autoOn(): boolean {
    const p = this.pwr
    return (p.flags & PWR.auto) !== 0 && this.metSet.on && p.autoEvery !== 0 && this.metSet.every === p.autoEvery
  }

  /** An auto-cycle with a time limit runs: it keeps the tag awake and
   *  steps unattended. The limit counts only while the cycle is the one it
   *  was set for. */
  private cycleLimited(): boolean {
    return this.pwr.cycleH !== 0 && this.cycleMin !== 0 && this.pwr.cycleMin === this.cycleMin
  }

  /** birb_power.c limit_running: a time limit in effect whose end is
   *  still to come. */
  private limitRunning(): boolean {
    return this.cycleLimited() && Date.now() < this.pwr.cycleUntil
  }

  /** Smart Power holds a timed paint: while resting, and while nobody
   *  used the tag lately -- except an auto-cycle with a time limit, which
   *  runs until it ends. */
  private powerHeld(what: 'live' | 'cycle'): boolean {
    return this.resting || (!this.attended && !(what === 'cycle' && this.cycleLimited()))
  }

  /** Smart Power's flags as POWER and INFO give them: bit0 on, bit1 Home
   *  Assistant access holds it awake, bit2 Sleep now pending. */
  private pwrFlags(): number {
    return (this.smartOn() ? PWR.on : 0) | (this.haOn() ? PWR.ha : 0) | (this.sleepReq ? PWR.sleepNow : 0)
  }

  /** The auto-cycle limit's minutes left (0 none; at least 1 while it runs),
   *  in tag minutes (liveMinuteMs), no more than its hours. */
  private cycleLeftMin(): number {
    const p = this.pwr
    if (!p.cycleH) return 0
    return Math.min(p.cycleH * 60, Math.max(1, Math.ceil((p.cycleUntil - Date.now()) / this.settings.liveMinuteMs)))
  }

  /** birb_power_init at the boot event (also after a page reload, which lost
   *  the RAM): awake, used, the countdown from now. The auto-cycle limit and
   *  Auto are checked against what they were set for: a limit whose cycle
   *  changed meanwhile, or of more than a week, is dropped (not the cycle); a
   *  cold boot -- the BURTC, and with it the deadline, lost with the power --
   *  turns a time-limited cycle off; Auto whose interval changed is cleared. */
  private pwrInit(cold: boolean) {
    this.resting = false
    this.sleepReq = this.sleepLink = false
    this.passWakes = 0
    const p = this.pwr
    if (p.cycleH !== 0) {
      const bound = this.cycleMin !== 0 && p.cycleMin === this.cycleMin && p.cycleH <= PWR.stopMax
      if (bound && cold) {
        this.cycleMin = 0
        this.log('[BIRB][GAL] auto-cycle: off, its time limit went with the power')
      }
      if (!bound || cold) this.pwr = { ...p, cycleMin: this.cycleMin, cycleH: 0, cycleUntil: 0 }
    }
    if ((p.flags & PWR.auto) !== 0 && (p.autoEvery === 0 || this.metSet.every !== p.autoEvery)) {
      this.pwr = { ...this.pwr, flags: this.pwr.flags & ~PWR.auto, autoEvery: 0 }
      this.log('[BIRB][MET] Auto off: its interval changed since it was turned on')
    }
    this.pwrActivity()
  }

  /** Full activity: the countdown starts again from now, someone is
   *  using the tag, a Sleep-now latch ends. */
  private pwrActivity() {
    this.pwrUntil = Date.now() + this.metMs(this.pwr.sleepMin * 60_000)
    this.attended = true
    this.sleepReq = this.sleepLink = false
    this.armPower()
  }

  /** The Pass hold: awake 2 h more at least, resting or not -- a tag
   *  not met is near, or one was just met. Not use: nothing else runs for it. */
  private pwrHold() {
    this.pwrUntil = Math.max(this.pwrUntil, Date.now() + this.metMs(PWR.holdMs))
    this.armPower()
  }

  /** One timer for the next deadline: the countdown (awake, Smart Power on)
   *  and the auto-cycle limit. One already passed is never armed: whatever
   *  holds the tag then ends with a main-loop pass of its own (liveKick). */
  private armPower() {
    if (this.pwrTimer) { clearTimeout(this.pwrTimer); this.pwrTimer = null }
    if (this.disposed) return
    const now = Date.now()
    const at = [...(!this.resting && this.smartOn() && this.pwrUntil > now ? [this.pwrUntil] : []),
      ...(this.pwr.cycleH !== 0 && this.pwr.cycleUntil > now ? [this.pwr.cycleUntil] : [])]
    if (!at.length) return
    this.pwrTimer = setTimeout(() => { this.pwrTimer = null; this.changed(); this.liveKick() }, Math.min(...at) - now + 1)
  }

  /** birb_meet_idle: no listen, no checks to come, no wish to send, no
   *  minutes after a meeting, no courtesy burst, no swap, no alert run. Rest
   *  never cuts a meeting. */
  private metIdle(): boolean {
    const now = Date.now()
    return !this.metWindow && this.metChecks === 0 && !this.metWant && now >= this.metFreshUntil && now >= this.metCourtUntil
      && now >= this.metSendUntil && this.metNextKind !== 'alert'
  }

  /** What keeps the tag from resting now (birb_power_process), or null when
   *  it may. */
  private restBlock(): string | null {
    if (this.resting || this.phase !== 'advertising') return 'awake'
    if (!this.smartOn()) return 'Smart Power is off'
    if (!this.sleepReq && Date.now() < this.pwrUntil) return 'in use'
    if (this.haOn()) return 'Home Assistant access'
    if (this.stealth) return 'stealth'
    if (this.conn) return 'a link is open'
    if (this.relinkDue) return 'the NFC boot link to rewrite'
    if (this.galleryBusy() || this.ws !== null || this.pending !== REQ_NONE || this.taps > 0 || this.btnDown || this.longReq
      || this.inputBlocked || this.busyLabel !== null) return 'the gallery is busy'
    if (this.wakeHeld()) return "a double press's minute"
    if (this.cycleLimited()) return 'an auto-cycle with a time limit'
    if (!this.metIdle()) return 'Pass is busy'
    return null
  }

  /** birb_power_process, at the end of a main-loop pass: the
   *  auto-cycle limit at its deadline, then rest once nothing holds the tag. */
  private powerKick() {
    if (this.pwrQueued) return
    // Home Assistant access turned on keeps the tag awake for good: a pending
    // Sleep now is cancelled and the tag is in use again (birb_power_process).
    if (this.sleepReq && this.haOn()) {
      this.sleepReq = this.sleepLink = false
      this.attended = true
      this.changed()
    }
    const limit = this.pwr.cycleH !== 0 && Date.now() >= this.pwr.cycleUntil
    if (!limit && this.restBlock() !== null) return
    this.pwrQueued = true
    this.run('power', async () => {
      this.pwrQueued = false
      if (this.pwr.cycleH !== 0 && Date.now() >= this.pwr.cycleUntil) await this.cycleLimitEnd()
      if (this.restBlock() === null) this.restEnter()
    })
  }

  /** The auto-cycle limit's deadline: the cycle off first (NVM3 0x0F4403),
   *  then the limit cleared. A limit whose cycle changed meanwhile is only
   *  dropped. */
  private async cycleLimitEnd() {
    const off = this.cycleLimited()
    if (off) {
      await this.block(this.scaled(20), 'writing NVM3')
      this.cycleMin = 0
      this.log('[BIRB][GAL] auto-cycle: time limit')
    }
    this.pwr = { ...this.pwr, cycleMin: this.cycleMin, cycleH: 0, cycleUntil: 0 }
    if (off) this.armCycle()
    this.armPower()
    this.changed()
  }

  /** Rest: the radio's sets stop -- advertising with its boost, and
   *  the double press's minute -- Met settles what it owes, hushes and
   *  listens hourly from now (or not at all), and live text and auto-cycle
   *  stay due, held. */
  private restEnter() {
    this.resting = true
    this.attended = false
    this.sleepReq = this.sleepLink = false
    this.advBoostUntil = 0
    this.wakeUntil = 0
    this.wakeDue = false
    if (this.wakeTimer) { clearTimeout(this.wakeTimer); this.wakeTimer = null }
    this.metRest(true)
    this.log('[BIRB][PWR] resting')
    this.rebuildMsd()
    this.armPower()
    this.changed()
  }

  /** birb_power_wake. A press: full activity, the first listen 15 s
   *  on, a whole cycle period; its gesture starts the advertising (the
   *  minute). Pass -- a tag not met, or a new meeting, at a rest listen: the
   *  Pass hold, not attended (live text and an unlimited cycle stay held),
   *  advertising at the idle ~1 s with the Met bit back, no boost; decide
   *  arms the next listen. */
  private pwrWake(why: 'press' | 'pass' | 'met') {
    if (!this.resting) return
    this.resting = false
    if (why === 'press') {
      this.pwrActivity()
      this.metRest(false)
      this.armCycle()
    } else {
      this.passWakes++
      this.pwrHold()
    }
    this.log(`[BIRB][PWR] woke (${why === 'press' ? 'a press' : why === 'met' ? 'a new meeting' : `a tag not met, ${this.passWakes} of ${PWR.passWakes} today`})`)
    this.rebuildMsd()
    this.armPower()
    this.changed()
  }

  /** birb_meet_rest. Into rest: what each tag asking was owed is paid
   *  -- up to the time since it was owed -- no reason to send is left, and
   *  the next listen is the rest's hourly one, or none. Out of it from a
   *  press: the first listen 15 s on, as after a boot. */
  private metRest(on: boolean) {
    if (on) {
      const owed = Math.min(this.metOwed, Date.now() - this.metOwedAt)
      for (const p of this.metPartners.values()) {
        if (p.charge) p.credit = Math.max(0, p.credit - owed)
        p.charge = false
      }
      this.metOwed = 0
      this.metHush()
      this.metArm()
    } else {
      this.metArm(this.listenMin() ? this.metMs(15_000) : undefined)
    }
  }

  /** listen_min: the timed listen interval now, in minutes (0 none):
   *  resting, hourly while Pass listens at all; on Auto 5 while busy, 15 in a
   *  crowd, 60 otherwise; else `every`. */
  private listenMin(): number {
    if (!this.metSet.on) return 0
    const auto = this.autoOn()
    if (this.resting) return auto || this.metSet.every ? AUTO.restMin : 0
    if (!auto) return this.metSet.every
    const now = Date.now(), recent = this.metMs(AUTO.recentMs)
    return now - this.metUnmetAt < recent ? AUTO.busy : now - this.metCrowdAt < recent ? AUTO.crowd : AUTO.quiet
  }

  /** For the panel. */
  private powerView(): SimPowerView {
    const p = this.pwr, now = Date.now()
    const due = !this.resting && this.smartOn() && (this.sleepReq || now >= this.pwrUntil)
    return {
      on: this.smartOn(), sleepMin: p.sleepMin, until: this.resting || !this.smartOn() ? null : this.pwrUntil,
      attended: this.attended, sleepNow: this.sleepReq, haHold: this.haOn(), held: due ? this.restBlock() : null,
      auto: this.autoOn(), listenMin: this.listenMin(), passWakes: this.passWakes,
      cycleH: p.cycleH, cycleUntil: p.cycleH ? p.cycleUntil : null,
    }
  }

  /** Sleep now, as POWER's bit2 from the owner's page (the panel): the tag
   *  rests once nothing holds it -- with a phone connected, once it lets go.
   *  Null, or why it can't. */
  sleepNow(): string | null {
    if (!this.smartOn()) return 'Smart Power is off'
    if (this.haOn()) return 'Home Assistant access keeps it awake'
    if (this.limitRunning()) return 'an auto-cycle with a time limit keeps it awake'
    if (this.resting) return 'it is resting already'
    this.sleepReq = true
    this.sleepLink = this.conn !== null
    this.attended = false
    this.log('[BIRB][PWR] sleep now: rests as soon as nothing holds it')
    this.changed()
    this.liveKick()
    return null
  }

  /** Smart Power's settings, as if a phone had stored them (tests, demo
   *  seeding; not validated): on or off, the timeout in minutes. Like a
   *  POWER set, the countdown starts again. */
  seedPower(s: { on?: boolean; sleepMin?: number }) {
    const flags = s.on === undefined ? this.pwr.flags : s.on ? this.pwr.flags | PWR.on : this.pwr.flags & ~PWR.on
    this.pwr = { ...this.pwr, flags, sleepMin: s.sleepMin ?? this.pwr.sleepMin }
    this.pwrActivity()
    this.changed()
  }

  // -------------------------------------------------------------------- Met
  /** The tag's public address (least significant byte first). */
  private get metAddr(): Uint8Array { return metAddrOf(this.uid) }

  /** Where the Met area starts: right after the last slot
   *  (birb_gallery_area_end; 0x5C000 on a 512 KiB chip with 20 KiB slots,
   *  0x60000 on the 4.2"); null with the gallery off, when there is none. */
  private get metAreaEnd(): number | null {
    return this.sgeo.ready ? this.slotBase(this.slotCount) : null
  }
  /** The Met area: the whole erase units after the last slot on the NOR (36
   *  on a 512 KiB chip with 20 KiB slots, 32 on the 4.2"). */
  private get metAreaUnits(): number {
    const end = this.metAreaEnd
    return end === null ? 0 : Math.floor(Math.max(0, capacityOf(this.jedec) - end) / MET.unit)
  }
  /** At boot: the Met area starts somewhere else (another screen's stride),
   *  so the log's units are read where they are now -- `pos` counts from the
   *  area's start. Units now under the slots, or past the log, are out of it
   *  (the sim drops them: a later return keeps no copy). The filter, the
   *  area's last units, stays where it was. */
  private metMoved() {
    const end = this.metAreaEnd
    if (end === null) return
    const was = this.metEndSeen
    this.metEndSeen = end
    if (was === null || was === end) return
    const d = (end - was) / MET.unit
    const n = this.metUnitCount
    const before = this.metUnits.length
    this.metUnits = this.metUnits.map((u) => ({ ...u, pos: u.pos - d })).filter((u) => u.pos >= 0 && u.pos < n)
    this.log(`[BIRB][MET] log area now at 0x${end.toString(16)}: ${this.metUnits.length} of ${before} units still in it`)
  }
  /** The area has room for the filter -- its last three units, with 2 more
   *  for the log. Without it the whole area stays a log, and the tag can't
   *  meet. */
  private get metFroom(): boolean { return this.metAreaUnits >= MET.filterUnits + 2 }
  /** The log's erase units: the Met area, less the filter's (33 on a 512 KiB
   *  chip); fewer than 2, no log. */
  private get metUnitCount(): number {
    const n = this.metAreaUnits - (this.metFroom ? MET.filterUnits : 0)
    return n >= 2 ? n : 0
  }
  /** How many of the largest entries the log holds (MET's cap). */
  private metCap(): number { return this.metUnitCount * Math.floor((MET.unit - MET.unitHead) / MET.entryMax) }
  private metEntries(): Uint8Array[] { return this.metUnits.flatMap((u) => u.entries) }
  /** The oldest entry kept; the next seq when there's none. */
  private metFirstSeq(): number { const e = this.metEntries()[0]; return e ? rd32le(e, 2) : this.metNext }
  /** MET_KEY's state: 3 no issuer built in, 0 no key, 1 certified, 2 a key without a valid certificate. */
  private metKeyState(): number { return !this.metIssuer ? 3 : !this.metKeyStore ? 0 : this.metCertified ? 1 : 2 }
  /** Met runs now: on, and awake (advertising or connected). */
  private metActive(): boolean { return this.metSet.on && (this.phase === 'advertising' || this.phase === 'connected') }
  /** MET flags bit5 and INFO met_flags bit3: it can't meet -- no room for
   *  the filter, or its memory failed the filter's self-test. */
  private metCantMeet(): boolean { return !this.metFroom || this.metSelfTestFailed }
  /** s_bf_ok: the filter is in order, so the tag meets. */
  private metFilterOk(): boolean { return !this.metCantMeet() && this.metFilter !== null }
  /** can_send: on, an advert to send (certified), not in stealth, sending
   *  left today, and not while resting (`awake`: as if awake, decide's
   *  cs_awake). */
  private metCanSend(awake = false): boolean {
    return this.metSet.on && this.metCertified && !this.stealth && this.metDay.sentMs < this.metMs(MET.sendDayMs) && (awake || !this.resting)
  }
  /** A reason to send -- a tag not met near, the minutes after logging one,
   *  a courtesy burst, a double press's minute. */
  private metReason(now = Date.now()): boolean {
    return this.metWant || now < this.metFreshUntil || now < this.metCourtUntil || now < this.metSendUntil
  }
  /** The normal advert's Met bit: able to take part now -- on, certified,
   *  the filter in order, sending left today. */
  private metBit(): boolean { return this.metFilterOk() && this.metCanSend() }
  /** It wants to send its Met advert: with cause from a listen, or a double
   *  press's minute (the panel's "sending", paused or not). */
  private metWantsSend(): boolean { return this.metActive() && this.metReason() && this.metCanSend() }
  /** Its Met advert is on the air now (INFO met_flags bit1, MET flags bit4):
   *  never while a phone is connected, a paint runs, or in stealth -- so a
   *  host, which only asks over a link, always reads 0 there. */
  private metSendingNow(): boolean { return this.metWantsSend() && !this.conn && !this.stealth && !this.advPaused }
  /** can_listen: Met on and awake, an issuer built in, a log to keep what it
   *  hears and the filter in order, and the radio free -- no link, no
   *  stealth, no paint, nothing being drawn or stored. A timed listen also
   *  waits out a paint falling due inside its window (metHeld). */
  private metCanListen(butLink = false): boolean {
    return this.metActive() && !!this.metIssuer && this.metUnitCount > 0 && this.metFilterOk()
      && (butLink || !this.conn) && !this.stealth && !this.advPaused && !this.galleryBusy()
  }
  /** Met's minutes and hours, in real ms: scaled by timeScale like the sim's other waits. */
  private metMs(ms: number): number { return Math.max(1, ms * this.settings.timeScale) }

  /** The log from a save (units oldest first); entries that don't read are dropped. */
  private metLoadLog(l: NonNullable<SimSnapshot['metLog']>) {
    this.metNext = Number.isInteger(l.next) && l.next >= 0 ? l.next : 0
    this.metUnitSeq = Number.isInteger(l.unitSeq) ? l.unitSeq : 0
    this.metUnits = (Array.isArray(l.units) ? l.units : []).map((u, i) => {
      const entries = (u.entries ?? []).map(unb64).filter((e) => e.length >= MET.entryFixed && e[0] === 0xa5 && e[1] === e.length)
      // A save without places: taken as a ring from 0 that never wrapped.
      return { seq: u.seq, pos: Number.isInteger(u.pos) ? u.pos! : i, entries, used: MET.unitHead + entries.reduce((n, e) => n + e.length, 0) }
    })
    // Seq goes on past every entry kept, whatever the save said.
    for (const e of this.metEntries()) this.metNext = Math.max(this.metNext, rd32le(e, 2) + 1)
  }

  /** Append an entry, in a new unit when it doesn't fit the last; with every
   *  unit used, the oldest is erased first and its entries are gone (the
   *  tags stay met: the filter keeps them). */
  private async metAppend(entry: Uint8Array) {
    let u = this.metUnits[this.metUnits.length - 1]
    if (!u || u.used + entry.length > MET.unit) {
      // The next place in the ring holds the oldest unit once all are used
      // (or, from a save that kept no places, the oldest is taken).
      const pos = this.metNextPos()
      let at = this.metUnits.findIndex((x) => x.pos === pos)
      if (at < 0 && this.metUnits.length >= this.metUnitCount) at = 0
      if (at >= 0) {
        await this.block(this.scaled(45), 'erasing Met log')
        const [gone] = this.metUnits.splice(at, 1)
        this.log(`[BIRB][MET] log full: unit ${gone.seq} erased (${gone.entries.length} entries)`)
      }
      u = this.metUnitStart(pos)
    }
    u.entries.push(entry)
    u.used += entry.length
    this.metNext = (this.metNext + 1) >>> 0
  }

  /** Where log_advance starts the next unit: after the newest, in a ring of
   *  the log's units; at 0 with none (a new log, or after a factory reset). */
  private metNextPos(): number {
    const last = this.metUnits[this.metUnits.length - 1]
    return last ? (last.pos + 1) % this.metUnitCount : 0
  }

  /** unit_start: a new, empty unit at `pos`, the newest. */
  private metUnitStart(pos: number): MetUnit {
    const u: MetUnit = { seq: this.metUnitSeq++, pos, entries: [], used: MET.unitHead }
    this.metUnits.push(u)
    // Its erase unit: a slot of another screen's bigger stride that lay there is gone.
    const end = this.metAreaEnd
    if (end !== null) this.clobber(end + pos * MET.unit, end + (pos + 1) * MET.unit)
    return u
  }

  /** An entry's key and address into the filter -- met from now on. */
  private metFile(e: Uint8Array) {
    this.metFilter?.fps.add(hexOf(e.subarray(18, 26)))
    this.metFilter?.addrs.add(hexOf(e.subarray(12, 18)))
  }

  /** filter_build: the filter made again from every whole entry the
   *  log holds -- its three units erased, then its pages, then its headers. */
  private async metBuildFilter() {
    await this.block(this.scaled(45 * MET.filterUnits + this.metEntries().length / 4), 'making the Pass filter')
    // From the log as it is once made: an entry written meanwhile is in it too.
    this.metFilter = emptyMetFilter()
    for (const e of this.metEntries()) this.metFile(e)
    this.metForget()
    this.log(`[BIRB][MET] filter made from the log: ${this.metFilter.fps.size} ${this.metFilter.fps.size === 1 ? 'tag' : 'tags'} met`)
  }

  /** At boot (and after a page reload, which lost Met's RAM): check the key
   *  pair and its certificate; the log and the filter (metBootLog); and
   *  start the countdown. */
  private async metBoot() {
    const g = this.generation
    await this.metIssuerReady
    await this.metCheckKey()
    if (g !== this.generation) return
    await this.metBootLog()
    if (g !== this.generation) return
    // A listen soon after a boot (15 s), then every `every` minutes.
    this.metArm(this.listenMin() ? this.metMs(15_000) : undefined)
    this.rebuildMsd()
    this.changed()
  }

  /** day_load and log_init: the day's counts as BURAM kept them (a new day
   *  once it has ended); the filter's self-test; and the filter -- the newest
   *  unit's entries added if a reset came between one and its bits, or made
   *  again from the whole log when its headers don't check out. */
  private async metBootLog() {
    if (Date.now() - this.metDay.start >= this.metMs(MET_DAY_MS)) this.metDay = newMetDay(Date.now())
    const units = this.metUnitCount
    this.metSelfTestFailed = this.metFroom && this.settings.metFilterFails
    if (this.metFroom && !this.metSelfTestFailed) {
      if (!this.metFilter) await this.metBuildFilter()
      else for (const e of this.metUnits[this.metUnits.length - 1]?.entries ?? []) this.metFile(e)
    }
    this.log(`[BIRB][MET] log: ${units} units, seq ${this.metFirstSeq()}..${this.metNext}; filter ${this.metFilterOk() ? 'ok'
      : this.metSelfTestFailed ? 'FAILED its self-test' : this.metFroom ? 'FAILED' : 'no room'}`)
  }

  /** The simulation's "the memory fails the Pass filter's self-test", applied
   *  at once as if found at boot: the tag can't meet -- a listen is dropped,
   *  it stops sending -- or can again, the filter made from the log if it
   *  must be. */
  private async metSelfTest() {
    if (!this.metFroom) return
    const failed = this.settings.metFilterFails
    if (failed === this.metSelfTestFailed) return
    this.metSelfTestFailed = failed
    if (failed) {
      this.metCancelWindow()
      this.metHush()
      this.metForget()
      this.log('[BIRB][MET] filter self-test FAILED: the log still reads and clears, but it meets no tags')
    } else {
      if (!this.metFilter) await this.metBuildFilter()
      this.log('[BIRB][MET] filter self-test passed: it meets tags again')
    }
    this.metArm()
    this.rebuildMsd()
    this.changed()
  }

  /** Certified: a stored key pair that works, and a certificate that checks
   *  out against the built-in issuer key and this tag's address. */
  private async metCheckKey() {
    const k = this.metKeyStore
    const was = this.metCertified
    this.metFp = k ? await metFingerprint(k.pub) : null
    this.metCertified = !!k && !!this.metIssuer && await p256PairWorks(k)
      && await p256Verify(this.metIssuer, k.cert, metCertMessage(0, this.metAddr, k.pub))
    if (k && !this.metCertified) this.log(`[BIRB][MET] key ${this.metIssuer ? "without a valid certificate: other tags won't log it" : 'kept, but no issuer is built in'}`)
    else if (k && !was) this.log('[BIRB][MET] certified')
  }

  /** The Met sub-commands: MET, MET_READ, MET_CLEAR, MET_KEY. */
  private async metCmd(c: Conn, p: Uint8Array) {
    const sub = p[0]
    const nack = (err: number) => this.send(c, [0xff, 0x78, err, sub])
    const g = this.generation
    switch (sub) {
      case GAL.MET: {
        if (p.length !== 1) {
          // [0F][on][every:u16LE][rssi_min:i8][remeet_h][M][message], and a
          // mode byte after it: 0 every `every` minutes, 1 Auto.
          if (p.length < 7 || (p.length !== 7 + p[6] && p.length !== 8 + p[6])) { nack(E.LEN); return }
          const msg = p.subarray(7, 7 + p[6])
          const mode = p.length === 8 + p[6] ? p[7 + p[6]] : null
          // remeet_h does nothing -- 1..168 is kept as it is, and 0 keeps
          // what is stored.
          const next: MetSettings = {
            on: p[1] === 1, every: p[2] | (p[3] << 8), rssiMin: (p[4] << 24) >> 24,
            remeetH: p[5] === 0 ? this.metSet.remeetH : p[5], message: td.decode(msg),
          }
          if (p[1] > 1 || (next.every !== 0 && (next.every < 5 || next.every > 240)) || next.rssiMin < -100 || next.rssiMin > -30
            || p[5] > 168 || msg.length > 60 || !msg.every((b) => b >= 0x20 && b <= 0x7e)) { nack(E.VALUE); return }
          if (mode !== null && (mode > 1 || (mode === 1 && (next.every < 5 || next.every > 240)))) { nack(E.VALUE); return }
          const was = this.metSet
          // The old form leaves Auto's flag: it stays only while `every` does.
          // A mode alone changing counts as a change.
          const autoWas = this.autoOn(), mWas = this.listenMin()
          const pwrNext: SimPower = mode === null ? this.pwr
            : { ...this.pwr, flags: mode === 1 ? this.pwr.flags | PWR.auto : this.pwr.flags & ~PWR.auto, autoEvery: mode === 1 ? next.every : 0 }
          const pwrChanged = JSON.stringify(pwrNext) !== JSON.stringify(this.pwr)
          if (JSON.stringify(next) !== JSON.stringify(was) || pwrChanged) {
            await this.block(this.scaled(20), 'writing NVM3')
            this.metSet = next
            this.pwr = pwrNext
            this.log(next.on ? `[BIRB][MET] on: ${this.autoOn() ? `Auto (every ${next.every} min without it)` : next.every ? `every ${next.every} min` : 'after a double press'}, ${next.rssiMin} dBm`
              + `${next.message ? `, "${next.message}"` : ''}` : '[BIRB][MET] off')
            // Any change ends an alert run: the next listen is `every` minutes on.
            this.metRun = 0
            this.metNextKind = 'timer'
            // No listen would end a wish to send (a double press's minute still runs).
            if (next.every === 0) this.metWant = false
            if (!next.on) {
              this.metCancelWindow()
              this.metHush()
              if (this.metSwapTimer) { clearTimeout(this.metSwapTimer); this.metSwapTimer = null }
            }
            // Auto switched on, or timed listens just on awake -- Pass on from
            // off, or every 0 to a time: the first listen in 15 s, as at boot.
            // Every 0 arms none (metArm).
            const soon = (this.autoOn() && !autoWas) || (mWas === 0 && this.listenMin() !== 0 && !this.resting)
            this.metArm(soon ? this.metMs(15_000) : undefined)
            this.rebuildMsd()
            this.changed()
          }
        }
        // ver 3: Auto in flags bit6, the interval now after the message;
        // remeet_h the byte stored.
        const s = this.metSet, m = te.encode(s.message)
        const flags = (s.on ? 1 : 0) | (this.metIssuer ? 2 : 0) | (this.metCertified ? 4 : 0) | (this.metUnitCount ? 8 : 0) | (this.metSendingNow() ? 0x10 : 0)
          | (this.metCantMeet() ? 0x20 : 0) | (this.autoOn() ? 0x40 : 0)
        this.send(c, [0x00, 0x78, GAL.MET, 3, flags, ...u16le(s.every), s.rssiMin & 0xff, s.remeetH, ...u16le(this.metCap()),
          ...u32le(this.metFirstSeq()), ...u32le(this.metNext), ...u32le(this.utcNow()), ...(this.metFp ?? new Uint8Array(8)), m.length, ...m,
          this.listenMin()])
        return
      }
      case GAL.MET_READ: {
        // [10][seq:u32LE][max]: whole entries from the first with seq >= seq.
        if (p.length !== 6) { nack(E.LEN); return }
        if (!this.metUnitCount) { nack(E.FLASH); return }
        // max: raised to the largest entry, capped at what the link takes.
        const from = rd32le(p, 1), max = Math.min(Math.max(p[5], MET.readMin), MET.readCap)
        const out: number[] = []
        let n = 0
        for (const e of this.metEntries()) {
          if (rd32le(e, 2) < from) continue
          if (out.length + e.length > max) break
          out.push(...e)
          n++
        }
        this.send(c, [0x00, 0x78, GAL.MET_READ, n, ...out])
        return
      }
      case GAL.MET_CLEAR: {
        if (p.length !== 1) { nack(E.LEN); return }
        if (!this.metUnitCount) { nack(E.FLASH); return }
        if (this.galleryBusy() || this.metWindow) { nack(E.BUSY); return }
        // The filter's units too, its headers written again -- every tag
        // can be logged again.
        const filter = this.metFroom
        const used = this.metUnits.length + (filter ? MET.filterUnits : 0)
        if (used) await this.block(this.scaled(45 * used), 'erasing Met log')
        // log_erase: a new, empty head first (the count goes on from it), then
        // every other unit erased.
        const pos = this.metNextPos()
        this.metUnits = []
        this.metUnitStart(pos)
        if (filter) {
          this.metFilter = emptyMetFilter()
          this.metForget()
        }
        this.log(`[BIRB][MET] log${filter ? ' and filter' : ''} cleared; the next entry is seq ${this.metNext}`)
        this.changed()
        this.send(c, [0x00, 0x78, GAL.MET_CLEAR])
        return
      }
      case GAL.MET_KEY: {
        // [12][00] status, [12][01] a new pending key, [12][02][cert:64] install;
        // any other op E_VALUE, one of these at another length E_LEN.
        if (p.length < 2) { nack(E.LEN); return }
        const op = p[1]
        if (op > 2) { nack(E.VALUE); return }
        if (p.length !== (op === 2 ? 66 : 2)) { nack(E.LEN); return }
        if (op === 1) {
          await this.block(this.scaled(150), 'making a Met key')
          const k = await p256Generate()
          if (g !== this.generation) return
          this.metPending = k
          this.log('[BIRB][MET] new key made: it waits for its certificate (a reset loses it)')
        } else if (op === 2) {
          const k = this.metPending
          if (!k) { nack(E.SESSION); return }
          const cert = p.slice(2)
          await this.block(this.scaled(MET.checkMs), 'checking the certificate')
          const ok = !!this.metIssuer && await p256Verify(this.metIssuer, cert, metCertMessage(0, this.metAddr, k.pub)) && await p256PairWorks(k)
          if (g !== this.generation) return
          if (!ok) { this.log("[BIRB][MET] certificate refused: not the built-in issuer's, or not for this key"); this.changed(); nack(E.VALUE); return }
          await this.block(this.scaled(20), 'writing NVM3')
          this.metKeyStore = { ...k, cert }
          this.metPending = null
          await this.metCheckKey()
          if (g !== this.generation) return
          this.log('[BIRB][MET] key and certificate installed; its advert signed again')
          this.rebuildMsd()
          this.changed()
        }
        // pub: the pending key while one waits, else the stored one, else zeros.
        const pub = this.metPending?.pub ?? this.metKeyStore?.pub ?? null
        this.send(c, [0x00, 0x78, GAL.MET_KEY, this.metKeyState(), 0, ...this.metAddr, ...(pub ?? new Uint8Array(33)), this.metPending ? 1 : 0])
        return
      }
    }
  }

  /** (Re)start the countdown to the next listen: `ms` from now (an alert
   *  listen), else every `every` minutes -- listenMin's -- and with
   *  none, none (only a double press listens). */
  private metArm(ms?: number) {
    if (this.metTimer) { clearTimeout(this.metTimer); this.metTimer = null }
    this.metAt = null
    this.metDue = false                        // arm_cadence: one due and held is dropped for the new one
    const every = this.listenMin()             // Auto's, or the rest's hourly listen
    if (!this.metActive() || every === 0) return
    // Resting, a tag that can't listen arms nothing at all: no hourly wake for it.
    if (this.resting && !(this.metIssuer && this.metUnitCount > 0 && this.metFilterOk())) return
    const wait = ms ?? this.metMs(every * 60_000)
    this.metAt = Date.now() + wait
    this.metTimer = setTimeout(() => {
      this.metTimer = null
      this.metAt = null
      this.metDue = true
      this.changed()
      this.metKick()
    }, wait)
  }

  /** What holds a listen back: a link open, stealth, a paint or gallery work
   *  queued. A timed paint falling due inside the window doesn't: it cuts
   *  the window short (metCutWindow). */
  private metHeld(): boolean {
    // A paint Smart Power holds is not about to run: it doesn't hold a listen.
    // Nor one the failed paint's latch holds.
    return this.liveHeld() || this.stealth || (!this.paintLatched()
      && ((!!this.live?.pending && !this.powerHeld('live')) || (this.cycleDue && (this.returnPending() || !this.powerHeld('cycle')))))
  }

  /** A main-loop pass: a listen that is due starts, if nothing holds it --
   *  the kind the last listen armed (a timed one, or an alert one). */
  private metKick() {
    // A double press's swap kept for the link it was made over, now
    // closed -- if within a minute of the press.
    if (this.swapDue && this.metCanListen()) {
      this.swapDue = false
      if (Date.now() - this.swapAt > this.metMs(MET.swapDueMs)) this.log('[BIRB][MET] double press: link closed too late, swap dropped')
      else this.metPress()
    }
    if (!this.metDue || this.metWindow || !this.metCanListen() || this.metHeld()) return
    this.metDue = false
    this.metListen(this.metMs(MET.windowMs), this.metNextKind)
  }

  /** A double press (Met on and certified): besides its minute, a 30 s
   *  listen and 60 s of sending -- when it can listen now (birb_meet_swap);
   *  otherwise nothing, and nothing later either. With no timed listens to
   *  come (every 0), the minute's end also ends a wish to send. */
  private metPress() {
    if (!this.metCertified || !this.metCanListen()) return
    this.metSendUntil = Date.now() + this.metMs(MET.pressSendMs)
    if (this.metSwapTimer) clearTimeout(this.metSwapTimer)
    this.metSwapTimer = setTimeout(() => {
      this.metSwapTimer = null
      if (this.metSet.every === 0) this.metWant = false
      if (!this.disposed) this.changed()
    }, this.metMs(MET.pressSendMs))
    this.metListen(this.metMs(MET.pressListenMs), 'press')
  }

  /** Scan for `ms`: what is near at its start, and whatever comes near before
   *  its end (adverts repeat every second: nothing near during it is missed).
   *  A double press during a timed listen stretches it to the press's 30 s.
   *  An alert listen is paid for as it starts: a token from the
   *  bucket, one of the day's 96 and one of the run's. */
  private metListen(ms: number, why: MetWindow['why']) {
    const fresh = !this.metWindow
    const w: MetWindow = this.metWindow
      ?? { heard: new Map(), bits: new Map(), addrs: new Set(), dropped: new Set(), odd: new Set(), why, timer: null }
    if (w.timer) clearTimeout(w.timer)
    w.why = why
    this.metWindow = w
    if (fresh) this.battLoad()               // the scan's load: no rest reading meanwhile
    if (fresh && why === 'alert') {
      this.metTokRefill()
      this.metDay.tokens = Math.max(0, this.metDay.tokens - 1)
      this.metDay.alerts++
      if (this.metRun) this.metRun--
    }
    this.metHearAll(w)
    this.log(`[BIRB][MET] listening for ${why === 'press' ? '30 s (double press)' : why === 'alert'
      ? `1.1 s (alert: ${this.metRun} more in this run at most, ${Math.floor(this.metDay.tokens)} in the bucket, ${this.metDay.alerts} today)` : '1.1 s'}`)
    this.changed()
    w.timer = setTimeout(() => {
      if (this.metWindow !== w) return
      this.metHearAll(w)
      this.metWindow = null
      this.battLoad()                        // nor for a minute after
      this.metCheck(w)
    }, ms)
  }

  /** A listen cut short by a paint, a phone connecting or stealth
   *  (birb_meet's radio_off): what it heard so far is checked, and the next
   *  one is armed from there, as after a whole one. */
  private metCutWindow() {
    const w = this.metWindow
    if (!w) return
    if (w.timer) clearTimeout(w.timer)
    this.metWindow = null
    this.battLoad()
    this.changed()
    this.metCheck(w)
  }

  /** The checks after a listen, from the main loop; counted until they're
   *  done, as rest waits for them. */
  private metCheck(w: MetWindow) {
    this.metChecks++
    void this.run('Met checks', async () => {
      try { await this.metAfter(w) } finally { this.metChecks = Math.max(0, this.metChecks - 1) }
    })
  }

  /** Met off: the listen is dropped unchecked. */
  private metCancelWindow() {
    const w = this.metWindow
    if (!w) return
    if (w.timer) clearTimeout(w.timer)
    this.metWindow = null
    this.battLoad()
    this.changed()
  }

  /** Every Met timer stopped (a reset, dispose). */
  private metStop() {
    if (this.metTimer) { clearTimeout(this.metTimer); this.metTimer = null }
    if (this.metWindow?.timer) clearTimeout(this.metWindow.timer)
    if (this.metSendTimer) { clearTimeout(this.metSendTimer); this.metSendTimer = null }
    if (this.metSwapTimer) { clearTimeout(this.metSwapTimer); this.metSwapTimer = null }
    this.metWindow = null
    this.metAt = null
  }

  /** hush: stealth or Met off -- no reason to send is left, and the
   *  next listen, if any, is a timed one. */
  private metHush() {
    this.swapDue = false
    this.metWant = false
    this.metSendUntil = 0
    this.metFreshUntil = 0
    this.metCourtUntil = 0
    this.metRun = 0
    this.metNextKind = 'timer'
  }

  /** met_forget: nothing in RAM may say who is met or keep it sending
   *  for anyone -- MET_CLEAR, or the filter made again. */
  private metForget() {
    this.metPartners.clear()
    this.metCourtGiven.clear()
    this.metFreshUntil = 0
    this.metCourtUntil = 0
    this.metWant = false
  }

  /** The bucket: a token back every 5 minutes, bit by bit, 12 at most. */
  private metTokRefill() {
    const d = this.metDay, now = Date.now()
    d.tokens = Math.min(MET.alertTokens, d.tokens + Math.max(0, now - d.tokenAt) / this.metMs(MET.tokenMs))
    d.tokenAt = now
  }

  /** What was sent since the last look goes on the day -- as things
   *  stood then (every change of them comes through here, from changed()),
   *  up to when its reasons or the day's 4 h ran out. The day ends 24 h after
   *  it began and the counts start again; the Met bit follows both. A timer
   *  looks again when sending would end by itself. */
  private metAccount() {
    const now = Date.now(), d = this.metDay, cap = this.metMs(MET.sendDayMs)
    const m = this.metMark
    if (m) d.sentMs = Math.min(cap, d.sentMs + Math.max(0, Math.min(now, m.until) - m.at))
    if (now - d.start >= this.metMs(MET_DAY_MS)) {
      d.start = now
      d.sentMs = 0
      d.courtMs = 0
      d.alerts = 0
      this.passWakes = 0                       // The day's Pass wakes too (RAM)
      if (this.metSet.on) this.log('[BIRB][MET] a new day: its 4 h of sending and 96 alert listens start again')
    }
    if (this.metSendTimer) { clearTimeout(this.metSendTimer); this.metSendTimer = null }
    this.metMark = null
    if (this.metSendingNow()) {
      const until = Math.min(this.metWant ? Infinity : Math.max(this.metFreshUntil, this.metCourtUntil, this.metSendUntil), now + cap - d.sentMs)
      this.metMark = { at: now, until }
      this.metSendTimer = setTimeout(() => { this.metSendTimer = null; if (!this.disposed) this.changed() }, Math.max(1, until - now + 1))
    }
    const bit = (this.msd[15] & 0x08) !== 0
    if (bit !== this.metBit() && (this.phase === 'advertising' || this.phase === 'connected')) this.rebuildMsd()
  }

  private metHearAll(w: MetWindow) {
    const now = Date.now()
    this.metNear = this.metNear.filter((t) => t.until > now)
    for (const t of this.metNear) this.metHear(w, t)
  }

  /** What the scan keeps of one tag, at or above rssi_min: the Met bit of its
   *  normal adverts, and its Met advert -- format 1, from a public address --
   *  with the strongest signal heard. The rest is dropped as it arrives. It
   *  also drops its own address and keeps the first 192 addresses heard, a
   *  Met bit alone adding one only while fewer than 96 are kept (a later new
   *  one is ignored this listen); an advert outside the character rules is
   *  dropped there too, and counted. */
  private metHear(w: MetWindow, t: SimMetTag) {
    const rssi = t.rssi + Math.round(Math.random() * 4 - 2)
    if (rssi < this.metSet.rssiMin) return
    const addrHex = hexOf(t.addr)
    const a = t.advert && t.addrType === 0 ? parseMetAdvert(t.advert) : null
    if (t.addrType !== 0 || addrHex === hexOf(this.metAddr)) return
    const good = !!a && metCharsOk(a)
    if (a && !good) w.odd.add(`${addrHex}:${crc32(t.advert!).toString(16)}`)
    if (!t.metBit && !good) return
    if (!w.addrs.has(addrHex)) {
      // Met bits take at most half the table: the rest stays for adverts.
      if (w.addrs.size >= (good ? MET.heardMax : MET.heardMax / 2)) { w.dropped.add(addrHex); return }
      w.addrs.add(addrHex)
    }
    if (t.metBit) w.bits.set(addrHex, Math.max(rssi, w.bits.get(addrHex) ?? -128))
    if (!good) return
    const crc = crc32(t.advert!)
    const key = `${addrHex}:${crc.toString(16)}`
    const had = w.heard.get(key)
    if (!had || rssi > had.rssi) w.heard.set(key, { addr: t.addr, addrHex, advert: a!, rssi, key, crc })
  }

  /** After a listen (birb_meet.c after_listen and check_one). A Met bit from
   *  an address not met, whose certificate hasn't failed, makes it a tag
   *  asking. Adverts with a key not met (two per address at most, none with a
   *  failure remembered) go into a draw, 10 kept by reservoir sampling so
   *  neither a flood nor a crowd of met tags chooses what is checked. The
   *  drawn ones are checked from a random one on, two checks a tag
   *  (certificate, then signature), 16 in all (20 after a double press); a
   *  verified tag is logged and filed. Failures are remembered 8 h: a
   *  certificate by address, key and certificate, a signature by address and
   *  advert. Then metDecide. */
  private async metAfter(w: MetWindow) {
    if (!this.metActive()) return
    const g = this.generation
    const t0 = Date.now()
    for (const [k, until] of this.metFailed) if (until <= t0) this.metFailed.delete(k)
    const f = this.metFilter
    if (!f || !this.metFilterOk()) {
      this.metForget()
      this.metDecide(w.why, [])
      this.metLast = 'the filter is out of order: nothing checked'
      this.changed()
      return
    }
    const failMs = this.metMs(MET.failH * 3_600_000)
    const own = this.metKeyStore ? hexOf(this.metKeyStore.pub) : null
    const certKey = (h: MetHeard) => `c:${h.addrHex}:${hexOf(h.advert.pub)}${hexOf(h.advert.cert)}`
    const seen = new Map<string, { draws: number; met: boolean | null; court: boolean }>()
    const entry = (a: string) => {
      let e = seen.get(a)
      if (!e) seen.set(a, e = { draws: 0, met: null, court: false })
      return e
    }
    const addrMet = (a: string) => { const e = entry(a); e.met ??= f.addrs.has(a); return e.met }
    const partner = (a: string) => {
      let p = this.metPartners.get(a)
      if (!p) this.metPartners.set(a, p = { bit: false, unchk: false, charge: false, credit: this.metMs(MET.partnerSendMs), from: Date.now() })
      return p
    }
    for (const a of w.bits.keys()) if (!addrMet(a) && !this.metFailed.has(`a:${a}`)) partner(a).bit = true
    const cands: (MetHeard | undefined)[] = []
    let drawn = 0, met = 0
    for (const h of w.heard.values()) {
      const e = entry(h.addrHex)
      if (e.draws >= 2) continue                              // a third different advert: only its signal counts
      if (this.metFailed.has(`s:${h.key}`)) continue           // its signature failed: no draw
      if (hexOf(h.advert.pub) === own) continue
      const fp = hexOf(await metFingerprint(h.advert.pub))
      if (f.fps.has(fp)) {
        e.draws++
        met++
        if (addrMet(h.addrHex)) e.court = true
        continue
      }
      if (this.metFailed.has(certKey(h))) continue            // its certificate failed: no draw
      e.draws++
      partner(h.addrHex).unchk = true
      drawn++
      const j = drawn <= MET.cands ? drawn - 1 : Math.floor(Math.random() * drawn)
      if (j < MET.cands) cands[j] = h
    }
    const budget0 = w.why === 'press' ? MET.checksPress : MET.checks39
    let budget = budget0, logged = 0, failed = 0
    const first = Math.floor(Math.random() * MET.cands)
    for (let i = 0; i < MET.cands && budget >= 2; i++) {
      const c = cands[(first + i) % MET.cands]
      if (!c) continue
      const p = this.metPartners.get(c.addrHex)
      const fpb = await metFingerprint(c.advert.pub), fp = hexOf(fpb)
      // Met since it was heard: another advert of its tag logged just now.
      if (!f.fps.has(fp)) {
        budget--
        await this.block(this.scaled(MET.checkMs), 'checking Met tags')
        if (g !== this.generation) return
        if (!this.metIssuer || !await metCertOk(this.metIssuer, 0, c.addr, c.advert)) {
          failed++
          this.metFailed.set(certKey(c), Date.now() + failMs)
          this.metFailed.set(`a:${c.addrHex}`, Date.now() + failMs)
          if (p) p.bit = false
          // No sending for it, nor a rest wake, until its credit day renews.
          if (p) p.credit = 0
          this.log(`[BIRB][MET] ${c.advert.name} (${c.addrHex}): its certificate doesn't check out -- not logged`)
        } else {
          budget--
          await this.block(this.scaled(MET.checkMs), 'checking Met tags')
          if (g !== this.generation) return
          if (!await metSigOk(0, c.addr, c.advert)) {
            failed++
            this.metFailed.set(`s:${c.key}`, Date.now() + failMs)
            this.log(`[BIRB][MET] ${c.advert.name} (${c.addrHex}): its signature doesn't check out -- not logged`)
          } else {
            this.metFailed.delete(`a:${c.addrHex}`)
            if (p) p.bit = false
            await this.block(this.scaled(5), 'writing Met log')
            if (g !== this.generation) return
            const seq = this.metNext
            await this.metAppend(metEntryBytes(seq, this.utcNow(), c.rssi, 0, c.addr, fpb, c.advert.name, c.advert.message))
            if (g !== this.generation) return
            f.fps.add(fp)
            f.addrs.add(c.addrHex)
            // That tag was sending: it may not have heard this one's yet (unless
            // stealth began: it cut this listen short, and starts no sending).
            if (!this.stealth) this.metFreshUntil = Date.now() + this.metMs(MET.freshMs)
            logged++
            this.log(`[BIRB][MET] logged ${c.advert.name} (${fp.slice(0, 8)}) at ${c.rssi} dBm, seq ${seq}: met from now on`)
          }
        }
      }
      if (p) p.unchk = false
    }
    const unchecked = [...this.metPartners.values()].filter((p) => p.unchk).length
    this.metDecide(w.why, [...seen].filter(([, e]) => e.court).map(([a]) => a), logged, w.addrs.size)
    const ads = w.heard.size
    this.metLast = [
      ads ? `${ads} Met ${ads === 1 ? 'advert' : 'adverts'} heard` : 'no Met adverts heard',
      met ? `${met} met already, not checked` : '', budget0 - budget ? `${budget0 - budget} checks` : '',
      logged ? `${logged} logged` : '', failed ? `${failed} failed ${failed === 1 ? 'its' : 'their'} checks` : '',
      unchecked ? `${unchecked} not checked this time` : '', w.odd.size ? `${w.odd.size} dropped` : '',
      w.dropped.size ? `${w.dropped.size} more addresses ignored` : '',
    ].filter(Boolean).join(', ')
    this.log(`[BIRB][MET] ${w.why === 'press' ? 'double press' : w.why === 'alert' ? 'alert' : 'timed'} listen: ${this.metLast}`)
    this.changed()
    // A listen that logged a tag it hadn't met flashes, if the owner
    // turned that on -- a resting tag too (whether the listen woke it or not).
    if (logged) await this.passFlash('pass')
  }

  /** NVM3 0x0F440C as the firmware reads it: nothing stored is off, green. */
  private passLedNow(): SimPassLed { return this.passLed ?? PASS_LED_DEFAULT }

  /** The Pass flash in the owner's colour, from inside a job (the Met checks,
   *  or PASS_LED's preview): only with the flash on, never over an LED
   *  pattern that is running (a phone's 0x73 one; a button's runs in its own
   *  job, so it is over by now), and never in stealth. */
  private async passFlash(why: 'pass' | 'preview') {
    const s = this.passLedNow()
    if (!(s.flags & PASS_LED_ON) || this.stealth) return
    if (this.ledActive) { this.log('[BIRB][MET] pass flash skipped: an LED pattern is running'); this.changed(); return }
    if (why === 'pass') this.passFlashes++
    this.log(`[BIRB][MET] ${why === 'pass' ? 'pass flash' : 'pass flash preview'} ${hex2(s.colour)}`)
    await this.playLed(passFlashPattern(s.colour), true)
  }

  /** decide: which tags not met are asking -- a Met bit while this tag can
   *  send, an advert not checked this time -- each paying for the sending it
   *  asked for until this listen, out of its 20 minutes a day. Then the next
   *  listen: while they ask, an alert listen a minute on (two quiet ones end
   *  a run). Sending for them until 2 listens in a row find none, or all have
   *  used their time. And a courtesy burst for a met tag heard sending
   *  (`court`), never for anyone's own reason, so two tags that have met
   *  stop. */
  private metDecide(kind: MetWindow['why'], court: string[], logged = 0, crowd = 0) {
    const now = Date.now(), d = this.metDay
    // The order: the partners as if awake (cs_awake) -- a resting tag that
    // could send is woken by them -- then the Pass hold, Auto's marks and the
    // wake, and only then the interval and can_send for the rest.
    const csAwake = this.metCanSend(true)
    let reason = 0, capped = false
    // A listen sooner than armed (a double press) is paid only up to now.
    const owed = Math.min(this.metOwed, now - this.metOwedAt)
    for (const p of this.metPartners.values()) {
      if (p.charge) p.credit = Math.max(0, p.credit - owed)
      const r = p.unchk || (p.bit && csAwake)
      p.bit = p.unchk = p.charge = false
      if (!r) continue
      if (now - p.from >= this.metMs(MET_DAY_MS)) { p.credit = this.metMs(MET.partnerSendMs); p.from = now }
      if (p.credit <= 0) { capped = true; continue }
      reason++
      p.charge = true
    }
    if (reason || logged) { this.metUnmetAt = now; this.pwrHold() }
    if (crowd >= AUTO.crowdTags) this.metCrowdAt = now
    if (this.resting && (reason || logged)) {
      if (this.passWakes < PWR.passWakes) this.pwrWake(logged ? 'met' : 'pass')
      else this.log(`[BIRB][PWR] a tag not met is near, but ${PWR.passWakes} Pass wakes today: resting on`)
    }
    const every = this.listenMin()
    const cs = this.metCanSend()
    this.metTokRefill()
    const alert = kind === 'alert'
    if (reason) this.metAQuiet = 0
    else if (alert) this.metAQuiet++
    let next: 'timer' | 'alert' = 'timer'
    // None in stealth: a listen it cut short is checked in it, and starts no
    // run. None while resting: it listens hourly then, nothing more.
    if (every && this.metFilterOk() && !this.stealth && !this.resting && d.alerts < MET.alertDay && (reason || (alert && this.metAQuiet < MET.alertQuiet))) {
      if (!alert) this.metRun = MET.alertRun
      if (this.metRun && d.tokens >= 1) next = 'alert'
    }
    if (next === 'timer' && every && (alert || reason)) {
      const why = !this.metFilterOk() ? 'the filter is out of order'
        : this.stealth ? 'stealth'
          : this.resting ? 'resting'
          : d.alerts >= MET.alertDay ? `${MET.alertDay} alert listens today`
            : !reason && this.metAQuiet >= MET.alertQuiet ? `${MET.alertQuiet} quiet listens in a row`
              : !this.metRun ? `${MET.alertRun} in a row` : 'the bucket is empty'
      this.log(`[BIRB][MET] ${alert ? 'alert run over' : 'no alert listen'}: ${why}; the next listen in ${every} min`)
    }
    if (next === 'timer') this.metRun = this.metAQuiet = 0
    this.metNextKind = next
    const gap = next === 'alert' ? this.metMs(MET.alertMs) : this.metMs(every * 60_000)
    this.metArm(gap)
    // Each tag asking owes the sending until the next listen (with every 0, the double press's minute).
    this.metOwed = Math.min(every ? gap : this.metMs(MET.pressSendMs), this.metMs(MET.owedMaxMs))
    this.metOwedAt = now
    // With no listens to come (every 0), only within a double press's minute:
    // nothing would end it after.
    if (reason && cs && (every || now < this.metSendUntil)) {
      if (!this.metWant) this.log(`[BIRB][MET] sending its advert: ${reason} ${reason === 1 ? 'tag' : 'tags'} near that it hasn't met`)
      this.metWant = true
      this.metQuiet = 0
    } else if (capped || !cs || every === 0 || (this.metWant && ++this.metQuiet >= MET.quietStop)) {
      if (this.metWant) {
        this.log(`[BIRB][MET] sending stopped: ${capped ? 'every tag asking has used its 20 minutes today' : !cs ? "it can't send now"
          : every === 0 ? 'no listens to come (only after a double press)' : 'nobody new near for 2 listens'}`)
      }
      this.metWant = false
    }
    if (cs && !this.metWant && now >= this.metFreshUntil && now >= this.metCourtUntil
      && d.courtMs + this.metMs(MET.courtMs) <= this.metMs(MET.courtDayMs) && now - this.metCourtAt[0] >= this.metMs(3_600_000)) {
      for (const a of court) {
        const at = this.metCourtGiven.get(a)
        if (at !== undefined && now - at < this.metMs(MET.courtTagH * 3_600_000)) continue
        this.metCourtGiven.set(a, now)
        this.metCourtAt = [this.metCourtAt[1], now]
        this.metCourtUntil = now + this.metMs(MET.courtMs)
        d.courtMs += this.metMs(MET.courtMs)
        this.log(`[BIRB][MET] courtesy: 90 s of sending for a tag it has met, heard sending (${a})`)
        break
      }
    }
  }

  /** For the panel. */
  private metView(): SimMetView {
    const now = Date.now(), d = this.metDay
    return {
      ...this.metSet,
      key: (['none', 'certified', 'uncertified', 'noIssuer'] as const)[this.metKeyState()],
      issuer: this.metIssuer ? this.metIssuerKind : null,
      pending: this.metPending !== null,
      units: this.metUnitCount,
      entries: this.metEntries().length,
      nextSeq: this.metNext,
      sending: this.metWantsSend(),
      listening: this.metWindow !== null,
      listenAt: this.metAt,
      held: this.metDue && this.metWindow === null,
      near: this.metNear.filter((t) => t.until > now).map((t) => ({ label: t.label, rssi: t.rssi, until: t.until, fake: t.fake, advert: t.advert !== null })),
      last: this.metLast,
      once: true,
      cantMeet: this.metCantMeet(),
      noRoom: !this.metFroom,
      metTags: this.metFilterOk() ? this.metFilter!.fps.size : null,
      alert: {
        next: this.metNextKind === 'alert', run: this.metRun, today: d.alerts,
        tokens: Math.min(MET.alertTokens, d.tokens + Math.max(0, now - d.tokenAt) / this.metMs(MET.tokenMs)),
      },
      why: !this.metWantsSend() ? [] : [
        ...(this.metWant ? ['near' as const] : []), ...(now < this.metFreshUntil ? ['logged' as const] : []),
        ...(now < this.metCourtUntil ? ['courtesy' as const] : []), ...(now < this.metSendUntil ? ['press' as const] : []),
      ],
      sentToday: Math.min(1, d.sentMs / this.metMs(MET.sendDayMs)),
      bit: (this.msd[15] & 0x08) !== 0,
      passLed: { on: (this.passLedNow().flags & PASS_LED_ON) !== 0, colour: this.passLedNow().colour, flashes: this.passFlashes },
    }
  }

  /** A tag comes near for `stayMs` (real ms): its adverts reach this tag's
   *  radio (sim/met.ts simNeighbour, simForgery). A listen running now hears
   *  it at once. */
  metNearby(t: SimMetTag, stayMs: number) {
    // A tag sends one advert at a time: a newer one from the same tag (its
    // address and label) replaces what it sent before. A forgery from its
    // address is another sender.
    const addr = hexOf(t.addr)
    this.metNear = [...this.metNear.filter((n) => n.until > Date.now() && !(hexOf(n.addr) === addr && n.label === t.label)),
      { ...t, until: Date.now() + stayMs }]
    if (this.metWindow) this.metHear(this.metWindow, t)
    this.log(`[SIM] ${t.label} is near (${t.rssi} dBm) for ${Math.round(stayMs / 1000)} s`)
    this.changed()
    setTimeout(() => { if (!this.disposed) this.changed() }, stayMs + 5)
  }

  /** The demo only: what is near is heard and checked at once, a phone
   *  connected or not (a real tag never listens while connected). */
  async demoMeetNow(): Promise<void> {
    if (this.metWindow || !this.metCertified || !this.metCanListen(true)) return
    const w: MetWindow = { heard: new Map(), bits: new Map(), addrs: new Set(), dropped: new Set(), odd: new Set(), why: 'press', timer: null }
    this.metHearAll(w)
    this.metChecks++
    try { await this.run('Met checks', () => this.metAfter(w)) } finally { this.metChecks = Math.max(0, this.metChecks - 1) }
  }

  /** The log as it stands, oldest first (the panel's latest meetings, and tests). */
  metLogEntries(): { seq: number; time: number; rssi: number; name: string; message: string }[] {
    return this.metEntries().map((e) => {
      const n = e[26], m = e[27 + n]
      return { seq: rd32le(e, 2), time: rd32le(e, 6), rssi: (e[10] << 24) >> 24, name: td.decode(e.subarray(27, 27 + n)), message: td.decode(e.subarray(28 + n, 28 + n + m)) }
    })
  }

  /** The tags near it walk away: all of them, or the one with `label`. */
  metLeave(label?: string) {
    this.metNear = this.metNear.filter((n) => label !== undefined && n.label !== label)
    this.changed()
  }

  /** This tag as another one's radio hears it (a test of two tags meeting):
   *  its Met advert, as it sounds while sending, and its Met bit -- while
   *  that bit is up (on, certified, able to take part), and none
   *  while a phone is connected, it paints or it is in stealth. */
  async metHeardAs(rssi = -60): Promise<SimMetTag | null> {
    const k = this.metKeyStore
    if (!k || !this.metActive() || !this.metBit() || this.conn || this.stealth || this.advPaused) return null
    const sig = await p256Sign(k.priv, metAdvertSigned(0, this.metAddr, this.name, this.metSet.message))
    const advert = metAdvertBytes({ name: this.name, message: this.metSet.message, pub: k.pub, cert: k.cert, sig })
    return { label: this.name, addrType: 0, addr: this.metAddr, advert, metBit: true, rssi, fake: false }
  }

  /** Give the tag a key pair and a certificate from `issuer` straight away,
   *  as the issuer's own app would over a link (MET_KEY [01] then [02]): the
   *  panel's Certify, and demo seeding. */
  async seedMetCertificate(issuer: SimIssuer) {
    await this.metIssuerReady
    const k = await p256Generate()
    const cert = await certify(issuer, 0, this.metAddr, k.pub)
    this.metKeyStore = { ...k, cert }
    this.metPending = null
    await this.metCheckKey()
    this.rebuildMsd()
    this.changed()
  }

  /** Build the firmware with another issuer public key (65 B), or none
   *  (null), as if flashed so: the key is checked against it again. */
  async seedIssuer(pub: Uint8Array | null, kind: 'sim' | 'other' = 'other') {
    await this.metIssuerReady
    this.metIssuerSeeded = true
    this.metIssuer = pub
    this.metIssuerKind = pub ? kind : null
    await this.metCheckKey()
    this.rebuildMsd()
    this.changed()
  }

  /** Met's settings, as a phone would set them (not validated; demo seeding):
   *  like a MET set, it ends an alert run, and with every 0 a wish to send. */
  seedMet(s: Partial<MetSettings>) {
    this.metSet = { ...this.metSet, ...s }
    this.metRun = 0
    this.metNextKind = 'timer'
    if (this.metSet.every === 0) this.metWant = false
    this.metArm()
    this.rebuildMsd()
    this.changed()
  }

  /** A log entry, as if `t` had been met at `utc` (demo seeding); filed in
   *  the filter too, met from now on. */
  async seedMetEntry(t: { name: string; message: string; pub: Uint8Array; addr: Uint8Array }, rssi: number, utc: number) {
    if (!this.metUnitCount) return
    const fp = await metFingerprint(t.pub)
    const e = metEntryBytes(this.metNext, utc, rssi, 0, t.addr, fp, t.name, t.message)
    await this.metAppend(e)
    if (this.metFroom) this.metFile(e)
    this.changed()
  }

  /** The Met day's counts, as if this much had happened today: tag
   *  minutes of sending (of courtesy bursts among them), alert listens,
   *  tokens in the bucket, and tag minutes until the day ends (tests). */
  seedMetDay(s: { sentMin?: number; courtMin?: number; alerts?: number; tokens?: number; endsInMin?: number }) {
    this.metAccount()
    const d = this.metDay, now = Date.now()
    if (s.sentMin !== undefined) d.sentMs = Math.min(this.metMs(MET.sendDayMs), this.metMs(s.sentMin * 60_000))
    if (s.courtMin !== undefined) d.courtMs = this.metMs(s.courtMin * 60_000)
    if (s.alerts !== undefined) d.alerts = s.alerts
    if (s.tokens !== undefined) { d.tokens = Math.min(MET.alertTokens, s.tokens); d.tokenAt = now }
    if (s.endsInMin !== undefined) d.start = now - this.metMs(MET_DAY_MS) + this.metMs(s.endsInMin * 60_000)
    this.rebuildMsd()
    this.changed()
  }

  // ------------------------------------------------------------ dev seeding
  /** Store a frame (and optionally a live layout) straight into flash, as if
   *  uploaded (demo seeding). */
  seedSlot(slot: number, frame: Uint8Array, url = '', live?: Uint8Array) {
    const bad = live ? validateLayout(live, LIVE.widest) : null
    if (bad) throw new Error(bad)
    if (frame.length !== this.geo.frameBytes) throw new Error(`a ${this.geo.glass.name} tag's frame is ${this.geo.frameBytes} B, not ${frame.length}`)
    if (!Number.isInteger(slot) || slot < 0 || slot >= this.slotCount) throw new Error(`this tag has ${this.slotCount} slots, no slot ${slot}`)
    this.slots[slot] = { frame: frame.slice(), crc: crc32(frame), url: te.encode(url).subarray(0, URL_MAX), live: live ? live.slice() : null,
      w: this.geo.w, h: this.geo.h, stride: this.sgeo.stride }
    this.clobberSlot(slot)
    this.changed()
  }
  /** Set the clock as if a phone had (demo seeding, and the sim panel). */
  seedClock(utc: number, tzMin: number) {
    this.clock = { base: utc, at: Date.now(), tz: tzMin }
    this.changed()
  }
  /** Put a frame on the glass directly (demo seeding): a picture, so
   *  stealthScreenWord is cleared as a paint of it would. */
  seedScreen(frame: Uint8Array, cur = 0xff) {
    this.screen = frame.slice()
    this.cur = cur
    this.stealthScreenWord = false
    this.changed()
  }
  /** Store an orientation (rot 0..3, or null) as if a phone had (demo seeding). */
  seedOrientation(rot: number | null) {
    this.orient = rot
    this.changed()
  }
  /** Store a name (null = the default) as if a phone had; not validated. */
  seedName(name: string | null) {
    this.customName = name
    this.changed()
  }
  /** Store an auto-cycle period (0 = off, else 5..1440 min) as if a phone had. */
  seedCycle(minutes: number) {
    this.cycleMin = minutes
    this.armCycle()
    this.changed()
  }
  /** Replace the PIN state directly (demo seeding). An owner's PIN (not
   *  mustChange) goes into NVM3 too, as SET_PIN puts it, so new batteries
   *  keep it; a random one never does. */
  seedPin(pin: string, mustChange = false) {
    this.buram = { pin, mustChange, fails: 0, lockedOut: false }
    this.shown = true
    if (!mustChange && PIN_RE.test(pin)) this.ownerPin = pin
    this.changed()
  }

  /** The version the tag reports, nothing else: it still runs as this build
   *  (tests of the app's handling of an older reported version). */
  seedFirmware(major: number, minor: number, patch = 0) {
    this.fw = { ...this.fw, major, minor, patch }
    this.changed()
  }
}
