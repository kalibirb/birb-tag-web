/**
 * Live text: boxes the TAG draws itself, over a stored slot, every time it
 * repaints -- temperature, battery, time and date from its own sensors and
 * clock. Wire contract: the firmware's live spec (sections 3 and 4). The firmware
 * implements the same formulas in C, so everything here is integer maths and
 * the preview, the simulator and the tag agree to the pixel.
 *
 * No DOM: runs in the browser, the simulator and Node tests alike.
 */
import { ADVANCE, DEGREE, GLYPH_H, GLYPH_W, columnBytes, glyphFor } from './tagfont.ts'
import { displaySize, type Orientation, type Panel } from './panel.ts'
import type { Msd } from './protocol.ts'

/** Orientation as the layout blob carries it. */
export type Rot = 0 | 1 | 2 | 3

const ROT_ORIENTATION: readonly Orientation[] = ['portrait', 'landscape', 'portrait-flipped', 'landscape-flipped']

/** portrait 0, landscape 1, portrait-flipped 2, landscape-flipped 3. */
export function rotOf(o: Orientation): Rot {
  const r = ROT_ORIENTATION.indexOf(o)
  if (r < 0) throw new Error(`unknown orientation ${o}`)
  return r as Rot
}

/** Inverse of rotOf. */
export function orientationOf(r: Rot): Orientation {
  return ROT_ORIENTATION[r & 3]
}

/** The widest live box a panel's tag takes, px (live-spec section 3): 360 on
 *  the 2.6" and the 2.9", 400 on the 4.2". */
export const liveMaxWidth = (panel?: Panel | null): number => panel?.liveMaxWidth ?? LIVE.maxWidth

/** Display (viewer-facing) size for a rot on a panel. */
export function liveDisplaySize(r: Rot, panel: Panel): { width: number; height: number } {
  return displaySize(orientationOf(r), panel)
}

/** Contract section 3. */
export const LIVE = {
  version: 1,
  maxBytes: 256,
  maxBoxes: 8,
  /** Template bytes per box; a {token} is one byte. */
  maxTpl: 40,
  /** Expanded characters per box; the rest is cut off. */
  maxChars: 24,
  maxPeriodMin: 1440,
  maxScale: 8,
  /** The widest box on the 2.6" and the 2.9", px (the 2.9" is 384 long, but
   *  the tag takes 360 on either). A panel's own is `Panel.liveMaxWidth`. */
  maxWidth: 360,
  /** The widest box any tag takes: 400, the 4.2"'s width (sent only to a
   *  4.2"). What a layout read back is drawn with. */
  widest: 400,
  headerBytes: 6,
  boxHeaderBytes: 10,
} as const

export const TOKENS: { code: number; key: string; label: string; maxLen: number }[] = [
  { code: 0x01, key: 'tempC', label: 'Temperature °C', maxLen: 5 },     // "-40.0", "87.5"
  { code: 0x02, key: 'tempF', label: 'Temperature °F', maxLen: 5 },     // "-40.0", "189.5"
  { code: 0x03, key: 'battV', label: 'Battery volts', maxLen: 4 },      // "5.11"
  { code: 0x04, key: 'battPct', label: 'Battery %', maxLen: 3 },        // "100"
  { code: 0x05, key: 'time24', label: 'Time, 24 h', maxLen: 5 },        // "23:59"
  { code: 0x06, key: 'time12', label: 'Time, 12 h', maxLen: 7 },        // "12:30PM"
  { code: 0x07, key: 'day', label: 'Day of month', maxLen: 2 },
  { code: 0x08, key: 'month', label: 'Month number', maxLen: 2 },
  { code: 0x09, key: 'monthName', label: 'Month name', maxLen: 3 },
  { code: 0x0a, key: 'weekday', label: 'Weekday', maxLen: 3 },
  { code: 0x0b, key: 'year', label: 'Year', maxLen: 4 },
]

const TOKEN_BY_CODE = new Map(TOKENS.map((t) => [t.code, t]))
const TOKEN_BY_KEY = new Map(TOKENS.map((t) => [t.key.toLowerCase(), t]))
const TOKEN_RE = new RegExp(`\\{(${TOKENS.map((t) => t.key).join('|')})\\}`, 'i')

export interface LiveBox {
  /** Display px, left edge. */
  x: number
  /** Display px, top edge. */
  y: number
  /** Box width in display px; the text is aligned inside it and clipped to it. */
  w: number
  /** 1..8: a font pixel is scale x scale display px. Box height = 7 * scale. */
  scale: number
  /** Ink codes: 0 black, 1 white, 2 yellow, 3 red. */
  ink: 0 | 1 | 2 | 3
  /** Colour behind the text over the whole box; null = see-through. */
  fill: 0 | 1 | 2 | 3 | null
  /** 0 left, 1 centre, 2 right. */
  align: 0 | 1 | 2
  /** Template: literal text, {key} tokens, '°' for the degree sign. */
  tpl: string
}

export interface LiveLayout {
  rot: Rot
  /** 0 = only when shown; 1..1440 = refresh every N minutes. */
  periodMin: number
  boxes: LiveBox[]
}

/** Sensor values as the tag samples them. */
export interface Readings {
  /** MSD temperature byte: trunc((C + 40) * 2) clamped 0..255. */
  raw: number
  /** Battery in 10 mV units, 0..511 (the MSD's 9-bit value). */
  v10: number
}

/** The tag's clock. utc > 0; pass null when it is not set. */
export interface TagClock {
  utc: number
  tzMin: number
}

/** Does this text contain a live token? */
export function hasTokens(tpl: string): boolean {
  return TOKEN_RE.test(tpl)
}

/**
 * Template text -> wire bytes. {key} becomes its token code, '°' becomes 0x60,
 * letters are kept as typed (the tag draws lowercase as uppercase). Anything
 * the tag's font can't draw -- and any unknown {token} -- is listed in `bad`
 * (each once, in order) and encoded as a space, which is how the tag would
 * draw it.
 */
export function compileTemplate(tpl: string): { bytes: Uint8Array; bad: string[] } {
  const bytes: number[] = []
  const bad: string[] = []
  const addBad = (s: string) => { if (!bad.includes(s)) bad.push(s) }
  let i = 0
  while (i < tpl.length) {
    if (tpl[i] === '{') {
      const m = /^\{([A-Za-z0-9_]*)\}/.exec(tpl.slice(i, i + 32))
      if (m) {
        const tok = TOKEN_BY_KEY.get(m[1].toLowerCase())
        if (tok) bytes.push(tok.code)
        else { addBad(m[0]); bytes.push(0x20) }
        i += m[0].length
        continue
      }
      addBad('{'); bytes.push(0x20); i++
      continue
    }
    const cp = tpl.codePointAt(i)!
    i += cp > 0xffff ? 2 : 1
    if (cp === 0xb0) bytes.push(DEGREE)
    else if ((cp >= 0x20 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) bytes.push(cp)
    else { addBad(String.fromCodePoint(cp)); bytes.push(0x20) }
  }
  return { bytes: Uint8Array.from(bytes), bad }
}

/** Wire bytes -> template text (inverse of compileTemplate for clean text). */
function decompileTemplate(b: Uint8Array): string {
  let s = ''
  for (const c of b) {
    const tok = TOKEN_BY_CODE.get(c)
    if (tok) s += `{${tok.key}}`
    else if (c === DEGREE) s += '°'
    else if ((c >= 0x20 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) s += String.fromCharCode(c)
    else s += ' '
  }
  return s
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

const idiv = (a: number, b: number) => Math.trunc(a / b)          // C integer division
const pad2 = (n: number) => (n < 10 ? `0${n}` : `${n}`)

/** Tenths -> "23.5" / "-4.0": sign, then the magnitude. */
function tenths(t: number): string {
  const m = Math.abs(t)
  return `${t < 0 ? '-' : ''}${idiv(m, 10)}.${m % 10}`
}

/** Hinnant's days_from_civil inverse: days since 1970-01-01 -> y/m/d. */
function civil(days: number): { y: number; m: number; d: number } {
  const z = days + 719468
  const era = Math.floor(z / 146097)
  const doe = z - era * 146097                                              // 0..146096
  const yoe = idiv(doe - idiv(doe, 1460) + idiv(doe, 36524) - idiv(doe, 146096), 365)
  const doy = doe - (365 * yoe + idiv(yoe, 4) - idiv(yoe, 100))             // 0..365
  const mp = idiv(5 * doy + 2, 153)                                         // 0..11
  const d = doy - idiv(153 * mp + 2, 5) + 1
  const m = mp < 10 ? mp + 3 : mp - 9
  return { y: yoe + era * 400 + (m <= 2 ? 1 : 0), m, d }
}

interface Local { h: number; mi: number; y: number; m: number; d: number; wd: number }

function localOf(c: TagClock | null): Local | null {
  if (!c || !(c.utc > 0)) return null
  const local = Math.floor(c.utc) + Math.trunc(c.tzMin) * 60
  const days = Math.floor(local / 86400)
  const secs = local - days * 86400
  const { y, m, d } = civil(days)
  return { h: idiv(secs, 3600), mi: idiv(secs % 3600, 60), y, m, d, wd: (((days + 4) % 7) + 7) % 7 }
}

function tokenText(code: number, r: Readings, t: Local | null): string {
  switch (code) {
    case 0x01: return tenths(5 * r.raw - 400)
    case 0x02: return tenths(9 * r.raw - 400)
    case 0x03: return `${idiv(r.v10, 100)}.${pad2(r.v10 % 100)}`
    case 0x04: return String(Math.min(100, Math.max(0, idiv((r.v10 - 230) * 100, 70))))
    case 0x05: return t ? `${pad2(t.h)}:${pad2(t.mi)}` : '--:--'
    case 0x06: return t ? `${t.h % 12 || 12}:${pad2(t.mi)}${t.h < 12 ? 'AM' : 'PM'}` : '--:--'
    case 0x07: return t ? String(t.d) : '--'
    case 0x08: return t ? String(t.m) : '--'
    case 0x09: return t ? MONTHS[t.m - 1] : '---'
    case 0x0a: return t ? WEEKDAYS[t.wd] : '---'
    case 0x0b: return t ? String(t.y) : '----'
    default: return ''
  }
}

/** Integer-clean readings, as the tag would hold them. */
function cleanReadings(r: Readings): Readings {
  return {
    raw: Math.min(255, Math.max(0, Math.trunc(r.raw))),
    v10: Math.min(511, Math.max(0, Math.trunc(r.v10))),
  }
}

/** Template bytes -> the wire codes the tag draws (0x20..0x5A, 0x60), <= 24. */
function expandCodes(bytes: Uint8Array, r: Readings, t: Local | null): number[] {
  const out: number[] = []
  for (const b of bytes) {
    if (out.length >= LIVE.maxChars) break
    if (TOKEN_BY_CODE.has(b)) {
      for (const ch of tokenText(b, r, t)) {
        if (out.length >= LIVE.maxChars) break
        out.push(ch.charCodeAt(0))
      }
    } else if (b === DEGREE || (b >= 0x20 && b <= 0x5a)) out.push(b)
    else if (b >= 0x61 && b <= 0x7a) out.push(b - 0x20)
    else out.push(0x20)
  }
  return out
}

const codesToString = (codes: number[]) => codes.map((c) => (c === DEGREE ? '°' : String.fromCharCode(c))).join('')

/** What the tag draws for these template bytes: uppercase, <= 24 chars,
 *  '°' for the degree sign (contract 3.1, 3.2). */
export function expand(bytes: Uint8Array, r: Readings, c: TagClock | null): string {
  return codesToString(expandCodes(bytes, cleanReadings(r), localOf(c)))
}

/** Worst-case expanded length (every token at its longest), capped at 24. */
export function maxChars(bytes: Uint8Array): number {
  let n = 0
  for (const b of bytes) n += TOKEN_BY_CODE.get(b)?.maxLen ?? 1
  return Math.min(LIVE.maxChars, n)
}

/** Drawn width of `chars` characters: 6 font px advance, no trailing gap. */
export function textWidthPx(chars: number, scale: number): number {
  return chars > 0 ? chars * ADVANCE * scale - scale : 0
}

interface RawBox {
  x: number; y: number; w: number; scale: number
  ink: number; fill: number | null; align: number
  tpl: Uint8Array
}
interface RawLayout { rot: Rot; periodMin: number; boxes: RawBox[] }

/** Parse and validate a blob exactly as the firmware does at WRITE_END; an
 *  error message instead of throwing. `maxWidth`: the tag's own when checking
 *  what it would store; any tag's (LIVE.widest) when drawing what one stored. */
function parseBlob(b: Uint8Array, maxWidth: number = LIVE.widest): RawLayout | string {
  if (b.length < LIVE.headerBytes) return `live layout is ${b.length} B, shorter than its header`
  if (b.length > LIVE.maxBytes) return `live layout is ${b.length} B; the tag stores at most ${LIVE.maxBytes}`
  if (b[0] !== LIVE.version) return `live layout version ${b[0]} is not supported (want ${LIVE.version})`
  const rot = b[1]
  if (rot > 3) return `live layout orientation ${rot} is not 0..3`
  const periodMin = b[2] | (b[3] << 8)
  if (periodMin > LIVE.maxPeriodMin) return `refresh period ${periodMin} min is over ${LIVE.maxPeriodMin}`
  const nbox = b[4]
  if (nbox > LIVE.maxBoxes) return `${nbox} live boxes; the tag takes at most ${LIVE.maxBoxes}`
  const boxes: RawBox[] = []
  let o = LIVE.headerBytes
  for (let i = 0; i < nbox; i++) {
    if (o + LIVE.boxHeaderBytes > b.length) return `live box ${i + 1} runs past the end of the layout`
    const i16 = (k: number) => ((b[k] | (b[k + 1] << 8)) << 16) >> 16
    const w = b[o + 4] | (b[o + 5] << 8)
    const scale = b[o + 6]
    const inkByte = b[o + 7]
    const tlen = b[o + 9]
    if (scale < 1 || scale > LIVE.maxScale) return `live box ${i + 1}: scale ${scale} is not 1..${LIVE.maxScale}`
    if (w < 1 || w > maxWidth) return `live box ${i + 1}: width ${w} is not 1..${maxWidth}`
    if (tlen < 1 || tlen > LIVE.maxTpl) return `live box ${i + 1}: text is ${tlen} B, not 1..${LIVE.maxTpl}`
    if (o + LIVE.boxHeaderBytes + tlen > b.length) return `live box ${i + 1} runs past the end of the layout`
    boxes.push({
      x: i16(o), y: i16(o + 2), w, scale,
      ink: inkByte & 3, fill: inkByte & 0x80 ? null : (inkByte >> 4) & 3, align: b[o + 8],
      tpl: b.slice(o + 10, o + 10 + tlen),
    })
    o += LIVE.boxHeaderBytes + tlen
  }
  if (o !== b.length) return `live layout is ${b.length} B but its boxes add up to ${o}`
  return { rot: rot as Rot, periodMin, boxes }
}

/** null when the blob is valid, else what's wrong (the tag answers E_LEN).
 *  `maxWidth`: the widest box the tag takes (liveMaxWidth of its panel). */
export function validateLayout(b: Uint8Array, maxWidth: number = LIVE.maxWidth): string | null {
  const p = parseBlob(b, maxWidth)
  return typeof p === 'string' ? p : null
}

const isInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n)

/** LiveLayout -> blob. Validates against the contract; throws with a message
 *  a person can act on. x, y and w are rounded to whole pixels. `maxWidth`:
 *  the widest box the tag takes (liveMaxWidth of its panel). */
export function encodeLayout(l: LiveLayout, maxWidth: number = LIVE.maxWidth): Uint8Array {
  if (!isInt(l.rot) || l.rot < 0 || l.rot > 3) throw new Error('Live text: unknown orientation.')
  if (!isInt(l.periodMin) || l.periodMin < 0 || l.periodMin > LIVE.maxPeriodMin) {
    throw new Error(`Live text: the refresh period must be 0 to ${LIVE.maxPeriodMin} minutes (24 h).`)
  }
  if (l.boxes.length > LIVE.maxBoxes) {
    throw new Error(`Live text: the tag takes at most ${LIVE.maxBoxes} live boxes, this design has ${l.boxes.length}.`)
  }
  const parts: number[] = [LIVE.version, l.rot, l.periodMin & 0xff, l.periodMin >> 8, l.boxes.length, 0]
  l.boxes.forEach((bx, i) => {
    const n = `Live box ${i + 1}`
    const x = Math.round(bx.x), y = Math.round(bx.y), w = Math.round(bx.w)
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < -32768 || x > 32767 || y < -32768 || y > 32767) {
      throw new Error(`${n} is too far off the panel.`)
    }
    if (!isInt(bx.scale) || bx.scale < 1 || bx.scale > LIVE.maxScale) {
      throw new Error(`${n}: pixel size must be 1× to ${LIVE.maxScale}×.`)
    }
    if (!Number.isFinite(w) || w < 1 || w > maxWidth) throw new Error(`${n}: width must be 1 to ${maxWidth} px.`)
    if (!isInt(bx.ink) || bx.ink < 0 || bx.ink > 3) throw new Error(`${n}: unknown text colour.`)
    if (bx.fill !== null && (!isInt(bx.fill) || bx.fill < 0 || bx.fill > 3)) throw new Error(`${n}: unknown fill colour.`)
    if (!isInt(bx.align) || bx.align < 0 || bx.align > 2) throw new Error(`${n}: alignment must be left, centre or right.`)
    const { bytes } = compileTemplate(bx.tpl)
    if (bytes.length === 0) throw new Error(`${n} is empty.`)
    if (bytes.length > LIVE.maxTpl) {
      throw new Error(`${n}: the text is ${bytes.length} characters; the tag takes ${LIVE.maxTpl} (a {token} counts as one).`)
    }
    const inkByte = bx.fill === null ? 0x80 | bx.ink : (bx.fill << 4) | bx.ink
    parts.push(x & 0xff, (x >> 8) & 0xff, y & 0xff, (y >> 8) & 0xff, w & 0xff, w >> 8,
      bx.scale, inkByte, bx.align, bytes.length, ...bytes)
  })
  if (parts.length > LIVE.maxBytes) {
    throw new Error(`Live text takes ${parts.length} bytes; the tag stores ${LIVE.maxBytes}. Shorten the text or use fewer boxes.`)
  }
  return Uint8Array.from(parts)
}

/** Blob -> LiveLayout. Throws if the tag would have refused it. */
export function decodeLayout(b: Uint8Array): LiveLayout {
  const p = parseBlob(b)
  if (typeof p === 'string') throw new Error(p)
  return {
    rot: p.rot,
    periodMin: p.periodMin,
    boxes: p.boxes.map((bx) => ({
      x: bx.x, y: bx.y, w: bx.w, scale: bx.scale,
      ink: bx.ink as LiveBox['ink'], fill: bx.fill as LiveBox['fill'],
      align: (bx.align === 1 || bx.align === 2 ? bx.align : 0) as LiveBox['align'],
      tpl: decompileTemplate(bx.tpl),
    })),
  }
}

/** The expanded text of every box, in order: what the tag compares between
 *  refreshes to skip a repaint that would change nothing. [] if invalid. */
export function liveStrings(blob: Uint8Array, r: Readings, c: TagClock | null): string[] {
  const p = parseBlob(blob)
  if (typeof p === 'string') return []
  const rr = cleanReadings(r), t = localOf(c)
  return p.boxes.map((bx) => codesToString(expandCodes(bx.tpl, rr, t)))
}

/* Column-major glyph bits for every wire code (bit0 = top row). */
const GLYPH_COLS: Uint8Array[] = Array.from({ length: 256 }, (_, c) => Uint8Array.from(columnBytes(glyphFor(c))))

/**
 * Contract section 4, box by box: later boxes overwrite earlier ones, which is
 * the same as the per-pixel "last rule wins". `set` gets display coordinates
 * already clipped to the display.
 */
function paintBoxes(boxes: RawBox[], DW: number, DH: number, r: Readings, c: TagClock | null,
                    set: (dx: number, dy: number, ink: number) => void) {
  const rr = cleanReadings(r), t = localOf(c)
  for (const bx of boxes) {
    const codes = expandCodes(bx.tpl, rr, t)
    const s = bx.scale, n = codes.length
    const tw = textWidthPx(n, s)
    const h = GLYPH_H * s
    const ax = bx.x + (bx.align === 1 ? idiv(bx.w - tw, 2) : bx.align === 2 ? bx.w - tw : 0)
    const x0 = Math.max(0, bx.x), x1 = Math.min(DW, bx.x + bx.w)
    const y0 = Math.max(0, bx.y), y1 = Math.min(DH, bx.y + h)
    for (let dy = y0; dy < y1; dy++) {
      const row = idiv(dy - bx.y, s)
      for (let dx = x0; dx < x1; dx++) {
        let ink = bx.fill ?? -1
        const u = dx - ax
        if (u >= 0 && u < tw) {
          const col = idiv(u, s)
          const cx = col % ADVANCE
          if (cx < GLYPH_W && (GLYPH_COLS[codes[idiv(col, ADVANCE)]][cx] >> row) & 1) ink = bx.ink
        }
        if (ink >= 0) set(dx, dy, ink)
      }
    }
  }
}

/** Display (dx, dy) -> a setter of the native pixel it is shown by, in the
 *  panel's code for an ink: the inverse of panel.ts displayCoord. */
function nativeSetter(out: Uint8Array, rot: Rot, panel: Panel): (dx: number, dy: number, ink: number) => void {
  const NW = panel.nativeWidth, NH = panel.nativeHeight, RB = panel.rowBytes, wire = panel.wire
  const native: (dx: number, dy: number) => [number, number] =
    rot === 0 ? (dx, dy) => [dx, dy]
      : rot === 1 ? (dx, dy) => [NW - 1 - dy, dx]
        : rot === 2 ? (dx, dy) => [NW - 1 - dx, NH - 1 - dy]
          : (dx, dy) => [dy, NH - 1 - dx]
  return (dx, dy, ink) => {
    const [nx, ny] = native(dx, dy)
    const i = ny * RB + (nx >> 2)
    const sh = 6 - 2 * (nx & 3)
    out[i] = (out[i] & ~(3 << sh)) | ((wire[ink & 3] & 3) << sh)
  }
}

/**
 * The frame the tag puts on the glass for a live slot: the stored native
 * frame (184x360 or 168x384, 2 bpp) with the boxes drawn over it, each ink
 * as the panel's code for it. Returns a new frame; an invalid blob leaves the
 * picture as stored.
 */
export function renderLive(frame: Uint8Array, blob: Uint8Array, r: Readings, c: TagClock | null, panel: Panel): Uint8Array {
  const out = frame.slice()
  const p = parseBlob(blob)
  if (typeof p === 'string') return out
  const { width: DW, height: DH } = liveDisplaySize(p.rot, panel)
  paintBoxes(p.boxes, DW, DH, r, c, nativeSetter(out, p.rot, panel))
  return out
}

/** The low-battery icon's ink at (x, y), scale 1 (contract section 4.1): a
 *  black outline 15 x 9 (x 0..14, y 0..8), white inside, a black nub at x
 *  15..16, y 3..5, a red bar at x 2..4, y 2..6; white elsewhere on its patch
 *  (x -2..18, y -2..10). */
function lowBatteryInk(x: number, y: number): number {
  if (x >= 0 && x <= 14 && y >= 0 && y <= 8) {
    if (x === 0 || x === 14 || y === 0 || y === 8) return 0
    return x >= 2 && x <= 4 && y >= 2 && y <= 6 ? 3 : 1
  }
  return x >= 15 && x <= 16 && y >= 3 && y <= 5 ? 0 : 1
}

/**
 * The low-battery icon (contract section 4.1) drawn into a
 * native frame, in place: on top of everything, its top-right corner 3*s px
 * in from the top-right of the display turned `rot` (the owner's way up),
 * every pixel s x s -- s 2 on a panel whose shorter side is 240 px or more
 * (the 4.2"), else 1. Inks as the panel's codes.
 */
export function paintLowBattery(out: Uint8Array, rot: Rot, panel: Panel): Uint8Array {
  const s = Math.min(panel.nativeWidth, panel.nativeHeight) >= 240 ? 2 : 1
  const { width: DW } = liveDisplaySize(rot, panel)
  const set = nativeSetter(out, rot, panel)
  const px = DW - 22 * s, py = s                     // the patch's top-left: icon x -2, y -2
  for (let v = 0; v < 13 * s; v++) {
    for (let u = 0; u < 21 * s; u++) set(px + u, py + v, lowBatteryInk(idiv(u, s) - 2, idiv(v, s) - 2))
  }
  return out
}

/**
 * Draw a layout's boxes in DISPLAY space onto an ImageData the size of the
 * display (for the editor preview), with the tag's exact per-pixel rules.
 * layout.rot is not used: the image is already the way the viewer sees it.
 * Templates are compiled as encodeLayout would; x, y and w are rounded.
 */
export function paintLiveDisplay(img: ImageData, layout: LiveLayout, r: Readings, c: TagClock | null,
                                 inkRgb: (ink: number) => [number, number, number]): void {
  const boxes: RawBox[] = layout.boxes.map((bx) => ({
    x: Math.round(bx.x), y: Math.round(bx.y), w: Math.max(0, Math.round(bx.w)),
    scale: Math.min(LIVE.maxScale, Math.max(1, Math.round(bx.scale))),
    ink: bx.ink & 3, fill: bx.fill === null ? null : bx.fill & 3, align: bx.align,
    tpl: compileTemplate(bx.tpl).bytes.subarray(0, LIVE.maxTpl),
  }))
  const W = img.width, d = img.data
  const rgb = [0, 1, 2, 3].map((k) => inkRgb(k))
  paintBoxes(boxes, W, img.height, r, c, (dx, dy, ink) => {
    const o = (dy * W + dx) * 4
    const [cr, cg, cb] = rgb[ink]
    d[o] = cr; d[o + 1] = cg; d[o + 2] = cb; d[o + 3] = 255
  })
}

/** The readings a tag with this MSD would render: the raw temperature byte and
 *  the 9-bit battery value, exactly as parseMsd derives chipC/batteryMv. */
export function readingsFromMsd(m: Msd): Readings {
  if (m.raw && m.raw.length >= 16) {
    return { raw: m.raw[13], v10: ((m.raw[15] & 0x01) << 8) | m.raw[14] }
  }
  return {
    raw: Math.min(255, Math.max(0, Math.round((m.chipC + 40) * 2))),
    v10: Math.min(511, Math.max(0, Math.round(m.batteryMv / 10))),
  }
}

/** Readings from plain values, quantised the way the tag quantises them. */
export function readingsNow(tempC: number, batteryMv: number): Readings {
  return {
    raw: Math.min(255, Math.max(0, Math.trunc((tempC + 40) * 2))),
    v10: Math.min(511, Math.max(0, Math.floor(batteryMv / 10))),
  }
}
