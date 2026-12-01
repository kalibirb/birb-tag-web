/**
 * BirB Tag wire protocol. The firmware is the source of truth
 * (include/opendisplay_protocol.h, then the handlers). py-opendisplay lags, and
 * two of its bugs are deliberately not ported: it masks 0x8000 over every
 * frame, so a NACK [FF][71] reads as an ACK, and it maps DEEP_SLEEP to 0x0052
 * (it is 0x0053).
 *
 * No length prefix in either direction:
 *   host -> device   [cmdHi][cmdLo][payload...]     opcode BIG-endian
 *   device -> host   [status][cmdEchoLow][data...]  echo is the LOW byte only
 * Payload multi-byte fields are LITTLE-endian, except every NFC length, which
 * is BIG-endian.
 */
import { TAG_NAME_MAX, TAG_NAME_PREFIX } from './bootscreen.ts'
import { PANELS, panelFor, panelOfFrame, type Panel } from './panel.ts'

export const GATT = {
  /** Service and characteristic share the 16-bit UUID 0x2446, written out in
   *  full: Bluefy may not take the bare number. */
  service: '00002446-0000-1000-8000-00805f9b34fb',
  characteristic: '00002446-0000-1000-8000-00805f9b34fb',
  /** OD_PIPE_MAX_PAYLOAD, also the GATT max value length: the stack rejects an
   *  oversize write (a rejected promise, not a NACK). */
  maxWrite: 244,
} as const

export const CMD = {
  REBOOT: 0x000f,
  CONFIG_READ: 0x0040,
  CONFIG_WRITE: 0x0041,
  CONFIG_CHUNK: 0x0042,
  FIRMWARE_VERSION: 0x0043,
  /** Returns the 16-byte MsdAdvertisement the tag also broadcasts. */
  READ_MSD: 0x0044,
  /** Reset into the Silicon Labs AppLoader. PIN-gated. The tag acks [00 51],
   *  closes the link, then resets; the AppLoader advertises as "OTA" at the
   *  same address (lib/ota.ts). */
  ENTER_DFU: 0x0051,
  DEEP_SLEEP: 0x0053,
  DIRECT_WRITE_START: 0x0070,
  DIRECT_WRITE_DATA: 0x0071,
  DIRECT_WRITE_END: 0x0072,
  /** Refresh success echo: the SAME byte as LED_ACTIVATE. Safe only because
   *  every operation runs under the transaction lock, and why the transport
   *  matches on a predicate rather than a Map<opcode, resolver>. */
  REFRESH_OK: 0x0073,
  REFRESH_TIMEOUT: 0x0074,
  /** [led_instance:1][flash_config:12], OpenEPaperLink's pattern language. */
  LED_ACTIVATE: 0x0073,
  /** [led_instance:1]. Works on the Silabs target: the header's "NO LED_STOP"
   *  is for nRF52811 only. */
  LED_STOP: 0x0075,
  NFC: 0x0083,
  /** BirB Tag gallery, sub-commanded on payload[0]. 0x0078..0x007B are unused
   *  upstream. */
  GALLERY: 0x0078,
  /** Session PIN unlock: the 6 ASCII digits on the tag's boot screen. ACK
   *  data[0] is PIN.CHANGE_REQUIRED when that was the random power-on PIN. */
  UNLOCK: 0x0079,
  /** Replace the PIN. Needs an unlocked connection. Kept in backup RAM and in
   *  flash (NVM3 0x0F4405), so it survives reboots, updates, deep sleep and
   *  new batteries. */
  SET_PIN: 0x007a,
} as const

export const STATUS = { ACK: 0x00, NACK: 0xff } as const

/** BirB Tag PIN codes, in data[0]. */
export const PIN = {
  /** NACK on a gated command: this connection has not unlocked. */
  REQUIRED: 0xa1,
  /** NACK on a gated command, or ACK on UNLOCK: the tag is still on the random
   *  PIN it showed on its screen, and only SET_PIN is allowed until it's replaced. */
  CHANGE_REQUIRED: 0xa2,
} as const

/** Did this UNLOCK ack say "unlocked, but only to set a new PIN"? */
export const unlockNeedsNewPin = (f: Frame): boolean =>
  f.status === STATUS.ACK && f.data[0] === PIN.CHANGE_REQUIRED

export const NFC_SUB = {
  READ: 0x00,
  WRITE: 0x01,
  WRITE_START: 0x10,
  WRITE_DATA: 0x11,
  WRITE_END: 0x12,
} as const

export const NFC_REC = { TEXT: 0, URI: 1, WELL_KNOWN_RAW: 2, MIME: 3, RAW_NDEF: 4 } as const

/** NDEF record ceilings. The chip's data blocks are addressed by one I2C
 *  byte, 0x10 per block, so the firmware reaches 15 blocks: 240 B. A longer
 *  record is refused (FF 83 FF 06) before anything is written; READ returns up
 *  to 240 B, at most 238 data bytes per reply (older firmware: 128 B). A URI
 *  record is the URL + 5. */
export const NFC_LIMITS = {
  writeRecordMax: 240, readRecordMax: 240, legacyReadRecordMax: 128, replyDataMax: 238, uriOverhead: 5,
} as const

/** The app's limit for an NFC link it writes (a slot's WRITE_START tail and
 *  the tag's own), in bytes of UTF-8: what the tag keeps per slot and LIST
 *  returns whole; as a URI record (85 B) any firmware reads it back. */
export const NFC_LINK_MAX = 80
/** A link's length as the tag counts it: bytes of UTF-8. */
export const linkBytes = (url: string): number => new TextEncoder().encode(url).length

/** NFC NACK codes, the 4th byte of [FF][83][FF][err] (data[1], not data[0]). */
export const NFC_ERR = {
  MALFORMED: 0x01, READ_FAILED: 0x02, WRITE_FAILED: 0x03, SUB: 0x04, REC_TYPE: 0x05,
  /** A record over 240 B, single-shot or at a chunked START; or START total 0. */
  LEN: 0x06,
  NO_START: 0x07, OVERFLOW: 0x08, END_MISMATCH: 0x09,
} as const

/** Content push. 230 divides the 2.6" panel's 16,560 B into 72; the 2.9"'s
 *  16,128 B go as 70 and a last 28. The protocol maximum is 242 (244 - 2). */
export const PUSH = { chunkSize: 230 } as const

export const CONFIG = { chunkSize: 200, firstPayloadExact: 202, maxSize: 2048 } as const

/** Timeouts in ms. The 90 s values are load-bearing: the device blocks inside
 *  its END handler for up to 60 s of panel refresh before acking. */
export const TIMEOUT = {
  startAck: 10_000,
  chunkAck: 90_000,
  endAck: 90_000,
  refresh: 90_000,
  ordinary: 5_000,
  configReadFirst: 10_000,
  configReadNext: 2_000,
  /** 5 s for EVERY frame, not the 2 s read timeout: the final ack follows an
   *  NVM3 write plus a full config reparse and live reapply. */
  configWrite: 5_000,
  nfcCommit: 15_000,
  nfcChunk: 5_000,
  /** ENTER_DFU echo. The tag may close the link before the echo is seen,
   *  which also means "entered". */
  dfuEcho: 1_500,
  /** After FACTORY_RESET's ack the tag closes the link from its main loop;
   *  if it hasn't by then, the app closes it (the wipe waits for that). */
  resetClose: 3_000,
  /** MET_CLEAR: up to 36 flash erases of up to 400 ms each. */
  metClear: 20_000,
  /** MET_KEY: making a P-256 key pair, or checking a certificate and saving
   *  the key to NVM3 and signing the advert again. */
  metKey: 10_000,
} as const

export interface Frame {
  status: number
  echo: number
  data: Uint8Array
  /** Total wire length, including the 2-byte header (assertAck needs it). */
  len: number
}

export function encodeFrame(cmd: number, payload: Uint8Array | number[] = []): Uint8Array {
  const body = payload instanceof Uint8Array ? payload : Uint8Array.from(payload)
  const out = new Uint8Array(2 + body.length)
  out[0] = (cmd >> 8) & 0xff
  out[1] = cmd & 0xff
  out.set(body, 2)
  if (out.length > GATT.maxWrite) {
    throw new Error(`frame ${out.length} B exceeds the ${GATT.maxWrite} B GATT limit`)
  }
  return out
}

export function decodeFrame(buf: Uint8Array): Frame {
  if (buf.length < 2) throw new Error(`notification too short: ${buf.length} B`)
  return { status: buf[0], echo: buf[1], data: buf.subarray(2), len: buf.length }
}

const hx = (n: number) => `0x${n.toString(16).padStart(2, '0')}`

/**
 * Classify a reply. `status === 0x00` alone is not success:
 *   [0x00][echo][0xFE]  authentication required
 *   [0x00][echo][0xFF]  decrypt failure
 *   [0xFF][echo][0xFE]  frame too long (undocumented code)
 * The header documents auth-required as a leading 0xFE status byte; the
 * firmware puts 0xFE in data[0]. The firmware wins.
 */
export function assertAck(f: Frame, what: string): void {
  // "Authenticate first": with Home Assistant access on, a BirB Tag sends it to
  // a link that hasn't unlocked. For this page, that means the PIN.
  if (f.len === 3 && f.status === STATUS.ACK && f.data[0] === 0xfe) {
    throw new Error(`${what}: locked — enter the ${PIN_DIGITS}-digit PIN shown on the tag`)
  }
  if (f.len === 3 && f.status === STATUS.ACK && f.data[0] === 0xff) {
    throw new Error(`${what}: decrypt failure`)
  }
  if (f.len === 3 && f.status === STATUS.NACK && f.data[0] === 0xfe) {
    throw new Error(`${what}: frame too long for the device`)
  }
  if (f.status === STATUS.NACK) {
    if (f.data[0] === PIN.REQUIRED) {
      throw new Error(`${what}: locked — enter the ${PIN_DIGITS}-digit PIN shown on the tag`)
    }
    // Still on the random power-on PIN, which anyone near the screen could read.
    if (f.data[0] === PIN.CHANGE_REQUIRED) {
      throw new Error(`${what}: set your own PIN first`)
    }
    if (f.echo === (CMD.NFC & 0xff) && f.data[0] === 0xff && f.data.length >= 2) throw new Error(nfcErrorText(f.data[1]))
    if (f.echo === (CMD.GALLERY & 0xff) && f.data.length >= 2) throw new Error(galleryErrorText(f.data[0], f.data[1]))
    const err = f.data.length ? ` (err ${hx(f.data[0])})` : ''
    throw new Error(`${what}: NACK${err}`)
  }
  if (f.status !== STATUS.ACK) {
    throw new Error(`${what}: unknown status ${hx(f.status)}`)
  }
}

/** Throw unless `frame` is a whole frame for one of the panels, or for the
 *  given byte count (the tag's INFO frame bytes) when there is one. A frame
 *  for the other panel says so in words. */
export function assertFrame(frame: Uint8Array, want?: number | null): void {
  if (want != null ? frame.length !== want : !PANELS.some((p) => p.frameBytes === frame.length)) {
    const made = panelOfFrame(frame.length), tag = want != null ? panelOfFrame(want) : null
    if (made && tag) {
      throw new Error(`That picture is for the ${made.name} screen, but this tag has the ${tag.name} one. Give the editor a moment to fit it, then try again.`)
    }
    const sizes = want != null ? `${want}` : PANELS.map((p) => p.frameBytes).join(' or ')
    throw new Error(`frame must be exactly ${sizes} B, got ${frame.length}`)
  }
}

/** Split a frame into push chunks. Undershoot is fatal and overshoot is
 *  silently accepted at the wrong colour offset, so the length is checked
 *  here; Link.pushFrame checks the panel against the tag's INFO. */
export function pushChunks(frame: Uint8Array): Uint8Array[] {
  assertFrame(frame)
  const out: Uint8Array[] = []
  for (let o = 0; o < frame.length; o += PUSH.chunkSize) {
    const c = frame.subarray(o, Math.min(o + PUSH.chunkSize, frame.length))
    // The device rejects a zero-length 0x71 payload.
    if (c.length === 0) throw new Error('empty push chunk')
    out.push(c)
  }
  return out
}

export interface ConfigWritePlan {
  /** Payload for 0x0041, excluding the 2-byte opcode header. */
  first: Uint8Array
  /** Payloads for each subsequent 0x0042. */
  rest: Uint8Array[]
  singleShot: boolean
}

/**
 * Plan a config write. The device's length discrimination has three traps:
 *   <= 200  single shot, saves immediately; a following 0x42 NACKs
 *   == 201  device ACKs having saved NOTHING, then waits for a 1-byte chunk
 *   203..242 takes the prefixed branch, clamps data to 200, SILENTLY DROPS the
 *            rest, and commits a garbled config with clean ACKs
 * So a chunked first payload must be EXACTLY 202 bytes: 2 length + 200 data.
 */
export function planConfigWrite(config: Uint8Array): ConfigWritePlan {
  if (config.length === 0 || config.length > CONFIG.maxSize) {
    throw new Error(`config must be 1..${CONFIG.maxSize} B, got ${config.length}`)
  }
  if (config.length <= CONFIG.chunkSize) {
    return { first: config.slice(), rest: [], singleShot: true }
  }
  const first = new Uint8Array(CONFIG.firstPayloadExact)
  first[0] = config.length & 0xff
  first[1] = (config.length >> 8) & 0xff
  first.set(config.subarray(0, CONFIG.chunkSize), 2)

  const rest: Uint8Array[] = []
  for (let o = CONFIG.chunkSize; o < config.length; o += CONFIG.chunkSize) {
    rest.push(config.slice(o, Math.min(o + CONFIG.chunkSize, config.length)))
  }
  // MAX_CONFIG_CHUNKS guards a counter starting at 1, so at most 19 x 0x42.
  if (rest.length > 19) throw new Error(`config needs ${rest.length} chunks, device allows 19`)
  return { first, rest, singleShot: false }
}

/** An NFC refusal (the code in [FF][83][FF][code]) in words. */
export function nfcErrorText(code: number): string {
  switch (code) {
    case NFC_ERR.MALFORMED: return "The tag couldn't make sense of the NFC request."
    case NFC_ERR.READ_FAILED:
      return "The tag couldn't read its NFC chip: it may be empty, hold a record the tag can't read back, or have NFC turned off in its configuration."
    case NFC_ERR.WRITE_FAILED:
      return "The tag couldn't write to its NFC chip. Try again; if it keeps failing, NFC may be turned off in its configuration."
    case NFC_ERR.SUB: return "This tag's firmware doesn't know that NFC request."
    case NFC_ERR.REC_TYPE: return "The tag doesn't know that kind of NFC record."
    case NFC_ERR.LEN: return `That's too long for the tag's NFC chip: it holds a record of at most ${NFC_LIMITS.writeRecordMax} bytes.`
    case NFC_ERR.NO_START: return 'The NFC write was interrupted (the connection dropped). Try again.'
    case NFC_ERR.OVERFLOW: return 'More NFC data arrived than the write announced. Try again.'
    case NFC_ERR.END_MISMATCH: return 'The NFC write ended before all of its data arrived. Try again.'
    default: return `The tag's NFC chip refused the request (error ${hx(code)}).`
  }
}

/** The 0x0083 WRITE payload for a URI record. The firmware writes the NDEF
 *  prefix byte 0x00 itself, so send the bare URL (a prefixed one becomes
 *  "\0https://..."). At most NFC_LINK_MAX bytes. */
export function nfcUriPayload(url: string): Uint8Array {
  const url8 = new TextEncoder().encode(url)
  if (url8.length > NFC_LINK_MAX) {
    throw new Error(`The link is ${url8.length} bytes; this app writes links of up to ${NFC_LINK_MAX}.`)
  }
  const out = new Uint8Array(4 + url8.length)
  out[0] = NFC_SUB.WRITE
  out[1] = NFC_REC.URI
  out[2] = (url8.length >> 8) & 0xff // NFC lengths are BIG-endian
  out[3] = url8.length & 0xff
  out.set(url8, 4)
  return out
}

export const GAL_SUB = {
  INFO: 0x00, LIST: 0x01, WRITE_START: 0x02, WRITE_DATA: 0x03,
  WRITE_END: 0x04, SHOW: 0x05, ERASE: 0x06,
  /** [07][off:u8][bytes] inside a write session: the slot's live layout
   *  (lib/live.ts), committed at WRITE_END. Gallery rev 2. */
  WRITE_LIVE: 0x07,
  /** [08] read, or [08][utc:4LE][tz_min:i16LE] set the tag clock. Rev 2. */
  TIME: 0x08,
  /** [09][slot][off:u8] read a slot's live layout back. Open. Rev 2. */
  READ_LIVE: 0x09,
  /** [0A][rot] store which way up the tag is mounted (rot 0..3, lib/live.ts
   *  rotOf), or [0A][FF] forget it. Gated. Kept in the tag's own NVM3, so it
   *  works without the gallery flash. Reply [0A][rot now stored]. Rev 3. */
  ORIENT: 0x0a,
  /** [0B]['W']['I']['P']['E'] erase every slot, the stored orientation,
   *  auto-cycle, the name, the clock and the PIN (a fresh random one), then
   *  reset. Needs the owner's own PIN. Reply [0B] at once; the tag then closes
   *  the link and wipes. Rev 4. */
  FACTORY_RESET: 0x0b,
  /** [0C][minutes LE] auto-cycle: show the next stored picture every so many
   *  minutes (5..1440), 0 = off; kept on the tag. Echoes the setting. Rev 5. */
  CYCLE: 0x0c,
  /** The tag's Bluetooth name: [0D] read, [0D][len][name] set (1..16 of
   *  A-Z a-z 0-9 -), [0D][00] back to BirBTag + its id. Gated; kept in the
   *  tag's own NVM3. Reply [0D][custom][len][name now in effect]. Rev 6. */
  NAME: 0x0d,
  /** Home Assistant access: [0E] read, [0E][01] on (the tag makes a key, or
   *  keeps the one it has), [0E][00] off (the key goes and the Home Assistant
   *  slot is erased). Gated. Reply [0E][on][slot][key:16 when on]. Rev 8. */
  HA: 0x0e,
  /** Met: [0F] read, [0F][on][every:u16LE][rssi_min:i8][remeet_h][M][message]
   *  set. Gated; kept in the tag's own NVM3. Reply: parseMetReply. Rev 9. */
  MET: 0x0f,
  /** [10][seq:u32LE][max] whole Met log entries, from the first with a seq
   *  >= seq (or the oldest kept), as many as fit in max bytes. Rev 9. */
  MET_READ: 0x10,
  /** [11] erase the Met log and the filter of tags met; the settings and the
   *  key stay, and seq goes on. Reply [11]. Rev 9. */
  MET_CLEAR: 0x11,
  /** [12][00] the key's status, [12][01] make a new pending key, [12][02]
   *  [cert:64] install the issuer's certificate for it. Rev 9. */
  MET_KEY: 0x12,
  /** Smart Power (INFO features bit3): [13] read, or [13][flags]
   *  [sleep_min:u16LE] set -- bit0 on, bit2 Sleep now. Gated; kept in flash.
   *  Reply [13][flags][sleep_min]. Sent only when INFO has the bit. */
  POWER: 0x13,
  /** Pass's LED flash (INFO features bit3, no bit of its own): [14] read, or
   *  [14][flags][colour] set -- bit0 flash for each new pass, colour RGB332
   *  (not 0). Gated; kept in flash, so it works before the memory chip is
   *  ready. Reply [14][flags][colour]. A set with the flash on shows the
   *  colour once. An early 0.41 build answers E_SUB. */
  PASS_LED: 0x14,
  /** The setup lock and slot options (INFO features bit4): [15] read;
   *  [15][FF][flags] the tag's own; [15][slot][sflags][press][tap][time:u16LE]
   *  one slot's, plus [back:u16LE] with features bit6 (which refuses the
   *  7-byte form, E_LEN). Gated; kept in flash, so it works without the memory
   *  chip. Every form replies with the whole table (parseOptsReply). */
  OPTS: 0x15,
  /** [16][slot][off:u32LE] read a slot's stored frame back, up to
   *  SLOT_READ_MAX bytes a reply (parseReadSlot). Gated. Firmware 0.53;
   *  older tags answer E_SUB. */
  READ_SLOT: 0x16,
} as const

/** READ_SLOT's frame bytes per reply. */
export const SLOT_READ_MAX = 224

/** The Met sub-commands (E_SUB on firmware without Pass). */
const MET_SUBS: number[] = [GAL_SUB.MET, GAL_SUB.MET_READ, GAL_SUB.MET_CLEAR, GAL_SUB.MET_KEY]

/** Gallery NACK codes, [FF][78][err][sub]. 0x0A is reserved for "geometry
 *  mismatch" (the firmware's gallery spec). */
export const GAL_ERR = {
  SUB: 0x00, SLOT: 0x01, FLASH: 0x02, BUSY: 0x03, ERASE: 0x04, PROGRAM: 0x05,
  LEN: 0x06, CRC: 0x07, SESSION: 0x08, EMPTY: 0x09,
  /** A value out of range, by the sub's own rules (the payload builders
   *  check the same). */
  VALUE: 0x0b,
} as const

/** For a tag without Smart Power, Pass Auto or the auto-cycle time limit:
 *  POWER refused as unknown (E_SUB, or E_FLASH from a tag without its memory
 *  chip, whose check comes first), or a longer MET or CYCLE refused (E_LEN). */
export const NEEDS_041 = "This tag's firmware can't do this: update it to 0.41."

/** What a link knows of its tag, for 0.41's longer forms (MET's mode byte,
 *  CYCLE's time limit) and POWER: 'yes' -- INFO features bit3, or a MET ver 3
 *  or long CYCLE reply; 'no' -- INFO answered without bit3; 'unknown' -- INFO
 *  couldn't be read. An older form goes only to a 'no': on 0.41 the 3-byte
 *  CYCLE clears a running time limit. */
export type Caps041 = 'yes' | 'no' | 'unknown'
/** For a 0.41 build without the Pass LED flash (PASS_LED refused, E_SUB). */
export const NEEDS_PASS_LED = "This tag's firmware can't flash its LED for a pass: update it to the latest 0.41."
/** For a tag without the setup lock and slot options: OPTS refused as unknown. */
export const NEEDS_043 = "This tag's firmware can't do this: update it to 0.43."
/** For a slot's Come back after on a tag without it: nothing is sent. */
export const NEEDS_045 = "This tag's firmware can't do this: update it to 0.45."

/** What the app says when it couldn't tell which form a tag takes ('unknown'):
 *  nothing was sent, and trying again asks INFO again. */
export const CAPS_UNKNOWN = "Couldn't read what this tag's firmware can do. Try again."

/** A gallery refusal [FF][78][err][sub] in words. `newForm`: the request was
 *  MET with its mode byte or CYCLE with its time limit, so E_LEN means
 *  firmware that doesn't know them. */
export function galleryErrorText(err: number, sub: number, newForm = false): string {
  const S = GAL_SUB
  if (sub === S.POWER && (err === GAL_ERR.SUB || err === GAL_ERR.FLASH)) return NEEDS_041
  /* An early 0.41 build: E_SUB, or E_FLASH from one with no NOR. */
  if (sub === S.PASS_LED && (err === GAL_ERR.SUB || err === GAL_ERR.FLASH)) return NEEDS_PASS_LED
  if (sub === S.OPTS && (err === GAL_ERR.SUB || err === GAL_ERR.FLASH)) return NEEDS_043
  if (newForm && err === GAL_ERR.LEN && (sub === S.MET || sub === S.CYCLE)) return NEEDS_041
  switch (err) {
    case GAL_ERR.SUB:
      return sub === S.NAME ? "This tag's firmware can't be renamed: update it to 0.30 or later."
        : sub === S.HA ? "This tag's firmware can't let Home Assistant in: update it to 0.35 or later."
          : MET_SUBS.includes(sub) ? "This tag's firmware doesn't have Pass: update it to 0.38 or later."
            : "This tag's firmware doesn't know that request: update it."
    case GAL_ERR.SLOT: return 'The tag has no slot with that number.'
    case GAL_ERR.FLASH:
      if (MET_SUBS.includes(sub)) {
        return "The tag has no Pass log: its memory chip isn't working, or has no room for one after the slots. Restart the tag and try again."
      }
      return "The tag's picture memory isn't working, so it can't store or show pictures. Restart the tag and try again."
    case GAL_ERR.BUSY:
      if (sub === S.HA) return "The tag is busy drawing or storing a picture, so it can't clear Home Assistant's slot yet. Try again when it has finished."
      if (sub === S.MET_CLEAR) return "The tag is busy drawing or storing a picture, so it can't clear its Pass log yet. Try again when it has finished."
      return 'The tag is busy drawing or storing a picture. Try again when it has finished.'
    case GAL_ERR.ERASE:
    case GAL_ERR.PROGRAM:
      if (sub === S.HA && err === GAL_ERR.ERASE) return "The tag couldn't erase Home Assistant's slot, so access stays on. Try again."
      if (sub === S.NAME) return "The tag couldn't save the name to its flash, so it keeps the old one. Try again."
      if (sub === S.ORIENT) return "The tag couldn't save which way up to its flash. Try again."
      if (sub === S.CYCLE) return "The tag couldn't save the auto-cycle setting to its flash. Try again."
      if (sub === S.HA) return "The tag couldn't save the Home Assistant setting to its flash. Try again."
      if (sub === S.MET) return "The tag couldn't save the Pass settings to its flash, so it keeps the old ones. Try again."
      if (sub === S.MET_CLEAR) return "The tag couldn't erase its Pass log. Try again."
      if (sub === S.MET_KEY) return "The tag couldn't save its new key and certificate, so it keeps the ones it had. Try again."
      if (sub === S.POWER) return "The tag couldn't save the Smart Power setting to its flash, so it keeps the old one. Try again."
      if (sub === S.PASS_LED) return "The tag couldn't save the Pass LED setting to its flash, so it keeps the old one. Try again."
      if (sub === S.OPTS) return "The tag couldn't save the slot settings to its flash, so it keeps the old ones. Try again."
      return "The tag couldn't write the picture to its flash. Try again."
    case GAL_ERR.LEN:
      if (sub === S.NAME) return `A name is 1 to ${TAG_NAME_MAX} characters.`
      if (sub === S.MET) return "The tag refused the Pass settings: the message wasn't the length it said."
      if (sub === S.WRITE_START) return `The tag refused the upload: a slot's link is at most ${NFC_LINK_MAX} bytes.`
      if (sub === S.WRITE_DATA) return 'The picture is longer than the tag expected. Send it again.'
      if (sub === S.WRITE_END || sub === S.WRITE_LIVE) return 'The tag refused the live-text layout, so the slot was left empty.'
      if (sub === S.TIME) return 'The tag refused that time: it takes 2000 onwards and an offset of at most 15 hours.'
      if (sub === S.POWER) return 'The tag refused the Smart Power request: it was the wrong length.'
      if (sub === S.PASS_LED) return 'The tag refused the Pass LED request: it was the wrong length.'
      if (sub === S.OPTS) return 'The tag refused the slot settings request: it was the wrong length.'
      return 'That was too long, or the wrong length, for the tag.'
    case GAL_ERR.CRC: return "The picture arrived damaged (its checksum didn't match). Send it again."
    case GAL_ERR.SESSION:
      if (sub === S.MET_KEY) {
        return 'The tag has no new key waiting for a certificate (it restarted since, or none was made). Make a new key and try again.'
      }
      return 'The upload session was lost (the connection dropped or the tag restarted). Send the picture again.'
    case GAL_ERR.EMPTY: return sub === S.SHOW ? 'There is no picture stored in that slot.' : 'That slot is empty.'
    case 0x0a: return "The picture doesn't match this tag's screen."
    case GAL_ERR.VALUE:
      if (sub === S.NAME) {
        return "That name isn't allowed: use letters, digits and hyphens (not first), and not OTA, BirBTag…, "
          + 'OD with six hex digits, or six hex digits alone.'
      }
      if (sub === S.ORIENT) return 'The tag refused that orientation.'
      if (sub === S.CYCLE) {
        return `The tag refused that interval: it takes ${CYCLE_MIN} to ${CYCLE_MAX} minutes, or off, and a time limit of 1 to ${CYCLE_STOP_MAX} hours.`
      }
      if (sub === S.POWER) {
        return `The tag refused that Smart Power setting: it sleeps after ${POWER_LIMITS.sleepMin} minutes to ${POWER_LIMITS.sleepMax / 1440} days, `
          + 'and Sleep now needs Smart Power on, Home Assistant access off and no auto-cycle time limit running.'
      }
      if (sub === S.PASS_LED) return "The tag refused that Pass LED setting: the flash is on or off, and its colour can't be black (no light)."
      if (sub === S.OPTS) return 'The tag refused that slot setting.'
      if (sub === S.FACTORY_RESET) return 'The tag refused the erase request.'
      if (sub === S.HA) return "This tag's firmware can't give Home Assistant the button: update it to 0.36 or later."
      // No "meet again" range: the app doesn't offer it and the tag ignores it.
      if (sub === S.MET) {
        return `The tag refused those Pass settings: it listens every ${MET_LIMITS.everyMin} to ${MET_LIMITS.everyMax} minutes, on Auto, or only after a double press, `
          + `logs signals from ${MET_LIMITS.rssiMin} to ${MET_LIMITS.rssiMax} dBm, and takes a message of up to ${MET_LIMITS.messageMax} plain characters.`
      }
      if (sub === S.MET_KEY) {
        return "The tag refused the certificate: it isn't from the issuer key built into this tag's firmware, or not for its new key. Nothing changed."
      }
      return "The tag doesn't allow that value."
    default: return `The tag refused the request (error ${hx(err)}).`
  }
}

/** Live text + clock (the firmware's live spec). INFO rev >= 2 has all of it;
 *  below that, hide live text and the clock. */
export const GAL_LIVE = {
  rev: 2,
  /** Layout blob cap. */
  maxBytes: 256,
  /** WRITE_LIVE bytes per frame. */
  writeChunk: 200,
  /** READ_LIVE returns at most this many bytes per reply. */
  readChunk: 80,
  /** TIME refuses anything before 2000-01-01. */
  minUtc: 946_684_800,
  maxUtc: 0xffff_ffff,
  minTzMin: -900,
  maxTzMin: 900,
} as const

export const supportsLive = (info: Pick<GalleryInfo, 'rev'>): boolean => info.rev >= GAL_LIVE.rev

/** INFO rev >= 3: the tag keeps which way up it's mounted (ORIENT). */
export const GAL_ORIENT_REV = 3
/** ORIENT's "nothing stored": forgets it in a request, and means never set
 *  (or forgotten) in a reply or INFO. */
export const ORIENT_NONE = 0xff

/** INFO rev >= 4: the tag can wipe itself (FACTORY_RESET). Same 26-byte INFO. */
export const GAL_FACTORY_RESET_REV = 4
/** FACTORY_RESET's guard: the sub alone, or with anything else, is refused. */
export const FACTORY_RESET_MAGIC = 'WIPE'

/** INFO rev >= 5: the tag cycles through its slots by itself (CYCLE); INFO
 *  grows to 28 bytes with the setting at d[24..25]. */
export const GAL_CYCLE_REV = 5
/** CYCLE's range in minutes (0 = off). */
export const CYCLE_MIN = 5
export const CYCLE_MAX = 1440
/** CYCLE's time limit: at most a week, in hours; CYCLE_KEEP leaves it as it
 *  is (a period changed alone). */
export const CYCLE_STOP_MAX = 168
export const CYCLE_KEEP = 0xffff

/** INFO rev >= 6: the owner can rename the tag (NAME), and INFO carries its
 *  chip id and the name in effect after the rev 5 bytes. */
export const GAL_NAME_REV = 6
/** INFO rev >= 7: after the name, the panel's native raster (u16 width, u16
 *  height) and its ink order (0: 2 yellow, 3 red; 1: 2 red, 3 yellow). */
export const GAL_PANEL_REV = 7
/** INFO rev >= 8: Home Assistant access (sub HA), flags bit7 when it's on,
 *  and after the panel bytes the slot kept for it (the last: 12, or 8 on the
 *  4.2"). */
export const GAL_HA_REV = 8
/** INFO flags bit7: Home Assistant can sign in and send pictures. */
export const INFO_HA = 0x80
/** INFO rev >= 9: Met (subs MET, MET_READ, MET_CLEAR, MET_KEY), and after the
 *  Home Assistant slot a features byte, Met's flags and its log's next seq. */
export const GAL_MET_REV = 9
/** INFO rev 9's features byte: bit1 an issuer key is built in (Met can run),
 *  bit2 this tag is certified. (bit0, Home Assistant, is always set.) */
export const INFO_FEAT_ISSUER = 0x02
export const INFO_FEAT_CERTIFIED = 0x04
/** INFO rev 9's Met flags: bit0 on, bit1 sending its Met advert, bit2 the log
 *  is there (a gallery with room after the slots); bit3 it can't meet -- its
 *  memory has no room for the filter of tags met, or failed the filter's
 *  self-test: the log still reads and clears, but it neither listens nor
 *  sends. */
export const INFO_MET_ON = 0x01
export const INFO_MET_SENDING = 0x02
export const INFO_MET_LOG = 0x04
export const INFO_MET_CANT_MEET = 0x08
/** INFO rev 9's features bit3: Smart Power (sub POWER), Pass Auto (MET ver 3
 *  and its mode byte) and the auto-cycle time limit (CYCLE's 5-byte form),
 *  and 7 more INFO bytes (parseGalleryInfo). */
export const INFO_FEAT_041 = 0x08
/** Features bit4 (always with bit3): the setup lock and slot options (sub
 *  OPTS), and 4 more INFO bytes. */
export const INFO_FEAT_043 = 0x10
/** Features bit5: reserved for "acts on NFC taps" (a slot's tap byte). */
export const INFO_FEAT_NFC_TAP = 0x20
/** Features bit6 (always with bits 3 and 4; INFO's length stays): a slot's
 *  come-back time (OPTS's 9-byte form and its longer reply), and INFO's
 *  back_slot is the slot a press was made on. */
export const INFO_FEAT_045 = 0x40
/** Features bit7 (always with bits 3, 4 and 6): 15 more INFO bytes of
 *  diagnostics (parseGalleryInfo). The last features bit: anything newer is
 *  known by INFO's length, and goes after these 15. */
export const INFO_FEAT_046 = 0x80
/** INFO's diag flags bit0: the last paint failed -- timed paints and Home
 *  Assistant's pictures wait for one by hand to work. */
export const DIAG_PAINT_FAILED = 0x01
/** Diag bit1: the cells are low, by the tag's own rule (live-spec 2.23) -- a
 *  paint under 2650 mV, or 2800 mV or less at rest twice 5 min apart. Its
 *  gallery paints carry a low-battery icon meanwhile. */
export const DIAG_BATT_LOW = 0x02

/** Why the tag last restarted, from INFO's reset cause: the chip's
 *  RSTCAUSE bits (bit0 power-on, 1 the reset pin, 2 an EM4 wake, 3 the
 *  watchdog, 5 a lockup, 6 a software reset, 7-11 a brown-out, 16 the
 *  debugger), the first that applies in this order (they add up until the
 *  app reads them at boot). Bit31 (the DC-DC's state, latched at every
 *  reset) means nothing. */
export type ResetReason = 'power' | 'brownout' | 'fault' | 'watchdog' | 'restart' | 'wake' | 'pin' | 'debugger' | 'unknown'
export function resetReason(cause: number): ResetReason {
  const c = cause & 0x7fffffff
  if (c & 0x0001) return 'power'
  if (c & 0x0f80) return 'brownout'
  if (c & 0x0020) return 'fault'
  if (c & 0x0008) return 'watchdog'
  if (c & 0x0040) return 'restart'
  if (c & 0x0004) return 'wake'
  if (c & 0x0002) return 'pin'
  if (c & 0x10000) return 'debugger'
  return 'unknown'
}
/** Short words for each (the Tag Settings tab's Details). */
export const RESET_WORDS: Record<ResetReason, string> = {
  power: 'New batteries', brownout: 'Low battery', fault: 'A fault', watchdog: 'Watchdog', restart: 'Restart or update',
  wake: 'Woke from deep sleep', pin: 'Reset pin', debugger: 'Debugger', unknown: 'Unknown',
}
/** INFO rev 9's Met flags bit4: Pass listens on Auto. */
export const INFO_MET_AUTO = 0x10
/** Smart Power's flags, in POWER's reply and INFO: bit0 on, bit1 Home
 *  Assistant access holds it awake (read-only), bit2 Sleep now is pending. A
 *  set takes bit0 and bit2 only. */
export const POWER_ON = 0x01
export const POWER_HA = 0x02
export const POWER_SLEEP_NOW = 0x04
/** What POWER takes: a sleep timeout of 5 minutes to a week (the default a
 *  day). */
export const POWER_LIMITS = { sleepMin: 5, sleepMax: 10080, sleepDefault: 7200 } as const
/** Defined in bootscreen.ts, which also gives it to the firmware. */
export { TAG_NAME_MAX }
/** What a name may be: letters, digits and hyphens, not starting with a
 *  hyphen, 1..16 of them. The tag checks the same bytes. */
export const TAG_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,15}$/
/** INFO flags bit5: the name was chosen by the owner (not BirBTag + id). */
export const INFO_CUSTOM_NAME = 0x20
/** INFO flags bit6: the owner's link closes after 5 minutes without a
 *  command, or 30 minutes after it opened; a link that never unlocked closes
 *  5 minutes after it opened. */
export const INFO_IDLE_TIMEOUT = 0x40

/** Names the tag keeps for itself, compared ignoring case: its AppLoader's
 *  "OTA", anything starting "BirBTag" (every tag's default), "OD" + six hex
 *  digits and six hex digits alone (what a tag's link carries). `ownDefault`,
 *  this tag's own BirBTag + id, is the exception: it means the default. */
export function isReservedTagName(name: string, ownDefault?: string | null): boolean {
  const n = name.toUpperCase()
  if (ownDefault && n === ownDefault.toUpperCase()) return false
  return n === 'OTA' || n.startsWith(TAG_NAME_PREFIX.toUpperCase()) || /^OD[0-9A-F]{6}$/.test(n) || /^[0-9A-F]{6}$/.test(n)
}

/** Why `name` can't be the tag's name, in words; null when it can. */
export function tagNameProblem(name: string, ownDefault?: string | null): string | null {
  if (name.length === 0) return 'Enter a name.'
  if (name.length > TAG_NAME_MAX) return `A name is at most ${TAG_NAME_MAX} characters.`
  if (!/^[A-Za-z0-9-]+$/.test(name)) return 'Use only the letters A to Z, digits and hyphens: no spaces or accents.'
  if (name[0] === '-') return "A name can't start with a hyphen."
  if (isReservedTagName(name, ownDefault)) {
    return `The tag keeps "${name}" for itself: OTA, BirBTag…, OD with six hex digits and six hex digits alone aren't available.`
  }
  return null
}

/** NAME payload: [0D][len][name] to set it, or [0D][00] (null) to go back to
 *  the default. Checked here as the tag would, so a bad name fails before it
 *  is sent. A name equal to this tag's own default (`ownDefault`, any case)
 *  goes as the reset it amounts to. */
export function namePayload(name: string | null, ownDefault?: string | null): Uint8Array {
  if (name === null || (ownDefault && name.toUpperCase() === ownDefault.toUpperCase())) {
    return Uint8Array.of(GAL_SUB.NAME, 0)
  }
  const bad = tagNameProblem(name, ownDefault)
  if (bad) throw new Error(bad)
  const b = new TextEncoder().encode(name)
  return Uint8Array.of(GAL_SUB.NAME, b.length, ...b)
}

/** NAME reply data [0D][custom][len][name] -> the name now in effect, and
 *  whether the owner chose it. */
export function parseNameReply(d: Uint8Array): { name: string; custom: boolean } {
  if (d.length < 3 || d[0] !== GAL_SUB.NAME || d[2] < 1 || d[2] > TAG_NAME_MAX || d.length < 3 + d[2]) {
    throw new Error(`gallery NAME reply malformed (${d.length} B)`)
  }
  return { name: new TextDecoder().decode(d.subarray(3, 3 + d[2])), custom: d[1] === 1 }
}

/** Storing costs no panel refresh (store and show are separate), so only
 *  switching is slow. */
export const GAL_CHUNK = 240   /* 244 GATT max - 2 opcode - 1 sub - 1 spare */

export interface GalleryInfo {
  rev: number
  ready: boolean
  writable: boolean
  writeSessionOpen: boolean
  busy: boolean
  slotCount: number
  strideKb: number
  frameBytes: number
  currentSlot: number | null
  validMask: number
  jedec: [number, number, number]
  /* rev 2 (25-byte reply); defaults below that */
  /** INFO flags bit4: the tag's clock has been set since its batteries went in. */
  clockSet: boolean
  /** Tag clock, seconds since 1970 UTC, at the moment it answered; null = not set. */
  utc: number | null
  /** Local offset from UTC as last set, minutes (e.g. -300). */
  tzMin: number
  /** Refresh period of the live slot on screen; 0 = not live, or on-show only. */
  livePeriodMin: number
  /* rev 3 (26-byte reply) */
  /** The tag keeps which way up it's mounted (ORIENT); false on older firmware. */
  storesOrientation: boolean
  /** What it keeps (lib/live.ts orientationOf); null = nothing stored yet, or
   *  firmware that can't store it. */
  rot: 0 | 1 | 2 | 3 | null
  /* rev 4 (same 26-byte reply) */
  /** The tag can wipe itself (FACTORY_RESET); false on older firmware. */
  canFactoryReset: boolean
  /* rev 5 (28 bytes) */
  /** The tag cycles through its slots by itself (CYCLE); false on older firmware. */
  canCycle: boolean
  /** Minutes between steps; 0 = off (and on older firmware). */
  cycleMin: number
  /* rev 6 (32 + name bytes) */
  /** The chip id, six uppercase hex digits (the default name is BirBTag + it);
   *  null on older firmware. */
  chipId: string | null
  /** The name the tag advertises now; null on older firmware. */
  name: string | null
  /** Flags bit5: the owner chose that name. */
  customName: boolean
  /** The tag can be renamed (NAME); false on older firmware. */
  canRename: boolean
  /** Flags bit6: the owner's link closes after 5 idle minutes or 30 open,
   *  not 5 minutes after it opened. */
  idleTimeout: boolean
  /* rev 7 (37 + name bytes) */
  /** The panel's native raster, its own way up (168 x 384 on the 2.9",
   *  400 x 300 on the 4.2"); null on older firmware (2.6" only) or when the
   *  build has no driver for the configured panel (0 x 0). */
  panelWidth: number | null
  panelHeight: number | null
  /** The panel takes red as 2 and yellow as 3 (ink order 1). */
  panelSwapsRedYellow: boolean
  /* rev 8 (38 + name bytes) */
  /** The tag can let Home Assistant in (sub HA); false on older firmware. */
  canHomeAssistant: boolean
  /** Flags bit7: Home Assistant access is on. */
  homeAssistant: boolean
  /** The slot Home Assistant's pictures are kept in (the last: 12, or 8 on
   *  the 4.2"), or null: older firmware, or no gallery. */
  haSlot: number | null
  /* rev 9 (44 + name bytes) */
  /** The tag can do Met (the MET subs); false on older firmware. */
  canMet: boolean
  /** Features bit1: an issuer key is built into its firmware, so Met can
   *  check tags and be checked. */
  metIssuer: boolean
  /** Features bit2: its key and certificate check out, so other tags log it. */
  metCertified: boolean
  /** Met flags bit0: Met is on. */
  metOn: boolean
  /** Met flags bit1: its Met advert is on the air -- never while a link is
   *  open, so a host that asks over one reads false. */
  metSending: boolean
  /** Met flags bit2: the log is there. */
  metLog: boolean
  /** Met flags bit3: it can't meet (INFO_MET_CANT_MEET). */
  metCantMeet: boolean
  /** The seq the next log entry will get: holding every entry below it, a
   *  host has nothing to fetch. null on older firmware. */
  metNextSeq: number | null
  /* features bit3 (51 + name bytes) */
  /** Smart Power, Pass Auto and the auto-cycle time limit (POWER, MET ver 3,
   *  CYCLE's 5-byte form), as INFO says. */
  canSmartPower: boolean
  /** Smart Power as INFO says it; null on older firmware. */
  power: PowerState | null
  /** Met flags bit4: Pass listens on Auto. */
  metAuto: boolean
  /** The auto-cycle time limit, in hours (0 none; 0 on older firmware), and
   *  the minutes left of it when INFO answered (0 none; at least 1 while one
   *  runs). */
  cycleStopH: number
  cycleLeftMin: number
  /* features bit4 (55 + name bytes) */
  /** The setup lock and slot options (OPTS), as INFO says. */
  canSlotOptions: boolean
  /** OPTS flags bit0: three presses don't show the setup screen. */
  setupHidden: boolean
  /** OPTS flags bit1: quick paint on the 2.9". */
  quickPaint: boolean
  /** A return pending: the slot that comes back (with features bit6, the
   *  slot a press was made on) in backLeftMin minutes. null and 0: none. */
  backSlot: number | null
  backLeftMin: number
  /** Features bit5: the tag acts on NFC taps (a slot's tap byte). Reserved. */
  nfcTaps: boolean
  /* features bit6 (the same 55 + name bytes) */
  /** A slot's Come back after (OPTS's 9-byte form), as INFO says. */
  canComeBack: boolean
  /* features bit7 (70 + name bytes) */
  /** INFO carries the diagnostics below. */
  hasDiag: boolean
  /** RSTCAUSE as read at this boot (resetReason), or null. */
  resetCause: number | null
  /** Boots since a power-on, this one included (1: none since), or null. */
  boots: number | null
  /** Seconds since this boot when INFO answered, or null. */
  upS: number | null
  /** Diag bit0: the last paint failed; timed paints wait for one by hand. */
  paintFailed: boolean
  /** Diag bit1: the cells are low (its slot paints carry an icon). */
  batteryLow: boolean
  /** The last paint's lowest reading of the cells, mV, in the tag's own
   *  units (~2 % low); 0 none since this boot, null on older firmware. */
  paintMv: number | null
}

/** Smart Power: on, held awake by Home Assistant access, Sleep now
 *  pending, and how long without use before it sleeps. */
export interface PowerState {
  on: boolean
  haHold: boolean
  sleepNow: boolean
  /** Minutes without use before it sleeps (5..10080). */
  sleepMin: number
}

const powerOf = (flags: number, sleepMin: number): PowerState => ({
  on: (flags & POWER_ON) !== 0, haHold: (flags & POWER_HA) !== 0, sleepNow: (flags & POWER_SLEEP_NOW) !== 0, sleepMin,
})

const u16le = (d: Uint8Array, o: number) => d[o] | (d[o + 1] << 8)
const i16le = (d: Uint8Array, o: number) => (u16le(d, o) << 16) >> 16
const u32le = (d: Uint8Array, o: number) => (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0

/** INFO data (d[0] = sub): 15 B on rev 1, 23 B on rev 2, 24 B on rev 3 and 4
 *  (d[23] = the stored rot, 0xFF = none), 26 B on rev 5 (d[24..25] = the
 *  auto-cycle minutes), 30 + name bytes on rev 6 (d[26..28] the chip id, most
 *  significant first, d[29] the name's length, d[30..] the name), 35 + name
 *  bytes on rev 7 (then the panel's width and height, u16 LE, and its ink
 *  order), 36 + name on rev 8 (then the Home Assistant slot), 42 + name on
 *  rev 9 (then the features byte, Met's flags and its next seq, u32 LE),
 *  49 + name with features bit3 (then the power flags, the sleep timeout in
 *  minutes, the auto-cycle limit in hours and the minutes left of it, u16 LE
 *  each), 53 + name with features bit4 (then the options byte, the slot a
 *  return goes back to, 0xFF none, and the minutes until it does, u16 LE),
 *  68 + name with bit7 too (then the reset cause, the boots since a power-on
 *  and the seconds since this boot, u32 LE each, the diag flags, and the last
 *  paint's lowest reading, u16 LE mV). Each tail counts only with its bit,
 *  the ones before it, and all of its bytes. */
export function parseGalleryInfo(d: Uint8Array): GalleryInfo {
  if (d.length < 15) throw new Error(`gallery INFO too short (${d.length} B)`)
  const flags = d[2]
  const long = d.length >= 23
  const storesOrientation = d[1] >= GAL_ORIENT_REV && d.length >= 24
  const canCycle = d[1] >= GAL_CYCLE_REV && d.length >= 26
  const utc = long ? u32le(d, 15) : 0
  const clockSet = long && (flags & 0x10) !== 0 && utc > 0
  const hasId = d[1] >= GAL_NAME_REV && d.length >= 30
  const nameLen = hasId ? d[29] : 0
  const named = hasId && nameLen >= 1 && nameLen <= TAG_NAME_MAX && d.length >= 30 + nameLen
  const p = 30 + nameLen
  const hasPanel = named && d[1] >= GAL_PANEL_REV && d.length >= p + 5 && u16le(d, p) > 0 && u16le(d, p + 2) > 0
  const canHa = named && d[1] >= GAL_HA_REV && d.length >= p + 6
  const canMet = canHa && d[1] >= GAL_MET_REV && d.length >= p + 12
  const features = canMet ? d[p + 6] : 0
  const metFlags = canMet ? d[p + 7] : 0
  const v041 = canMet && (features & INFO_FEAT_041) !== 0 && d.length >= p + 19
  const v043 = v041 && (features & INFO_FEAT_043) !== 0 && d.length >= p + 23
  const v046 = v043 && (features & INFO_FEAT_046) !== 0 && d.length >= p + 38
  return {
    rev: d[1],
    ready: (flags & 1) !== 0,
    writable: (flags & 2) !== 0,
    writeSessionOpen: (flags & 4) !== 0,
    busy: (flags & 8) !== 0,
    slotCount: d[3],
    strideKb: d[4],
    frameBytes: u32le(d, 5),
    currentSlot: d[9] === 0xff ? null : d[9],
    validMask: u16le(d, 10),
    jedec: [d[12], d[13], d[14]],
    clockSet,
    utc: clockSet ? utc : null,
    tzMin: long ? i16le(d, 19) : 0,
    livePeriodMin: long ? u16le(d, 21) : 0,
    storesOrientation,
    rot: storesOrientation && d[23] <= 3 ? d[23] as 0 | 1 | 2 | 3 : null,
    canFactoryReset: d[1] >= GAL_FACTORY_RESET_REV,
    canCycle,
    cycleMin: canCycle ? u16le(d, 24) : 0,
    chipId: hasId ? Array.from(d.subarray(26, 29), (b) => b.toString(16).toUpperCase().padStart(2, '0')).join('') : null,
    name: named ? new TextDecoder().decode(d.subarray(30, 30 + nameLen)) : null,
    customName: named && (flags & INFO_CUSTOM_NAME) !== 0,
    canRename: named,
    idleTimeout: (flags & INFO_IDLE_TIMEOUT) !== 0,
    panelWidth: hasPanel ? u16le(d, p) : null,
    panelHeight: hasPanel ? u16le(d, p + 2) : null,
    panelSwapsRedYellow: hasPanel && d[p + 4] === 1,
    canHomeAssistant: canHa,
    homeAssistant: canHa && (flags & INFO_HA) !== 0,
    haSlot: canHa && d[p + 5] !== 0xff ? d[p + 5] : null,
    canMet,
    metIssuer: (features & INFO_FEAT_ISSUER) !== 0,
    metCertified: (features & INFO_FEAT_CERTIFIED) !== 0,
    metOn: (metFlags & INFO_MET_ON) !== 0,
    metSending: (metFlags & INFO_MET_SENDING) !== 0,
    metLog: (metFlags & INFO_MET_LOG) !== 0,
    metCantMeet: (metFlags & INFO_MET_CANT_MEET) !== 0,
    metNextSeq: canMet ? u32le(d, p + 8) : null,
    canSmartPower: v041,
    power: v041 ? powerOf(d[p + 12], u16le(d, p + 13)) : null,
    metAuto: v041 && (metFlags & INFO_MET_AUTO) !== 0,
    cycleStopH: v041 ? u16le(d, p + 15) : 0,
    cycleLeftMin: v041 ? u16le(d, p + 17) : 0,
    canSlotOptions: v043,
    setupHidden: v043 && (d[p + 19] & OPTS_HIDE_SETUP) !== 0,
    quickPaint: v043 && (d[p + 19] & OPTS_QUICK) !== 0,
    backSlot: v043 && d[p + 20] !== 0xff ? d[p + 20] : null,
    backLeftMin: v043 ? u16le(d, p + 21) : 0,
    nfcTaps: v043 && (features & INFO_FEAT_NFC_TAP) !== 0,
    canComeBack: v043 && (features & INFO_FEAT_045) !== 0,
    hasDiag: v046,
    resetCause: v046 ? u32le(d, p + 23) : null,
    boots: v046 ? u32le(d, p + 27) : null,
    upS: v046 ? u32le(d, p + 31) : null,
    paintFailed: v046 && (d[p + 35] & DIAG_PAINT_FAILED) !== 0,
    batteryLow: v046 && (d[p + 35] & DIAG_BATT_LOW) !== 0,
    paintMv: v046 ? u16le(d, p + 36) : null,
  }
}

/** POWER request: [13] read, or [13][flags][sleep_min:u16LE] set --
 *  Smart Power on or off, the timeout, and Sleep now (the tag rests as soon
 *  as this link closes). Checked here as the tag checks it. */
export function powerPayload(set?: { on: boolean; sleepMin: number; sleepNow?: boolean }): Uint8Array {
  if (!set) return Uint8Array.of(GAL_SUB.POWER)
  const L = POWER_LIMITS
  if (!Number.isInteger(set.sleepMin) || set.sleepMin < L.sleepMin || set.sleepMin > L.sleepMax) {
    throw new Error(`It sleeps after ${L.sleepMin} minutes to ${L.sleepMax / 1440} days without use.`)
  }
  if (set.sleepNow && !set.on) throw new Error('Sleep now needs Smart Power on.')
  const flags = (set.on ? POWER_ON : 0) | (set.sleepNow ? POWER_SLEEP_NOW : 0)
  return Uint8Array.of(GAL_SUB.POWER, flags, set.sleepMin & 0xff, set.sleepMin >> 8)
}

/** POWER reply data: [13][flags][sleep_min:u16LE]. */
export function parsePowerReply(d: Uint8Array): PowerState {
  if (d.length < 4 || d[0] !== GAL_SUB.POWER) throw new Error(`gallery POWER reply malformed (${d.length} B)`)
  return powerOf(d[1], u16le(d, 2))
}

/** Pass's LED flash (sub PASS_LED): whether the tag flashes its LED
 *  when a listen logs a tag it hasn't met, and in what colour (RGB332, the
 *  OpenDisplay LED engine's colour byte: RRRGGGBB). */
export interface PassLed {
  on: boolean
  /** RGB332, 1..255 (0 would light nothing). */
  colour: number
}

/** PASS_LED flags bit0: flash for each new pass. The other bits are 0. */
export const PASS_LED_ON = 0x01
/** Green, the colour a tag that never stored one flashes in. */
export const PASS_LED_GREEN = 0x1c
/** What a tag that never stored the setting has: off, green. */
export const PASS_LED_DEFAULT: PassLed = { on: false, colour: PASS_LED_GREEN }
/** The colours the page offers by name; anything else is Custom. */
export const PASS_LED_PRESETS: readonly { name: string; colour: number }[] = [
  { name: 'Green', colour: PASS_LED_GREEN }, { name: 'Blue', colour: 0x03 }, { name: 'Red', colour: 0xe0 },
  { name: 'Yellow', colour: 0xfc }, { name: 'Cyan', colour: 0x1f }, { name: 'Magenta', colour: 0xe3 },
  { name: 'White', colour: 0xff }, { name: 'Orange', colour: 0xec },
]

/** RGB332 (RRRGGGBB) -> '#rrggbb', each channel spread over 0..255: red and
 *  green have 8 levels, blue 4. rgb332FromHex gives the byte back. */
export function rgb332Hex(c: number): string {
  /* Blue's 2 bits light the LED for 0, 3/7, 5/7 or all of its PWM cycle
   * (opendisplay_led.c od_flash_led), as the simulator draws it. */
  const r = Math.round((((c >> 5) & 7) * 255) / 7), g = Math.round((((c >> 2) & 7) * 255) / 7)
  const b = Math.round(255 * [0, 3 / 7, 5 / 7, 1][c & 3])
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

/** '#rrggbb' (an <input type=color>'s value) -> RGB332: the top 3 bits of
 *  red and green, the top 2 of blue. null for anything else. */
export function rgb332FromHex(hex: string): number | null {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim())
  if (!m) return null
  const [r, g, b] = m.slice(1).map((h) => parseInt(h, 16))
  return ((r >> 5) << 5) | ((g >> 5) << 2) | (b >> 6)
}

/** PASS_LED request: [14] read, or [14][flags][colour] set. Checked
 *  here as the tag checks it: a colour of 1..255. */
export function passLedPayload(set?: PassLed): Uint8Array {
  if (!set) return Uint8Array.of(GAL_SUB.PASS_LED)
  if (!Number.isInteger(set.colour) || set.colour < 1 || set.colour > 0xff) {
    throw new Error("That colour is too dark: the LED wouldn't light. Pick a brighter one.")
  }
  return Uint8Array.of(GAL_SUB.PASS_LED, set.on ? PASS_LED_ON : 0, set.colour)
}

/** PASS_LED reply data: [14][flags][colour]. */
export function parsePassLedReply(d: Uint8Array): PassLed {
  if (d.length < 3 || d[0] !== GAL_SUB.PASS_LED) throw new Error(`gallery PASS_LED reply malformed (${d.length} B)`)
  return { on: (d[1] & PASS_LED_ON) !== 0, colour: d[2] }
}

/* ------------------------------------------------------------ slot options */
/* The setup lock and slot options (sub OPTS, live-spec 2.22): each slot in
 * auto-cycle or left out of it, where a single press goes from it, and its own
 * time on screen. With features bit6 a slot whose press goes to another slot
 * can have that slot come back to it after a while ("Come back after"). */

/** OPTS flags bit0: three presses don't show the setup screen (name, PIN,
 *  QR code) -- one red blink instead. New batteries still show it, and so
 *  do three presses while a random PIN is in force. Bits 2-7 are 0. */
export const OPTS_HIDE_SETUP = 0x01
/** OPTS flags bit1: quick paint on the 2.9" (about 9 s for 20, a little
 *  paler; only at 15-30 C). Older firmware refuses the bit (E_VALUE), so a
 *  host goes by the firmware version (QUICK_FW_MINOR). */
export const OPTS_QUICK = 0x02
/** The first firmware with quick paint: 0.51. */
export const QUICK_FW_MINOR = 51
/** A slot's sflags bit0: left out of auto-cycle (a press still brings it up). */
export const SLOT_OUT = 0x01
/** A slot's press target: the next stored slot (the default). */
export const SLOT_NEXT = 0xff
/** A slot's NFC tap byte, reserved (features bit5): nothing (the default),
 *  the next stored slot, or a slot. The tag keeps it and never acts on it. */
export const TAP_NONE = 0xff
export const TAP_NEXT = 0xfe
/** A slot's time, in minutes: at most a day; in auto-cycle 0 (the shared
 *  period) or CYCLE's least and up. A come-back time is 0 or 1 to `max`. */
export const SLOT_TIME = { max: 1440, cycleMin: CYCLE_MIN } as const

/** One slot's options (OPTS). */
export interface SlotOpts {
  /** Left out of auto-cycle (sflags bit0): a press still brings it up. */
  out: boolean
  /** Where a single press goes while it's on screen: SLOT_NEXT, or a slot
   *  (0-based). One that is empty then means the next. */
  press: number
  /** Reserved for an NFC tap: TAP_NONE, TAP_NEXT or a slot. Sent back as read. */
  tap: number
  /** Minutes, 0..1440. In auto-cycle, its own time on screen (0 the shared
   *  period). Left out: 0; without come-back, how long it stays once brought
   *  up by hand (0 until the next press). */
  timeMin: number
  /** Come back after, minutes: this long after a press shows the press slot,
   *  the tag comes back to this slot. 0 none (Stays), else 1..1440; only with
   *  a press to a slot. */
  backMin: number
}
/** What a slot has until one is set, and after ERASE: in auto-cycle, a press
 *  to the next slot, no tap, no time of its own, no come-back. */
export const SLOT_OPTS_DEFAULT: SlotOpts = { out: false, press: SLOT_NEXT, tap: TAP_NONE, timeMin: 0, backMin: 0 }
/** OPTS's whole table: the tag's lock, quick paint, and each slot's
 *  options (as many as INFO's slot count). */
export interface TagOpts { setupHidden: boolean; quick: boolean; slots: SlotOpts[] }
/** The tag's options byte, as OPTS sets it: the lock, and quick paint. */
export interface OptsFlags { setupHidden: boolean; quick?: boolean }

/** Why the tag would refuse `o` for `slot` (E_VALUE), in words; null when it
 *  takes it. `comeBack`: the tag has features bit6, where a slot left out has
 *  no time of its own; without it there is no come-back. */
export function slotOptsProblem(slot: number, o: SlotOpts, slotCount: number, comeBack = true): string | null {
  const target = (t: number) => Number.isInteger(t) && t >= 0 && t < slotCount && t !== slot
  if (o.press !== SLOT_NEXT && !target(o.press)) return 'A press goes to the next slot or to another of its slots.'
  if (o.tap !== TAP_NONE && o.tap !== TAP_NEXT && !target(o.tap)) return 'An NFC tap goes nowhere, to the next slot or to another of its slots.'
  if (!Number.isInteger(o.timeMin) || o.timeMin < 0 || o.timeMin > SLOT_TIME.max) return 'A slot\'s time is at most a day.'
  if (!o.out && o.timeMin > 0 && o.timeMin < SLOT_TIME.cycleMin) {
    return `In auto-cycle a slot stays ${SLOT_TIME.cycleMin} minutes or more, or the shared time.`
  }
  if (!comeBack) return o.backMin !== 0 ? NEEDS_045 : null
  if (o.out && o.timeMin !== 0) return 'A slot left out of auto-cycle has no time of its own.'
  if (!Number.isInteger(o.backMin) || o.backMin < 0 || o.backMin > SLOT_TIME.max) return 'Come back after is at most a day.'
  if (o.backMin > 0 && o.press === SLOT_NEXT) return 'Come back after needs a press to another slot.'
  return null
}

/** OPTS request: [15] read; [15][FF][flags] the lock; [15][slot][sflags]
 *  [press][tap][time:u16LE][back:u16LE] one slot's options, without [back]
 *  when not `comeBack`. Checked here first, as the tag checks it. */
export function optsPayload(set?: OptsFlags | { slot: number; opts: SlotOpts }, slotCount = 0, comeBack = true): Uint8Array {
  if (!set) return Uint8Array.of(GAL_SUB.OPTS)
  if ('setupHidden' in set) return Uint8Array.of(GAL_SUB.OPTS, 0xff, (set.setupHidden ? OPTS_HIDE_SETUP : 0) | (set.quick ? OPTS_QUICK : 0))
  const { slot, opts: o } = set
  if (!Number.isInteger(slot) || slot < 0 || slot >= slotCount) throw new Error('The tag has no slot with that number.')
  const bad = slotOptsProblem(slot, o, slotCount, comeBack)
  if (bad) throw new Error(bad)
  const entry = [GAL_SUB.OPTS, slot, o.out ? SLOT_OUT : 0, o.press, o.tap, o.timeMin & 0xff, o.timeMin >> 8]
  return Uint8Array.from(comeBack ? [...entry, o.backMin & 0xff, o.backMin >> 8] : entry)
}

/** OPTS reply data: [15][flags][count][count x sflags press tap time:u16LE],
 *  then with come-back [count x back:u16LE] (else backMin 0). count is INFO's
 *  slot count (0 with no gallery). */
export function parseOptsReply(d: Uint8Array): TagOpts {
  const n = d.length >= 3 ? d[2] : 0
  if (d.length < 3 || d[0] !== GAL_SUB.OPTS || d.length < 3 + 5 * n) throw new Error(`gallery OPTS reply malformed (${d.length} B)`)
  const backs = n > 0 && d.length >= 3 + 7 * n
  return {
    setupHidden: (d[1] & OPTS_HIDE_SETUP) !== 0,
    quick: (d[1] & OPTS_QUICK) !== 0,
    slots: Array.from({ length: n }, (_, i) => {
      const o = 3 + 5 * i
      return { out: (d[o] & SLOT_OUT) !== 0, press: d[o + 1], tap: d[o + 2], timeMin: u16le(d, o + 3), backMin: backs ? u16le(d, 3 + 5 * n + 2 * i) : 0 }
    }),
  }
}

/** Where Home Assistant access stands: on or off, the slot kept for it, and
 *  (when on) the key its OpenDisplay integration asks for, as 32 hex digits. */
export interface HaState {
  on: boolean; slot: number | null; key: string | null
  /** The button is Home Assistant's: a single press doesn't change the
   *  picture (option bit0). null while access is off, or on a tag without
   *  options. */
  button: boolean | null
}

/** HA option bit0: a single press is Home Assistant's. */
export const HA_OPT_BUTTON = 0x01

/** What a tag advertises as in its Home Assistant window (live-spec 2.19):
 *  its name behind the OD that Home Assistant's OpenDisplay setup asks for.
 *  Only the advert: every other place keeps the name itself. */
export const haAdvertName = (name: string): string => `OD${name}`

/** HA request: [0E] read, [0E][01] on, [0E][00] off; [0E][01][opts] on with
 *  its options, when `button` is given. */
export const haPayload = (on?: boolean, button?: boolean): Uint8Array =>
  on === undefined ? Uint8Array.of(GAL_SUB.HA)
    : on && button !== undefined ? Uint8Array.of(GAL_SUB.HA, 1, button ? HA_OPT_BUTTON : 0)
      : Uint8Array.of(GAL_SUB.HA, on ? 1 : 0)

/** HA reply data [0E][on][slot][key:16 when on][opts when on]. */
export function parseHaReply(d: Uint8Array): HaState {
  if (d.length < 3 || d[0] !== GAL_SUB.HA || d[1] > 1 || (d[1] === 1 && d.length < 19)) {
    throw new Error(`gallery HA reply malformed (${d.length} B)`)
  }
  const on = d[1] === 1
  return {
    on, slot: d[2] === 0xff ? null : d[2],
    key: on ? Array.from(d.subarray(3, 19), (b) => b.toString(16).padStart(2, '0')).join('') : null,
    button: on && d.length >= 20 ? (d[19] & HA_OPT_BUTTON) !== 0 : null,
  }
}

/* --------------------------------------------------------------------- Met */
/* Met (live-spec 2.20): a tag with Met on listens now and then for other BirB
 * tags and logs the ones that prove they are genuine -- each carries a
 * certificate from its owner's issuer key and signs what it sends. lib/met.ts
 * builds the Met tab's table from MET_READ. */

/** What MET takes (live-spec 2.20); anything else is refused (E_VALUE). */
export const MET_LIMITS = {
  /** Minutes between listens: 0 (only after a double press), or 5..240. */
  everyMin: 5, everyMax: 240,
  /** The weakest signal it logs, in dBm. */
  rssiMin: -100, rssiMax: -30,
  /** remeet_h: hours before a tag is logged again on MET ver 1; later
   *  versions ignore it, and 0 keeps what is stored. The app only writes back
   *  what it read. */
  remeetMin: 0, remeetMax: 168,
  /** The owner's message, printable ASCII (0x20..0x7E). */
  messageMax: 60,
} as const

/** Met's settings, as MET takes and returns them. */
export interface MetSettings {
  on: boolean
  /** Minutes between listens; 0 = only after a double press. */
  every: number
  /** The weakest signal it logs, dBm (-100..-30). */
  rssiMin: number
  /** The stored remeet_h (MET_LIMITS); 0 in a set keeps it. */
  remeetH: number
  /** Sent to every tag nearby, in the open, with the tag's name. */
  message: string
  /** Pass Auto (MET's mode byte 1): the tag picks how often it listens --
   *  every 5 minutes while a tag it hasn't met is near (and 2 h after), 15 in
   *  a crowd, hourly otherwise. `every` (5..240) stays what firmware without
   *  Auto would use. */
  auto?: boolean
}

/** MET's mode byte, after the message: 0 every `every` minutes, 1 Auto. */
export const MET_MODE = { FIXED: 0, AUTO: 1 } as const
/** The interval Auto is turned on with when the tag has none of 5..240 (only
 *  after a double press): what firmware without Auto would then use. */
export const MET_AUTO_FALLBACK = 60

/** A new tag's settings, and a factory reset's: off, every 10 minutes, -75
 *  dBm (the same room), 8 hours, no message. */
export const MET_DEFAULTS: MetSettings = { on: false, every: 10, rssiMin: -75, remeetH: 8, message: '' }

/** MET_READ's max, in bytes of entries: at least MET_READ_MIN, the largest
 *  entry (the tag raises a smaller max to it), and at most MET_READ_MAX -- the
 *  tag caps it there, and at its link's MTU - 7 (240 at the 247 it asks for). */
export const MET_READ_MIN = 108
export const MET_READ_MAX = 232
/** A log entry's fixed bytes: 0xA5, len, seq, time, rssi, addr_type, addr,
 *  fp, N, M and the CRC (the table in live-spec 2.20); name and message
 *  come on top. */
export const MET_ENTRY_FIXED = 32
/** A log entry's first byte. */
export const MET_ENTRY_MAGIC = 0xa5

/** A Met name or message byte the tag keeps: printable ASCII. */
const metPrintable = (c: number) => c >= 0x20 && c <= 0x7e

/** Bytes from the tag as plain text: printable ASCII as it is, anything else
 *  (which the tag never logs) as U+FFFD, so nothing can pass for something
 *  it isn't. */
export function metText(b: Uint8Array): string {
  let s = ''
  for (const c of b) s += metPrintable(c) ? String.fromCharCode(c) : '�'
  return s
}

/** Why `message` can't be the tag's Met message, in words; null when it can.
 *  The tag takes up to 60 printable ASCII characters: no accents, emoji,
 *  curly quotes or line breaks. */
export function metMessageProblem(message: string): string | null {
  for (const ch of message) {
    const c = ch.codePointAt(0)!
    if (c < 0x20) return "A message is one line: line breaks and tabs can't go in it."
    if (c > 0x7e) {
      return `“${ch}” can't go in a message: the tag takes plain letters (A–Z), digits, spaces and the punctuation on a US keyboard — no accents, emoji or curly quotes.`
    }
  }
  if (message.length > MET_LIMITS.messageMax) return `A message is at most ${MET_LIMITS.messageMax} characters.`
  return null
}

/** Why the tag would refuse these settings, in words; null when it takes them. */
export function metSettingsProblem(s: MetSettings): string | null {
  const L = MET_LIMITS
  if (s.auto && (!Number.isInteger(s.every) || s.every < L.everyMin || s.every > L.everyMax)) {
    return `On Auto it keeps an interval of ${L.everyMin} to ${L.everyMax} minutes for firmware without Auto.`
  }
  if (!Number.isInteger(s.every) || (s.every !== 0 && (s.every < L.everyMin || s.every > L.everyMax))) {
    return `It listens every ${L.everyMin} to ${L.everyMax} minutes, or only after a double press.`
  }
  if (!Number.isInteger(s.rssiMin) || s.rssiMin < L.rssiMin || s.rssiMin > L.rssiMax) {
    return `The range is ${L.rssiMin} to ${L.rssiMax} dBm.`
  }
  if (!Number.isInteger(s.remeetH) || s.remeetH < L.remeetMin || s.remeetH > L.remeetMax) {
    return `"Meet again after" is ${L.remeetMin} to ${L.remeetMax} hours (0 keeps the tag's own).`
  }
  return metMessageProblem(s.message)
}

/** MET payload: [0F] to read, or [0F][on][every:u16LE][rssi_min:i8][remeet_h]
 *  [M][message] to set, checked here first as the tag checks it. `withMode`
 *  (Caps041 'yes'): then the mode byte, 0 fixed or 1 Auto. Without it a tag
 *  keeps Auto only while `every` stays the same. */
export function metPayload(set?: MetSettings, withMode = false): Uint8Array {
  if (!set) return Uint8Array.of(GAL_SUB.MET)
  const bad = metSettingsProblem(set)
  if (bad) throw new Error(bad)
  if (set.auto && !withMode) throw new Error(NEEDS_041)
  const m = new TextEncoder().encode(set.message)
  return Uint8Array.of(GAL_SUB.MET, set.on ? 1 : 0, set.every & 0xff, set.every >> 8, set.rssiMin & 0xff, set.remeetH, m.length, ...m,
    ...(withMode ? [set.auto ? MET_MODE.AUTO : MET_MODE.FIXED] : []))
}

/** The MET set a save sends. `setMode` (the "How often it listens" chips):
 *  the mode byte goes to a tag that takes it, nothing while `caps` is
 *  unknown. Any other save goes without it, so the tag keeps its stored Auto:
 *  a mode byte would set it from a reply that may be stale. */
export function metSetPayload(set: MetSettings, setMode: boolean, caps: Caps041 = 'unknown'): Uint8Array {
  if (!setMode) return metPayload({ ...set, auto: undefined })
  if (caps === 'unknown') throw new Error(CAPS_UNKNOWN)
  return metPayload(set, caps === 'yes')
}

/** Where Met stands on the tag: its settings, and what MET says besides. */
export interface MetState extends MetSettings {
  /** The reply's version: 1 logs a tag again after remeetH; 2 logs each tag
   *  once; 3 adds Auto (flags bit6) and the interval in effect now. */
  ver: number
  /** ver 2 or later: each tag is logged once, until the log is cleared. */
  once: boolean
  /** flags bit1: an issuer key is built into its firmware. */
  issuer: boolean
  /** flags bit2: its key and certificate check out. */
  certified: boolean
  /** flags bit3: the log is there. */
  logAvailable: boolean
  /** flags bit4: its Met advert is on the air -- never while a link is open,
   *  so always false here. */
  sending: boolean
  /** flags bit5: it can't meet (INFO_MET_CANT_MEET), and its Met bit is off. */
  cantMeet: boolean
  /** How many of the largest entries the log holds. */
  cap: number
  /** The oldest entry kept (= nextSeq when the log is empty). */
  firstSeq: number
  /** The seq the next entry will get. */
  nextSeq: number
  /** The tag's clock when it answered (UTC seconds); null when not set. */
  now: number | null
  /** This tag's fingerprint (SHA-256 of its public key, first 8 bytes) as 16
   *  hex digits; null without a key. */
  fp: string | null
  /** flags bit6 (ver 3): Pass Auto in effect -- on, and still the interval
   *  it was turned on with. */
  auto: boolean
  /** ver 3: how often it listens now, in minutes (Auto's 5, 15 or 60; else
   *  `every`); 0 none timed; null before ver 3. */
  gapNow: number | null
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

/** MET reply data: [0F][ver][flags][every:u16LE][rssi_min:i8][remeet_h][cap:u16LE]
 *  [first_seq:u32LE][next_seq:u32LE][now:u32LE][fp:8][M][message]; ver 3 then
 *  adds the listening interval in effect now (minutes, 0 none). */
export function parseMetReply(d: Uint8Array): MetState {
  if (d.length < 30 || d[0] !== GAL_SUB.MET || d.length < 30 + d[29] || d[29] > MET_LIMITS.messageMax) {
    throw new Error(`gallery MET reply malformed (${d.length} B)`)
  }
  const flags = d[2]
  const now = u32le(d, 17)
  const fp = d.subarray(21, 29)
  const v3 = d[1] >= 3
  return {
    ver: d[1],
    once: d[1] >= 2,
    on: (flags & 0x01) !== 0,
    issuer: (flags & 0x02) !== 0,
    certified: (flags & 0x04) !== 0,
    logAvailable: (flags & 0x08) !== 0,
    sending: (flags & 0x10) !== 0,
    cantMeet: (flags & 0x20) !== 0,
    every: u16le(d, 3),
    rssiMin: (d[5] << 24) >> 24,
    remeetH: d[6],
    cap: u16le(d, 7),
    firstSeq: u32le(d, 9),
    nextSeq: u32le(d, 13),
    now: now === 0 ? null : now,
    fp: fp.some((b) => b !== 0) ? hex(fp) : null,
    message: metText(d.subarray(30, 30 + d[29])),
    auto: v3 && (flags & 0x40) !== 0,
    gapNow: v3 && d.length > 30 + d[29] ? d[30 + d[29]] : null,
  }
}

/** MET_READ payload: [10][seq:u32LE][max]. */
export function metReadPayload(seq: number, max = MET_READ_MAX): Uint8Array {
  if (!Number.isInteger(seq) || seq < 0 || seq > 0xffff_ffff) throw new Error(`Pass log seq ${seq} is not a u32`)
  if (!Number.isInteger(max) || max < MET_READ_MIN || max > MET_READ_MAX) {
    throw new Error(`Pass log read size ${max} is not ${MET_READ_MIN}..${MET_READ_MAX}`)
  }
  const p = new Uint8Array(6)
  p[0] = GAL_SUB.MET_READ
  new DataView(p.buffer).setUint32(1, seq, true)
  p[5] = max
  return p
}

/** One tag met, as the tag logged it. */
export interface MetEntry {
  /** One more than the entry before; never reused by a clear -- a factory
   *  reset starts the count again at 0 (lib/met.ts tells the logs apart). */
  seq: number
  /** When, in UTC seconds; null when the tag's clock wasn't set. */
  time: number | null
  /** The strongest signal heard in that listen, dBm. */
  rssi: number
  addrType: number
  /** Its Bluetooth address, most significant byte first ("84:2E:14:0B:24:D7"). */
  addr: string
  /** Its fingerprint (SHA-256 of its public key, first 8 bytes), 16 hex
   *  digits: who it is, whatever its name. */
  fp: string
  /** Its name and message as it sent them: plain text (metText). */
  name: string
  message: string
}

/** One entry at `o` in a MET_READ reply's entries: [A5][len][seq:4][time:4]
 *  [rssi][addr_type][addr:6][fp:8][N][name][M][message][crc:4], the CRC-32
 *  (as the gallery's) over every byte before it. Its length is `len`, which
 *  must hold the fields it names. */
export function parseMetEntry(b: Uint8Array, o = 0): { entry: MetEntry; len: number } {
  const len = b[o + 1]
  if (b[o] !== MET_ENTRY_MAGIC || len < MET_ENTRY_FIXED || o + len > b.length) {
    throw new Error(`Pass log entry malformed at ${o} (${b.length - o} B left)`)
  }
  const e = b.subarray(o, o + len)
  const n = e[26]
  const m = n <= TAG_NAME_MAX && 27 + n < len ? e[27 + n] : 0xff
  if (n < 1 || n > TAG_NAME_MAX || m > MET_LIMITS.messageMax || MET_ENTRY_FIXED + n + m > len) {
    throw new Error(`Pass log entry malformed at ${o} (name ${n} B, message ${m} B in ${len})`)
  }
  const crc = u32le(e, len - 4)
  if (crc32(e.subarray(0, len - 4)) !== crc) throw new Error(`Pass log entry ${u32le(e, 2)} arrived damaged (its checksum didn't match)`)
  const time = u32le(e, 6)
  return {
    len,
    entry: {
      seq: u32le(e, 2),
      time: time === 0 ? null : time,
      rssi: (e[10] << 24) >> 24,
      addrType: e[11],
      addr: Array.from(e.subarray(12, 18)).reverse().map((x) => x.toString(16).toUpperCase().padStart(2, '0')).join(':'),
      fp: hex(e.subarray(18, 26)),
      name: metText(e.subarray(27, 27 + n)),
      message: metText(e.subarray(28 + n, 28 + n + m)),
    },
  }
}

/** MET_READ reply data: [10][n][entries]; n = 0, none newer. Every entry's
 *  CRC is checked: a damaged one throws rather than go into the table. */
export function parseMetRead(d: Uint8Array): MetEntry[] {
  if (d.length < 2 || d[0] !== GAL_SUB.MET_READ) throw new Error(`gallery MET_READ reply malformed (${d.length} B)`)
  const out: MetEntry[] = []
  let o = 2
  for (let i = 0; i < d[1]; i++) {
    const { entry, len } = parseMetEntry(d, o)
    out.push(entry)
    o += len
  }
  return out
}

/** MET_KEY's state byte: no key yet, certified, a key without a valid
 *  certificate, or no issuer key built into the firmware. */
export type MetKeyState = 'none' | 'certified' | 'uncertified' | 'noIssuer'
const MET_KEY_STATES: MetKeyState[] = ['none', 'certified', 'uncertified', 'noIssuer']

/** The tag's Met key, as MET_KEY says. */
export interface MetKey {
  state: MetKeyState
  /** Its public address as the certificate covers it: the type (0), and the
   *  six bytes least significant first, as the Bluetooth stack holds them. */
  addrType: number
  addr: Uint8Array
  /** The public key (compressed, 33 B): the pending one while a new key
   *  waits for its certificate, else the stored one; null for none. */
  pub: Uint8Array | null
  /** A new key waits for its certificate (made by MET_KEY [01], lost at a reset). */
  pending: boolean
}

/** MET_KEY payload [12][00]: the key's status. Making a new key ([01]) and
 *  installing its certificate ([02]) are the issuer's (the firmware's own
 *  tools): the app carries no key-programming code. */
export function metKeyPayload(): Uint8Array {
  return Uint8Array.of(GAL_SUB.MET_KEY, 0)
}

/** MET_KEY reply data: [12][state][addr_type][addr:6][pub:33][pending] (45
 *  bytes on the wire, with the 00 78 before it). */
export function parseMetKeyReply(d: Uint8Array): MetKey {
  if (d.length < 43 || d[0] !== GAL_SUB.MET_KEY || d[1] > 3) throw new Error(`gallery MET_KEY reply malformed (${d.length} B)`)
  const pub = d.subarray(9, 42)
  return {
    state: MET_KEY_STATES[d[1]],
    addrType: d[2],
    addr: new Uint8Array(d.subarray(3, 9)),
    pub: pub.some((b) => b !== 0) ? new Uint8Array(pub) : null,
    pending: d[42] === 1,
  }
}

/** What the issuer signs for a tag (its certificate, ECDSA P-256 / SHA-256,
 *  r || s): "BIRB-CERT1" || addr_type || addr[6] (least significant byte
 *  first) || pub[33] (compressed), as MET_KEY reports them. */
export function metCertMessage(addrType: number, addr: Uint8Array, pub: Uint8Array): Uint8Array {
  if (addr.length !== 6 || pub.length !== 33 || (pub[0] !== 2 && pub[0] !== 3)) throw new Error('a certificate covers a 6-byte address and a 33-byte compressed key')
  const prefix = new TextEncoder().encode('BIRB-CERT1')
  const out = new Uint8Array(prefix.length + 1 + 6 + 33)
  out.set(prefix)
  out[prefix.length] = addrType
  out.set(addr, prefix.length + 1)
  out.set(pub, prefix.length + 7)
  return out
}

/** The tag's screen from its INFO: the raster rev 7 reports, else the one
 *  whose frame INFO's frame bytes are, else null (no gallery, or a panel this
 *  page doesn't know). */
export function panelOfInfo(info: Pick<GalleryInfo, 'panelWidth' | 'panelHeight' | 'panelSwapsRedYellow' | 'frameBytes'>): Panel | null {
  if (info.panelWidth !== null && info.panelHeight !== null) {
    return panelFor(info.panelWidth, info.panelHeight, info.panelSwapsRedYellow)
  }
  return panelOfFrame(info.frameBytes)
}

export interface GallerySlot {
  slot: number; used: boolean; crc32: number; seq: number
  hasUrl: boolean; url: string
  /** hflags bit2: the slot carries a live-text layout (READ_LIVE fetches it). */
  live: boolean
}

export function parseGallerySlot(d: Uint8Array): GallerySlot | null {
  if (d.length >= 2 && d[1] === 0xff) return null      /* index past the end */
  if (d.length < 13) throw new Error(`gallery LIST too short (${d.length} B)`)
  const flags = d[11]
  const ulen = d[12]
  return {
    slot: d[1], used: d[2] === 1, crc32: u32le(d, 3), seq: u32le(d, 7),
    hasUrl: (flags & 2) !== 0,
    url: ulen ? new TextDecoder().decode(d.subarray(13, 13 + ulen)) : '',
    live: (flags & 4) !== 0,
  }
}

export interface TagTime {
  /** False when the clock was never set, or lost with the batteries. */
  set: boolean
  /** Seconds since 1970 UTC; 0 when not set. */
  utc: number
  tzMin: number
}

/** TIME reply data: [08][set][utc:4LE][tz_min:i16LE]. */
export function parseTimeReply(d: Uint8Array): TagTime {
  if (d.length < 8 || d[0] !== GAL_SUB.TIME) throw new Error(`gallery TIME reply malformed (${d.length} B)`)
  const utc = u32le(d, 2)
  const set = d[1] === 1 && utc > 0
  return { set, utc: set ? utc : 0, tzMin: i16le(d, 6) }
}

/** TIME payload: [08] to read, or [08][utc][tz] to set (validated here, as the
 *  tag would, so a bad value fails before it is sent). */
export function timePayload(set?: { utc: number; tzMin: number }): Uint8Array {
  if (!set) return Uint8Array.of(GAL_SUB.TIME)
  const { utc, tzMin } = set
  if (!Number.isInteger(utc) || utc < GAL_LIVE.minUtc || utc > GAL_LIVE.maxUtc) {
    throw new Error(`tag time ${utc} is out of range (2000-01-01 onwards, seconds since 1970)`)
  }
  if (!Number.isInteger(tzMin) || tzMin < GAL_LIVE.minTzMin || tzMin > GAL_LIVE.maxTzMin) {
    throw new Error(`time zone offset ${tzMin} min is not ${GAL_LIVE.minTzMin}..${GAL_LIVE.maxTzMin}`)
  }
  const p = new Uint8Array(7)
  p[0] = GAL_SUB.TIME
  new DataView(p.buffer).setUint32(1, utc, true)
  new DataView(p.buffer).setInt16(5, tzMin, true)
  return p
}

/** ORIENT payload: [0A][rot], or [0A][FF] to forget it. */
export function orientPayload(rot: number | null): Uint8Array {
  if (rot !== null && !(Number.isInteger(rot) && rot >= 0 && rot <= 3)) throw new Error(`orientation ${rot} is not 0..3`)
  return Uint8Array.of(GAL_SUB.ORIENT, rot ?? ORIENT_NONE)
}

/** CYCLE payload: [0C][minutes LE]; 0 = off, else CYCLE_MIN..CYCLE_MAX. With
 *  `stopH` (INFO features bit3 only) the 5-byte form [0C][minutes][stop_h LE]:
 *  0 no time limit, 1..168 off that many hours from now, CYCLE_KEEP as it is. */
export function cyclePayload(minutes: number, stopH?: number): Uint8Array {
  if (!Number.isInteger(minutes) || (minutes !== 0 && (minutes < CYCLE_MIN || minutes > CYCLE_MAX))) {
    throw new Error(`auto-cycle ${minutes} min is not 0 or ${CYCLE_MIN}..${CYCLE_MAX}`)
  }
  if (stopH === undefined) return Uint8Array.of(GAL_SUB.CYCLE, minutes & 0xff, minutes >> 8)
  if (stopH !== CYCLE_KEEP && (!Number.isInteger(stopH) || stopH < 0 || stopH > CYCLE_STOP_MAX)) {
    throw new Error(`an auto-cycle time limit of ${stopH} h is not 0..${CYCLE_STOP_MAX}`)
  }
  return Uint8Array.of(GAL_SUB.CYCLE, minutes & 0xff, minutes >> 8, stopH & 0xff, stopH >> 8)
}

/** The CYCLE set for a tag: the 5-byte form for `caps` 'yes', the 3-byte
 *  form (no limit) for 'no', nothing while unknown (see Caps041). */
export function cycleSetPayload(minutes: number, stopH: number, caps: Caps041): Uint8Array {
  if (caps === 'unknown') throw new Error(CAPS_UNKNOWN)
  if (caps === 'yes') return cyclePayload(minutes, stopH)
  if (stopH !== CYCLE_KEEP && stopH !== 0) throw new Error(NEEDS_041)
  return cyclePayload(minutes)
}

/** Auto-cycle as CYCLE answers it: the minutes now set, the time limit
 *  (hours, 0 none) and the minutes left of it (0 none); both null in a 3-byte
 *  reply. */
export interface CycleState { minutes: number; stopH: number | null; leftMin: number | null }

/** CYCLE reply data [0C][minutes LE], then maybe [stop_h LE][left_min LE]. */
export function parseCycleState(d: Uint8Array): CycleState {
  const minutes = parseCycleReply(d)
  const tail = d.length >= 7
  return { minutes, stopH: tail ? u16le(d, 3) : null, leftMin: tail ? u16le(d, 5) : null }
}

/** CYCLE reply data [0C][minutes LE] -> the minutes now set. */
export function parseCycleReply(d: Uint8Array): number {
  if (d.length < 3 || d[0] !== GAL_SUB.CYCLE) throw new Error(`gallery CYCLE reply malformed (${d.length} B)`)
  return u16le(d, 1)
}

/** FACTORY_RESET payload: [0B]['W']['I']['P']['E'], exactly 5 bytes. */
export function factoryResetPayload(): Uint8Array {
  return Uint8Array.of(GAL_SUB.FACTORY_RESET, ...new TextEncoder().encode(FACTORY_RESET_MAGIC))
}

/** Why the tag refused FACTORY_RESET, in words, or null for its ack [0B]. */
export function factoryResetRefusal(f: Frame): string | null {
  const sub = GAL_SUB.FACTORY_RESET
  if (f.status === STATUS.NACK && f.data[0] === PIN.REQUIRED) {
    return `The tag is locked: unlock it with your PIN before erasing it.`
  }
  if (f.status === STATUS.NACK && f.data[0] === PIN.CHANGE_REQUIRED) {
    return "The tag is still on the random PIN from its screen: choose your own PIN first."
  }
  if (f.status === STATUS.NACK && f.data[1] === sub) {
    if (f.data[0] === GAL_ERR.BUSY) return 'The tag is busy drawing or storing a picture. Try again when it has finished.'
    if (f.data[0] === GAL_ERR.SUB) return "This tag's firmware can't erase itself: update it to 0.28 or later."
    return `The tag refused to erase itself (err ${hx(f.data[0])}).`
  }
  if (f.status === STATUS.NACK) return `The tag refused to erase itself${f.data.length ? ` (err ${hx(f.data[0])})` : ''}.`
  if (f.status !== STATUS.ACK || f.data[0] !== sub) {
    return `The tag gave an unexpected answer to the erase request (${hx(f.status)} ${f.data.length ? hx(f.data[0]) : '-'}).`
  }
  return null
}

/** ORIENT reply data: [0A][rot now stored, 0xFF = none]. */
export function parseOrientReply(d: Uint8Array): 0 | 1 | 2 | 3 | null {
  if (d.length < 2 || d[0] !== GAL_SUB.ORIENT || (d[1] > 3 && d[1] !== ORIENT_NONE)) {
    throw new Error(`gallery ORIENT reply malformed (${d.length} B)`)
  }
  return d[1] === ORIENT_NONE ? null : d[1] as 0 | 1 | 2 | 3
}

export interface LiveChunk {
  /** READ_LIVE reply: the slot and offset asked for. */
  slot: number
  off: number
  /** Layout length; 0 = the slot is empty or has no layout. */
  total: number
  data: Uint8Array
}

/** READ_LIVE reply data: [09][slot][off][total:u16LE][data...]. */
export function parseReadLive(d: Uint8Array): LiveChunk {
  if (d.length < 5 || d[0] !== GAL_SUB.READ_LIVE) throw new Error(`gallery READ_LIVE reply malformed (${d.length} B)`)
  return { slot: d[1], off: d[2], total: u16le(d, 3), data: new Uint8Array(d.subarray(5)) }
}

/** READ_SLOT's reply: the slot and offset asked for, the frame's length (0:
 *  empty) and up to SLOT_READ_MAX of its bytes from there. */
export interface SlotChunk { slot: number; off: number; total: number; data: Uint8Array }

export function parseReadSlot(d: Uint8Array): SlotChunk {
  if (d.length < 10 || d[0] !== GAL_SUB.READ_SLOT) throw new Error(`gallery READ_SLOT reply malformed (${d.length} B)`)
  return { slot: d[1], off: u32le(d, 2), total: u32le(d, 6), data: new Uint8Array(d.subarray(10)) }
}

/** WRITE_LIVE payloads for a layout blob: [07][off][bytes <= 200], and the
 *  received count each ack must report. */
export function writeLivePayloads(blob: Uint8Array): { payload: Uint8Array; end: number }[] {
  if (blob.length === 0 || blob.length > GAL_LIVE.maxBytes) {
    throw new Error(`live layout must be 1..${GAL_LIVE.maxBytes} B, got ${blob.length}`)
  }
  const out: { payload: Uint8Array; end: number }[] = []
  for (let o = 0; o < blob.length; o += GAL_LIVE.writeChunk) {
    const part = blob.subarray(o, Math.min(o + GAL_LIVE.writeChunk, blob.length))
    const payload = new Uint8Array(2 + part.length)
    payload[0] = GAL_SUB.WRITE_LIVE; payload[1] = o; payload.set(part, 2)
    out.push({ payload, end: o + part.length })
  }
  return out
}

/** CRC-32/zlib, as the firmware computes it. */
export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let b = 0; b < 8; b++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return (~c) >>> 0
}

/* ------------------------------------------------------------------ sensors */

export interface Msd {
  companyId: number
  /** MCU die temperature in C, 0.5 C steps. NOT ambient. */
  chipC: number
  batteryMv: number
  rebooted: boolean
  /** Status bit3: Met is on, the tag is certified and able to take part now
   *  -- how a listening tag knows a Met tag is near. */
  met: boolean
  /** Free-running main-loop nibble; changes while the tag is alive. */
  loopCounter: number
  raw: Uint8Array
}

/**
 * Decode CMD_READ_MSD. Layout is struct MsdAdvertisement:
 *   company_id:2  dynamic[11]  chip_temperature:1  battery_voltage_low:1  status:1
 *
 * Temperature is encoded by the firmware as (C + 40) * 2 clamped to a byte, so
 * it decodes to 0.5 C steps over -40..+87.5 C.
 *
 * Battery is 10 bits in 10 mV units: low 8 in battery_voltage_low, bit 8 in
 * status bit0. Status bit1 is "rebooted", bit3 Met (Msd.met).
 */
export function parseMsd(d: Uint8Array): Msd {
  if (d.length < 16) throw new Error(`MSD too short (${d.length} B)`)
  const status = d[15]
  return {
    companyId: d[0] | (d[1] << 8),
    chipC: d[13] / 2 - 40,
    batteryMv: (((status & 0x01) << 8) | d[14]) * 10,
    rebooted: (status & 0x02) !== 0,
    met: (status & 0x08) !== 0,
    loopCounter: (status & 0xf0) >> 4,
    raw: new Uint8Array(d.subarray(0, 16)),
  }
}

export const cToF = (c: number) => c * 9 / 5 + 32

export const PIN_DIGITS = 6

/* ---------------------------------------------------------- firmware version */

export interface FirmwareVersion {
  raw: Uint8Array
  /** "0.25.0 (bg22-dev)": major.minor.patch, then the build id if any. */
  text: string
  major: number
  minor: number
  patch: number
  /** OPENDISPLAY_BUILD_ID, e.g. "bg22-dev" or "v0.26+abc1234"; '' if none. */
  buildId: string
}

/** FIRMWARE_VERSION data: [maj][min][idLen][id...][patch]. Trailing-extensible:
 *  the patch byte comes AFTER the build id, so d[2] is the id's length, and
 *  older firmware stops after the id. */
export function parseFirmwareVersion(d: Uint8Array): FirmwareVersion {
  if (d.length < 2) return { raw: new Uint8Array(d), text: '(unknown)', major: 0, minor: 0, patch: 0, buildId: '' }
  const idLen = d[2] ?? 0
  const buildId = new TextDecoder().decode(d.subarray(3, 3 + idLen))
  const patch = d[3 + idLen] ?? 0
  return {
    raw: new Uint8Array(d), major: d[0], minor: d[1], patch, buildId,
    text: `${d[0]}.${d[1]}.${patch}${buildId ? ` (${buildId})` : ''}`,
  }
}

/* ------------------------------------------------------------ AppLoader OTA */

/**
 * The Silicon Labs AppLoader (Gecko bootloader v3.2 on the tag). Web Bluetooth
 * wants 128-bit UUIDs in lowercase. The AppLoader advertises only its name,
 * "OTA", so a chooser must filter by name. The one way in is the PIN-gated
 * CMD.ENTER_DFU.
 */
export const OTA = {
  service: '1d14d6ee-fd63-4fa1-bfa4-8f47b42119f0',
  /** 1 byte, write with response only. */
  control: 'f7bf3564-fb6d-4e53-88a4-5e37e0326063',
  /** Write and write-without-response, up to 244 B. Exists only in the AppLoader. */
  data: '984227f3-34fc-4045-a5d0-2c581f81a153',
  name: 'OTA',
  /** The data characteristic's maximum. A multiple of 4, which the GBL parser wants. */
  maxWrite: 244,
} as const

/** Control opcodes (AN1086 Table 5). */
export const OTA_OP = {
  /** Initialise the GBL parser. Nothing is erased until the first data write. */
  START: 0x00,
  /** Finish: the write response carries the verdict (image complete + CRC ok). */
  END: 0x03,
  /** Ask the AppLoader to close the link (it reboots once the link drops). */
  CLOSE: 0x04,
} as const

/** ATT errors the AppLoader returns (AN1086 Table 6). Chrome on Android reports
 *  every one as "GATT Error Unknown.", so the code is often not recoverable. */
export const OTA_ERRORS: Record<number, string> = {
  0x80: 'CRC or signature check failed',
  0x81: 'update not started (wrong state)',
  0x82: 'the bootloader ran out of buffer space',
  0x83: 'the image is too big',
  0x84: 'the GBL file could not be parsed',
  0x85: 'the bootloader could not write its flash',
  0x86: 'wrong bootloader type',
  0x87: 'the image overlaps the bootloader',
  0x88: 'the bootloader is too old for this image',
  0x89: 'the application version check failed',
}

/** Why the tag refused ENTER_DFU, or null if it didn't (plain [00 51] ack). */
export function dfuRefusal(f: Frame): string | null {
  if (f.status === STATUS.NACK && f.data[0] === PIN.REQUIRED) {
    return `The tag is locked: unlock it with the ${PIN_DIGITS}-digit PIN on its screen before updating.`
  }
  if (f.status === STATUS.NACK && f.data[0] === PIN.CHANGE_REQUIRED) {
    return "The tag is still on the random PIN from its screen: set your own PIN first."
  }
  if (f.status === STATUS.ACK && f.len === 3 && f.data[0] === 0xfe) {
    return "This tag has encryption turned on, and this app can't authenticate to it, so it can't start a firmware update."
  }
  if (f.status === STATUS.NACK) {
    return `The tag refused to start a firmware update${f.data.length ? ` (err ${hx(f.data[0])})` : ''}.`
  }
  if (f.status !== STATUS.ACK) return `The tag gave an unexpected answer to the update request (status ${hx(f.status)}).`
  return null
}
