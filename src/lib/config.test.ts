import { configFileName, configSummary, parseConfig, redactConfigHex, sampleConfigBlob, pinName } from './config.ts'
import { PANEL_26, PANEL_29, PANEL_42 } from './panel.ts'
import { PAINT_REPLACE_MV, batteryLevel, batteryPercent, batteryShown, UPDATE_MIN_MV, UPDATE_WARN_MV } from './battery.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}
const noThrow = (fn: () => unknown): boolean => { try { fn(); return true } catch { return false } }

/** Independent CRC-16-CCITT (0x1021, init 0xFFFF) with the length field counted as 00 00. */
function crc(blob: Uint8Array): number {
  let c = 0xffff
  for (let i = 0; i < blob.length - 2; i++) {
    c ^= (i < 2 ? 0 : blob[i]) << 8
    for (let j = 0; j < 8; j++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff
  }
  return c
}
/** Frames [id, payload] packets the way the toolbox does, with a valid length and CRC. */
function frame(packets: [number, number[]][]): Uint8Array {
  const body = [0, 0, 1]
  packets.forEach(([id, p], i) => body.push(i, id, ...p))
  const b = new Uint8Array(body.length + 2)
  b.set(body)
  b[0] = b.length & 0xff; b[1] = b.length >> 8
  const c = crc(b)
  b[b.length - 2] = c & 0xff; b[b.length - 1] = c >> 8
  return b
}
/** Re-seals a hand-edited blob with a correct CRC. */
const reseal = (b: Uint8Array) => { const c = crc(b); b[b.length - 2] = c & 0xff; b[b.length - 1] = c >> 8; return b }

const sample = sampleConfigBlob()
const cfg = parseConfig(sample)
const sampleParts: [number, number[]][] = cfg.packets.map(p => [p.id, Array.from(sample.subarray(p.offset, p.offset + p.length))])
const withPackets = (extra: [number, number[]][]) =>
  frame([...sampleParts, ...extra].sort((a, b) => a[0] - b[0]))

console.log('1. sampleConfigBlob: framing')
check('579 B', sample.length, 579)
check('length field = 579', sample[0] | (sample[1] << 8), 579)
check('version 1', sample[2], 1)
check('stored CRC = 0xF1F1 (research value)', sample[577] | (sample[578] << 8), 0xf1f1)
check('stored CRC = independent CRC', sample[577] | (sample[578] << 8), crc(sample))
check('two calls give identical bytes', Array.from(sampleConfigBlob()), Array.from(sample))

{
  // The 2.9" tag: the same board, the toolbox's ep29yr-168x384 display preset.
  const big = sampleConfigBlob(PANEL_29), d = parseConfig(big)
  check('2.9": the same 579 B, CRC good, loads', [big.length, d.ok, d.crcOk, crc(big) === (big[577] | (big[578] << 8))], [579, true, true, true])
  check('2.9": panel 30 (EP29YR_168x384), 168 x 384, 29 x 62 mm, BWRY', [d.display?.panelId, d.display?.panelName, d.display?.widthPx, d.display?.heightPx,
    d.display?.sizeMm, d.display?.colours, d.display?.diagonalIn], [30, 'EP29YR (GDEY029F51H)', 168, 384, '29×62 mm', 'BWRY', 2.9])
  const diff = Array.from(big).flatMap((b, i) => (b === sample[i] ? [] : [i])).filter((i) => i < 577)
  check('...and only the display preset, the display packet and the CRC differ from the 2.6"', diff.every((i) => (i >= 35 && i <= 36) || (i >= 85 && i < 131)), true)
}
{
  // The 4.2" tag: the same board; no toolbox preset yet.
  const big = sampleConfigBlob(PANEL_42), d = parseConfig(big)
  check('4.2": the same 579 B, CRC good, loads', [big.length, d.ok, d.crcOk, crc(big) === (big[577] | (big[578] << 8))], [579, true, true, true])
  check('4.2": panel 0x3A (EP42YR_400x300), 400 x 300 (landscape, its own order), 85 x 64 mm, BWRY, 4.2"',
        [d.display?.panelId, d.display?.panelName, d.display?.widthPx, d.display?.heightPx, d.display?.sizeMm, d.display?.colours, d.display?.diagonalIn],
        [0x3a, 'EP42YR (GDEM042F52)', 400, 300, '85×64 mm', 'BWRY', 4.2])
  check('...no display preset, 0 mC until measured (the display packet\'s bytes 31-32)', [big[35] | (big[36] << 8), big[85 + 31] | (big[85 + 32] << 8), sample[85 + 31] | (sample[85 + 32] << 8)], [0, 0, 140])
  const diff = Array.from(big).flatMap((b, i) => (b === sample[i] ? [] : [i])).filter((i) => i < 577)
  check('...and only the display preset and the display packet differ from the 2.6"', diff.every((i) => (i >= 35 && i <= 36) || (i >= 85 && i < 131)), true)
  check('...which says the 4.2-inch screen', configSummary(d).text, '4.2-inch screen, button, LED, NFC and memory chip (579 B)')
  check('...and its file name', configFileName(PANEL_42, 'BirBTag42AB12'), 'birb-config-4.2-BirBTag42AB12.bin')
}

console.log('\n2. sampleConfigBlob round-trips through parseConfig')
check('ok, crcOk, length, version', [cfg.ok, cfg.crcOk, cfg.length, cfg.version], [true, true, 579, 1])
check('packet table', cfg.packets, [
  { id: 0x01, name: 'System', offset: 5, length: 22 },
  { id: 0x02, name: 'Manufacturer', offset: 29, length: 22 },
  { id: 0x04, name: 'Power', offset: 53, length: 30 },
  { id: 0x20, name: 'Display', offset: 85, length: 46 },
  { id: 0x21, name: 'LED', offset: 133, length: 22 },
  { id: 0x24, name: 'Data bus', offset: 157, length: 30 },
  { id: 0x25, name: 'Buttons', offset: 189, length: 30 },
  { id: 0x2a, name: 'NFC', offset: 221, length: 32 },
  { id: 0x2b, name: 'Flash', offset: 255, length: 32 },
  { id: 0x2c, name: 'Identity strings', offset: 289, length: 288 },
])
check('board', cfg.board, { manufacturer: 'SOL', model: 'M3 Silabs Pro', revision: 1 })
check('display', cfg.display, {
  panelId: 28, panelName: 'EP266YR (GDEY0266F51)', widthPx: 184, heightPx: 360, colours: 'BWRY',
  diagonalIn: 2.66, sizeMm: '23×61 mm', partialRefresh: false, transfer: 'Direct write, streaming zlib',
})
check('power', cfg.power, {
  batteryType: 'Lithium primary', capacityMah: 1200,
  notes: ['Toolbox preset “2 CR2450”', 'Sleep timeout 40 s', 'TX power setting 0x08',
    'Deep-sleep current 20 µA', 'No battery-sense pin: reads the supply rail'],
})
check('leds', cfg.leds, { count: 1, pins: ['R PC5', 'G PC6', 'B PC7'] })
check('buttons', cfg.buttons, { count: 1, pins: ['PB1 (active-low, pull-up)'] })
check('nfc', cfg.nfc, { chip: 'TNB132M', bus: 'I²C #0 · 400 kHz', pins: ['SCL PD1', 'SDA PD3', 'Field PD2', 'Power PD0'] })
check('flash', cfg.flash, { pins: ['MOSI PC1', 'SCK PC2', 'CS PC3'], enabled: true })
check('security absent', cfg.security, { present: false, enabled: false, on: false, key: false })
check('no secrets', cfg.secrets, [])
check('configuredAt = 2025-09-26T00:00:00Z (seconds)', cfg.configuredAt, 1758844800)
check('configuredAt as a date', new Date(cfg.configuredAt! * 1000).toISOString(), '2025-09-26T00:00:00.000Z')
check('no warnings', cfg.warnings, [])

console.log('\n3. Fallbacks when optional packets are missing')
{
  const noExt = parseConfig(frame(sampleParts.filter(([id]) => id !== 0x2c)))
  check('no 0x2C: board from the id tables', noExt.board, { manufacturer: 'SOL', model: 'M3 Silabs Pro', revision: 1 })
  check('no 0x2C: still ok, CRC ok', [noExt.ok, noExt.crcOk], [true, true])
  const bare = parseConfig(frame(sampleParts.filter(([id]) => [0x01, 0x02, 0x04].includes(id))))
  check('required-only: sections null', [bare.display, bare.leds, bare.buttons, bare.nfc, bare.flash], [null, null, null, null, null])
  check('required-only: ok', bare.ok, true)
  const noPower = parseConfig(frame(sampleParts.filter(([id]) => id !== 0x04)))
  check('no 0x04: not ok, power null', [noPower.ok, noPower.power], [false, null])
  check('no 0x04: warning names it', noPower.warnings.some(w => /Power packet \(0x04\) is missing/.test(w)), true)
  const d = sampleParts.find(([id]) => id === 0x20)![1].slice()
  d[2] = 57; d[3] = 0
  const p57 = parseConfig(frame(sampleParts.map(([id, p]) => [id, id === 0x20 ? d : p])))
  check('panel 57 decodes as EP266YR2', [p57.display?.panelName, p57.display?.diagonalIn], ['EP266YR2 (GDEY0266F52H)', 2.66])
  d[2] = 0xe7; d[3] = 0x03 // 999: not in the table
  const unk = parseConfig(frame(sampleParts.map(([id, p]) => [id, id === 0x20 ? d : p])))
  check('unknown panel: name by id, diagonal from 23×61 mm', [unk.display?.panelName, unk.display?.diagonalIn], ['Panel 999', 2.57])
}

console.log('\n4. CRC failure detection')
{
  const b = sample.slice(); b[100] ^= 0x01
  const r = parseConfig(b)
  check('flipped payload bit: crcOk false', r.crcOk, false)
  check('flipped payload bit: still ok (the tag loads it anyway)', r.ok, true)
  check('flipped payload bit: CRC warning', r.warnings.some(w => /CRC mismatch \(stored 0xF1F1/.test(w)), true)
  const c = sample.slice(); c[578] ^= 0x80
  check('corrupt CRC byte: crcOk false', parseConfig(c).crcOk, false)
  const z = sample.slice(); z[0] = 0; z[1] = 0
  check('length field 0: CRC still valid (length counted as 00 00)', [parseConfig(z).crcOk, parseConfig(z).warnings], [true, []])
  const l = sample.slice(); l[0] = 0x40
  check('wrong length field: CRC ok, warning', [parseConfig(l).crcOk, parseConfig(l).warnings.some(w => /Length field says/.test(w))], [true, true])
}

console.log('\n5. Truncated and garbage blobs never throw')
{
  let threw = 0, silent = 0
  for (let n = 0; n < sample.length; n++) {
    const part = sample.slice(0, n)
    if (!noThrow(() => parseConfig(part)) || !noThrow(() => redactConfigHex(part))) threw++
    else if (parseConfig(part).warnings.length === 0) silent++
  }
  check('every prefix 0..578 B: no throw', threw, 0)
  check('every prefix 0..578 B: at least one warning', silent, 0)

  // Seeded PRNG (mulberry32) so failures reproduce.
  let seed = 0x5eed
  const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32 }
  let garbageThrew = 0, garbageOk = 0
  for (let k = 0; k < 2000; k++) {
    const b = Uint8Array.from({ length: Math.floor(rnd() * 700) }, () => Math.floor(rnd() * 256))
    if (k % 2) { b[2] = 1; if (b.length > 4) b[4] = [0x01, 0x02, 0x04, 0x20, 0x27, 0x2d, 0x2c][k % 7] }
    try { if (parseConfig(b).ok) garbageOk++; redactConfigHex(b) } catch { garbageThrew++ }
  }
  check('2000 random blobs: no throw', garbageThrew, 0)
  check('2000 random blobs: none decode as ok', garbageOk, 0)

  const old = Uint8Array.from({ length: 289 }, () => Math.floor(rnd() * 256)) // the old simulator's random config
  const r = parseConfig(old)
  check('old random 289 B simulator blob: not ok, CRC fails', [r.ok, r.crcOk], [false, false])
  check('non-Uint8Array input: no throw, not ok', noThrow(() => parseConfig(null as unknown as Uint8Array)) && !parseConfig(undefined as unknown as Uint8Array).ok, true)
  check('non-Uint8Array input to redactConfigHex: empty string', redactConfigHex(null as unknown as Uint8Array), '')

  const disp = cfg.packets.find(p => p.id === 0x20)!
  const cut = reseal(new Uint8Array([...sample.slice(0, disp.offset + 10), 0, 0]))
  const t = parseConfig(cut)
  check('display cut short: not ok, CRC ok', [t.ok, t.crcOk], [false, true])
  check('display cut short: warning says the tag rejects the config', t.warnings.some(w => /Display packet is cut short \(10 of 46 B\); the tag rejects/.test(w)), true)
  check('display cut short: listed with the bytes present', t.packets[t.packets.length - 1], { id: 0x20, name: 'Display', offset: disp.offset, length: 10 })

  const ext = cfg.packets.find(p => p.id === 0x2c)!
  const cutExt = parseConfig(reseal(new Uint8Array([...sample.slice(0, ext.offset + 40), 0, 0])))
  check('0x2C cut short: still ok (the tag skips it), board from tables', [cutExt.ok, cutExt.board?.model], [true, 'M3 Silabs Pro'])

  const unknown = parseConfig(frame([...sampleParts.slice(0, 3), [0x7e, [1, 2, 3, 4]], ...sampleParts.slice(3)]))
  check('unknown id 0x7E: listed by id', unknown.packets[3], { id: 0x7e, name: 'Unknown (0x7E)', offset: 85, length: 579 + 6 - 2 - 85 })
  check('unknown id 0x7E: nothing after it decodes', [unknown.display, unknown.nfc], [null, null])
  check('unknown id 0x7E: required packets before it keep ok', unknown.ok, true)
  check('unknown id 0x7E: warning', unknown.warnings.some(w => /Unknown packet 0x7E at byte 83; the tag ignores it/.test(w)), true)
}

console.log('\n5b. Wi-Fi packet: firmware skips 162 B, not 160')
{
  const wifi = parseConfig(withPackets([[0x26, new Array(160).fill(0x41)]]))
  check('wifi before other packets: warning', wifi.warnings.some(w => /skips 162 B/.test(w)), true)
  check('wifi: password warning', wifi.warnings.some(w => /a Wi-Fi password/.test(w)), true)
  check('wifi: a secret', wifi.secrets, ['a Wi-Fi password'])
}

console.log('\n6. Redaction')
{
  const plain = redactConfigHex(sample)
  check('sample: one token per byte', plain.split(' ').length, sample.length)
  check('sample: nothing redacted', plain.includes('••'), false)
  check('sample: first bytes', plain.slice(0, 23), '43 02 01 00 01 06 00 01')

  const key = new Array(16).fill(0xa5)
  const sec = [1, ...key, ...[0x2c, 0x01], 0x04, 0xff, ...new Array(43).fill(0)] // enabled, key, timeout 300 s, flags, reset pin
  const eik = new Array(128).fill(0).map((_, i) => (i >= 8 && i < 40 ? 0xc3 : 0))
  const b = withPackets([[0x27, sec], [0x2d, eik]])
  const r = parseConfig(b)
  check('security packet: present and enabled', r.security, { present: true, enabled: true, on: true, key: true })
  check('security packet: secrets', r.secrets, ['an encryption key', 'Find My keys'])
  check('security packet: CRC ok, ok', [r.crcOk, r.ok], [true, true])
  check('security packet: exposure warning', r.warnings.some(w => /an encryption key and Find My keys\. Config reads need no PIN/.test(w)), true)

  const tokens = redactConfigHex(b).split(' ')
  const p27 = r.packets.find(p => p.id === 0x27)!
  const p2d = r.packets.find(p => p.id === 0x2d)!
  check('one token per byte', tokens.length, b.length)
  check('every 0x27 payload byte is ••', tokens.slice(p27.offset, p27.offset + 64).every(t => t === '••'), true)
  check('every 0x2D payload byte is ••', tokens.slice(p2d.offset, p2d.offset + 128).every(t => t === '••'), true)
  check('0x27 header stays visible (num, id)', tokens.slice(p27.offset - 2, p27.offset), [hex(b[p27.offset - 2]), '27'])
  check('key byte a5 appears nowhere', tokens.includes('a5'), false)
  check('EIK byte c3 appears nowhere', tokens.includes('c3'), false)
  const redacted = new Set([...range(p27.offset, 64), ...range(p2d.offset, 128)])
  check('every other byte unchanged', tokens.every((t, i) => redacted.has(i) || t === hex(b[i])), true)

  const zeroKey = parseConfig(withPackets([[0x27, [1, ...new Array(63).fill(0)]]]))
  check('enabled byte set but all-zero key: not enabled, but on (the firmware reads byte 0 only)', [zeroKey.security, zeroKey.secrets],
    [{ present: true, enabled: false, on: true, key: false }, []])
  const off = parseConfig(withPackets([[0x27, [0, ...key, ...new Array(47).fill(0)]]]))
  check('key set but enabled byte 0: not enabled, not on, a key all the same', off.security, { present: true, enabled: false, on: false, key: true })
  check('...a secret, and the warning says so', [off.secrets, off.warnings.some(w => /stores an encryption key\./.test(w))], [['an encryption key'], true])
  // Two complete 0x27s: the firmware copies each over the one before, so the last counts.
  const lastOff = parseConfig(withPackets([[0x27, sec], [0x27, [0, ...new Array(63).fill(0)]]]))
  const lastOn = parseConfig(withPackets([[0x27, [0, ...new Array(63).fill(0)]], [0x27, sec]]))
  check('two 0x27s: the last counts', [lastOff.security.on, lastOff.security.key, lastOn.security.on, lastOn.security.key], [false, false, true, true])

  // A 0x27 cut short before the CRC is still redacted, and is not "enabled".
  const s27 = frame([...sampleParts.filter(([id]) => id < 0x27), [0x27, [1, ...key.slice(0, 10)]]])
  const t = redactConfigHex(s27).split(' ')
  const pr = parseConfig(s27)
  check('short 0x27: present, not enabled', pr.security, { present: true, enabled: false, on: false, key: false })
  check('short 0x27: its bytes are redacted', t.slice(-13, -2).every(x => x === '••') && !t.includes('a5'), true)

  // After an unknown id, the tail cannot be classified, so it is redacted.
  const hidden = frame([...sampleParts.slice(0, 3), [0x7e, []], [0x27, sec]])
  const ht = redactConfigHex(hidden).split(' ')
  check('tail after unknown id: redacted up to the CRC', ht.slice(85, -2).every(x => x === '••') && !ht.includes('a5'), true)
  check('tail after unknown id: CRC visible', ht.slice(-2), [hex(hidden[hidden.length - 2]), hex(hidden[hidden.length - 1])])
}

console.log('\n7. pinName')
check('0x20 -> PC0', pinName(0x20), 'PC0')
check('0xFF -> —', pinName(0xff), '—')
check('0x07 -> PA7, 0x11 -> PB1, 0x33 -> PD3, 0x00 -> PA0', [pinName(0x07), pinName(0x11), pinName(0x33), pinName(0x00)], ['PA7', 'PB1', 'PD3', 'PA0'])
check('port E+ (not on BG22) -> hex', pinName(0x45), '0x45')
check('out of range -> —', [pinName(-1), pinName(256), pinName(1.5)], ['—', '—', '—'])

console.log('\n8. Battery')
check('thresholds: 2690 critical, 2700 low, 2800 low (the tag\'s rest rule: 2800 or less), 2810 ok',
  [2690, 2700, 2800, 2810].map(batteryLevel), ['critical', 'low', 'low', 'ok'])
check('fresh cells 2960 mV ok, 0 and NaN critical', [batteryLevel(2960), batteryLevel(0), batteryLevel(NaN)], ['ok', 'critical', 'critical'])
check('UPDATE_MIN_MV 2700, UPDATE_WARN_MV 2900', [UPDATE_MIN_MV, UPDATE_WARN_MV], [2700, 2900])
check('\'Replace\' starts where the update refusal does (UPDATE_MIN_MV, its own constant)',
  [batteryLevel(UPDATE_MIN_MV - 10), batteryLevel(UPDATE_MIN_MV)], ['critical', 'low'])
check('percent: 2400 -> 0, 3100 -> 100', [batteryPercent(2400), batteryPercent(3100)], [0, 100])
check('percent: clamped outside 2400..3100', [batteryPercent(2000), batteryPercent(3300), batteryPercent(NaN)], [0, 100, 0])
check('percent: curve points (low 2800 -> 20, critical 2700 -> 12)', [3000, 2970, 2870, 2800, 2700, 2600].map(batteryPercent), [75, 50, 30, 20, 12, 8])
check('percent: interpolates (3050 -> 88, 2960 -> 48, 2850 -> 27, 2500 -> 4)',
  [batteryPercent(3050), batteryPercent(2960), batteryPercent(2850), batteryPercent(2500)], [88, 48, 27, 4])
check('percent: a 10 mV step moves it at most 9 points (the plateau\'s edge, 3.00-2.97 V)', (() => {
  let most = 0
  for (let mv = 2400; mv < 3100; mv += 10) most = Math.max(most, batteryPercent(mv + 10) - batteryPercent(mv))
  return most
})(), 9)
check('shown: the reading alone (no INFO, older firmware, paint_mv 0)', [batteryShown(2960), batteryShown(2960, null),
  batteryShown(2960, { batteryLow: false, paintMv: null }), batteryShown(2960, { batteryLow: false, paintMv: 0 })],
  [{ level: 'ok', pct: 48 }, { level: 'ok', pct: 48 }, { level: 'ok', pct: 48 }, { level: 'ok', pct: 48 }])
check('shown: the tag says low over an OK reading -- Low, the percent held to 20',
  [batteryShown(2870, { batteryLow: true, paintMv: 2600 }), batteryShown(2790, { batteryLow: true, paintMv: 2600 })],
  [{ level: 'low', pct: 20 }, { level: 'low', pct: 19 }])
check('shown: its last paint under 2550 mV (PAINT_REPLACE_MV) -- Replace, held to 12; 2550 itself not',
  [PAINT_REPLACE_MV, batteryShown(2960, { batteryLow: true, paintMv: 2549 }), batteryShown(2960, { batteryLow: false, paintMv: 2550 })],
  [2550, { level: 'critical', pct: 12 }, { level: 'ok', pct: 48 }])
check('shown: a reading already critical stays so', batteryShown(2650, { batteryLow: true, paintMv: 2600 }), { level: 'critical', pct: 10 })
{
  let mono = true, prev = -1
  for (let mv = 2300; mv <= 3100; mv += 10) { const p = batteryPercent(mv); if (p < prev || p < 0 || p > 100 || !Number.isInteger(p)) mono = false; prev = p }
  check('percent: monotonic integers 0..100 across 2300..3100 mV', mono, true)
}

console.log('\n9. Saving: the summary line and the file name (Tag Settings tab, Save device config)')
check('2.6": what it gives a tag, nothing setup would refuse', configSummary(cfg),
  { text: '2.6-inch screen, button, LED, NFC and memory chip (579 B)', problems: [], secrets: [] })
check('2.9"', configSummary(parseConfig(sampleConfigBlob(PANEL_29))).text, '2.9-inch screen, button, LED, NFC and memory chip (579 B)')
{
  const without = (...ids: number[]) => configSummary(parseConfig(frame(sampleParts.filter(([id]) => !ids.includes(id)))))
  check('no NFC packet: setup refuses it', without(0x2a).problems, ['no NFC'])
  check('no flash packet', without(0x2b), { text: '2.6-inch screen, button, LED and NFC (545 B)', problems: ['no memory chip'], secrets: [] })
  check('no display packet', without(0x20).problems, ['no screen'])
  check('no button or LED: fine for setup (it warns)', without(0x25, 0x21), { text: '2.6-inch screen, NFC and memory chip (523 B)', problems: [], secrets: [] })
  check('required-only: all three missing', without(0x20, 0x21, 0x24, 0x25, 0x2a, 0x2b, 0x2c),
    { text: 'Nothing a BirB tag uses (85 B)', problems: ['no screen', 'no NFC', 'no memory chip'], secrets: [] })
  const nfcOff = sampleParts.map(([id, p]): [number, number[]] => [id, id === 0x2a ? p.map((v, i) => (i === 3 ? 0 : v)) : p])
  check('NFC packet disabled: no NFC', configSummary(parseConfig(frame(nfcOff))).problems, ['no NFC'])
  // The flash packet switched off (flags bit 0): no memory chip, and setup refuses it.
  const flashOff = sampleParts.map(([id, p]): [number, number[]] => [id, id === 0x2b ? p.map((v, i) => (i === 3 ? v & ~1 : v)) : p])
  check('flash packet switched off: not a memory chip, a problem', [configSummary(parseConfig(frame(flashOff))), parseConfig(frame(flashOff)).flash?.enabled],
    [{ text: '2.6-inch screen, button, LED and NFC (579 B)', problems: ['memory chip switched off'], secrets: [] }, false])
  // Two flash packets, the first off: the firmware takes the first that is on.
  const fl = sampleParts.find(([id]) => id === 0x2b)![1]
  const twoFlash = frame([...flashOff, [0x2b, fl.map((v, i) => (i === 6 ? 0x24 : v))]])
  check('two flash packets, the first off: the second, on', [parseConfig(twoFlash).flash, configSummary(parseConfig(twoFlash)).problems],
    [{ pins: ['MOSI PC1', 'SCK PC2', 'CS PC4'], enabled: true }, []])
  const secOn = configSummary(parseConfig(withPackets([[0x27, [1, ...new Array(63).fill(0)]]])))
  check('security switched on (any key): setup refuses it', secOn.problems, ['security switched on'])
  const secrets = configSummary(parseConfig(withPackets([[0x26, new Array(160).fill(0x41)], [0x27, [0, ...new Array(16).fill(0xa5), ...new Array(47).fill(0)]]])))
  check('a Wi-Fi password and a key switched off: secrets, not problems', [secrets.secrets, secrets.problems.includes('security switched on')],
    [['an encryption key', 'a Wi-Fi password'], false])
  const bad = sample.slice(); bad[100] ^= 1
  check('a bit flipped: CRC wrong', configSummary(parseConfig(bad)).problems, ['its CRC is wrong'])
  const cut = sample.slice(0, 200)
  check('cut short: not loaded (and more)', configSummary(parseConfig(cut)).problems.slice(0, 2), ["the tag wouldn't load it", 'its CRC is wrong'])
  const d = sampleParts.find(([id]) => id === 0x20)![1].slice()
  d[4] = 200; d[5] = 0
  check('a screen this app doesn\'t know: its pixels', configSummary(parseConfig(frame(sampleParts.map(([id, p]) => [id, id === 0x20 ? d : p])))).text,
    '200 × 360 screen, button, LED, NFC and memory chip (579 B)')
}
check('file name: screen and tag name', configFileName(PANEL_29, 'BirBTagC0FFEE'), 'birb-config-2.9-BirBTagC0FFEE.bin')
check('file name: no name, odd characters', [configFileName(PANEL_26, null), configFileName(PANEL_26, 'Bird/ Kitchen:1')],
  ['birb-config-2.6-tag.bin', 'birb-config-2.6-BirdKitchen1.bin'])

function hex(v: number) { return v.toString(16).padStart(2, '0') }
function range(start: number, n: number) { return Array.from({ length: n }, (_, i) => start + i) }

console.log(fail ? `\n${fail} FAILURE(S)` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
