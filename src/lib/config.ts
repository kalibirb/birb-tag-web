/**
 * Decoder for the OpenDisplay config blob that CONFIG_READ (0x0040) returns.
 * On a BirB Tag it needs the owner's PIN (the config can carry keys).
 *
 * Framing (firmware `opendisplay_config_parser.c`, toolbox `toolbox.html`):
 *
 *   [len:2 LE, may be 0][version:1 = 1] { [num:1][id:1][fixed-size payload] }... [crc16:2 LE]
 *
 * - The CRC is CRC-16-CCITT (poly 0x1021, init 0xFFFF). It covers every byte
 *   before the CRC, with the length field counted as `00 00`. A mismatch is only
 *   logged by the tag, which loads the config anyway.
 * - The tag parses packets while `off < len - 2`:
 *   - an unknown id stops the parse, and everything after it is ignored;
 *   - a required fixed packet (0x01/02/04/20/21/23/24/25/2A/2B/2D) that is cut
 *     short makes the tag reject the whole config and run on defaults;
 *   - a cut-short 0x26/27/28/29/2C is skipped to the CRC.
 *
 * Payload offsets come from `include/opendisplay_structs.h`. Multi-byte fields
 * are little-endian. Silicon Labs pins are encoded `0xPN`: the high nibble is
 * the port (A-D) and the low nibble is the pin number.
 */

import { PANEL_26, panelFor, type Panel } from './panel.ts'

export interface ConfigPacket {
  id: number
  name: string
  /** Blob index of the first payload byte, i.e. just after the 2-byte [num][id] header. */
  offset: number
  /** Payload bytes present in the blob. For a cut-short or unknown packet, this runs up to the CRC. */
  length: number
}

export interface DeviceConfig {
  /**
   * True when the tag would load this config: no required packet is cut short,
   * and System (0x01), Manufacturer (0x02) and Power (0x04) are all present.
   * A CRC mismatch does not clear this, because the tag also loads a config
   * whose CRC fails. Check `crcOk` separately.
   */
  ok: boolean
  crcOk: boolean
  /** Blob size in bytes. */
  length: number
  /** Format version byte (1 for every known firmware). */
  version: number
  packets: ConfigPacket[]
  /** Strings from 0x2C when set, otherwise the 0x02 manufacturer and board-type tables. */
  board: { manufacturer: string; model: string; revision: number | null } | null
  /** First display (0x20). `diagonalIn` is the panel's nominal size from the panel table, else the active-area diagonal. */
  display: {
    panelId: number; panelName: string; widthPx: number; heightPx: number; colours: string
    diagonalIn: number | null; sizeMm: string | null; partialRefresh: boolean | null; transfer: string | null
  } | null
  /** Power (0x04). The firmware reads nothing from this packet: all of it is informational. */
  power: { batteryType: string | null; capacityMah: number | null; notes: string[] } | null
  /** All LED blocks (0x21). `count` is the number of blocks; pins are labelled, e.g. 'R PC5'. */
  leds: { count: number; pins: string[] } | null
  /** All binary inputs (0x25) marked used, e.g. 'PB1 (active-low, pull-up)'. */
  buttons: { count: number; pins: string[] } | null
  /** First NFC block (0x2A) and the data bus (0x24) it names. */
  nfc: { chip: string; bus: string; pins: string[] } | null
  /**
   * External flash (0x2B): the first of the two the firmware keeps that is
   * enabled (flags bit 0), else the first. `enabled` false: the tag leaves
   * its memory chip off (no pictures, no Pass log).
   */
  flash: { pins: string[]; enabled: boolean } | null
  /**
   * Security (0x27), from the last complete packet (the firmware keeps the
   * last). `enabled` is true only with the enable byte set and a non-zero key.
   * `on` is the enable byte alone, all the firmware checks: every command but
   * AUTHENTICATE then wants a session, which this app can't open. `key`: a
   * non-zero key is stored, on or off. The key is never exposed.
   */
  security: { present: boolean; enabled: boolean; on: boolean; key: boolean }
  /**
   * What the config holds that should stay private: 'an encryption key' (a
   * 0x27 key, on or off), 'Find My keys' (0x2D), 'a Wi-Fi password' (0x26).
   * A BirB tag ignores the last two, and `birb_issuer.py setup` leaves them
   * out of the tags it sets up.
   */
  secrets: string[]
  /** When the toolbox last applied a config (0x02 bytes 10-15), in seconds since 1970 UTC. Null when unset. */
  configuredAt: number | null
  warnings: string[]
}

// ------------------------------------------------------------------ tables

const PACKET_SIZE: Record<number, number> = {
  0x01: 22, 0x02: 22, 0x04: 30, 0x20: 46, 0x21: 22, 0x23: 30, 0x24: 30, 0x25: 30,
  0x26: 160, 0x27: 64, 0x28: 32, 0x29: 32, 0x2a: 32, 0x2b: 32, 0x2c: 288, 0x2d: 128,
}

const PACKET_NAME: Record<number, string> = {
  0x01: 'System', 0x02: 'Manufacturer', 0x04: 'Power', 0x20: 'Display', 0x21: 'LED', 0x23: 'Sensor',
  0x24: 'Data bus', 0x25: 'Buttons', 0x26: 'Wi-Fi', 0x27: 'Security', 0x28: 'Touch', 0x29: 'Buzzer',
  0x2a: 'NFC', 0x2b: 'Flash', 0x2c: 'Identity strings', 0x2d: 'Find My',
}

/** If one of these is cut short, the tag rejects the whole config (see header). */
const REJECT_IF_SHORT = new Set([0x01, 0x02, 0x04, 0x20, 0x21, 0x23, 0x24, 0x25, 0x2a, 0x2b, 0x2d])

/** Payloads that hold secrets: Wi-Fi password, AES key, Find My keys. */
const SECRET = new Set([0x26, 0x27, 0x2d])

const MANUFACTURERS: Record<number, string> = {
  0: 'DIY', 1: 'Seeed Studio', 2: 'Waveshare', 3: 'SOL', 4: 'OpenDisplay', 5: 'Soldered', 6: 'Good Display',
}

/** Board type by manufacturer. The values come from config.yaml; the firmware header has no table. */
const BOARDS: Record<number, string[]> = {
  0: ['Custom DIY board'],
  3: ['M3 NRF Lite', 'M3 NRF', 'M3 Silabs', 'M3 Silabs Core', 'M3 Silabs Pro', 'M3 Silabs Lite', 'M3 Silabs Peghook'],
}

const ESTIMATORS: Record<number, string> = {
  1: 'Li-ion', 2: 'LiFePO4', 3: 'Supercap', 4: 'Lithium primary', 5: 'Li-ion (Seeed curve)',
}

/** Toolbox power presets (presets.json `index`), recorded in 0x02 bytes 8-9. */
const POWER_PRESETS: Record<number, string> = {
  1: 'USB Power', 2: 'LiPo 2000mAh', 3: 'LiPo 3000mAh', 4: 'LiPo 4000mAh', 5: '1 CR2450', 6: '2 CR2450',
  7: '4 CR2450', 8: 'Solar Power', 9: 'LiPo 650mAh', 10: 'Inkplate', 11: 'LiPo 5000mAh',
}

const COLOUR_SCHEMES: Record<number, string> = {
  0: 'Black/white', 1: 'BWR', 2: 'BWY', 3: 'BWRY', 4: 'Spectra 6', 5: '4-grey', 6: '16-grey',
  7: '7-colour', 8: 'Spectra 6 (split)', 100: 'RGB565', 101: 'RGB888', 102: 'RGB 16-bit',
}

/** Transmission-mode bits (0x20 byte 22), in display order. Bit 7 (clear on boot) is not a transfer mode. */
const TRANSFER_BITS: [number, string][] = [
  [3, 'direct write'], [4, 'pipe write'], [0, 'streaming zlib'], [1, 'zip'], [2, 'G5'],
]

const NFC_ICS: Record<number, string> = { 0: 'Auto', 1: 'TNB132M', 2: 'SoC NFCT' }
const BUS_TYPES: Record<number, string> = { 1: 'I²C', 2: 'SPI' }

/**
 * PanelIC (0x20 bytes 2-3) mapped to [name, nominal diagonal in inches]. The
 * names follow `enum PanelIC` in opendisplay_structs.h, with the part number
 * where the header gives one. Diagonals come from the toolbox presets, or from
 * the header text where it states one.
 */
const PANELS: Record<number, [string, number?]> = {
  1: ['EP42', 4.2], 2: ['EP42B (DEPG0420BN)', 4.2], 3: ['EP213', 2.13], 4: ['EP213B (GDEY0213B74)', 2.13],
  5: ['EP293'], 6: ['EP294', 2.9], 7: ['EP295', 2.9], 8: ['EP295 4-grey'],
  9: ['EP266 (GDEY0266T90)', 2.66], 10: ['EP102 (GDEW0102T4)'], 11: ['EP27B (GDEY027T91)'], 12: ['EP29R'],
  13: ['EP122 (GDEM0122T61)'], 14: ['EP154R', 1.54], 15: ['EP42R'], 16: ['EP42R2 (GDEQ042Z21)'],
  17: ['EP37 (GDEY037T03)'], 18: ['EP37B', 3.7], 19: ['EP213'], 20: ['EP75 (GDEY075T7)'],
  21: ['EP75 4-grey (GDEW075T7)'], 22: ['EP75 4-grey V2 (GDEY075T7)'], 23: ['EP29', 2.9],
  24: ['EP29 4-grey'], 25: ['EP213R'], 26: ['EP154', 1.54], 27: ['EP154B (DEPG01540BN)'],
  28: ['EP266YR (GDEY0266F51)', 2.66], 29: ['EP29YR (GDEY029F51)', 2.9], 30: ['EP29YR (GDEY029F51H)', 2.9],
  31: ['EP583 (DEPG0583BN)', 5.83], 32: ['EP296', 2.9], 33: ['EP26R', 2.6], 34: ['EP73 (GEDY073D46)'],
  35: ['EP73 Spectra', 7.3], 36: ['EP74R'], 37: ['EP583R', 5.83], 38: ['EP75R'], 39: ['EP426', 4.26],
  40: ['EP426 4-grey', 4.26], 41: ['EP29R2', 2.9], 42: ['EP41 (ED040TC1)'], 43: ['EP81 Spectra', 8.1],
  44: ['EP7 (ED070EC1)'], 45: ['EP213R2', 2.13], 46: ['EP29Z', 2.9], 47: ['EP29Z 4-grey'],
  48: ['EP213Z', 2.13], 49: ['EP213Z 4-grey', 2.13], 50: ['EP154Z', 1.54], 51: ['EP579', 5.79],
  52: ['EP213YR (GDEY0213F52)', 2.13], 53: ['EP37YR (GDEM037F51)', 3.7], 54: ['EP35YR (GDEM035F51)', 3.5],
  55: ['EP397YR (GDEM0397F81)', 3.97], 56: ['EP154YR (GDEM0154F51H)', 1.54],
  57: ['EP266YR2 (GDEY0266F52H)', 2.66], 58: ['EP42YR (GDEM042F52)', 4.2],
  59: ['EP75 gen 2 (GEDY075-D2)', 7.5], 60: ['EP75 4-grey gen 2 (GDEY075T7-D2)', 7.5], 61: ['EP215YR', 2.2],
  62: ['EP1085 (GDEM1085T51)'], 63: ['EP31 (GDEQ031T10)'], 64: ['EP75YR', 7.5],
  66: ['EP133A Spectra (T133A01)', 13.3], 67: ['EP154 4-grey', 1.54], 68: ['EP42B 4-grey (DEPG0420BN)'],
  69: ['EP397 (GDEM0397T81P)', 3.97], 70: ['EP397 4-grey (GDEM0397T81P)', 3.97], 71: ['EP368', 3.68],
  72: ['EP368 4-grey', 3.68], 73: ['EP213ZZ', 2.13], 74: ['EP40 Spectra (GDEP040E01)', 4],
  75: ['EP27', 2.7], 76: ['EP27 4-grey', 2.7], 1000: ['UC8176 BW', 4.2],
  1001: ['SSD1619 BWR', 4.2], 1002: ['UC8176 BWR', 4.2], 1003: ['SSD1619 BW', 4.2],
  1004: ['JD79668 BWRY', 4.2], 1005: ['UC8179 BW', 7.5], 1006: ['UC8179 BWR', 7.5],
  1007: ['UC8159 low-power BW', 7.5], 1008: ['UC8159 low-power BWR', 7.5], 1009: ['SSD1677 HD BW', 7.5],
  1010: ['SSD1677 HD BWR', 7.5], 1011: ['JD79665 BWRY', 7.5], 1012: ['JD79665 BWRY', 5.83],
  1013: ['UC8151 BW', 2.9], 1014: ['UC8151 BWR', 2.9], 1015: ['SSD1619 BW', 2.9],
  1016: ['SSD1619 BWR', 2.9], 1017: ['SSD1619 BW', 1.6], 1018: ['SSD1619 BWR', 1.6],
  1019: ['SSD1619 BW', 2.2], 1020: ['SSD1619 BWR', 2.2], 1021: ['SSD1619 BW', 2.6],
  1022: ['SSD1619 BWR', 2.6], 1023: ['UC8151 BW', 2.7], 1024: ['UC8151 BWR', 2.7],
  1025: ['UC43 BW', 4.3], 1026: ['UC43 BWR', 4.3], 1027: ['SSD1619 BW', 1.3],
  1028: ['SSD1619 BWR', 1.3], 1029: ['SSD1619 Lite BW', 2.2], 1030: ['SSD1619 Lite BWR', 2.2],
  3000: ['ED103TC2 + IT8951', 10.3], 3001: ['ED103TC2 + IT8951 16-grey', 10.3],
}

// ------------------------------------------------------------------ helpers

const hex2 = (v: number) => v.toString(16).padStart(2, '0')
const HEX2 = (v: number) => hex2(v).toUpperCase()
const idName = (id: number) => `0x${HEX2(id)}`
const u16 = (d: Uint8Array, o: number) => d[o] | (d[o + 1] << 8)
const u24 = (d: Uint8Array, o: number) => d[o] | (d[o + 1] << 8) | (d[o + 2] << 16)
const u32 = (d: Uint8Array, o: number) => (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0

/** Silicon Labs pin byte `0xPN` to a name: 0x20 -> 'PC0', 0xFF -> '—'. Ports beyond D (not on the BG22) print as hex. */
export function pinName(v: number): string {
  if (!Number.isInteger(v) || v < 0 || v >= 0xff) return '—'
  const port = v >> 4
  return port < 4 ? `P${'ABCD'[port]}${v & 0x0f}` : `0x${HEX2(v)}`
}

/** CRC-16-CCITT (0x1021, init 0xFFFF) over blob[0 .. n-2), with the 2-byte length field counted as zero. */
function configCrc(b: Uint8Array): number {
  let crc = 0xffff
  for (let i = 0; i < b.length - 2; i++) {
    crc ^= (i < 2 ? 0 : b[i]) << 8
    for (let j = 0; j < 8; j++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
  }
  return crc
}

/** A NUL-terminated UTF-8 field, trimmed, with control characters removed. */
function cstr(d: Uint8Array, o: number, n: number): string {
  const s = d.subarray(o, o + n)
  const z = s.indexOf(0)
  return new TextDecoder('utf-8', { fatal: false }).decode(z < 0 ? s : s.subarray(0, z)).replace(/\p{Cc}/gu, '').trim()
}

const fmtHz = (hz: number) =>
  hz >= 1_000_000 && hz % 1_000_000 === 0 ? `${hz / 1_000_000} MHz`
    : hz >= 1000 ? `${+(hz / 1000).toFixed(1)} kHz` : `${hz} Hz`

const fmtMs = (ms: number) => ms >= 1000 && ms % 100 === 0 ? `${ms / 1000} s` : `${ms} ms`

const bit = (v: number, i: number) => ((v >> i) & 1) === 1

interface Walk {
  packets: ConfigPacket[]
  /** Why the walk stopped. */
  stop: 'end' | 'unknown' | 'short'
  /** Bytes left over between the last packet and the CRC (fewer than a header). */
  stray: number
}

/** Steps through packets as the firmware does, using the struct sizes (160 B for Wi-Fi). */
function walk(b: Uint8Array): Walk {
  const packets: ConfigPacket[] = []
  const end = b.length - 2
  let off = 3
  while (off + 2 <= end) {
    const id = b[off + 1]
    const start = off + 2
    const size = PACKET_SIZE[id]
    if (size === undefined) {
      packets.push({ id, name: `Unknown (${idName(id)})`, offset: start, length: end - start })
      return { packets, stop: 'unknown', stray: 0 }
    }
    if (start + size > end) {
      packets.push({ id, name: PACKET_NAME[id], offset: start, length: end - start })
      return { packets, stop: 'short', stray: 0 }
    }
    packets.push({ id, name: PACKET_NAME[id], offset: start, length: size })
    off = start + size
  }
  return { packets, stop: 'end', stray: Math.max(0, end - off) }
}

// ------------------------------------------------------------------ parse

function emptyConfig(length: number): DeviceConfig {
  return {
    ok: false, crcOk: false, length, version: 0, packets: [],
    board: null, display: null, power: null, leds: null, buttons: null, nfc: null, flash: null,
    security: { present: false, enabled: false, on: false, key: false }, secrets: [], configuredAt: null, warnings: [],
  }
}

/**
 * Decodes a CONFIG_READ blob. Never throws: every problem is reported in
 * `warnings`. Sections whose packet is missing come back null. Unknown packets
 * appear in `packets` by id.
 */
export function parseConfig(blob: Uint8Array): DeviceConfig {
  const b = blob instanceof Uint8Array ? blob : new Uint8Array(0)
  const out = emptyConfig(b.length)
  if (!(blob instanceof Uint8Array)) {
    out.warnings.push('Config is not a byte array')
    return out
  }
  try {
    decode(b, out)
  } catch (e) {
    out.ok = false
    out.warnings.push(`Config could not be decoded: ${(e as Error)?.message ?? String(e)}`)
  }
  return out
}

function decode(b: Uint8Array, out: DeviceConfig) {
  const warn = (s: string) => out.warnings.push(s)
  const n = b.length
  if (n < 5) {
    warn(`Config is only ${n} B, too short for a header and CRC`)
    return
  }

  const lenField = u16(b, 0)
  if (lenField !== 0 && lenField !== n) warn(`Length field says ${lenField} B but ${n} B arrived`)
  out.version = b[2]
  if (b[2] !== 1) warn(`Config format version ${b[2]}; this decoder knows version 1`)

  const given = u16(b, n - 2)
  const calc = configCrc(b)
  out.crcOk = given === calc
  if (!out.crcOk) {
    warn(`CRC mismatch (stored 0x${HEX2(given >> 8)}${HEX2(given & 0xff)}, computed 0x${HEX2(calc >> 8)}${HEX2(calc & 0xff)}); the tag loads the config anyway`)
  }

  const w = walk(b)
  out.packets = w.packets
  let rejected = false
  const last = w.packets[w.packets.length - 1]
  if (w.stop === 'unknown') {
    warn(`Unknown packet ${idName(last.id)} at byte ${last.offset - 2}; the tag ignores it and everything after it`)
  } else if (w.stop === 'short') {
    const need = PACKET_SIZE[last.id]
    if (REJECT_IF_SHORT.has(last.id)) {
      rejected = true
      warn(`${last.name} packet is cut short (${last.length} of ${need} B); the tag rejects the whole config and runs on defaults`)
    } else {
      warn(`${last.name} packet is cut short (${last.length} of ${need} B); the tag skips it`)
    }
  }
  if (w.stray) warn(`${w.stray} stray byte${w.stray === 1 ? '' : 's'} before the CRC`)

  // Complete payloads, by id, in blob order.
  const byId = new Map<number, Uint8Array[]>()
  for (const p of w.packets) {
    if (PACKET_SIZE[p.id] !== p.length) continue
    const list = byId.get(p.id) ?? []
    list.push(b.subarray(p.offset, p.offset + p.length))
    byId.set(p.id, list)
  }
  const first = (id: number) => byId.get(id)?.[0]

  const wifiAt = w.packets.findIndex(p => p.id === 0x26)
  if (wifiAt >= 0 && wifiAt < w.packets.length - 1) {
    warn('The firmware skips 162 B for a Wi-Fi packet (the struct is 160 B), so it misreads the packets after it')
  }

  const missing = [0x01, 0x02, 0x04].filter(id => !byId.has(id))
  for (const id of missing) warn(`Required ${PACKET_NAME[id]} packet (${idName(id)}) is missing`)
  out.ok = !rejected && missing.length === 0

  const sys = first(0x01)
  const mfg = first(0x02)
  const pwr = first(0x04)
  const ext = first(0x2c)
  const buses = byId.get(0x24) ?? []

  // Board: 0x2C strings first, then the 0x02 id tables.
  if (mfg || ext) {
    const mfgId = mfg ? u16(mfg, 0) : null
    const boardType = mfg ? mfg[2] : null
    const manufacturer = (ext && cstr(ext, 0, 32))
      || (mfgId === null ? 'Unknown' : MANUFACTURERS[mfgId] ?? `Manufacturer ${mfgId}`)
    const model = (ext && cstr(ext, 32, 32))
      || (boardType === null ? 'Unknown' : BOARDS[mfgId ?? -1]?.[boardType] ?? `Board ${boardType}`)
    out.board = { manufacturer, model, revision: mfg ? mfg[3] : null }
  }
  if (mfg) {
    const t = u32(mfg, 10) + mfg[14] * 2 ** 32 + mfg[15] * 2 ** 40
    out.configuredAt = t > 0 ? t : null
  }
  if (sys && u16(sys, 0) !== 6) warn(`Config is for MCU type ${u16(sys, 0)}, not the EFR32BG22 (6) in a BirB Tag`)

  // Display.
  const disp = first(0x20)
  if (disp) {
    const panelId = u16(disp, 2)
    const entry = PANELS[panelId]
    const wmm = u16(disp, 8)
    const hmm = u16(disp, 10)
    const scheme = disp[21]
    const partial = disp[20]
    const modes = disp[22]
    const transfer = TRANSFER_BITS.filter(([i]) => bit(modes, i)).map(([, s]) => s).join(', ')
    out.display = {
      panelId,
      panelName: entry?.[0] ?? (panelId === 0 ? 'Undefined panel' : `Panel ${panelId}`),
      widthPx: u16(disp, 4),
      heightPx: u16(disp, 6),
      colours: COLOUR_SCHEMES[scheme] ?? `Colour scheme ${scheme}`,
      diagonalIn: entry?.[1] ?? (wmm && hmm ? Math.round(Math.hypot(wmm, hmm) / 25.4 * 100) / 100 : null),
      sizeMm: wmm && hmm ? `${wmm}×${hmm} mm` : null,
      partialRefresh: partial === 0 ? false : partial === 1 || partial === 2 ? true : null,
      transfer: transfer ? transfer[0].toUpperCase() + transfer.slice(1) : null,
    }
  }

  // Power (informational).
  if (pwr) {
    const mode = pwr[0]
    const chem = ESTIMATORS[pwr[11]]
    const notes: string[] = []
    const preset = mfg ? POWER_PRESETS[u16(mfg, 8)] : undefined
    if (preset) notes.push(`Toolbox preset “${preset}”`)
    if (u16(pwr, 4)) notes.push(`Sleep timeout ${fmtMs(u16(pwr, 4))}`)
    notes.push(`TX power setting 0x${HEX2(pwr[6])}`)
    if (u32(pwr, 14)) notes.push(`Deep-sleep current ${u32(pwr, 14)} µA`)
    notes.push(pwr[8] === 0xff ? 'No battery-sense pin: reads the supply rail'
      : `Battery sense on ${pinName(pwr[8])}${pwr[9] !== 0xff ? `, enabled by ${pinName(pwr[9])}` : ''}`)
    if (u16(pwr, 18)) notes.push(`Deep-sleep timer ${u16(pwr, 18)} s`)
    if (u16(pwr, 23)) notes.push(`Minimum wake ${u16(pwr, 23)} s`)
    if (pwr[25]) notes.push(`Panel keep-alive ${pwr[25]} s`)
    out.power = {
      batteryType: mode === 1 ? chem ?? 'Battery' : mode === 2 ? 'USB powered' : mode === 3 ? `Solar${chem ? ` · ${chem}` : ''}` : null,
      capacityMah: u24(pwr, 1) || null,
      notes,
    }
  }

  // LEDs.
  const leds = byId.get(0x21)
  if (leds) {
    const pins: string[] = []
    for (const p of leds) {
      const labels = p[1] === 0 ? ['R', 'G', 'B'] : p[1] === 1 ? ['LED'] : p[1] === 2 ? ['R', 'Y'] : ['1', '2', '3', '4']
      labels.forEach((lab, i) => { if (p[2 + i] !== 0xff) pins.push(`${lab} ${pinName(p[2 + i])}`) })
    }
    out.leds = { count: leds.length, pins }
  }

  // Buttons (binary inputs): used pins only.
  const inputs = byId.get(0x25)
  if (inputs) {
    const pins: string[] = []
    for (const p of inputs) {
      for (let i = 0; i < 8; i++) {
        const pin = p[3 + i]
        if (!bit(p[11], i) || pin === 0xff) continue
        const pull = bit(p[13], i) ? ', pull-up' : bit(p[14], i) ? ', pull-down' : ''
        pins.push(`${pinName(pin)} (${bit(p[12], i) ? 'active-low' : 'active-high'}${pull})`)
      }
    }
    out.buttons = { count: pins.length, pins }
  }

  // NFC and its bus.
  const nfc = first(0x2a)
  if (nfc) {
    const busInst = nfc[2]
    const bus = buses.find(p => p[0] === busInst)
    const pins: string[] = []
    let busLabel = `Bus #${busInst} (not in config)`
    if (bus) {
      const hz = u32(bus, 9)
      busLabel = `${BUS_TYPES[bus[1]] ?? 'Bus'} #${busInst}${hz ? ` · ${fmtHz(hz)}` : ''}`
      // Only pins 1-2 are defined for I²C; toolbox configs leave 3-7 as 0 (= PA0), so they are not listed.
      if (bus[1] === 1) {
        if (bus[2] !== 0xff) pins.push(`SCL ${pinName(bus[2])}`)
        if (bus[3] !== 0xff) pins.push(`SDA ${pinName(bus[3])}`)
      }
    }
    if (nfc[5] !== 0 && nfc[4] !== 0xff) pins.push(`Field ${pinName(nfc[4])}`)
    if (nfc[8] !== 0xff) pins.push(`Power ${pinName(nfc[8])}`)
    out.nfc = {
      chip: `${NFC_ICS[nfc[1]] ?? `IC ${nfc[1]}`}${bit(nfc[3], 0) ? '' : ' (disabled)'}`,
      bus: busLabel,
      pins,
    }
  }

  // External flash: the first enabled of the two the firmware keeps, as
  // od_flash_autoinit_from_config() picks it.
  const flashes = (byId.get(0x2b) ?? []).slice(0, 2)
  const fl = flashes.find(p => bit(p[3], 0)) ?? flashes[0]
  if (fl) {
    const pins: string[] = []
    const add = (label: string, v: number, zeroIsUnset = false) => {
      if (v !== 0xff && !(zeroIsUnset && v === 0)) pins.push(`${label} ${pinName(v)}`)
    }
    add('MOSI', fl[4]); add('SCK', fl[5]); add('CS', fl[6]); add('Power', fl[7])
    // Bytes 12-14 are reserved in the firmware header (config.yaml calls them MISO/WP/HOLD).
    add('MISO', fl[12], true); add('WP', fl[13], true); add('HOLD', fl[14], true)
    out.flash = { pins, enabled: bit(fl[3], 0) }
  }

  // Security: presence and state only, never the key.
  const sec = byId.get(0x27)?.at(-1)
  const key = !!sec && sec.subarray(1, 17).some(x => x !== 0)
  out.security = {
    present: w.packets.some(p => p.id === 0x27),
    enabled: !!sec && sec[0] !== 0 && key,
    on: !!sec && sec[0] !== 0,
    key,
  }
  out.secrets = [
    key && 'an encryption key',
    byId.has(0x2d) && 'Find My keys',
    byId.has(0x26) && 'a Wi-Fi password',
  ].filter((x): x is string => typeof x === 'string')
  if (out.secrets.length) {
    warn(`This config stores ${out.secrets.join(' and ')}. Config reads need no PIN, so any nearby Bluetooth client can read them`)
  }
}

// ------------------------------------------------------------------ saving

/**
 * A saved config in a line, for Save device config, e.g. '2.9-inch screen,
 * button, LED, NFC and memory chip (579 B)'. `problems`: why `birb_issuer.py
 * setup --config` would refuse it, as far as the decode tells.
 */
export function configSummary(cfg: DeviceConfig): { text: string; problems: string[]; secrets: string[] } {
  const d = cfg.display
  const panel = d && panelFor(d.widthPx, d.heightPx)
  const nfc = !!cfg.nfc && !cfg.nfc.chip.endsWith('(disabled)')
  const buttons = cfg.buttons?.count ?? 0
  const parts = [
    d && (panel ? `${panel.name} screen` : `${d.widthPx} × ${d.heightPx} screen`),
    buttons === 1 ? 'button' : buttons > 1 && `${buttons} buttons`,
    cfg.leds && 'LED',
    nfc && 'NFC',
    cfg.flash?.enabled && 'memory chip',
  ].filter((p): p is string => typeof p === 'string')
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] ?? 'nothing a BirB tag uses'
  const problems = [
    !cfg.ok && "the tag wouldn't load it",
    !cfg.crcOk && 'its CRC is wrong',
    !d && 'no screen',
    !nfc && 'no NFC',
    !cfg.flash ? 'no memory chip' : !cfg.flash.enabled && 'memory chip switched off',
    cfg.security.on && 'security switched on',
  ].filter((p): p is string => typeof p === 'string')
  return { text: `${list[0].toUpperCase()}${list.slice(1)} (${cfg.length} B)`, problems, secrets: cfg.secrets }
}

/** What Save device config suggests: 'birb-config-2.9-BirBTagC0FFEE.bin'. The
 *  screen is in the name, since setup gives every tag the same config. */
export function configFileName(panel: Panel, deviceName: string | null): string {
  return `birb-config-${panel.key}-${(deviceName ?? '').replace(/[^A-Za-z0-9-]/g, '') || 'tag'}.bin`
}

// ------------------------------------------------------------------ redaction

/**
 * Space-separated lowercase hex of the whole blob, safe to print. The payload
 * bytes of Wi-Fi (0x26), Security (0x27) and Find My (0x2D) packets print as
 * '••'. After an unknown packet id the decoder cannot tell where the next
 * packet starts, so everything from there to the CRC is redacted as well.
 */
export function redactConfigHex(blob: Uint8Array): string {
  const b = blob instanceof Uint8Array ? blob : new Uint8Array(0)
  const hide = new Uint8Array(b.length)
  if (b.length >= 5) {
    for (const p of walk(b).packets) {
      if (SECRET.has(p.id) || PACKET_SIZE[p.id] === undefined) hide.fill(1, p.offset, p.offset + p.length)
    }
  }
  return Array.from(b, (v, i) => (hide[i] ? '••' : hex2(v))).join(' ')
}

// ------------------------------------------------------------------ sample

/** configuredAt of the sample blob: 2025-09-26T00:00:00Z. Fixed so the blob, and its CRC 0xF1F1, stay stable. */
const SAMPLE_CONFIGURED_AT = 1_758_844_800

const le = (v: number, n: number) => Array.from({ length: n }, (_, i) => Math.floor(v / 2 ** (8 * i)) % 256)
const zeros = (n: number) => new Array<number>(n).fill(0)
const str32 = (s: string) => {
  const u = Array.from(new TextEncoder().encode(s).subarray(0, 31))
  return [...u, ...zeros(32 - u.length)]
}

/** Per panel, what the sample config differs in: the toolbox's display
 *  preset (0x02 bytes 6-7) and full_update_mC (0x20 bytes 31-32). */
const SAMPLE_DISPLAY: Record<Panel['key'], { preset: number; mC: number }> = {
  '2.6': { preset: 6, mC: 140 },     // ep266yr-184x360
  '2.9': { preset: 33, mC: 120 },    // ep29yr-168x384
  '4.2': { preset: 0, mC: 0 },       // no preset: EP42YR_400x300 by hand
}

/**
 * The config the OpenDisplay toolbox writes for a typical BirB Tag: M3 Pro
 * base (EFR32BG22), 2.66" BWRY panel, 2 x CR2450: 10 packets, 579 B, CRC
 * 0xF1F1. Reconstructed from the toolbox presets, not dumped from a real tag.
 * Another `panel` changes only the display.
 */
export function sampleConfigBlob(panel: Panel = PANEL_26): Uint8Array {
  const d = { ...SAMPLE_DISPLAY[panel.key], ic: panel.panelId, mm: panel.sizeMm }
  const P = 0xff // pin not used
  const packets: [number, number[]][] = [
    [0x01, [ // System
      ...le(6, 2),           // 0-1 ic_type: EFR32BG22
      0x01,                  // 2   communication_modes: BLE
      0x03,                  // 3   device_flags (as the preset writes it)
      0x00,                  // 4   pwr_pin: PA0
      ...zeros(15),          // 5-19 reserved
      0x00, 0x00,            // 20-21 pwr_pin_2, pwr_pin_3
    ]],
    [0x02, [ // Manufacturer
      ...le(3, 2),           // 0-1 manufacturer_id: SOL
      4,                     // 2   board_type: M3 Silabs Pro
      1,                     // 3   board_revision
      ...le(16, 2),          // 4-5 driver preset: m3-pro-silabs
      ...le(d.preset, 2),    // 6-7 display preset: ep266yr-184x360 (ep29yr-168x384: 33; the 4.2": none, 0)
      ...le(6, 2),           // 8-9 power preset: battery-prim-2p ("2 CR2450")
      ...le(SAMPLE_CONFIGURED_AT, 6), // 10-15 configured_at
      ...zeros(6),           // 16-21 reserved
    ]],
    [0x04, [ // Power
      1,                     // 0   power_mode: battery
      ...le(1200, 3),        // 1-3 capacity mAh (2 x 600)
      ...le(40000, 2),       // 4-5 sleep_timeout_ms
      0x08,                  // 6   tx_power
      0x00,                  // 7   sleep_flags
      P, P,                  // 8-9 battery sense pin, enable pin
      0x00,                  // 10  battery_sense_flags
      4,                     // 11  capacity_estimator: lithium primary
      ...le(0, 2),           // 12-13 voltage_scaling_factor
      ...le(20, 4),          // 14-17 deep_sleep_current_ua
      ...le(0, 2),           // 18-19 deep_sleep_time_seconds
      0, 0, 0,               // 20-22 charger pins, flags
      ...le(0, 2),           // 23-24 min_wake_time_seconds
      0,                     // 25  screen_timeout_seconds
      ...zeros(4),           // 26-29 reserved
    ]],
    [0x20, [ // Display
      0, 1,                  // 0-1 instance, technology: e-paper
      ...le(d.ic, 2),        // 2-3 panel_ic_type: EP266YR_184x360 (EP29YR_168x384: 30, EP42YR_400x300: 58)
      ...le(panel.nativeWidth, 2),  // 4-5 width px
      ...le(panel.nativeHeight, 2), // 6-7 height px
      ...le(d.mm[0], 2),     // 8-9 width mm
      ...le(d.mm[1], 2),     // 10-11 height mm
      ...le(0, 2),           // 12-13 legacy_tag_type
      0,                     // 14  rotation
      0x07, 0x08, 0x06, 0x10, 0x03, // 15-19 rst PA7, busy PA8, dc PA6, cs PB0, data PA3
      0,                     // 20  partial_update_support: none
      3,                     // 21  color_scheme: BWRY
      0x09,                  // 22  transmission_modes: streaming zlib | direct write
      0x04,                  // 23  clk PA4
      P,                     // 24  cs_pin_2
      P, P, P, P, P, P,      // 25-30 reserved pins
      ...le(d.mC, 2),        // 31-32 full_update_mC
      ...zeros(13),          // 33-45 reserved
    ]],
    [0x21, [ // LED
      0, 0,                  // 0-1 instance, type: RGB
      0x25, 0x26, 0x27, P,   // 2-5 R PC5, G PC6, B PC7, LED4
      0x07,                  // 6   invert R, G, B
      ...zeros(15),          // 7-21 reserved
    ]],
    [0x24, [ // Data bus
      0, 1,                  // 0-1 instance, type: I²C
      0x31, 0x33,            // 2-3 SCL PD1, SDA PD3
      0, 0, 0, 0, 0,         // 4-8 pins 3-7
      ...le(400_000, 4),     // 9-12 bus_speed_hz
      0, 0, 0,               // 13-15 flags, pull-ups, pull-downs
      ...zeros(14),          // 16-29 reserved
    ]],
    [0x25, [ // Buttons
      0, 1, 1,               // 0-2 instance, type: button, display as button
      0x11, P, P, P, P, P, P, P, // 3-10 pin 1 PB1, pins 2-8 unused
      0x01, 0x01, 0x01, 0x00, // 11-14 used, invert, pull-ups, pull-downs
      0,                     // 15  MSD byte index
      0, 0,                  // 16-17 power-off flags, hold
      ...zeros(12),          // 18-29 reserved
    ]],
    [0x2a, [ // NFC
      0, 1, 0,               // 0-2 instance, IC: TNB132M, bus 0
      0x01,                  // 3   flags: enabled
      0x32, 2, 1, 0,         // 4-7 field detect PD2, IRQ latched, active high, no debounce
      0x30, 1,               // 8-9 power PD0, active high
      40, 0,                 // 10-11 power on / off delay ms
      1, 0x07,               // 12-13 advertised byte index, button id
      0, 0,                  // 14-15 reserved pins
      ...zeros(16),          // 16-31 reserved
    ]],
    [0x2b, [ // Flash
      0, 0, 0,               // 0-2 instance, IC auto, bus
      0x01,                  // 3   flags: enabled
      0x21, 0x22, 0x23, P,   // 4-7 MOSI PC1, SCK PC2, CS PC3, power
      0x01, 0, 0,            // 8-10 power active, delays
      0,                     // 11  mode
      P, P, P,               // 12-14 MISO/WP/HOLD (reserved)
      ...zeros(17),          // 15-31 reserved
    ]],
    [0x2c, [ // Identity strings
      ...str32('SOL'), ...str32('M3 Silabs Pro'), ...zeros(32 * 7),
    ]],
  ]

  const body: number[] = [0, 0, 1]
  packets.forEach(([id, payload], num) => {
    if (payload.length !== PACKET_SIZE[id]) throw new Error(`sample ${idName(id)} is ${payload.length} B, want ${PACKET_SIZE[id]}`)
    body.push(num, id, ...payload)
  })
  const blob = new Uint8Array(body.length + 2)
  blob.set(body)
  blob[0] = blob.length & 0xff
  blob[1] = blob.length >> 8
  const crc = configCrc(blob)
  blob[blob.length - 2] = crc & 0xff
  blob[blob.length - 1] = crc >> 8
  return blob
}
