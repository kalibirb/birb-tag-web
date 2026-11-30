/**
 * Live text: formatters, templates, the layout blob and the renderer.
 * node --experimental-strip-types src/lib/live.test.ts
 */
import {
  TOKENS, LIVE, rotOf, orientationOf, hasTokens, compileTemplate, expand, maxChars, textWidthPx,
  encodeLayout, decodeLayout, validateLayout, liveStrings, renderLive, paintLiveDisplay,
  readingsFromMsd, readingsNow, liveMaxWidth, liveDisplaySize, type LiveLayout, type Readings, type Rot, type TagClock,
} from './live.ts'
import { ORIENTATIONS, PANEL_26, PANEL_29, PANEL_42, PANELS, displaySize, packPanelNative, panelFor, unpackPanelNative } from './panel.ts'
import { glyphFor } from './tagfont.ts'
import { parseMsd } from './protocol.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}
const throws = (label: string, fn: () => unknown, re: RegExp) => {
  try { fn(); console.log(`  [FAIL] ${label} (did not throw)`); fail++ }
  catch (e) {
    const ok = re.test((e as Error).message)
    if (!ok) fail++
    console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` -> ${(e as Error).message}`}`)
  }
}

const tok = (key: string) => TOKENS.find((t) => t.key === key)!.code
const one = (key: string, r: Readings, c: TagClock | null = null) => expand(Uint8Array.of(tok(key)), r, c)
const R = (raw: number, v10 = 296): Readings => ({ raw, v10 })
const B = (v10: number): Readings => ({ raw: 127, v10 })
/** utc of a UTC wall time. */
const U = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) => Date.UTC(y, mo - 1, d, h, mi, s) / 1000

console.log('1. Tokens table')
check('11 tokens, codes 0x01..0x0B in order', TOKENS.map((t) => t.code), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
check('keys', TOKENS.map((t) => t.key),
  ['tempC', 'tempF', 'battV', 'battPct', 'time24', 'time12', 'day', 'month', 'monthName', 'weekday', 'year'])
check('rotOf', ORIENTATIONS.map((o) => [o.key, rotOf(o.key)]),
  [['portrait', 0], ['portrait-flipped', 2], ['landscape', 1], ['landscape-flipped', 3]])
check('orientationOf inverts rotOf', ([0, 1, 2, 3] as Rot[]).map((r) => rotOf(orientationOf(r))), [0, 1, 2, 3])

console.log('\n2. Temperature: tenths, sign then magnitude')
check('TEMP_C raw 127 (23.5 C)', one('tempC', R(127)), '23.5')
check('TEMP_C raw 72 -> t=-40 -> "-4.0"', one('tempC', R(72)), '-4.0')
check('TEMP_C raw 79 -> "-0.5"', one('tempC', R(79)), '-0.5')
check('TEMP_C raw 80 -> "0.0"', one('tempC', R(80)), '0.0')
check('TEMP_C raw 0 -> "-40.0"', one('tempC', R(0)), '-40.0')
check('TEMP_C raw 255 -> "87.5"', one('tempC', R(255)), '87.5')
check('TEMP_F raw 127 -> "74.3"', one('tempF', R(127)), '74.3')
check('TEMP_F raw 0 -> "-40.0"', one('tempF', R(0)), '-40.0')
check('TEMP_F raw 44 (-18 C) -> "-0.4"', one('tempF', R(44)), '-0.4')
check('TEMP_F raw 255 -> "189.5"', one('tempF', R(255)), '189.5')
{
  // Exhaustive: every raw byte agrees with the float formula, and fits maxLen.
  let bad = 0
  for (let raw = 0; raw <= 255; raw++) {
    const c = one('tempC', R(raw)), f = one('tempF', R(raw))
    if (Math.abs(Number(c) - (raw / 2 - 40)) > 1e-9) bad++
    if (Math.abs(Number(f) - ((raw / 2 - 40) * 9 / 5 + 32)) > 1e-9) bad++
    if (c.length > 5 || f.length > 5) bad++
  }
  check('all 256 raw bytes: C and F exact, within maxLen', bad, 0)
}

console.log('\n3. Battery')
check('BATT_V 296 -> "2.96"', one('battV', B(296)), '2.96')
check('BATT_V 300 -> "3.00"', one('battV', B(300)), '3.00')
check('BATT_V 5 -> "0.05"', one('battV', B(5)), '0.05')
check('BATT_V 511 -> "5.11"', one('battV', B(511)), '5.11')
check('BATT_PCT 296 -> 94', one('battPct', B(296)), '94')
check('BATT_PCT 230 -> 0', one('battPct', B(230)), '0')
check('BATT_PCT 229 -> trunc(-1.4)=-1 -> clamp 0', one('battPct', B(229)), '0')
check('BATT_PCT 0 -> 0', one('battPct', B(0)), '0')
check('BATT_PCT 231 -> 1', one('battPct', B(231)), '1')
check('BATT_PCT 299 -> 98', one('battPct', B(299)), '98')
check('BATT_PCT 300 -> 100', one('battPct', B(300)), '100')
check('BATT_PCT 511 -> 100', one('battPct', B(511)), '100')

console.log('\n4. Time, 24 h and 12 h')
const at = (h: number, mi: number): TagClock => ({ utc: U(2026, 9, 25, h, mi, 17), tzMin: 0 })
const r0 = R(127)
check('00:05 -> "00:05" / "12:05AM"', [one('time24', r0, at(0, 5)), one('time12', r0, at(0, 5))], ['00:05', '12:05AM'])
check('09:05 -> "09:05" / "9:05AM"', [one('time24', r0, at(9, 5)), one('time12', r0, at(9, 5))], ['09:05', '9:05AM'])
check('11:59 -> "11:59AM"', one('time12', r0, at(11, 59)), '11:59AM')
check('12:00 -> "12:00PM"', one('time12', r0, at(12, 0)), '12:00PM')
check('12:30 -> "12:30PM"', one('time12', r0, at(12, 30)), '12:30PM')
check('13:00 -> "13:00" / "1:00PM"', [one('time24', r0, at(13, 0)), one('time12', r0, at(13, 0))], ['13:00', '1:00PM'])
check('23:59 -> "23:59" / "11:59PM"', [one('time24', r0, at(23, 59)), one('time12', r0, at(23, 59))], ['23:59', '11:59PM'])
check('tz -300 shifts to local', one('time24', r0, { utc: U(2026, 9, 25, 3, 7), tzMin: -300 }), '22:07')
check('tz +330 (India)', one('time24', r0, { utc: U(2026, 9, 25, 23, 45), tzMin: 330 }), '05:15')

console.log('\n5. Clock not set')
const notSet = TOKENS.slice(4).map((t) => one(t.key, r0, null))
check('null clock', notSet, ['--:--', '--:--', '--', '--', '---', '---', '----'])
check('utc 0 is not set either', one('year', r0, { utc: 0, tzMin: 60 }), '----')
check('sensor tokens do not need the clock', [one('tempC', r0, null), one('battV', r0, null)], ['23.5', '2.96'])

console.log('\n6. Dates match Date (UTC of local seconds), across years and leap days')
const dateOf = (c: TagClock) => ['day', 'month', 'monthName', 'weekday', 'year', 'time24'].map((k) => one(k, r0, c))
check('2024-02-29 (leap)', dateOf({ utc: U(2024, 2, 29, 12), tzMin: 0 }), ['29', '2', 'FEB', 'THU', '2024', '12:00'])
check('2000-02-29 (400-year leap)', dateOf({ utc: U(2000, 2, 29, 6, 30), tzMin: 0 }), ['29', '2', 'FEB', 'TUE', '2000', '06:30'])
check('2100-02-28 -> 03-01 (not leap)', dateOf({ utc: U(2100, 2, 28, 23, 59) + 60, tzMin: 0 }), ['1', '3', 'MAR', 'MON', '2100', '00:00'])
check('New Year across a negative offset', dateOf({ utc: U(2026, 1, 1, 3), tzMin: -300 }), ['31', '12', 'DEC', 'WED', '2025', '22:00'])
check('New Year across a positive offset', dateOf({ utc: U(2025, 12, 31, 20), tzMin: 540 }), ['1', '1', 'JAN', 'THU', '2026', '05:00'])
check('2000-01-01 00:00 (TIME minimum)', dateOf({ utc: 946_684_800, tzMin: 0 }), ['1', '1', 'JAN', 'SAT', '2000', '00:00'])
check('u32 end: 2106-02-07 06:28', dateOf({ utc: 0xffff_ffff, tzMin: 0 }), ['7', '2', 'FEB', 'SUN', '2106', '06:28'])
{
  const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
  const WD = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']
  let seed = 12345, bad = 0, n = 0
  const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 2 ** 32 }
  const cases: TagClock[] = []
  for (let i = 0; i < 4000; i++) cases.push({ utc: 946_684_800 + Math.floor(rnd() * (0xffff_ffff - 946_684_800 - 60_000)), tzMin: Math.floor(rnd() * 1801) - 900 })
  // Every day boundary around each Feb 28/29 -> Mar 1 from 2000 to 2105.
  for (let y = 2000; y <= 2105; y++) for (const s of [-1, 0, 1]) cases.push({ utc: U(y, 3, 1) + s, tzMin: 0 })
  for (const c of cases) {
    const d = new Date((c.utc + c.tzMin * 60) * 1000)
    const want = [String(d.getUTCDate()), String(d.getUTCMonth() + 1), MON[d.getUTCMonth()], WD[d.getUTCDay()],
      String(d.getUTCFullYear()), `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`]
    if (JSON.stringify(dateOf(c)) !== JSON.stringify(want)) { bad++; if (bad < 4) console.log('    mismatch', c, dateOf(c), want) }
    n++
  }
  check(`${n} random and boundary instants agree with Date`, bad, 0)
}

console.log('\n7. Templates')
{
  const t = compileTemplate('{tempC}°C')
  check('{tempC}°C -> [01 60 43]', [Array.from(t.bytes), t.bad], [[0x01, 0x60, 0x43], []])
  const u = compileTemplate('Hi {foo} ~é{')
  check('unknown token and outside chars -> bad, encoded as spaces',
    [Array.from(u.bytes), u.bad], [[0x48, 0x69, 0x20, 0x20, 0x20, 0x20, 0x20, 0x20], ['{foo}', '~', 'é', '{']])
  check('lowercase kept on the wire', Array.from(compileTemplate('ab').bytes), [0x61, 0x62])
  check('token keys are case-insensitive', Array.from(compileTemplate('{TIME24}{Year}').bytes), [0x05, 0x0b])
  check('backtick is not the degree sign', compileTemplate('`').bad, ['`'])
  check('an emoji is one bad char, one space', [Array.from(compileTemplate('a😀b').bytes), compileTemplate('a😀b').bad], [[0x61, 0x20, 0x62], ['😀']])
  check('hasTokens', [hasTokens('{time24} x'), hasTokens('{tempc}'), hasTokens('no tokens'), hasTokens('{nope}')], [true, true, false, false])
  const r = R(127)
  check('expand uppercases, keeps °', expand(compileTemplate('temp {tempC}°c').bytes, r, null), 'TEMP 23.5°C')
  check('expand: other bytes draw as spaces', expand(Uint8Array.of(0x41, 0x00, 0x5b, 0x7e, 0x0c, 0x42), r, null), 'A    B')
  check('expand truncates to 24', expand(compileTemplate('X'.repeat(30)).bytes, r, null).length, 24)
  check('expand truncates mid-token', expand(compileTemplate('A'.repeat(22) + '{tempC}').bytes, r, null), 'A'.repeat(22) + '23')
  check('maxChars: {time12} {tempF}°F = 7+1+5+1+1', maxChars(compileTemplate('{time12} {tempF}°F').bytes), 15)
  check('maxChars caps at 24', maxChars(compileTemplate('{time12}{time12}{time12}{time12}').bytes), 24)
  check('maxLen really is the worst case', TOKENS.every((t) => {
    let worst = 0
    for (let raw = 0; raw < 256; raw += 1) worst = Math.max(worst, expand(Uint8Array.of(t.code), { raw, v10: raw * 2 + 1 }, { utc: U(2026, 12, 31, 12) + raw * 3600, tzMin: 0 }).length)
    return worst <= t.maxLen
  }), true)
  check('textWidthPx', [textWidthPx(0, 3), textWidthPx(1, 1), textWidthPx(5, 2), textWidthPx(24, 8)], [0, 5, 58, 1144])
}

console.log('\n8. Layout blob: encode / decode / validate')
const L: LiveLayout = {
  rot: 1, periodMin: 15,
  boxes: [
    { x: 10, y: -3, w: 200, scale: 2, ink: 3, fill: 1, align: 0, tpl: 'T {tempC}°C' },
    { x: -20, y: 100, w: 360, scale: 8, ink: 0, fill: null, align: 1, tpl: '{time24}' },
    { x: 300, y: 170, w: 60, scale: 1, ink: 2, fill: 0, align: 2, tpl: '{weekday} {day}' },
  ],
}
{
  const b = encodeLayout(L)
  check('header', Array.from(b.subarray(0, 6)), [1, 1, 15, 0, 3, 0])
  check('box 1 bytes (tlen 5: T, space, token, °, C)', Array.from(b.subarray(6, 21)), [10, 0, 0xfd, 0xff, 200, 0, 2, 0x13, 0, 5, 0x54, 0x20, 0x01, 0x60, 0x43])
  check('box 2 ink byte: bit7 = no fill', b[21 + 7], 0x80)
  check('length = 6 + sum(10 + tlen)', b.length, 6 + (10 + 5) + (10 + 1) + (10 + 3))
  check('valid', validateLayout(b), null)
  check('decode(encode(L)) == L', decodeLayout(b), L)
  const big: LiveLayout = { rot: 3, periodMin: 1440, boxes: Array.from({ length: 8 }, (_, i) => ({
    x: i * 40, y: i * 20, w: 360, scale: 8, ink: (i & 3) as 0, fill: i & 1 ? null : ((i >> 1) & 3) as 0, align: (i % 3) as 0, tpl: `B${i}{tempF}` })) }
  check('8 boxes, period 1440 round trip', decodeLayout(encodeLayout(big)), big)
  check('fractional positions round', decodeLayout(encodeLayout({ rot: 0, periodMin: 0, boxes: [{ ...L.boxes[0], x: 10.4, y: 2.6, w: 99.5 }] })).boxes[0].x, 10)
}
throws('rot 4', () => encodeLayout({ ...L, rot: 4 as Rot }), /orientation/)
throws('period 1441', () => encodeLayout({ ...L, periodMin: 1441 }), /0 to 1440/)
throws('period -1', () => encodeLayout({ ...L, periodMin: -1 }), /0 to 1440/)
throws('9 boxes', () => encodeLayout({ ...L, boxes: Array(9).fill(L.boxes[1]) }), /at most 8 live boxes, this design has 9/)
throws('scale 0', () => encodeLayout({ ...L, boxes: [{ ...L.boxes[0], scale: 0 }] }), /Live box 1: pixel size/)
throws('scale 9', () => encodeLayout({ ...L, boxes: [L.boxes[0], { ...L.boxes[0], scale: 9 }] }), /Live box 2: pixel size/)
throws('width 0', () => encodeLayout({ ...L, boxes: [{ ...L.boxes[0], w: 0 }] }), /width must be 1 to 360/)
throws('width 361', () => encodeLayout({ ...L, boxes: [{ ...L.boxes[0], w: 361 }] }), /width must be 1 to 360/)
throws('empty template', () => encodeLayout({ ...L, boxes: [{ ...L.boxes[0], tpl: '' }] }), /Live box 1 is empty/)
throws('41 template bytes', () => encodeLayout({ ...L, boxes: [{ ...L.boxes[0], tpl: 'x'.repeat(41) }] }), /41 characters; the tag takes 40/)
check('40 template bytes are fine', encodeLayout({ ...L, boxes: [{ ...L.boxes[0], tpl: '{tempC}'.repeat(40) }] }).length, 6 + 50)
throws('over 256 bytes in total', () => encodeLayout({ ...L, boxes: Array(6).fill({ ...L.boxes[0], tpl: 'y'.repeat(40) }) }), /306 bytes; the tag stores 256/)
throws('ink 4', () => encodeLayout({ ...L, boxes: [{ ...L.boxes[0], ink: 4 as 0 }] }), /text colour/)
throws('align 3', () => encodeLayout({ ...L, boxes: [{ ...L.boxes[0], align: 3 as 0 }] }), /alignment/)
{
  const b = encodeLayout(L)
  const mut = (f: (x: Uint8Array) => void) => { const c = b.slice(); f(c); return c }
  check('decode refuses ver 2', validateLayout(mut((x) => { x[0] = 2 })) !== null, true)
  check('decode refuses rot 4', validateLayout(mut((x) => { x[1] = 4 })) !== null, true)
  check('decode refuses period 1441', validateLayout(mut((x) => { x[2] = 1441 & 0xff; x[3] = 1441 >> 8 })) !== null, true)
  check('decode refuses nbox 9', validateLayout(mut((x) => { x[4] = 9 })) !== null, true)
  check('decode refuses scale 0', validateLayout(mut((x) => { x[12] = 0 })) !== null, true)
  check('decode refuses w 361', validateLayout(mut((x) => { x[10] = 361 & 0xff; x[11] = 361 >> 8 })) !== null, true)
  check('decode refuses tlen 0', validateLayout(mut((x) => { x[15] = 0 })) !== null, true)
  check('decode refuses a truncated blob', validateLayout(b.subarray(0, b.length - 1)) !== null, true)
  check('decode refuses trailing bytes', validateLayout(Uint8Array.from([...b, 0])) !== null, true)
  check('decode refuses a short header', validateLayout(b.subarray(0, 5)) !== null, true)
  throws('decodeLayout throws on invalid', () => decodeLayout(mut((x) => { x[0] = 0 })), /version 0/)
  check('nbox 0 is valid', validateLayout(Uint8Array.of(1, 0, 0, 0, 0, 0)), null)
  check('liveStrings', liveStrings(b, R(127), { utc: U(2026, 9, 25, 14, 5), tzMin: 0 }), ['T 23.5°C', '14:05', 'FRI 25'])
}

console.log('\n9. Readings')
{
  const m = new Uint8Array(16); m[0] = 0x46; m[1] = 0x24; m[13] = 127; m[14] = 296 & 0xff; m[15] = 0x01 | 0x02 | 0x30
  const msd = parseMsd(m)
  check('readingsFromMsd = the MSD bytes', readingsFromMsd(msd), { raw: 127, v10: 296 })
  check('...consistent with chipC / batteryMv', [msd.chipC, msd.batteryMv], [23.5, 2960])
  check('readingsNow quantises like the tag', readingsNow(23.74, 2968), { raw: 127, v10: 296 })
  check('readingsNow clamps', [readingsNow(-50, -5), readingsNow(100, 9000)], [{ raw: 0, v10: 0 }, { raw: 255, v10: 511 }])
  check('readingsNow truncates toward zero (-39.8 C -> 0)', readingsNow(-39.8, 3000).raw, 0)
}

console.log('\n10. renderLive = packPanelNative of the display raster, all orientations')
/* An independent reference: contract section 4 read literally, per display
 * pixel, using expand() and the row-major glyph strings. */
function reference(base: Uint8Array, DW: number, DH: number, l: LiveLayout, r: Readings, c: TagClock | null): Uint8Array {
  const out = base.slice()
  for (let dy = 0; dy < DH; dy++) for (let dx = 0; dx < DW; dx++) {
    let ink = -1
    for (const b of l.boxes) {
      const text = expand(compileTemplate(b.tpl).bytes, r, c)
      const s = b.scale, n = text.length, tw = n > 0 ? n * 6 * s - s : 0, h = 7 * s
      if (!(b.x <= dx && dx < b.x + b.w && b.y <= dy && dy < b.y + h)) continue
      if (b.fill !== null) ink = b.fill
      const ax = b.x + (b.align === 0 ? 0 : b.align === 1 ? Math.trunc((b.w - tw) / 2) : b.w - tw)
      const u = dx - ax, v = dy - b.y
      if (u >= 0 && u < tw) {
        const col = Math.floor(u / s), cx = col % 6, ch = Math.floor(col / 6), row = Math.floor(v / s)
        const code = text[ch] === '°' ? 0x60 : text.charCodeAt(ch)
        if (cx < 5 && glyphFor(code)[row][cx] === '#') ink = b.ink
      }
    }
    if (ink >= 0) out[dy * DW + dx] = ink
  }
  return out
}
const PAL = [{ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 }, { r: 255, g: 255, b: 0 }, { r: 255, g: 0, b: 0 }] // ink order
const readings = R(72, 311)
const clock: TagClock = { utc: U(2026, 2, 28, 23, 58), tzMin: -300 }
// Both screens, and the 2.9" as a panel that takes red and yellow swapped would
// be: the tag draws each box's ink as the panel's code for it.
for (const P of [...PANELS, panelFor(168, 384, true)!]) for (const { key: o } of ORIENTATIONS) {
  const rot = rotOf(o)
  const { width: DW, height: DH } = displaySize(o, P)
  const tag = `${P.name}${P.wire[2] === 3 ? ' (R/Y swapped)' : ''} ${o}`
  const base = new Uint8Array(DW * DH)
  for (let i = 0; i < base.length; i++) base[i] = (i * 7 + (i >> 5)) & 3
  const layout: LiveLayout = {
    rot, periodMin: 5,
    boxes: [
      { x: 3, y: 4, w: 150, scale: 1, ink: 0, fill: 1, align: 0, tpl: 'temp {tempC}° {tempF}°F' },
      { x: -7, y: 20, w: Math.min(360, DW + 20), scale: 3, ink: 3, fill: null, align: 1, tpl: '{time12} {weekday}' },
      { x: DW - 90, y: DH - 16, w: 120, scale: 2, ink: 2, fill: 0, align: 2, tpl: '{battV}V {battPct}%' },
      { x: 10, y: 30, w: 40, scale: 4, ink: 1, fill: 3, align: 1, tpl: 'OVERFLOWING {year}' },
      { x: 20, y: 50, w: 100, scale: 5, ink: 0, fill: null, align: 0, tpl: '{day}/{month} {monthName}' },
    ],
  }
  const blob = encodeLayout(layout)
  const frame = packPanelNative(base, PAL, o, P)
  const want = packPanelNative(reference(base, DW, DH, layout, readings, clock), PAL, o, P)
  const got = renderLive(frame, blob, readings, clock, P)
  check(`${tag}: renderLive == pack(reference)`, got.every((v, i) => v === want[i]), true)
  const again = packPanelNative(base, PAL, o, P)
  check(`${tag}: the stored frame is not modified`, frame.every((v, i) => v === again[i]), true)
  // The preview path: paint onto a display ImageData, read it back as inks.
  const img = { width: DW, height: DH, data: new Uint8ClampedArray(DW * DH * 4) } as unknown as ImageData
  const inks = unpackPanelNative(frame, o, P)
  for (let i = 0; i < inks.length; i++) { const c = [[0, 0, 0], [255, 255, 255], [255, 255, 0], [255, 0, 0]][inks[i]]; img.data.set([...c, 255], i * 4) }
  paintLiveDisplay(img, layout, readings, clock, (k) => ([[0, 0, 0], [255, 255, 255], [255, 255, 0], [255, 0, 0]] as [number, number, number][])[k])
  const back = new Uint8Array(DW * DH)
  for (let i = 0; i < back.length; i++) back[i] = [0, 0xffffff, 0xffff00, 0xff0000].indexOf((img.data[i * 4] << 16) | (img.data[i * 4 + 1] << 8) | img.data[i * 4 + 2])
  const shown = unpackPanelNative(got, o, P)
  check(`${tag}: paintLiveDisplay == renderLive`, back.every((v, i) => v === shown[i]), true)
}

console.log('\n11. Alignment and clipping (landscape)')
{
  const o = 'landscape', rot = 1 as Rot, P = PANEL_26
  const white = packPanelNative(new Uint8Array(360 * 184).fill(1), PAL, o, P)
  const at = (l: LiveLayout, r: Readings = R(127)) => unpackPanelNative(renderLive(white, encodeLayout(l), r, null, P), o, P)
  const px = (inks: Uint8Array, x: number, y: number) => inks[y * 360 + x]
  const box = (b: Partial<LiveLayout['boxes'][0]>): LiveLayout => ({ rot, periodMin: 0, boxes: [{ x: 0, y: 0, w: 60, scale: 1, ink: 0, fill: null, align: 0, tpl: 'I', ...b }] })
  // 'I' = .###. / ..#.. : top row lit at cx 1..3, column 2 lit on every row.
  const left = at(box({ x: 10, y: 5 }))
  check('left: glyph starts at x', [px(left, 10, 5), px(left, 11, 5), px(left, 12, 6), px(left, 10, 6)], [1, 0, 0, 1])
  // centre: tw = 5, (60 - 5) / 2 = 27
  const mid = at(box({ x: 10, y: 5, align: 1 }))
  check('centre: ax = x + trunc((w - tw) / 2)', [px(mid, 37 + 1, 5), px(mid, 37, 5), px(mid, 37 + 2, 11)], [0, 1, 0])
  // right: ax = x + w - tw = 10 + 55
  const right = at(box({ x: 10, y: 5, align: 2 }))
  check('right: last lit column is x + w - 2', [px(right, 65 + 3, 5), px(right, 65 + 4, 5), px(right, 69, 5)], [0, 1, 1])
  // centre with text wider than the box: w - tw = 10 - 29 = -19 -> trunc = -9 (C), not floor -10.
  const over = at({ rot, periodMin: 0, boxes: [{ x: 100, y: 5, w: 10, scale: 1, ink: 3, fill: 2, align: 1, tpl: 'IIIII' }] })
  // ax = 91; the 2nd 'I' starts at 97, its top row lit at 98..100 -> 100 is inside the box.
  check('centre overflow truncates toward zero', [px(over, 100, 5), px(over, 99, 5), px(over, 101, 5)], [3, 1, 2])
  check('fill covers exactly the box', [px(over, 99, 6), px(over, 100, 6), px(over, 109, 11), px(over, 110, 6), px(over, 100, 12)], [1, 2, 2, 1, 1])
  // Clipped at the display edges, including negative coordinates.
  const neg = at({ rot, periodMin: 0, boxes: [{ x: -3, y: -2, w: 30, scale: 1, ink: 0, fill: 3, align: 0, tpl: 'I' }] })
  check('negative x/y clip: glyph col 2 lands on x -1 (hidden)', [px(neg, 0, 0), px(neg, 0, 1), px(neg, 26, 4), px(neg, 27, 0)], [3, 3, 3, 1])
  const edge = at({ rot, periodMin: 0, boxes: [{ x: 350, y: 180, w: 60, scale: 2, ink: 0, fill: 2, align: 0, tpl: 'I' }] })
  check('box past the right/bottom edge is clipped, no wrap', [px(edge, 359, 183), px(edge, 349, 183), px(edge, 5, 0)], [2, 1, 1])
  // Later boxes draw on top; a see-through box keeps what is under it.
  const stack = at({ rot, periodMin: 0, boxes: [
    { x: 0, y: 0, w: 20, scale: 1, ink: 0, fill: 3, align: 0, tpl: 'I' },
    { x: 5, y: 0, w: 20, scale: 1, ink: 0, fill: 2, align: 0, tpl: 'I' },
    { x: 0, y: 3, w: 20, scale: 1, ink: 1, fill: null, align: 0, tpl: 'I' },
  ] })
  check('overlap: later box wins, see-through keeps', [px(stack, 1, 0), px(stack, 7, 0), px(stack, 2, 3), px(stack, 1, 4)], [0, 0, 1, 3])
  check('an empty expansion draws only the fill', px(at({ rot, periodMin: 0, boxes: [{ x: 0, y: 0, w: 5, scale: 1, ink: 0, fill: 3, align: 1, tpl: '{day}' }] }), 2, 3), 3)
  // Scale: each font pixel is scale x scale.
  const big = at(box({ x: 0, y: 0, scale: 3 }))
  check('scale 3: top-row pixel of col 1 spans x 3..5, y 0..2', [px(big, 3, 0), px(big, 5, 2), px(big, 6, 3), px(big, 2, 0)], [0, 0, 0, 1])
  check('an invalid blob leaves the frame as stored', renderLive(white, Uint8Array.of(9), R(0), null, P).every((v, i) => v === white[i]), true)
  check('limits', [LIVE.maxBytes, LIVE.maxBoxes, LIVE.maxTpl, LIVE.maxChars], [256, 8, 40, 24])
}

console.log('\n12. The 4.2" (firmware 0.42): 400 x 300 at rot 0, boxes up to 400 px')
{
  const P = PANEL_42
  check('the widest box: 360 on the 2.6" and the 2.9" (and unsaid), 400 on the 4.2"; any tag takes at most 400',
        [liveMaxWidth(PANEL_26), liveMaxWidth(PANEL_29), liveMaxWidth(P), liveMaxWidth(null), LIVE.maxWidth, LIVE.widest], [360, 360, 400, 360, 360, 400])
  check('rot 0 is its landscape, 400 x 300; rot 1 portrait', [liveDisplaySize(0, P), liveDisplaySize(1, P)], [{ width: 400, height: 300 }, { width: 300, height: 400 }])
  const full: LiveLayout = { rot: 0, periodMin: 1, boxes: [{ x: 0, y: 280, w: 400, scale: 2, ink: 3, fill: 1, align: 2, tpl: 'BATT {battV}V' }] }
  throws('a 400 px box: not for a 2.6" or 2.9" tag (360)', () => encodeLayout(full), /width must be 1 to 360/)
  const blob = encodeLayout(full, liveMaxWidth(P))
  check('...the 4.2"\'s: encoded, w 400 on the wire', [blob[10] | (blob[11] << 8), validateLayout(blob, 400), validateLayout(blob) !== null], [400, null, true])
  check('...and 401 is refused even there', validateLayout(Uint8Array.from(blob, (v, i) => (i === 10 ? 401 & 0xff : i === 11 ? 401 >> 8 : v)), 400) !== null, true)
  check('read back as stored (a layout read back takes up to 400)', decodeLayout(blob).boxes[0].w, 400)
  const white = packPanelNative(new Uint8Array(400 * 300).fill(1), PAL, 'portrait', P)
  const inks = unpackPanelNative(renderLive(white, blob, R(127), null, P), 'portrait', P)
  const px = (x: number, y: number) => inks[y * 400 + x]
  const col = (x: number) => Array.from({ length: 14 }, (_, dy) => px(x, 280 + dy))
  const firstRed = Array.from({ length: 400 }, (_, x) => x).find((x) => col(x).includes(3))
  check('drawn on the 400 x 300 raster: "BATT 2.96V" (118 px) right-aligned in the 400 px box, at x 282..399; nothing above it',
        [firstRed, col(399).includes(3), Array.from({ length: 400 }, (_, x) => px(x, 279)).every((k) => k === 1)], [282, true, true])
  check('...the same as the preview path', (() => {
    const img = { width: 400, height: 300, data: new Uint8ClampedArray(400 * 300 * 4).fill(255) } as unknown as ImageData
    paintLiveDisplay(img, full, R(127), null, (k) => ([[0, 0, 0], [255, 255, 255], [255, 255, 0], [255, 0, 0]] as [number, number, number][])[k])
    let same = true
    for (let i = 0; i < 400 * 300 && same; i++) {
      const k = [0, 0xffffff, 0xffff00, 0xff0000].indexOf((img.data[i * 4] << 16) | (img.data[i * 4 + 1] << 8) | img.data[i * 4 + 2])
      same = k === inks[i]
    }
    return same
  })(), true)
}

console.log(fail ? `\n${fail} FAILURE(S)` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
