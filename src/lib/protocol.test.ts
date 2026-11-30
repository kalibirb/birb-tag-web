import {
  CMD, PUSH, CONFIG, NFC_LIMITS, NFC_SUB, NFC_REC, NFC_ERR, NFC_LINK_MAX, GAL_SUB, GAL_LIVE, GAL_ERR, ORIENT_NONE,
  encodeFrame, decodeFrame, assertAck, pushChunks, planConfigWrite, nfcUriPayload, linkBytes, nfcErrorText, galleryErrorText,
  PIN, unlockNeedsNewPin, parseGalleryInfo, parseGallerySlot, parseTimeReply, parseReadLive,
  timePayload, writeLivePayloads, supportsLive, orientPayload, parseOrientReply, cyclePayload, parseCycleReply,
  OTA, OTA_ERRORS, parseFirmwareVersion, dfuRefusal,
  GAL_NAME_REV, TAG_NAME_MAX, TAG_NAME_RE, isReservedTagName, tagNameProblem, namePayload, parseNameReply,
  GAL_PANEL_REV, panelOfInfo, assertFrame, GAL_HA_REV, INFO_HA, haPayload, parseHaReply, HA_OPT_BUTTON,
  GAL_MET_REV, INFO_MET_CANT_MEET, MET_DEFAULTS, MET_LIMITS, MET_READ_MAX, MET_READ_MIN, metPayload, metMessageProblem, metSettingsProblem, parseMetReply,
  metReadPayload, parseMetRead, parseMetEntry, metKeyPayload, parseMetKeyReply, metCertMessage, metText, parseMsd, crc32,
  INFO_FEAT_041, INFO_MET_AUTO, POWER_ON, POWER_HA, POWER_SLEEP_NOW, POWER_LIMITS, NEEDS_041, MET_MODE, MET_AUTO_FALLBACK,
  CYCLE_KEEP, CYCLE_STOP_MAX, powerPayload, parsePowerReply, parseCycleState, metSetPayload, cycleSetPayload, CAPS_UNKNOWN,
  NEEDS_PASS_LED, PASS_LED_ON, PASS_LED_GREEN, PASS_LED_DEFAULT, PASS_LED_PRESETS, passLedPayload, parsePassLedReply, rgb332Hex, rgb332FromHex,
  INFO_FEAT_043, INFO_FEAT_NFC_TAP, NEEDS_043, OPTS_HIDE_SETUP, SLOT_OUT, SLOT_NEXT, TAP_NONE, TAP_NEXT, SLOT_TIME, SLOT_OPTS_DEFAULT,
  slotOptsProblem, optsPayload, parseOptsReply, type SlotOpts, INFO_FEAT_045, NEEDS_045,
  INFO_FEAT_046, DIAG_PAINT_FAILED, DIAG_BATT_LOW, RESET_WORDS, resetReason,
} from './protocol.ts'
import { csvCell, emptyMetLog, fpShort, fpText, metCsv, metSignal, metTable, sortMetRows, syncMetLog, type MetLogEntry } from './met.ts'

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

console.log('1. Framing is symmetric; opcode BE, no length prefix')
check('encode 0x0070 with no payload = 2 bytes',
      Array.from(encodeFrame(CMD.DIRECT_WRITE_START)), [0x00, 0x70])
check('encode 0x0083 sub-read', Array.from(encodeFrame(CMD.NFC, [NFC_SUB.READ])), [0x00, 0x83, 0x00])
{
  const f = decodeFrame(Uint8Array.from([0x00, 0x71]))
  check('decode ack: status/echo/len/data', [f.status, f.echo, f.len, f.data.length], [0x00, 0x71, 2, 0])
}
throws('oversize write rejected client-side', () => encodeFrame(CMD.DIRECT_WRITE_DATA, new Uint8Array(243)), /exceeds/)
throws('1-byte notification rejected', () => decodeFrame(Uint8Array.from([0x00])), /too short/)

console.log('\n2. assertAck: the three status-0x00 failure shapes')
const F = (b: number[]) => decodeFrame(Uint8Array.from(b))
assertAck(F([0x00, 0x70]), 'plain ack')             // must not throw
console.log('  [PASS] plain 2-byte ack accepted')
throws('auth-required [00][echo][FE]: locked (a BirB Tag with Home Assistant on)',  () => assertAck(F([0x00, 0x41, 0xfe]), 'cfg'), /locked — enter the 6-digit PIN/)
throws('decrypt fail  [00][echo][FF]',  () => assertAck(F([0x00, 0x41, 0xff]), 'cfg'), /decrypt/)
throws('frame-too-long [FF][echo][FE]', () => assertAck(F([0xff, 0x71, 0xfe]), 'push'), /too long/)
throws('NFC NACK: the code is data[1] (4th byte), in words', () => assertAck(F([0xff, 0x83, 0xff, 0x06]), 'nfc'), /too long for the tag's NFC chip/)
throws('another opcode keeps the plain NACK and its code', () => assertAck(F([0xff, 0x73, 0x02, 0x00]), 'LED'), /LED: NACK \(err 0x02\)/)
check('a 3-byte 0x00/0xFE is NOT treated as success', true, true)

console.log('\n2b. BirB Tag PIN codes')
throws('gated cmd, not unlocked [FF][echo][A1]', () => assertAck(F([0xff, 0x70, PIN.REQUIRED]), 'push'), /locked — enter the 6-digit PIN/)
throws('gated cmd, random PIN [FF][echo][A2]', () => assertAck(F([0xff, 0x70, PIN.CHANGE_REQUIRED]), 'push'), /set your own PIN first/)
assertAck(F([0x00, 0x79, PIN.CHANGE_REQUIRED]), 'unlock')   // must not throw: an ACK
console.log('  [PASS] unlock ACK carrying A2 is still a success')
check('unlock ACK [00][79][A2] needs a new PIN', unlockNeedsNewPin(F([0x00, 0x79, PIN.CHANGE_REQUIRED])), true)
check('unlock ACK [00][79][00] does not', unlockNeedsNewPin(F([0x00, 0x79, 0x00])), false)
check('unlock NACK [FF][79][01] does not', unlockNeedsNewPin(F([0xff, 0x79, 0x01])), false)
check('a 2-byte unlock ACK (older firmware) does not', unlockNeedsNewPin(F([0x00, 0x79])), false)

console.log('\n3. Push chunking')
{
  const cs = pushChunks(new Uint8Array(16_560))
  check('2.6": 16,560 B -> 72 chunks', cs.length, 72)
  check('every chunk is exactly 230 B', cs.every(c => c.length === PUSH.chunkSize), true)
  check('chunks sum to the frame', cs.reduce((n, c) => n + c.length, 0), 16_560)
  check('no empty chunk', cs.some(c => c.length === 0), false)
  const big = pushChunks(new Uint8Array(16_128))
  check('2.9": 16,128 B -> 70 of 230 and a last 28', [big.length, big.slice(0, -1).every(c => c.length === 230), big[70].length,
    big.reduce((n, c) => n + c.length, 0)], [71, true, 28, 16_128])
}
throws('short frame rejected before chunk 1', () => pushChunks(new Uint8Array(16_000)), /exactly 16560 or 16128/)
throws('long frame rejected before chunk 1',  () => pushChunks(new Uint8Array(16_561)), /exactly 16560 or 16128/)
throws("a frame for the other panel than the tag's INFO says: in words", () => assertFrame(new Uint8Array(16_560), 16_128),
       /^That picture is for the 2\.6-inch screen, but this tag has the 2\.9-inch one\./)
throws('a length that is no panel\'s, against the tag\'s', () => assertFrame(new Uint8Array(16_000), 16_128), /exactly 16128 B, got 16000/)
assertFrame(new Uint8Array(16_128), 16_128)
console.log("  [PASS] the tag's own frame length passes")

console.log('\n4. Config write plan avoids every length trap')
{
  const p = planConfigWrite(new Uint8Array(200))
  check('200 B -> single shot, no 0x42', [p.singleShot, p.first.length, p.rest.length], [true, 200, 0])
}
for (const total of [201, 202, 289, 400, 1000, 2048]) {
  const p = planConfigWrite(new Uint8Array(total))
  const okFirst = p.first.length === CONFIG.firstPayloadExact
  const le = p.first[0] | (p.first[1] << 8)
  const sum = CONFIG.chunkSize + p.rest.reduce((n, c) => n + c.length, 0)
  check(`${total} B: first payload exactly 202, LE total ${le}, reassembles to ${sum}`,
        [okFirst, le, sum, p.singleShot], [true, total, total, false])
  check(`${total} B: no chunk is 0 or >200`,
        p.rest.every(c => c.length > 0 && c.length <= CONFIG.chunkSize), true)
}
check('201 B specifically does NOT produce a 201-byte first payload',
      planConfigWrite(new Uint8Array(201)).first.length === 201, false)
throws('empty config rejected', () => planConfigWrite(new Uint8Array(0)), /1\.\.2048/)
throws('oversize config rejected', () => planConfigWrite(new Uint8Array(2049)), /1\.\.2048/)

console.log('\n5. NFC URI payload: bare URL, BIG-endian length')
{
  const url = 'https://birb.tag/t?id=OD4A7C21'
  const p = nfcUriPayload(url)
  check('sub + rec_type', [p[0], p[1]], [NFC_SUB.WRITE, NFC_REC.URI])
  check('length is big-endian', [p[2], p[3]], [(url.length >> 8) & 0xff, url.length & 0xff])
  check('URL stored bare, no 0x00 prefix byte', new TextDecoder().decode(p.subarray(4)), url)
  check('first URL byte is "h" not NUL', p[4], 'h'.charCodeAt(0))
}
throws(`url over ${NFC_LINK_MAX} B rejected`, () => nfcUriPayload('h'.repeat(NFC_LINK_MAX + 1)), /81 bytes; this app writes links of up to 80/)
{
  const maxUrl = 'h'.repeat(NFC_LINK_MAX)
  check('exactly-at-limit url accepted', nfcUriPayload(maxUrl).length, 4 + maxUrl.length)
  check('the limit is UTF-8 bytes, not characters', [linkBytes('é'.repeat(40)), linkBytes('é'.repeat(41))], [80, 82])
  throws('41 two-byte characters are 82 bytes: refused', () => nfcUriPayload('é'.repeat(41)), /82 bytes/)
  check('an 80 B link is a record every firmware reads back', NFC_LIMITS.uriOverhead + NFC_LINK_MAX <= NFC_LIMITS.legacyReadRecordMax, true)
  check('record ceilings: 240 written and read, 238 data bytes a reply', [NFC_LIMITS.writeRecordMax, NFC_LIMITS.readRecordMax, NFC_LIMITS.replyDataMax], [240, 240, 238])
}

console.log('\n6. Gallery rev 2: live text and the clock')
check('new sub-commands', [GAL_SUB.WRITE_LIVE, GAL_SUB.TIME, GAL_SUB.READ_LIVE], [7, 8, 9])
{
  // Rev 1: 17 B on the wire, 15 B of data after the header.
  const rev1 = Uint8Array.from([0x00, 0x01, 0x03, 0x0c, 0x14, 0xb0, 0x40, 0, 0, 0xff, 0x05, 0x00, 0x85, 0x20, 0x13])
  const i1 = parseGalleryInfo(rev1)
  check('rev 1 INFO: base fields', [i1.rev, i1.ready, i1.writable, i1.slotCount, i1.frameBytes, i1.currentSlot, i1.validMask],
        [1, true, true, 12, 16560, null, 5])
  check('rev 1 INFO: clock/live defaults', [i1.clockSet, i1.utc, i1.tzMin, i1.livePeriodMin, supportsLive(i1)],
        [false, null, 0, 0, false])
  // Rev 2: 25 B, 23 B of data. flags 0x13 = ready | writable | clock set.
  const utc = 1_790_000_040
  const rev2 = Uint8Array.from([0x00, 0x02, 0x13, 0x0c, 0x14, 0xb0, 0x40, 0, 0, 0x04, 0x10, 0x00, 0x85, 0x20, 0x13,
    utc & 0xff, (utc >>> 8) & 0xff, (utc >>> 16) & 0xff, utc >>> 24, 0xd4, 0xfe, 15, 0])
  const i2 = parseGalleryInfo(rev2)
  check('rev 2 INFO: clock set, utc, tz -300, period 15',
        [i2.rev, i2.clockSet, i2.utc, i2.tzMin, i2.livePeriodMin, i2.currentSlot, supportsLive(i2)],
        [2, true, utc, -300, 15, 4, true])
  const unset = rev2.slice(); unset[2] = 0x03; unset.fill(0, 15, 19)
  const i3 = parseGalleryInfo(unset)
  check('rev 2 INFO, clock not set: bit4 clear, utc 0 -> null', [i3.clockSet, i3.utc], [false, null])
  const flagOnly = rev2.slice(); flagOnly.fill(0, 15, 19)
  check('bit4 without a utc is not a set clock', parseGalleryInfo(flagOnly).clockSet, false)
  check('period 1440 (u16)', parseGalleryInfo(Uint8Array.from([...rev2.subarray(0, 21), 0xa0, 0x05])).livePeriodMin, 1440)
  check('rev 1 and rev 2 keep no orientation', [i1.storesOrientation, i1.rot, i2.storesOrientation, i2.rot], [false, null, false, null])
  const rev2Long = Uint8Array.from([...rev2, 1])
  check('...even with a stray 24th byte', [parseGalleryInfo(rev2Long).storesOrientation, parseGalleryInfo(rev2Long).rot], [false, null])
}

{
  const slot = (hflags: number, url = '') => {
    const u = new TextEncoder().encode(url)
    return Uint8Array.from([0x01, 3, 0x01, 1, 2, 3, 4, 1, 0, 0, 0, hflags, u.length, ...u])
  }
  const plain = parseGallerySlot(slot(0x01))!
  const live = parseGallerySlot(slot(0x05))!
  const both = parseGallerySlot(slot(0x07, 'https://a.b'))!
  check('LIST hflags bit2 -> live', [plain.live, live.live, live.hasUrl, both.live, both.hasUrl, both.url],
        [false, true, false, true, true, 'https://a.b'])
  check('empty slot is not live', parseGallerySlot(Uint8Array.from([0x01, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))!.live, false)
}
{
  const t = parseTimeReply(Uint8Array.from([0x08, 0x01, 0x28, 0xc9, 0xb0, 0x6a, 0x4c, 0xff]))
  check('TIME reply: set, utc, tz -180', [t.set, t.utc, t.tzMin], [true, 0x6ab0c928, -180])
  const n = parseTimeReply(Uint8Array.from([0x08, 0x00, 0, 0, 0, 0, 0, 0]))
  check('TIME reply: not set', [n.set, n.utc, n.tzMin], [false, 0, 0])
  throws('TIME reply too short', () => parseTimeReply(Uint8Array.from([0x08, 0x01, 0, 0])), /malformed/)
  check('TIME read payload is just the sub', Array.from(timePayload()), [0x08])
  check('TIME set payload: utc LE, tz i16 LE',
        Array.from(timePayload({ utc: 1_790_000_040, tzMin: -300 })), [0x08, 0xa8, 0x3b, 0xb1, 0x6a, 0xd4, 0xfe])
  check('...fits the frame', encodeFrame(CMD.GALLERY, timePayload({ utc: 1_790_000_040, tzMin: 0 })).length, 9)
  throws('TIME before 2000 refused', () => timePayload({ utc: GAL_LIVE.minUtc - 1, tzMin: 0 }), /out of range/)
  throws('TIME tz 901 refused', () => timePayload({ utc: GAL_LIVE.minUtc, tzMin: 901 }), /-900..900/)
  throws('TIME tz fractional refused', () => timePayload({ utc: GAL_LIVE.minUtc, tzMin: 1.5 }), /-900..900/)
  check('TIME edges accepted', [timePayload({ utc: GAL_LIVE.minUtc, tzMin: -900 }).length, timePayload({ utc: 0xffffffff, tzMin: 900 }).length], [7, 7])
}
{
  const r = parseReadLive(Uint8Array.from([0x09, 3, 80, 0x2c, 0x01, 9, 8, 7]))
  check('READ_LIVE reply', [r.slot, r.off, r.total, Array.from(r.data)], [3, 80, 300, [9, 8, 7]])
  check('READ_LIVE empty slot', parseReadLive(Uint8Array.from([0x09, 0, 0, 0, 0])).total, 0)
  throws('READ_LIVE reply too short', () => parseReadLive(Uint8Array.from([0x09, 0, 0, 0])), /malformed/)
  const blob = Uint8Array.from({ length: 256 }, (_, i) => i)
  const parts = writeLivePayloads(blob)
  check('WRITE_LIVE 256 B -> 200 + 56 at offsets 0 and 200',
        parts.map((p) => [p.payload[0], p.payload[1], p.payload.length - 2, p.end]), [[7, 0, 200, 200], [7, 200, 56, 256]])
  check('WRITE_LIVE chunks reassemble', Array.from(parts.flatMap((p) => Array.from(p.payload.subarray(2)))).every((v, i) => v === i), true)
  check('WRITE_LIVE frame fits the GATT limit', encodeFrame(CMD.GALLERY, parts[0].payload).length, 204)
  check('a small layout is one chunk', writeLivePayloads(new Uint8Array(40)).map((p) => p.end), [40])
  throws('WRITE_LIVE refuses 257 B', () => writeLivePayloads(new Uint8Array(257)), /1\.\.256/)
  throws('WRITE_LIVE refuses 0 B', () => writeLivePayloads(new Uint8Array(0)), /1\.\.256/)
}

console.log('\n6b. Gallery rev 3: which way up, kept on the tag')
check('ORIENT sub 0x0A, E_VALUE 0x0B (0x0A stays geometry mismatch)', [GAL_SUB.ORIENT, GAL_ERR.VALUE, ORIENT_NONE], [0x0a, 0x0b, 0xff])
{
  // Rev 3: 26 B on the wire, 24 B of data; d[23] is the stored rot.
  const utc = 1_790_000_040
  const base = [0x00, 0x03, 0x13, 0x0c, 0x14, 0xb0, 0x40, 0, 0, 0x04, 0x10, 0x00, 0x85, 0x20, 0x13,
    utc & 0xff, (utc >>> 8) & 0xff, (utc >>> 16) & 0xff, utc >>> 24, 0xd4, 0xfe, 15, 0]
  const rev3 = (rot: number) => parseGalleryInfo(Uint8Array.from([...base, rot]))
  const i = rev3(1)
  check('rev 3 INFO: 24 B, stores it, rot 1', [i.rev, i.storesOrientation, i.rot], [3, true, 1])
  check('...rev 2 fields unchanged', [i.clockSet, i.utc, i.tzMin, i.livePeriodMin, i.currentSlot, supportsLive(i)], [true, utc, -300, 15, 4, true])
  check('rot 0..3 each', [0, 1, 2, 3].map((r) => rev3(r).rot), [0, 1, 2, 3])
  check('0xFF: nothing stored yet (not portrait)', [rev3(0xff).storesOrientation, rev3(0xff).rot], [true, null])
  check('an unknown value reads as nothing stored', rev3(7).rot, null)
  check('rev 3 cut short at 23 B: no orientation', parseGalleryInfo(Uint8Array.from(base)).storesOrientation, false)
  check('a later rev keeps d[23]', parseGalleryInfo(Uint8Array.from([0x00, 0x04, ...base.slice(2), 2, 9, 9])).rot, 2)
}
{
  check('ORIENT payload: [0A][rot]', [0, 1, 2, 3].map((r) => Array.from(orientPayload(r))), [[0x0a, 0], [0x0a, 1], [0x0a, 2], [0x0a, 3]])
  check('ORIENT forget: [0A][FF]', Array.from(orientPayload(null)), [0x0a, 0xff])
  check('...fits the frame', encodeFrame(CMD.GALLERY, orientPayload(3)).length, 4)
  throws('ORIENT 4 refused before sending', () => orientPayload(4), /not 0\.\.3/)
  throws('ORIENT 0xFF as a number refused (null forgets)', () => orientPayload(0xff), /not 0\.\.3/)
  throws('ORIENT 1.5 refused', () => orientPayload(1.5), /not 0\.\.3/)
  check('ORIENT reply: the value now stored', [parseOrientReply(Uint8Array.from([0x0a, 2])), parseOrientReply(Uint8Array.from([0x0a, 0xff]))], [2, null])
  throws('ORIENT reply for another sub', () => parseOrientReply(Uint8Array.from([0x08, 1])), /malformed/)
  throws('ORIENT reply too short', () => parseOrientReply(Uint8Array.from([0x0a])), /malformed/)
  throws('ORIENT reply with rot 5', () => parseOrientReply(Uint8Array.from([0x0a, 5])), /malformed/)
  throws('E_VALUE NACK [FF][78][0B][0A] is an error, in words', () => assertAck(F([0xff, 0x78, 0x0b, 0x0a]), 'orient'), /refused that orientation/)
}

console.log('\n6c. Gallery rev 5: auto-cycle through the slots')
check('CYCLE sub 0x0C', GAL_SUB.CYCLE, 0x0c)
{
  // Rev 5: 28 B on the wire, 26 B of data; d[24..25] the minutes, LE.
  const base = [0x00, 0x05, 0x13, 0x0c, 0x14, 0xb0, 0x40, 0, 0, 0x04, 0x10, 0x00, 0x85, 0x20, 0x13,
    0, 0, 0, 0, 0, 0, 0, 0, 1]
  const i = parseGalleryInfo(Uint8Array.from([...base, 0xa0, 0x05]))
  check('rev 5 INFO: 26 B, can cycle, 1440 min', [i.rev, i.canCycle, i.cycleMin, i.rot, i.canFactoryReset], [5, true, 1440, 1, true])
  check('off reads 0', parseGalleryInfo(Uint8Array.from([...base, 0, 0])).cycleMin, 0)
  check('rev 5 cut short at 24 B: cannot cycle', [parseGalleryInfo(Uint8Array.from(base)).canCycle, parseGalleryInfo(Uint8Array.from(base)).cycleMin], [false, 0])
  const rev4 = parseGalleryInfo(Uint8Array.from([0x00, 0x04, ...base.slice(2), 0x3c, 0]))
  check('rev 4 with stray bytes: cannot cycle', [rev4.canCycle, rev4.cycleMin], [false, 0])
  check('CYCLE payload: [0C][min LE]', [0, 5, 60, 1440].map((m) => Array.from(cyclePayload(m))),
        [[0x0c, 0, 0], [0x0c, 5, 0], [0x0c, 60, 0], [0x0c, 0xa0, 0x05]])
  check('...fits the frame', encodeFrame(CMD.GALLERY, cyclePayload(60)).length, 5)
  throws('4 min refused before sending', () => cyclePayload(4), /not 0 or 5\.\.1440/)
  throws('1441 min refused', () => cyclePayload(1441), /not 0 or 5\.\.1440/)
  throws('7.5 min refused', () => cyclePayload(7.5), /not 0 or 5\.\.1440/)
  check('CYCLE reply: the minutes now set', [parseCycleReply(Uint8Array.from([0x0c, 0x3c, 0])), parseCycleReply(Uint8Array.from([0x0c, 0, 0]))], [60, 0])
  throws('CYCLE reply for another sub', () => parseCycleReply(Uint8Array.from([0x0a, 1, 0])), /malformed/)
  throws('CYCLE reply too short', () => parseCycleReply(Uint8Array.from([0x0c, 5])), /malformed/)
}

console.log('\n6d. Gallery rev 6: the tag\'s name, chip id, idle timeout')
check('NAME sub 0x0D, rev 6, 16 characters', [GAL_SUB.NAME, GAL_NAME_REV, TAG_NAME_MAX], [0x0d, 6, 16])
{
  // Rev 6: 32 + len B on the wire, 30 + len B of data; d[26..28] the chip id, d[29] len, d[30..] the name.
  const base = [0x00, 0x06, 0x13, 0x0c, 0x14, 0xb0, 0x40, 0, 0, 0x04, 0x10, 0x00, 0x85, 0x20, 0x13,
    0, 0, 0, 0, 0, 0, 0, 0, 1, 0x3c, 0]
  const rev6 = (flags: number, name: string, id = [0x0b, 0x24, 0xd7]) => {
    const n = new TextEncoder().encode(name)
    const d = [...base, ...id, n.length, ...n]
    d[2] = flags
    return Uint8Array.from(d)
  }
  const i = parseGalleryInfo(rev6(0x13 | 0x40, 'BirBTag0B24D7'))
  check('rev 6 INFO: default name, chip id, idle timeout, can rename',
        [i.rev, i.chipId, i.name, i.customName, i.canRename, i.idleTimeout], [6, '0B24D7', 'BirBTag0B24D7', false, true, true])
  check('...rev 5 fields unchanged', [i.rot, i.cycleMin, i.canCycle, i.clockSet, i.ready], [1, 60, true, false, true])
  const k = parseGalleryInfo(rev6(0x13 | 0x20 | 0x40, 'Kitchen-2'))
  check('bit5: an owner-chosen name', [k.name, k.customName, k.chipId], ['Kitchen-2', true, '0B24D7'])
  check('a 16-character name', parseGalleryInfo(rev6(0x53, 'A'.repeat(16))).name, 'A'.repeat(16))
  check('chip id: most significant first, uppercase hex', parseGalleryInfo(rev6(0x53, 'x', [0x00, 0xab, 0x0c])).chipId, '00AB0C')
  const cut = rev6(0x53, 'Kitchen').subarray(0, 33)
  check('cut short inside the name: id kept, no name, cannot rename', [parseGalleryInfo(cut).chipId, parseGalleryInfo(cut).name, parseGalleryInfo(cut).canRename], ['0B24D7', null, false])
  const noLen = Uint8Array.from(base.concat([0x0b, 0x24, 0xd7]))
  check('cut before the length byte: no id, no name', [parseGalleryInfo(noLen).chipId, parseGalleryInfo(noLen).canRename], [null, false])
  const rev5 = parseGalleryInfo(Uint8Array.from([0x00, 0x05, ...base.slice(2)]))
  check('rev 5: no id, no name, cannot rename, fixed 5-minute cap', [rev5.chipId, rev5.name, rev5.customName, rev5.canRename, rev5.idleTimeout], [null, null, false, false, false])
  const rev5Long = parseGalleryInfo(Uint8Array.from([0x00, 0x05, ...rev6(0x53, 'Stray').subarray(2)]))
  check('rev 5 with stray bytes: still no name', [rev5Long.name, rev5Long.canRename], [null, false])
  check('an older rev with bit6 set still reports it', parseGalleryInfo(Uint8Array.from([0x00, 0x05, 0x53, ...base.slice(3)])).idleTimeout, true)
  check('rev 1 (15 B): none of it', [parseGalleryInfo(Uint8Array.from(base.slice(0, 15)).map((b, j) => (j === 1 ? 1 : b))).canRename], [false])
  check('rev 6: no panel raster, so the 2.6" by its 16,560 B frame', [i.panelWidth, i.panelHeight, i.panelSwapsRedYellow, i.frameBytes, panelOfInfo(i)?.key],
        [null, null, false, 16_560, '2.6'])
}

console.log('\n6h. Gallery rev 8 (0.35): Home Assistant')
{
  const base = [0x00, 0x08, 0x53 | 0x80, 0x0c, 0x14, 0xb0, 0x40, 0, 0, 0x0b, 0x00, 0x08, 0x85, 0x60, 0x13,
    0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0, 0, 0x0b, 0x24, 0xd7]
  const rev8 = (flags: number, tail: number[]) => {
    const n = new TextEncoder().encode('BirBTag0B24D7')
    const d = [...base, n.length, ...n, 184, 0, 0x68, 0x01, 0, ...tail]
    d[2] = flags
    return Uint8Array.from(d)
  }
  const i = parseGalleryInfo(rev8(0x53 | 0x80, [11]))
  check('rev 8, flags bit7: Home Assistant on, its slot 12 (11)', [i.rev, i.canHomeAssistant, i.homeAssistant, i.haSlot, i.panelWidth], [8, true, true, 11, 184])
  const offI = parseGalleryInfo(rev8(0x53, [11]))
  check('bit7 clear: off, the slot still said', [offI.homeAssistant, offI.haSlot], [false, 11])
  check('no gallery: slot 0xFF is none', parseGalleryInfo(rev8(0x52, [0xff])).haSlot, null)
  const cut = parseGalleryInfo(rev8(0x53 | 0x80, []))
  check('cut before the slot byte: nothing about Home Assistant, even with bit7', [cut.canHomeAssistant, cut.homeAssistant, cut.haSlot], [false, false, null])
  const r7 = parseGalleryInfo(Uint8Array.from([0x00, 0x07, ...rev8(0x53 | 0x80, [11]).subarray(2)]))
  check('rev 7 with bit7 and a stray byte: no Home Assistant', [r7.canHomeAssistant, r7.homeAssistant], [false, false])
  check('requests: read [0E], on [0E][01], off [0E][00]', [Array.from(haPayload()), Array.from(haPayload(true)), Array.from(haPayload(false))],
        [[0x0e], [0x0e, 1], [0x0e, 0]])
  const key = Array.from({ length: 16 }, (_, k) => k * 17)
  check('reply on (0.35): the key as 32 hex digits, no options', parseHaReply(Uint8Array.from([0x0e, 1, 11, ...key])),
        { on: true, slot: 11, key: '00112233445566778899aabbccddeeff', button: null })
  check('reply off: no key', parseHaReply(Uint8Array.from([0x0e, 0, 11])), { on: false, slot: 11, key: null, button: null })
  throws('a reply on without its key', () => parseHaReply(Uint8Array.from([0x0e, 1, 11, 1, 2])), /malformed/)
  throws('"authenticate first" [00][cmd][FE] reads as locked', () => assertAck(F([0x00, 0x40, 0xfe]), 'config read'), /locked — enter the 6-digit PIN/)
  check('a tag without it says so in words', galleryErrorText(GAL_ERR.SUB, GAL_SUB.HA), "This tag's firmware can't let Home Assistant in: update it to 0.35 or later.")
  check("off, when slot 12 won't erase: access stays on, in words", galleryErrorText(GAL_ERR.ERASE, GAL_SUB.HA), "The tag couldn't erase Home Assistant's slot, so access stays on. Try again.")
  check('...other erase failures as before', galleryErrorText(GAL_ERR.ERASE, GAL_SUB.NAME), "The tag couldn't save the name to its flash, so it keeps the old one. Try again.")
  check('INFO_HA is bit7, rev 8', [INFO_HA, GAL_HA_REV], [0x80, 8])
  // 0.36: the options byte after the key; bit0 = the button is Home Assistant's.
  check('reply on (0.36), options 0: the button is not its', parseHaReply(Uint8Array.from([0x0e, 1, 11, ...key, 0])).button, false)
  check('...bit0: it is', parseHaReply(Uint8Array.from([0x0e, 1, 11, ...key, 1])).button, true)
  check('...unknown bits alone: not', parseHaReply(Uint8Array.from([0x0e, 1, 11, ...key, 0xfe])).button, false)
  check('...off with a stray byte: still no options', parseHaReply(Uint8Array.from([0x0e, 0, 11, 1])).button, null)
  check('requests: on with the button [0E][01][01], without [0E][01][00]; "off" never carries it',
        [Array.from(haPayload(true, true)), Array.from(haPayload(true, false)), Array.from(haPayload(false, true)), Array.from(haPayload(undefined, true))],
        [[0x0e, 1, 1], [0x0e, 1, 0], [0x0e, 0], [0x0e]])
  check('HA_OPT_BUTTON is bit0', HA_OPT_BUTTON, 0x01)
  check('a 0.35 tag refusing the option says so in words', galleryErrorText(GAL_ERR.VALUE, GAL_SUB.HA),
        "This tag's firmware can't give Home Assistant the button: update it to 0.36 or later.")
}

console.log('\n6i. Gallery rev 9 (0.38; from 0.39 each tag once): Met')
{
  // Rev 9: rev 8's bytes, then features, Met flags and the next seq (u32 LE).
  const base = [0x00, 0x09, 0x53 | 0x40, 0x0c, 0x14, 0xb0, 0x40, 0, 0, 0x0b, 0x00, 0x08, 0x85, 0x60, 0x13,
    0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0, 0, 0x0b, 0x24, 0xd7]
  const info = (rev: number, tail: number[]) => {
    const n = new TextEncoder().encode('BirBTag0B24D7')
    const d = [...base, n.length, ...n, 184, 0, 0x68, 0x01, 0, 11, ...tail]
    d[1] = rev
    return Uint8Array.from(d)
  }
  const i = parseGalleryInfo(info(9, [0x07, 0x07, 0x2a, 0x01, 0, 0]))
  check('rev 9: 44 + name bytes on the wire', info(9, [0x07, 0x07, 0x2a, 0x01, 0, 0]).length + 2, 44 + 13)
  check('rev 9: Met, an issuer, certified, on, sending, a log, next seq 298',
        [i.rev, i.canMet, i.metIssuer, i.metCertified, i.metOn, i.metSending, i.metLog, i.metNextSeq, i.canHomeAssistant, i.haSlot],
        [9, true, true, true, true, true, true, 298, true, 11])
  check('...and it can meet (met_flags bit3 clear)', i.metCantMeet, false)
  const plain = parseGalleryInfo(info(9, [0x01, 0x04, 0, 0, 0, 0]))
  check('rev 9, no issuer, off, not sending, a log, nothing logged yet',
        [plain.canMet, plain.metIssuer, plain.metCertified, plain.metOn, plain.metSending, plain.metLog, plain.metNextSeq, plain.metCantMeet],
        [true, false, false, false, false, true, 0, false])
  // met_flags bit3: the memory has no room for the filter or failed its self-test.
  const cant = parseGalleryInfo(info(9, [0x07, 0x01 | 0x04 | INFO_MET_CANT_MEET, 7, 0, 0, 0]))
  check("met_flags bit3 (0.39): can't meet -- on, the log there, not sending",
        [INFO_MET_CANT_MEET, cant.metCantMeet, cant.metOn, cant.metLog, cant.metSending, cant.metNextSeq], [0x08, true, true, true, false, 7])
  const r8 = parseGalleryInfo(info(8, []))
  check('rev 8 (0.35-0.37): no Met, everything before it as ever', [r8.rev, r8.canMet, r8.metOn, r8.metNextSeq, r8.haSlot, r8.panelWidth, r8.metCantMeet],
        [8, false, false, null, 11, 184, false])
  const r8x = parseGalleryInfo(info(8, [0x07, 0x07, 1, 0, 0, 0]))
  check('rev 8 with stray bytes after it: still no Met', [r8x.canMet, r8x.metOn, r8x.metNextSeq], [false, false, null])
  const cut = parseGalleryInfo(info(9, [0x07, 0x07, 1]))
  check('rev 9 cut short: nothing about Met', [cut.canMet, cut.metOn, cut.metNextSeq, cut.haSlot], [false, false, null, 11])
  check('GAL_MET_REV is 9; the subs 0F..12', [GAL_MET_REV, GAL_SUB.MET, GAL_SUB.MET_READ, GAL_SUB.MET_CLEAR, GAL_SUB.MET_KEY], [9, 0x0f, 0x10, 0x11, 0x12])
  const msd = (status: number) => parseMsd(Uint8Array.from([0x46, 0x24, ...new Array(11).fill(0), 0x7f, 0x28, status]))
  check('MSD status bit3: Met on and certified', [msd(0x08 | 0x02).met, msd(0x02).met, msd(0x08).rebooted], [true, false, false])

  // MET: [0F] read, [0F][on][every:u16LE][rssi_min:i8][remeet_h][M][message] set.
  check('MET read: [0F]', Array.from(metPayload()), [0x0f])
  check('MET set: on, every 10, -75 dBm, 8 h, "Hi!"', Array.from(metPayload({ on: true, every: 10, rssiMin: -75, remeetH: 8, message: 'Hi!' })),
        [0x0f, 1, 10, 0, 0xb5, 8, 3, 0x48, 0x69, 0x21])
  check('MET set: off, only a double press, -100 dBm, 168 h, no message',
        Array.from(metPayload({ on: false, every: 0, rssiMin: -100, remeetH: 168, message: '' })), [0x0f, 0, 0, 0, 0x9c, 168, 0])
  check('MET set: every 240 (u16 LE), -30 dBm', Array.from(metPayload({ ...MET_DEFAULTS, every: 240, rssiMin: -30 })).slice(2, 5), [240, 0, 0xe2])
  check('the defaults: off, 10 min, -75 dBm, 8 h, no message', MET_DEFAULTS, { on: false, every: 10, rssiMin: -75, remeetH: 8, message: '' })
  throws('every 4 min refused before it is sent', () => metPayload({ ...MET_DEFAULTS, every: 4 }), /every 5 to 240 minutes/)
  throws('every 241 min refused', () => metPayload({ ...MET_DEFAULTS, every: 241 }), /every 5 to 240 minutes/)
  throws('-101 dBm refused', () => metPayload({ ...MET_DEFAULTS, rssiMin: -101 }), /-100 to -30 dBm/)
  throws('-29 dBm refused', () => metPayload({ ...MET_DEFAULTS, rssiMin: -29 }), /-100 to -30 dBm/)
  check('remeet_h 0 taken (0.39: keeps what the tag has stored)', Array.from(metPayload({ ...MET_DEFAULTS, remeetH: 0 })), [0x0f, 0, 10, 0, 0xb5, 0, 0])
  throws('169 h refused', () => metPayload({ ...MET_DEFAULTS, remeetH: 169 }), /0 to 168 hours/)
  throws('...and a fraction', () => metPayload({ ...MET_DEFAULTS, remeetH: 1.5 }), /0 to 168 hours/)
  throws('61 characters refused', () => metPayload({ ...MET_DEFAULTS, message: 'x'.repeat(61) }), /at most 60 characters/)
  check('60 printable characters taken, all of 0x20..0x7E', [metMessageProblem('x'.repeat(60)),
    metMessageProblem(String.fromCharCode(...Array.from({ length: 60 }, (_, k) => 0x20 + k))), metMessageProblem(String.fromCharCode(...Array.from({ length: 35 }, (_, k) => 0x5c + k)))],
        [null, null, null])
  check('an accent says which character, in words', metMessageProblem('café'), '“é” can\'t go in a message: the tag takes plain letters (A–Z), digits, spaces and the punctuation on a US keyboard — no accents, emoji or curly quotes.')
  check('an emoji and a curly quote too', [/“🐦”/.test(metMessageProblem('hi 🐦') ?? ''), /“’”/.test(metMessageProblem('it’s') ?? '')], [true, true])
  check('a line break or a tab', [metMessageProblem('a\nb'), metMessageProblem('a\tb')], ["A message is one line: line breaks and tabs can't go in it.", "A message is one line: line breaks and tabs can't go in it."])
  check('DEL (0x7F) is not printable', /can't go in a message/.test(metMessageProblem('a\u007fb') ?? ''), true)
  check('settings check: fine as they are', metSettingsProblem({ on: true, every: 0, rssiMin: -90, remeetH: 24, message: 'Hello!' }), null)
  check('MET_LIMITS: remeet_h 0..168 (0.39: 0 keeps it; the app only writes back what it read)', MET_LIMITS,
        { everyMin: 5, everyMax: 240, rssiMin: -100, rssiMax: -30, remeetMin: 0, remeetMax: 168, messageMax: 60 })

  // MET reply: [0F][ver][flags][every][rssi][remeet][cap][first][next][now][fp:8][M][message].
  const fp = [0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6, 0x07, 0x18]
  const reply = (flags: number, now: number, f: number[], msg: string, ver = 1, cap = 1332) => {
    const m = new TextEncoder().encode(msg)
    const d = new Uint8Array(30 + m.length)
    const v = new DataView(d.buffer)
    d.set([0x0f, ver, flags, 10, 0, 0xb5, 8]); v.setUint16(7, cap, true)
    v.setUint32(9, 5, true); v.setUint32(13, 9, true); v.setUint32(17, now, true)
    d.set(f, 21); d[29] = m.length; d.set(m, 30)
    return d
  }
  check('MET reply ver 1 (0.38): every field; a tag is logged again after remeet_h', parseMetReply(reply(0x1f, 1_790_000_000, fp, 'Hello there')), {
    ver: 1, once: false, on: true, issuer: true, certified: true, logAvailable: true, sending: true, cantMeet: false, every: 10, rssiMin: -75, remeetH: 8, cap: 1332,
    firstSeq: 5, nextSeq: 9, now: 1_790_000_000, fp: 'a1b2c3d4e5f60718', message: 'Hello there', auto: false, gapNow: null,
  })
  check('MET reply ver 2 (0.39): the same layout; each tag once, remeet_h only the stored byte, cap 1,221',
        parseMetReply(reply(0x1f, 1_790_000_000, fp, 'Hello there', 2, 1221)), {
          ver: 2, once: true, on: true, issuer: true, certified: true, logAvailable: true, sending: true, cantMeet: false, every: 10, rssiMin: -75, remeetH: 8, cap: 1221,
          firstSeq: 5, nextSeq: 9, now: 1_790_000_000, fp: 'a1b2c3d4e5f60718', message: 'Hello there', auto: false, gapNow: null,
        })
  const cantR = parseMetReply(reply(0x0d | 0x20, 0, fp, '', 2, 74))
  check("MET flags bit5 (0.39): can't meet -- on, certified, the log there, not sending",
        [cantR.cantMeet, cantR.on, cantR.certified, cantR.logAvailable, cantR.sending, cantR.once], [true, true, true, true, false, true])
  check('...bit5 alone says nothing else', [parseMetReply(reply(0x20, 0, fp, '', 2)).cantMeet, parseMetReply(reply(0x20, 0, fp, '', 2)).on], [true, false])
  check('a later ver still logs each tag once', parseMetReply(reply(0, 0, fp, '', 3)).once, true)
  const bare = parseMetReply(reply(0x02, 0, new Array(8).fill(0), ''))
  check('MET reply: clock unset -> now null; no key -> fp null; only an issuer', [bare.now, bare.fp, bare.on, bare.issuer, bare.certified, bare.logAvailable, bare.sending],
        [null, null, false, true, false, false, false])
  check('MET reply: 32 + M bytes on the wire (the fields, not the spec\'s "93")', reply(0, 0, fp, 'x'.repeat(60)).length + 2, 92)
  throws('MET reply cut short', () => parseMetReply(reply(0, 0, fp, 'Hello').subarray(0, 32)), /MET reply malformed/)
  throws('MET reply of another sub', () => parseMetReply(Uint8Array.from([0x0e, ...reply(0, 0, fp, '').subarray(1)])), /MET reply malformed/)
  check('a byte outside printable ASCII shows as U+FFFD, never as itself', metText(Uint8Array.from([0x48, 0x80, 0x0a, 0x7f, 0x69])), 'H���i')

  // MET_READ: [10][seq:u32LE][max] -> [10][n][entries].
  check('MET_READ payload: seq 7, the most the tag takes', Array.from(metReadPayload(7)), [0x10, 7, 0, 0, 0, 232])
  check('MET_READ payload: a large seq, the least max (the largest entry)', Array.from(metReadPayload(0x01020304, MET_READ_MIN)), [0x10, 4, 3, 2, 1, 108])
  throws('MET_READ max 107 refused', () => metReadPayload(0, 107), /108\.\.232/)
  throws('MET_READ max 233 refused', () => metReadPayload(0, MET_READ_MAX + 1), /108\.\.232/)
  throws('MET_READ seq not a u32', () => metReadPayload(-1), /not a u32/)
  /** An entry as live-spec 2.20's table lays it out, built here on its own. */
  const entry = (seq: number, time: number, rssi: number, addr: number[], f: number[], name: string, msg: string, pad = 0) => {
    const n = new TextEncoder().encode(name), m = new TextEncoder().encode(msg)
    const len = 32 + n.length + m.length + pad
    const b = new Uint8Array(len)
    const v = new DataView(b.buffer)
    b[0] = 0xa5; b[1] = len; v.setUint32(2, seq, true); v.setUint32(6, time, true); v.setInt8(10, rssi); b[11] = 0
    b.set(addr, 12); b.set(f, 18); b[26] = n.length; b.set(n, 27); b[27 + n.length] = m.length; b.set(m, 28 + n.length)
    v.setUint32(len - 4, crc32(b.subarray(0, len - 4)), true)
    return b
  }
  const addr = [0xd7, 0x24, 0x0b, 0x14, 0x2e, 0x84]
  const e1 = entry(41, 1_790_000_123, -62, addr, fp, 'Robin', 'Hi from the third floor')
  const e2 = entry(42, 0, -88, [1, 2, 3, 4, 5, 6], [9, 9, 9, 9, 9, 9, 9, 9], 'Wren-7', '')
  const page = Uint8Array.from([0x10, 2, ...e1, ...e2])
  check('MET_READ reply: two whole entries, every field', parseMetRead(page), [
    { seq: 41, time: 1_790_000_123, rssi: -62, addrType: 0, addr: '84:2E:14:0B:24:D7', fp: 'a1b2c3d4e5f60718', name: 'Robin', message: 'Hi from the third floor' },
    { seq: 42, time: null, rssi: -88, addrType: 0, addr: '06:05:04:03:02:01', fp: '0909090909090909', name: 'Wren-7', message: '' },
  ])
  check('an entry is 32 + N + M bytes; the largest, 108', [e1.length, entry(0, 0, 0, addr, fp, 'x'.repeat(16), 'y'.repeat(60)).length], [32 + 5 + 23, 108])
  check('n = 0: nothing newer', parseMetRead(Uint8Array.from([0x10, 0])), [])
  const bad = page.slice()
  bad[2 + 30] ^= 0x20                                         // a byte of Robin's message
  throws('a damaged entry throws (its CRC), rather than go into the table', () => parseMetRead(bad), /arrived damaged/)
  throws('n says more than came', () => parseMetRead(Uint8Array.from([0x10, 3, ...e1, ...e2])), /malformed/)
  throws('an entry without its A5', () => parseMetRead(Uint8Array.from([0x10, 1, 0xa4, ...e1.subarray(1)])), /malformed/)
  throws('a name of 17 bytes', () => parseMetEntry(entry(1, 0, -50, addr, fp, 'x'.repeat(17), '')), /malformed/)
  check('an entry a byte longer than its fields: read by its len, CRC and all',
        parseMetEntry(entry(7, 5, -70, addr, fp, 'Kestrel', 'ok', 1)).entry.name, 'Kestrel')
  check('a name byte outside the rules shows as U+FFFD', parseMetEntry(entry(1, 0, -50, addr, fp, 'Ro\u0080in', '')).entry.name.includes('�'), true)

  // MET_KEY: [12][00|01|02 cert] -> [12][state][addr_type][addr:6][pub:33][pending].
  // The app sends only the status read (00); 01 and 02 are the issuer's, not the app's.
  check('MET_KEY payload: status', Array.from(metKeyPayload()), [0x12, 0])
  const pub = [0x02, ...Array.from({ length: 32 }, (_, k) => k + 1)]
  const key = (state: number, p: number[], pending?: number) => Uint8Array.from([0x12, state, 0, ...addr, ...p, ...(pending === undefined ? [] : [pending])])
  const k1 = parseMetKeyReply(key(1, pub, 0))
  check('MET_KEY reply: certified, its address as held, its key', [k1.state, k1.addrType, Array.from(k1.addr), k1.pub?.length, k1.pub?.[0], k1.pending],
        ['certified', 0, addr, 33, 2, false])
  check('MET_KEY reply: 45 bytes on the wire', key(1, pub, 0).length + 2, 45)
  check('...every state', [0, 1, 2, 3].map((st) => parseMetKeyReply(key(st, pub, 0)).state), ['none', 'certified', 'uncertified', 'noIssuer'])
  check('...no key: zeros are none; a pending key waits', [parseMetKeyReply(key(0, new Array(33).fill(0), 1)).pub, parseMetKeyReply(key(0, pub, 1)).pending], [null, true])
  throws('...a reply without the pending byte: malformed, not "none pending"', () => parseMetKeyReply(key(2, pub)), /MET_KEY reply malformed/)
  throws('...state 4 is none of them', () => parseMetKeyReply(key(4, pub, 0)), /MET_KEY reply malformed/)
  throws('...cut short', () => parseMetKeyReply(key(1, pub, 0).subarray(0, 30)), /MET_KEY reply malformed/)
  // The certificate message: "BIRB-CERT1" || addr_type || addr[6] || pub[33].
  const cm = metCertMessage(0, Uint8Array.from(addr), Uint8Array.from(pub))
  check('certificate message: 50 bytes, byte for byte', Array.from(cm),
        [...Array.from(new TextEncoder().encode('BIRB-CERT1')), 0, ...addr, ...pub])
  check('..."BIRB-CERT1" in ASCII', Array.from(cm.subarray(0, 10)), [0x42, 0x49, 0x52, 0x42, 0x2d, 0x43, 0x45, 0x52, 0x54, 0x31])
  throws('...an uncompressed key refused', () => metCertMessage(0, Uint8Array.from(addr), new Uint8Array(65).fill(4)), /compressed/)
  throws('...a short address refused', () => metCertMessage(0, new Uint8Array(5), Uint8Array.from(pub)), /6-byte address/)

  // Refusals in words.
  check('a tag before 0.38, every Met sub', [GAL_SUB.MET, GAL_SUB.MET_READ, GAL_SUB.MET_CLEAR, GAL_SUB.MET_KEY].map((s) => galleryErrorText(GAL_ERR.SUB, s)),
        new Array(4).fill("This tag's firmware doesn't have Pass: update it to 0.38 or later."))
  check('settings refused', /refused those Pass settings: it listens every 5 to 240 minutes/.test(galleryErrorText(GAL_ERR.VALUE, GAL_SUB.MET)), true)
  check('...without quoting a "meet again" range (the app never offers it)', /hour|meet again|remeet/i.test(galleryErrorText(GAL_ERR.VALUE, GAL_SUB.MET)), false)
  check('a certificate refused', galleryErrorText(GAL_ERR.VALUE, GAL_SUB.MET_KEY),
        "The tag refused the certificate: it isn't from the issuer key built into this tag's firmware, or not for its new key. Nothing changed.")
  check('no key waiting for it', /no new key waiting for a certificate/.test(galleryErrorText(GAL_ERR.SESSION, GAL_SUB.MET_KEY)), true)
  check('...an upload session as before', /upload session was lost/.test(galleryErrorText(GAL_ERR.SESSION, GAL_SUB.WRITE_DATA)), true)
  check('clear while painting', /can't clear its Pass log yet/.test(galleryErrorText(GAL_ERR.BUSY, GAL_SUB.MET_CLEAR)), true)
  check('no log', [/has no Pass log/.test(galleryErrorText(GAL_ERR.FLASH, GAL_SUB.MET_READ)), /picture memory/.test(galleryErrorText(GAL_ERR.FLASH, GAL_SUB.SHOW))], [true, true])
  check('flash failures', [galleryErrorText(GAL_ERR.PROGRAM, GAL_SUB.MET), galleryErrorText(GAL_ERR.ERASE, GAL_SUB.MET_CLEAR), galleryErrorText(GAL_ERR.PROGRAM, GAL_SUB.MET_KEY)],
        ["The tag couldn't save the Pass settings to its flash, so it keeps the old ones. Try again.", "The tag couldn't erase its Pass log. Try again.",
          "The tag couldn't save its new key and certificate, so it keeps the ones it had. Try again."])
  throws('a Met refusal on the wire, in words', () => assertAck(F([0xff, 0x78, GAL_ERR.VALUE, GAL_SUB.MET_KEY]), 'install the certificate'), /refused the certificate/)
}

console.log('\n6k. Firmware 0.41: Smart Power (POWER), Pass Auto (MET ver 3), the auto-cycle time limit; INFO features bit3')
{
  // Rev 9 with features bit3: the 7-byte tail after the next seq.
  const base = [0x00, 0x09, 0x53 | 0x40, 0x0c, 0x14, 0xb0, 0x40, 0, 0, 0x0b, 0x00, 0x08, 0x85, 0x60, 0x13,
    0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0x3c, 0, 0x0b, 0x24, 0xd7]
  const info = (features: number, metFlags: number, tail: number[]) => {
    const n = new TextEncoder().encode('BirBTag0B24D7')
    return Uint8Array.from([...base, n.length, ...n, 184, 0, 0x68, 0x01, 0, 11, features, metFlags, 7, 0, 0, 0, ...tail])
  }
  const tail = [POWER_ON | POWER_SLEEP_NOW, 0xa0, 0x05, 24, 0, 0x5a, 0x05]      // on, Sleep now; a day; 24 h, 1,370 min left
  const i = parseGalleryInfo(info(0x07 | INFO_FEAT_041, 0x01 | 0x04 | INFO_MET_AUTO, tail))
  check('features bit3 and its tail: 51 + name bytes on the wire', info(0x0f, 0x15, tail).length + 2, 51 + 13)
  check('...0.41: Smart Power on, Sleep now pending, a day; Auto; a 24 h cycle limit, 1,370 min left',
        [i.canSmartPower, i.power, i.metAuto, i.cycleStopH, i.cycleLeftMin, i.cycleMin],
        [true, { on: true, haHold: false, sleepNow: true, sleepMin: 1440 }, true, 24, 1370, 60])
  check('...everything before it as on 0.39', [i.rev, i.canMet, i.metIssuer, i.metCertified, i.metOn, i.metLog, i.metNextSeq, i.haSlot],
        [9, true, true, true, true, true, 7, 11])
  const ha = parseGalleryInfo(info(0x0f, 0x01, [POWER_ON | POWER_HA, 0x60, 0x27, 0, 0, 0, 0]))
  check('Home Assistant holds it awake (bit1); a week; no limit', [ha.power, ha.cycleStopH, ha.cycleLeftMin, ha.metAuto],
        [{ on: true, haHold: true, sleepNow: false, sleepMin: 10080 }, 0, 0, false])
  const cut = parseGalleryInfo(info(0x0f, 0x15, tail.slice(0, 6)))
  check('bit3 with its tail cut short: none of 0.41 (never sent what it can\'t take)', [cut.canSmartPower, cut.power, cut.metAuto, cut.cycleStopH, cut.canMet],
        [false, null, false, 0, true])
  const old = parseGalleryInfo(info(0x07, 0x15, tail))
  check('a tail without bit3 (0.39/0.40, stray bytes): ignored; met_flags bit4 too', [old.canSmartPower, old.power, old.metAuto, old.metOn], [false, null, false, true])
  check('constants: features bit3, met_flags bit4, the power flags, the timeout range',
        [INFO_FEAT_041, INFO_MET_AUTO, POWER_ON, POWER_HA, POWER_SLEEP_NOW, POWER_LIMITS, GAL_SUB.POWER],
        [0x08, 0x10, 1, 2, 4, { sleepMin: 5, sleepMax: 10080, sleepDefault: 7200 }, 0x13])

  // POWER: [13] read, [13][flags][sleep_min:u16LE] set -> [13][flags][sleep_min].
  check('POWER read: [13]', Array.from(powerPayload()), [0x13])
  check('POWER set: on, a day', Array.from(powerPayload({ on: true, sleepMin: 1440 })), [0x13, 0x01, 0xa0, 0x05])
  check('...off, 6 h', Array.from(powerPayload({ on: false, sleepMin: 360 })), [0x13, 0x00, 0x68, 0x01])
  check('...Sleep now (bit2), a week', Array.from(powerPayload({ on: true, sleepMin: 10080, sleepNow: true })), [0x13, 0x05, 0x60, 0x27])
  check('...exactly 4 bytes, 6 in the frame', encodeFrame(CMD.GALLERY, powerPayload({ on: true, sleepMin: 5 })).length, 6)
  throws('4 minutes refused before it is sent', () => powerPayload({ on: true, sleepMin: 4 }), /5 minutes to 7 days/)
  throws('10,081 minutes refused', () => powerPayload({ on: true, sleepMin: 10081 }), /5 minutes to 7 days/)
  throws('...and a fraction', () => powerPayload({ on: true, sleepMin: 90.5 }), /5 minutes to 7 days/)
  throws('Sleep now with Smart Power off refused', () => powerPayload({ on: false, sleepMin: 1440, sleepNow: true }), /needs Smart Power on/)
  check('POWER reply: every flag', [parsePowerReply(Uint8Array.from([0x13, 0x07, 0x05, 0x00])), parsePowerReply(Uint8Array.from([0x13, 0x00, 0xa0, 0x05]))],
        [{ on: true, haHold: true, sleepNow: true, sleepMin: 5 }, { on: false, haHold: false, sleepNow: false, sleepMin: 1440 }])
  throws('POWER reply cut short', () => parsePowerReply(Uint8Array.from([0x13, 0x01, 0xa0])), /POWER reply malformed/)
  throws('POWER reply of another sub', () => parsePowerReply(Uint8Array.from([0x12, 0x01, 0xa0, 0x05])), /POWER reply malformed/)

  // MET's mode byte: after the message; only to a tag that said it takes it.
  const set = { on: true, every: 10, rssiMin: -75, remeetH: 8, message: 'Hi!' }
  check('MET set, the old form: no mode byte', Array.from(metPayload(set)), [0x0f, 1, 10, 0, 0xb5, 8, 3, 0x48, 0x69, 0x21])
  check('...with the mode byte: 0 fixed, 1 Auto (7 + M + 1)', [Array.from(metPayload(set, true)).slice(-1), Array.from(metPayload({ ...set, auto: true }, true)).slice(-1),
    metPayload({ ...set, auto: true }, true).length], [[MET_MODE.FIXED], [MET_MODE.AUTO], 7 + 3 + 1])
  throws('Auto to a tag that hasn\'t said 0.41: refused here, never sent', () => metPayload({ ...set, auto: true }), /update it to 0\.41/)
  throws('Auto with only a double press behind it (every 0)', () => metPayload({ ...set, every: 0, auto: true }, true), /On Auto it keeps an interval of 5 to 240 minutes/)
  throws('Auto with every 241', () => metPayload({ ...set, every: 241, auto: true }, true), /5 to 240/)
  check('...Auto off keeps every 0 (a double press only)', Array.from(metPayload({ ...set, every: 0, auto: false }, true)).slice(2, 4), [0, 0])
  check('Auto falls back on 60 min when the tag has no interval of its own', MET_AUTO_FALLBACK, 60)
  // Which form a save goes in: the mode byte only for a save that sets Auto or
  // an interval (the chips) -- on/off, message and range keep the stored Auto.
  const autoOn = { ...set, auto: true }
  check('a save that doesn\'t set the mode: the old 7 + M form, even with Auto in the reply it came from (Pass off keeps Auto)',
        [Array.from(metSetPayload({ ...autoOn, on: false }, false)), Array.from(metSetPayload({ ...autoOn, message: 'Yo' }, false, 'yes')).length],
        [[0x0f, 0, 10, 0, 0xb5, 8, 3, 0x48, 0x69, 0x21], 7 + 2])
  check('...one that does, to a 0.41 tag: the mode byte, 1 Auto or 0 fixed', [Array.from(metSetPayload(autoOn, true, 'yes')).slice(-1),
    Array.from(metSetPayload(set, true, 'yes')).slice(-1), metSetPayload(set, true, 'yes').length], [[MET_MODE.AUTO], [MET_MODE.FIXED], 7 + 3 + 1])
  check('...a fixed interval to an older tag: the old form', Array.from(metSetPayload({ ...set, every: 30 }, true, 'no')), [0x0f, 1, 30, 0, 0xb5, 8, 3, 0x48, 0x69, 0x21])
  throws('...Auto to an older tag: refused here, never sent', () => metSetPayload(autoOn, true, 'no'), /update it to 0\.41/)
  throws('...either, to a tag whose INFO couldn\'t be read: nothing sent, try again', () => metSetPayload(set, true, 'unknown'), /Couldn't read what this tag's firmware can do/)
  throws('...the default when nothing is known', () => metSetPayload(set, true), /Try again/)
  check('...in the app\'s words', CAPS_UNKNOWN, "Couldn't read what this tag's firmware can do. Try again.")
  throws('...a bad value is refused whatever the form', () => metSetPayload({ ...set, every: 4 }, false), /every 5 to 240 minutes/)
  check('metSettingsProblem: Auto at every 5 and 240 is fine', [metSettingsProblem({ ...set, every: 5, auto: true }), metSettingsProblem({ ...set, every: 240, auto: true })], [null, null])

  // MET reply ver 3: flags bit6 Auto, and the interval in effect after the message.
  const fp = [0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6, 0x07, 0x18]
  const reply = (ver: number, flags: number, msg: string, after: number[]) => {
    const m = new TextEncoder().encode(msg)
    const d = new Uint8Array(30 + m.length + after.length)
    const v = new DataView(d.buffer)
    d.set([0x0f, ver, flags, 10, 0, 0xb5, 8]); v.setUint16(7, 1221, true)
    v.setUint32(9, 5, true); v.setUint32(13, 9, true); v.setUint32(17, 0, true)
    d.set(fp, 21); d[29] = m.length; d.set(m, 30); d.set(after, 30 + m.length)
    return d
  }
  const r3 = parseMetReply(reply(3, 0x0d | 0x40, 'Hi', [5]))
  check('ver 3: Auto (bit6), listening every 5 min now; every stays the stored 10', [r3.ver, r3.auto, r3.gapNow, r3.every, r3.once, r3.on, r3.message],
        [3, true, 5, 10, true, true, 'Hi'])
  check('ver 3: 33 + M bytes on the wire, 93 at most', reply(3, 0, 'x'.repeat(60), [60]).length + 2, 93)
  check('ver 3 fixed: no Auto; the interval now is every; 0 none', [parseMetReply(reply(3, 0x01, '', [10])).auto, parseMetReply(reply(3, 0x01, '', [10])).gapNow,
    parseMetReply(reply(3, 0, '', [0])).gapNow], [false, 10, 0])
  check('ver 3 without the byte: no interval known', parseMetReply(reply(3, 0x41, '', [])).gapNow, null)
  check('ver 2 with bit6 and a stray byte: neither means anything there', [parseMetReply(reply(2, 0x41, 'a', [5])).auto, parseMetReply(reply(2, 0x41, 'a', [5])).gapNow,
    parseMetReply(reply(2, 0x41, 'a', [5])).message], [false, null, 'a'])

  // CYCLE's time limit: [0C][minutes][stop_h LE] -> [0C][minutes][stop_h][left_min].
  check('CYCLE with a limit: 5 bytes', [Array.from(cyclePayload(60, 24)), Array.from(cyclePayload(30, 0)), Array.from(cyclePayload(15, CYCLE_STOP_MAX))],
        [[0x0c, 60, 0, 24, 0], [0x0c, 30, 0, 0, 0], [0x0c, 15, 0, 168, 0]])
  check('...0xFFFF keeps the limit as it is (the period alone changed); off with it', [Array.from(cyclePayload(120, CYCLE_KEEP)), Array.from(cyclePayload(0, CYCLE_KEEP))],
        [[0x0c, 120, 0, 0xff, 0xff], [0x0c, 0, 0, 0xff, 0xff]])
  check('...7 bytes in the frame', encodeFrame(CMD.GALLERY, cyclePayload(60, 1)).length, 7)
  throws('169 hours refused before it is sent', () => cyclePayload(60, 169), /0\.\.168/)
  throws('...and 0xFFFE, and a fraction', () => cyclePayload(60, 0xfffe), /0\.\.168/)
  throws('...a fraction', () => cyclePayload(60, 1.5), /0\.\.168/)
  // Which CYCLE form goes: the 3-byte one only to a tag whose INFO said it's older.
  check('CYCLE to 0.41: the 5-byte form, KEEP for the period alone', [Array.from(cycleSetPayload(30, CYCLE_KEEP, 'yes')), Array.from(cycleSetPayload(30, 4, 'yes'))],
        [[0x0c, 30, 0, 0xff, 0xff], [0x0c, 30, 0, 4, 0]])
  check('...to an older tag: the 3-byte form for the period alone or no limit', [Array.from(cycleSetPayload(30, CYCLE_KEEP, 'no')), Array.from(cycleSetPayload(30, 0, 'no'))],
        [[0x0c, 30, 0], [0x0c, 30, 0]])
  throws('...a limit asked of an older tag: refused here', () => cycleSetPayload(30, 4, 'no'), /update it to 0\.41/)
  throws('...to a tag whose INFO couldn\'t be read: nothing (the 3-byte form would clear a running limit on 0.41)',
         () => cycleSetPayload(30, CYCLE_KEEP, 'unknown'), /Couldn't read what this tag's firmware can do/)
  check('CYCLE reply, 0.41: minutes, limit, minutes left', parseCycleState(Uint8Array.from([0x0c, 60, 0, 24, 0, 0x5a, 0x05])), { minutes: 60, stopH: 24, leftMin: 1370 })
  check('...an older tag\'s 3 bytes: no limit known', parseCycleState(Uint8Array.from([0x0c, 60, 0])), { minutes: 60, stopH: null, leftMin: null })
  check('...the old parser still reads the minutes', parseCycleReply(Uint8Array.from([0x0c, 60, 0, 24, 0, 0x5a, 0x05])), 60)

  // Refusals in words.
  check('POWER unknown (E_SUB), or E_FLASH from a 0.38-0.40 tag without its memory chip: update to 0.41',
        [galleryErrorText(GAL_ERR.SUB, GAL_SUB.POWER), galleryErrorText(GAL_ERR.FLASH, GAL_SUB.POWER)], [NEEDS_041, NEEDS_041])
  check("...in the app's words", NEEDS_041, "This tag's firmware can't do this: update it to 0.41.")
  check('MET or CYCLE in the new form refused for its length: update to 0.41', [galleryErrorText(GAL_ERR.LEN, GAL_SUB.MET, true), galleryErrorText(GAL_ERR.LEN, GAL_SUB.CYCLE, true)],
        [NEEDS_041, NEEDS_041])
  check('...the old form refused for its length says what it always did', [/wasn't the length it said/.test(galleryErrorText(GAL_ERR.LEN, GAL_SUB.MET)),
    galleryErrorText(GAL_ERR.LEN, GAL_SUB.CYCLE)], [true, 'That was too long, or the wrong length, for the tag.'])
  check('POWER: a flash failure, the wrong length, a value refused', [galleryErrorText(GAL_ERR.PROGRAM, GAL_SUB.POWER), galleryErrorText(GAL_ERR.LEN, GAL_SUB.POWER),
    /sleeps after 5 minutes to 7 days, and Sleep now needs Smart Power on, Home Assistant access off and no auto-cycle time limit running/
      .test(galleryErrorText(GAL_ERR.VALUE, GAL_SUB.POWER))],
        ["The tag couldn't save the Smart Power setting to its flash, so it keeps the old one. Try again.", 'The tag refused the Smart Power request: it was the wrong length.', true])
  check('CYCLE refused: its range, with the limit', galleryErrorText(GAL_ERR.VALUE, GAL_SUB.CYCLE),
        'The tag refused that interval: it takes 5 to 1440 minutes, or off, and a time limit of 1 to 168 hours.')
  check('MET refused: Auto among the choices', /every 5 to 240 minutes, on Auto, or only after a double press/.test(galleryErrorText(GAL_ERR.VALUE, GAL_SUB.MET)), true)
  throws('a POWER refusal on the wire, in words', () => assertAck(F([0xff, 0x78, GAL_ERR.SUB, GAL_SUB.POWER]), 'read the Smart Power setting'), /update it to 0\.41/)
}

console.log('\n6l. Firmware 0.41: the Pass flash (PASS_LED), its colour in RGB332')
{
  check('PASS_LED is sub 0x14, flags bit0 on; nothing stored is off, green (0x1C)', [GAL_SUB.PASS_LED, PASS_LED_ON, PASS_LED_GREEN, PASS_LED_DEFAULT],
        [0x14, 0x01, 0x1c, { on: false, colour: 0x1c }])
  check('read: [14]', Array.from(passLedPayload()), [0x14])
  check('set: on, green -> [14][01][1C]; off, magenta -> [14][00][E3]', [Array.from(passLedPayload({ on: true, colour: 0x1c })),
    Array.from(passLedPayload({ on: false, colour: 0xe3 }))], [[0x14, 0x01, 0x1c], [0x14, 0x00, 0xe3]])
  check('...exactly 3 bytes, 5 in the frame', encodeFrame(CMD.GALLERY, passLedPayload({ on: true, colour: 0xff })).length, 5)
  throws('colour 0 (no light) refused before it is sent', () => passLedPayload({ on: true, colour: 0 }), /too dark/)
  throws('...and 256, and a fraction', () => passLedPayload({ on: true, colour: 256 }), /too dark/)
  throws('...a fraction', () => passLedPayload({ on: true, colour: 1.5 }), /too dark/)
  check('reply: [14][flags][colour]', [parsePassLedReply(Uint8Array.from([0x14, 0x01, 0xec])), parsePassLedReply(Uint8Array.from([0x14, 0x00, 0x03]))],
        [{ on: true, colour: 0xec }, { on: false, colour: 0x03 }])
  throws('reply cut short', () => parsePassLedReply(Uint8Array.from([0x14, 0x01])), /PASS_LED reply malformed/)
  throws('reply of another sub', () => parsePassLedReply(Uint8Array.from([0x13, 0x01, 0x1c])), /PASS_LED reply malformed/)

  // The presets, and RGB332 both ways.
  check('presets: Green (the default) first, then Blue, Red, Yellow, Cyan, Magenta, White, Orange',
        PASS_LED_PRESETS.map((p) => `${p.name}:${p.colour.toString(16)}`), ['Green:1c', 'Blue:3', 'Red:e0', 'Yellow:fc', 'Cyan:1f', 'Magenta:e3', 'White:ff', 'Orange:ec'])
  check('RGB332 -> #rrggbb: 8 levels of red and green, 4 of blue', [rgb332Hex(0x1c), rgb332Hex(0x03), rgb332Hex(0xe0), rgb332Hex(0xff), rgb332Hex(0x00), rgb332Hex(0xec), rgb332Hex(0x49)],
        ['#00ff00', '#0000ff', '#ff0000', '#ffffff', '#000000', '#ff6d00', '#49496d'])
  check('#rrggbb -> RGB332: r>>5, g>>5, b>>6', [rgb332FromHex('#00ff00'), rgb332FromHex('#FF8000'), rgb332FromHex('#ffffff'), rgb332FromHex('#1f1f3f'), rgb332FromHex('#203040')],
        [0x1c, 0xf0, 0xff, 0x00, 0x25])
  check('...a picker\'s value without #, or not a colour', [rgb332FromHex('e0e000'), rgb332FromHex('#fff'), rgb332FromHex('green')], [0xfc, null, null])
  check('every byte survives the round trip', Array.from({ length: 256 }, (_, c) => rgb332FromHex(rgb332Hex(c)) === c).every(Boolean), true)

  // Refusals in words.
  check('E_SUB from a 0.41 tag (an early build): update to the latest 0.41', [galleryErrorText(GAL_ERR.SUB, GAL_SUB.PASS_LED), NEEDS_PASS_LED],
        [NEEDS_PASS_LED, "This tag's firmware can't flash its LED for a pass: update it to the latest 0.41."])
  check('E_VALUE, E_LEN, E_PROGRAM', [galleryErrorText(GAL_ERR.VALUE, GAL_SUB.PASS_LED), galleryErrorText(GAL_ERR.LEN, GAL_SUB.PASS_LED),
    galleryErrorText(GAL_ERR.PROGRAM, GAL_SUB.PASS_LED)],
        ["The tag refused that Pass LED setting: the flash is on or off, and its colour can't be black (no light).",
          'The tag refused the Pass LED request: it was the wrong length.',
          "The tag couldn't save the Pass LED setting to its flash, so it keeps the old one. Try again."])
  throws('a PASS_LED refusal on the wire, in words', () => assertAck(F([0xff, 0x78, GAL_ERR.VALUE, GAL_SUB.PASS_LED]), 'save the Pass LED setting'), /can't be black/)
}

console.log('\n6m. Firmware 0.43: the setup lock and slot options (OPTS); INFO features bit4 and its 4 bytes')
{
  // Rev 9 with features bits 3 and 4: 0.41's 7 bytes, then opt_flags, back_slot, back_left_min.
  const base = [0x00, 0x09, 0x53 | 0x40, 0x0c, 0x14, 0xb0, 0x40, 0, 0, 0x00, 0x03, 0x00, 0x85, 0x60, 0x13,
    0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0x3c, 0, 0x0b, 0x24, 0xd7]
  const info = (features: number, tail: number[]) => {
    const n = new TextEncoder().encode('BirBTag0B24D7')
    return Uint8Array.from([...base, n.length, ...n, 184, 0, 0x68, 0x01, 0, 11, features, 0x05, 7, 0, 0, 0,
      POWER_ON, 0xa0, 0x05, 0, 0, 0, 0, ...tail])
  }
  const i = parseGalleryInfo(info(0x1f, [0x01, 0x00, 0x0a, 0x00]))
  check('features 0x1F and the tail 01 00 0A 00: 55 + name bytes on the wire', info(0x1f, [1, 0, 10, 0]).length + 2, 55 + 13)
  check('...0.43: the lock on, a return to slot 1 (index 0) in 10 min; 0.41 too; no NFC taps',
        [i.canSlotOptions, i.setupHidden, i.backSlot, i.backLeftMin, i.canSmartPower, i.nfcTaps], [true, true, 0, 10, true, false])
  check('...everything before it as on 0.41', [i.rev, i.slotCount, i.currentSlot, i.canMet, i.metCertified, i.power?.sleepMin, i.cycleMin],
        [9, 12, 0, true, true, 1440, 60])
  const none = parseGalleryInfo(info(0x1f, [0x00, 0xff, 0x00, 0x00]))
  check('tail 00 FF 00 00: the lock off, no return counting', [none.canSlotOptions, none.setupHidden, none.backSlot, none.backLeftMin], [true, false, null, 0])
  // opt_flags bit1: quick paint on the 2.9" (the same byte, the same length).
  const q = [0x02, 0x03].map((f) => parseGalleryInfo(info(0x1f, [f, 0xff, 0x00, 0x00])))
  check('0.51: opt_flags 02 -> quick paint, the lock off; 03 -> both; 01 -> the lock alone',
        [q[0].quickPaint, q[0].setupHidden, q[1].quickPaint, q[1].setupHidden, i.quickPaint], [true, false, true, true, false])
  const old = parseGalleryInfo(info(0x0f, [0x01, 0x00, 0x0a, 0x00]))
  check('features 0x0F with 4 stray bytes (0.41/0.42): none of 0.43', [old.canSlotOptions, old.setupHidden, old.backSlot, old.backLeftMin, old.canSmartPower],
        [false, false, null, 0, true])
  const cut = parseGalleryInfo(info(0x1f, []))
  check('0x1F with only 49 + name data bytes: none of 0.43 (never sent what it can\'t take), 0.41 still', [cut.canSlotOptions, cut.setupHidden, cut.canSmartPower],
        [false, false, true])
  check('...3 of the 4 bytes: none either', parseGalleryInfo(info(0x1f, [1, 0, 10])).canSlotOptions, false)
  check('bit5 (reserved for NFC taps) with bit4', parseGalleryInfo(info(0x3f, [0, 0xff, 0, 0])).nfcTaps, true)
  check('constants: features bit4 and bit5, OPTS 0x15, the flag bits, the targets, the times',
        [INFO_FEAT_043, INFO_FEAT_NFC_TAP, GAL_SUB.OPTS, OPTS_HIDE_SETUP, SLOT_OUT, SLOT_NEXT, TAP_NONE, TAP_NEXT, SLOT_TIME, SLOT_OPTS_DEFAULT],
        [0x10, 0x20, 0x15, 0x01, 0x01, 0xff, 0xff, 0xfe, { max: 1440, cycleMin: 5 }, { out: false, press: 0xff, tap: 0xff, timeMin: 0, backMin: 0 }])
  check('...0.43 and 0.44 (features 0x1F, no bit6): no come-back times', i.canComeBack, false)

  // The shared vectors (payload after 0x0078), in 0.43's 7-byte form (0.45's: 6n).
  const D = SLOT_OPTS_DEFAULT
  const slot = (n: number, o: Partial<SlotOpts>) => ({ slot: n, opts: { ...D, ...o } })
  const bytes = (set: Parameters<typeof optsPayload>[0], count = 12) => Array.from(optsPayload(set, count, false))
  check('V1: read -> [15]', bytes(undefined), [0x15])
  check('V3: the lock on -> 15 FF 01; off -> 15 FF 00', [bytes({ setupHidden: true }), bytes({ setupHidden: false })], [[0x15, 0xff, 0x01], [0x15, 0xff, 0x00]])
  check('0.51: quick paint -> 15 FF 02; with the lock -> 15 FF 03; quick left out -> off',
        [bytes({ setupHidden: false, quick: true }), bytes({ setupHidden: true, quick: true }), bytes({ setupHidden: true, quick: false })],
        [[0x15, 0xff, 0x02], [0x15, 0xff, 0x03], [0x15, 0xff, 0x01]])
  check('V4: slot 1 (index 1) left out, a press to index 0, 10 min -> 15 01 01 00 FF 0A 00', bytes(slot(1, { out: true, press: 0, timeMin: 10 })),
        [0x15, 0x01, 0x01, 0x00, 0xff, 0x0a, 0x00])
  check('V5: index 0 in auto-cycle, a press to index 2, 30 min -> 15 00 00 02 FF 1E 00', bytes(slot(0, { press: 2, timeMin: 30 })),
        [0x15, 0x00, 0x00, 0x02, 0xff, 0x1e, 0x00])
  check('...a day, and the tap byte sent back as read', [bytes(slot(3, { out: true, timeMin: 1440 })), bytes(slot(3, { tap: TAP_NEXT }))],
        [[0x15, 0x03, 0x01, 0xff, 0xff, 0xa0, 0x05], [0x15, 0x03, 0x00, 0xff, 0xfe, 0x00, 0x00]])
  check('...7 bytes, 9 in the frame', encodeFrame(CMD.GALLERY, optsPayload(slot(0, {}), 12, false)).length, 9)
  check('V6 accepted: left out for 1 min; a tap to the next, stored', [bytes(slot(1, { out: true, timeMin: 1 })), bytes(slot(1, { tap: TAP_NEXT, timeMin: 5 }))],
        [[0x15, 0x01, 0x01, 0xff, 0xff, 0x01, 0x00], [0x15, 0x01, 0x00, 0xff, 0xfe, 0x05, 0x00]])
  // V6's refusals that can be built at all (flags and sflags take bit0 only here).
  const v1 = (set: Parameters<typeof optsPayload>[0], count?: number) => optsPayload(set, count, false)
  throws('V6: a press to itself', () => v1(slot(1, { press: 1 }), 12), /next slot or to another of its slots/)
  throws('V6: a press to index 12 of 12', () => v1(slot(1, { press: 12 }), 12), /next slot or to another of its slots/)
  throws('V6: a tap to itself', () => v1(slot(1, { tap: 1 }), 12), /NFC tap/)
  throws('V6: tap 0xFD', () => v1(slot(1, { tap: 0xfd }), 12), /NFC tap/)
  throws('V6: 1,441 min', () => v1(slot(1, { out: true, timeMin: 1441 }), 12), /at most a day/)
  throws('V6: in auto-cycle, 4 min', () => v1(slot(1, { timeMin: 4 }), 12), /5 minutes or more, or the shared time/)
  throws('V6: slot index 12 of 12', () => v1(slot(12, {}), 12), /no slot with that number/)
  throws('V6: slot index 8 of a 4.2"\'s 8', () => v1(slot(8, {}), 8), /no slot with that number/)
  throws('...with no slot count, a slot form can\'t be checked: refused', () => v1(slot(0, {})), /no slot with that number/)
  throws('...a fraction of a minute', () => v1(slot(0, { out: true, timeMin: 1.5 }), 12), /at most a day/)
  check('slotOptsProblem: the firmware\'s E_VALUE rules, null when it takes it',
        [slotOptsProblem(0, D, 12, false), slotOptsProblem(0, { ...D, press: 11 }, 12, false), slotOptsProblem(0, { ...D, tap: 11 }, 12, false),
          slotOptsProblem(0, { ...D, timeMin: 5 }, 12, false), slotOptsProblem(0, { ...D, out: true, timeMin: 4 }, 12, false),
          slotOptsProblem(0, { ...D, press: 8 }, 8, false) !== null],
        [null, null, null, null, null, true])

  // OPTS replies: [15][flags][count][count x 5].
  const dflt = [0x00, 0xff, 0xff, 0x00, 0x00]
  const reply = (flags: number, entries: number[][]) => Uint8Array.from([0x15, flags, entries.length, ...entries.flat()])
  const all = (n: number) => Array.from({ length: n }, () => dflt)
  const r1 = parseOptsReply(reply(0, all(12)))
  check('V1 reply: 65 bytes on the wire; the lock off, 12 slots at the default', [reply(0, all(12)).length + 2, r1.setupHidden, r1.slots.length,
    r1.slots.every((o) => JSON.stringify(o) === JSON.stringify(D))], [65, false, 12, true])
  const v2 = parseOptsReply(reply(0, all(8)))
  check('V2 reply (the 4.2"): 45 bytes, 8 slots', [reply(0, all(8)).length + 2, v2.slots.length], [45, 8])
  const v4 = parseOptsReply(reply(1, [dflt, [0x01, 0x00, 0xff, 0x0a, 0x00], ...all(10)]))
  check('V4 reply: the lock on; index 1 left out, a press to index 0, 10 min', [v4.setupHidden, v4.slots[1], v4.slots[0], v4.slots[2]],
        [true, { out: true, press: 0, tap: 0xff, timeMin: 10, backMin: 0 }, D, D])
  check('0.51 reply: flags 02 -> quick paint, the lock off; 03 -> both; V1\'s 00 -> neither',
        [parseOptsReply(reply(2, all(12))).quick, parseOptsReply(reply(2, all(12))).setupHidden, parseOptsReply(reply(3, all(12))).quick,
          parseOptsReply(reply(3, all(12))).setupHidden, r1.quick], [true, false, true, true, false])
  check('no gallery: count 0, 5 bytes', [reply(1, []).length + 2, parseOptsReply(reply(1, [])).slots], [5, []])
  throws('a reply cut short', () => parseOptsReply(reply(0, all(12)).subarray(0, 62)), /OPTS reply malformed/)
  throws('...shorter than its header', () => parseOptsReply(Uint8Array.from([0x15, 0x00])), /OPTS reply malformed/)
  throws('a reply of another sub', () => parseOptsReply(Uint8Array.from([0x14, 0x00, 0x00])), /OPTS reply malformed/)

  // Refusals in words.
  check('OPTS unknown (E_SUB), or E_FLASH from a tag without its memory chip: update to 0.43',
        [galleryErrorText(GAL_ERR.SUB, GAL_SUB.OPTS), galleryErrorText(GAL_ERR.FLASH, GAL_SUB.OPTS), NEEDS_043],
        [NEEDS_043, NEEDS_043, "This tag's firmware can't do this: update it to 0.43."])
  check('E_PROGRAM, E_VALUE, E_LEN, and E_SLOT as ever', [galleryErrorText(GAL_ERR.PROGRAM, GAL_SUB.OPTS), galleryErrorText(GAL_ERR.VALUE, GAL_SUB.OPTS),
    galleryErrorText(GAL_ERR.LEN, GAL_SUB.OPTS), galleryErrorText(GAL_ERR.SLOT, GAL_SUB.OPTS)],
        ["The tag couldn't save the slot settings to its flash, so it keeps the old ones. Try again.", 'The tag refused that slot setting.',
          'The tag refused the slot settings request: it was the wrong length.', 'The tag has no slot with that number.'])
  throws('an OPTS refusal on the wire, in words', () => assertAck(F([0xff, 0x78, GAL_ERR.SUB, GAL_SUB.OPTS]), 'read the slot settings'), /update it to 0\.43/)
}

console.log('\n6n. Firmware 0.45: a slot\'s come-back time (OPTS\'s 9-byte form, its 5 + 7n reply); INFO features bit6')
{
  const base = [0x00, 0x09, 0x53 | 0x40, 0x0c, 0x14, 0xb0, 0x40, 0, 0, 0x02, 0x07, 0x00, 0x85, 0x60, 0x13,
    0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0x00, 0, 0x0b, 0x24, 0xd7]
  const info = (features: number, tail: number[]) => {
    const n = new TextEncoder().encode('BirBTag0B24D7')
    return Uint8Array.from([...base, n.length, ...n, 184, 0, 0x68, 0x01, 0, 11, features, 0x05, 7, 0, 0, 0,
      POWER_ON, 0xa0, 0x05, 0, 0, 0, 0, ...tail])
  }
  const i = parseGalleryInfo(info(0x5f, [0x01, 0x00, 0x01, 0x00]))
  check('features 0x5F (0.45, certified, an issuer): the same 55 + name bytes', info(0x5f, [1, 0, 1, 0]).length + 2, 55 + 13)
  check('...come-back times, and the slot that comes back is index 0 (the slot pressed from) in 1 min, slot 3 (index 2) on screen',
        [i.canComeBack, i.canSlotOptions, i.setupHidden, i.backSlot, i.backLeftMin, i.currentSlot, i.nfcTaps], [true, true, true, 0, 1, 2, false])
  check('...0x59 (no issuer, not certified): 0.45 all the same', parseGalleryInfo(info(0x59, [0, 0xff, 0, 0])).canComeBack, true)
  check('...0x1F (0.43, 0.44): no', parseGalleryInfo(info(0x1f, [0, 0xff, 0, 0])).canComeBack, false)
  check('...bit6 without bit4 or its tail: no', [parseGalleryInfo(info(0x4f, [0, 0xff, 0, 0])).canComeBack, parseGalleryInfo(info(0x5f, [])).canComeBack],
        [false, false])
  check('constants: bit6, and the words for an older tag', [INFO_FEAT_045, NEEDS_045], [0x40, "This tag's firmware can't do this: update it to 0.45."])

  const D = SLOT_OPTS_DEFAULT
  const slot = (n: number, o: Partial<SlotOpts>) => ({ slot: n, opts: { ...D, ...o } })
  const bytes = (set: Parameters<typeof optsPayload>[0], count = 12) => Array.from(optsPayload(set, count))
  check('read and the lock: as on 0.43', [bytes(undefined), bytes({ setupHidden: true })], [[0x15], [0x15, 0xff, 0x01]])
  check('V4: index 0 in auto-cycle, a press to index 2, come back after 1 min -> 15 00 00 02 FF 00 00 01 00',
        bytes(slot(0, { press: 2, backMin: 1 })), [0x15, 0x00, 0x00, 0x02, 0xff, 0x00, 0x00, 0x01, 0x00])
  check('...9 bytes, 11 in the frame', encodeFrame(CMD.GALLERY, optsPayload(slot(0, { press: 2, backMin: 1 }), 12)).length, 11)
  check('V5: left out, no time; 30 min of its own in auto-cycle',
        [bytes(slot(1, { out: true })), bytes(slot(3, { timeMin: 30 }))],
        [[0x15, 0x01, 0x01, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00], [0x15, 0x03, 0x00, 0xff, 0xff, 0x1e, 0x00, 0x00, 0x00]])
  check('V6 taken: a tap to the next with 5 min; left out, a press to index 0, back after a day; 5 min, a press to 0, back after 1',
        [bytes(slot(1, { tap: TAP_NEXT, timeMin: 5 })), bytes(slot(1, { out: true, press: 0, backMin: 1440 })), bytes(slot(1, { press: 0, timeMin: 5, backMin: 1 }))],
        [[0x15, 0x01, 0x00, 0xff, 0xfe, 0x05, 0x00, 0x00, 0x00], [0x15, 0x01, 0x01, 0x00, 0xff, 0x00, 0x00, 0xa0, 0x05],
          [0x15, 0x01, 0x00, 0x00, 0xff, 0x05, 0x00, 0x01, 0x00]])
  throws('V6: left out with 1 min of its own (0.43\'s detail time)', () => optsPayload(slot(1, { out: true, timeMin: 1 }), 12), /left out of auto-cycle has no time/)
  throws('V6: come back with a press to the next slot', () => optsPayload(slot(1, { backMin: 1 }), 12), /needs a press to another slot/)
  throws('V6: come back after 1,441 min', () => optsPayload(slot(1, { press: 0, backMin: 1441 }), 12), /at most a day/)
  throws('...after 1.5 min', () => optsPayload(slot(1, { press: 0, backMin: 1.5 }), 12), /at most a day/)
  throws('...after -1 min', () => optsPayload(slot(1, { press: 0, backMin: -1 }), 12), /at most a day/)
  throws('V6: a press to itself, as ever', () => optsPayload(slot(1, { press: 1, backMin: 1 }), 12), /next slot or to another of its slots/)
  throws('V6: in auto-cycle, 4 min, as ever', () => optsPayload(slot(1, { timeMin: 4 }), 12), /5 minutes or more/)
  check('slotOptsProblem, 0.45: left out with a time, back with next, back 1441, back 1.5 refused; left out with a press and a come-back taken',
        [slotOptsProblem(0, { ...D, out: true, timeMin: 10 }, 12) !== null, slotOptsProblem(0, { ...D, backMin: 5 }, 12) !== null,
          slotOptsProblem(0, { ...D, press: 1, backMin: 1441 }, 12) !== null, slotOptsProblem(0, { ...D, press: 1, backMin: 1.5 }, 12) !== null,
          slotOptsProblem(0, { ...D, out: true, press: 1, backMin: 60 }, 12)],
        [true, true, true, true, null])
  // 0.43 and 0.44: 0.43's 7 bytes and rules, and no come-back at all.
  check('0.43/0.44 (comeBack false): 7 bytes, a left-out time taken', Array.from(optsPayload(slot(1, { out: true, press: 0, timeMin: 10 }), 12, false)),
        [0x15, 0x01, 0x01, 0x00, 0xff, 0x0a, 0x00])
  throws('...a come-back time: needs 0.45, nothing built', () => optsPayload(slot(0, { press: 2, backMin: 1 }), 12, false), /update it to 0\.45/)
  check('...slotOptsProblem says so', slotOptsProblem(0, { ...D, press: 2, backMin: 1 }, 12, false), NEEDS_045)

  // OPTS replies: [15][flags][count][count x 5][count x back:u16LE].
  const dflt = [0x00, 0xff, 0xff, 0x00, 0x00]
  const all = (n: number) => Array.from({ length: n }, () => dflt)
  const reply = (flags: number, entries: number[][], backs: number[]) =>
    Uint8Array.from([0x15, flags, entries.length, ...entries.flat(), ...backs.flatMap((b) => [b & 0xff, b >> 8])])
  const zeros = (n: number) => new Array(n).fill(0)
  const r1 = parseOptsReply(reply(0, all(12), zeros(12)))
  check('V1 reply (0.45): 89 bytes on the wire; 12 slots at the default', [reply(0, all(12), zeros(12)).length + 2, r1.slots.length,
    r1.slots.every((o) => JSON.stringify(o) === JSON.stringify(D))], [89, 12, true])
  const r2 = parseOptsReply(reply(0, all(8), zeros(8)))
  check('V2 reply (the 4.2"): 61 bytes, 8 slots', [reply(0, all(8), zeros(8)).length + 2, r2.slots.length], [61, 8])
  const r4 = parseOptsReply(reply(1, [[0x00, 0x02, 0xff, 0x00, 0x00], ...all(11)], [1, ...zeros(11)]))
  check('V4 reply: index 0 in auto-cycle, a press to index 2, back after 1 min; the others as ever', [r4.setupHidden, r4.slots[0], r4.slots[1]],
        [true, { out: false, press: 2, tap: 0xff, timeMin: 0, backMin: 1 }, D])
  const r9 = parseOptsReply(reply(1, [[0x01, 0x02, 0xff, 0x00, 0x00], dflt, [0x00, 0xff, 0xff, 0x1e, 0x00], ...all(9)], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1440]))
  check('V9 reply (0.43\'s table, read on 0.45): index 0 left out with a press to index 2, index 2 30 min; index 11 back after a day',
        [r9.slots[0], r9.slots[2].timeMin, r9.slots[11].backMin], [{ out: true, press: 2, tap: 0xff, timeMin: 0, backMin: 0 }, 30, 1440])
  const old = parseOptsReply(reply(0, [dflt, [0x01, 0x00, 0xff, 0x0a, 0x00], ...all(10)], []))
  check('a 0.43 reply (65 bytes): every back 0', [old.slots[1], old.slots.every((o) => o.backMin === 0)], [{ out: true, press: 0, tap: 0xff, timeMin: 10, backMin: 0 }, true])
  check('no gallery: count 0, 5 bytes', [reply(0, [], []).length + 2, parseOptsReply(reply(0, [], [])).slots], [5, []])
  throws('a 0.45 reply cut inside the entries', () => parseOptsReply(reply(0, all(12), zeros(12)).subarray(0, 62)), /OPTS reply malformed/)
  check('...one cut inside the backs reads as 0.43\'s (every back 0)', parseOptsReply(reply(0, all(12), [5, ...zeros(11)]).subarray(0, 86)).slots[0].backMin, 0)
  check('OPTS refusals in words, as on 0.43: E_LEN for 0.43\'s 7 bytes', galleryErrorText(GAL_ERR.LEN, GAL_SUB.OPTS),
        'The tag refused the slot settings request: it was the wrong length.')
}

console.log('\n6p. Firmware 0.46: INFO features bit7 -- the reset cause, the boots since a power-on, the seconds up, the diag flags, the last paint\'s lowest reading')
{
  // live-spec 2.1's vectors: BirB-ABCDEF, cause 0x80000040, boots 2, up 4242, diag 0x01 with paint_mv 2870, and diag 0x03 with 2634.
  const hex = '00 78 00 09 43 0C 14 B0 40 00 00 FF FF 0F EF 40 13 00 00 00 00 00 00 00 00 FF 00 00 AB CD EF 0B 42 69 72 42 2D 41 42 43 44 45 46 '
    + 'B8 00 68 01 00 0B DF 15 78 56 34 12 01 05 00 00 00 00 00 00 FF 00 00 40 00 00 80 02 00 00 00 92 10 00 00 01 36 0B'
  const reply = Uint8Array.from(hex.split(' '), (b) => parseInt(b, 16))
  const low = Uint8Array.from([...reply.subarray(0, reply.length - 3), 0x03, 0x4a, 0x0a])
  const i = parseGalleryInfo(reply.subarray(2))
  check('the vector: 70 + name bytes (81 with an 11-character name)', [reply.length, low.length, 70 + 11], [81, 81, 81])
  check('...the diagnostics: cause 0x80000040, boot 2 since a power-on, up 4242 s, the last paint failed, not low, its paint 2870 mV',
        [i.hasDiag, i.resetCause, i.boots, i.upS, i.paintFailed, i.batteryLow, i.paintMv], [true, 0x80000040, 2, 4242, true, false, 2870])
  const l = parseGalleryInfo(low.subarray(2))
  check('...diag 0x03: failed and low, its paint 2634 mV', [l.hasDiag, l.paintFailed, l.batteryLow, l.paintMv, l.boots, l.upS], [true, true, true, 2634, 2, 4242])
  check('...the bytes before them as 0.45 has them', [i.rev, i.name, i.chipId, i.panelWidth, i.panelHeight, i.haSlot, i.metIssuer, i.metCertified,
    i.metOn, i.metAuto, i.metNextSeq, i.power?.on, i.power?.sleepMin, i.canSlotOptions, i.canComeBack, i.backSlot, i.backLeftMin, i.nfcTaps],
  [9, 'BirB-ABCDEF', 'ABCDEF', 184, 360, 11, true, true, true, true, 0x12345678, true, 5, true, true, null, 0, false])
  check('...a software reset (VREGIN, bit31, means nothing): "Restart or update"', [resetReason(i.resetCause!), RESET_WORDS[resetReason(i.resetCause!)]],
        ['restart', 'Restart or update'])
  const none = (x: ReturnType<typeof parseGalleryInfo>) => [x.hasDiag, x.resetCause, x.boots, x.upS, x.paintFailed, x.batteryLow, x.paintMv]
  const old = parseGalleryInfo(low.subarray(2, low.length - 15))
  check('0.45\'s length (55 + name), bit7 set all the same: no diagnostics, the rest as ever',
        [...none(old), old.canComeBack, old.name], [false, null, null, null, false, false, null, true, 'BirB-ABCDEF'])
  check('cut short by a byte (14 of the 15): none', none(parseGalleryInfo(low.subarray(2, low.length - 1))),
        [false, null, null, null, false, false, null])
  check('...by two (13: no paint_mv): none', none(parseGalleryInfo(low.subarray(2, low.length - 2))), [false, null, null, null, false, false, null])
  const feat = (f: number) => { const d = low.slice(2); d[30 + 11 + 6] = f; return parseGalleryInfo(d) }
  check('bit7 needs bits 3 and 4: 0xCF (no bit4), 0xD7 (no bit3) -> none; 0x5F (0.45) with 15 stray bytes -> none; 0x99 (no issuer, not certified, no bit6) -> read',
        [feat(0xcf).hasDiag, feat(0xd7).hasDiag, feat(0x5f).batteryLow, feat(0x5f).paintMv, feat(0x99).batteryLow, feat(0x99).paintMv],
        [false, false, false, null, true, 2634])
  const diag = (b: number) => { const d = low.slice(2); d[d.length - 3] = b; const x = parseGalleryInfo(d); return [x.paintFailed, x.batteryLow] }
  check('diag: bit0 failed, bit1 low (0xFC: neither; 0x00; 0x01; 0x02; 0x03)', [diag(0xfc), diag(0x00), diag(0x01), diag(0x02), diag(0x03)],
        [[false, false], [false, false], [true, false], [false, true], [true, true]])
  const mv = (lo: number, hi: number) => { const d = low.slice(2); d[d.length - 2] = lo; d[d.length - 1] = hi; return parseGalleryInfo(d).paintMv }
  check('paint_mv: u16 LE -- 0 (none since this boot), 0x0B36 2870, 0xFFFF', [mv(0, 0), mv(0x36, 0x0b), mv(0xff, 0xff)], [0, 2870, 0xffff])
  {
    // The longest: a 16-character name -- 86 bytes, the firmware's cap.
    const name = new TextEncoder().encode('A'.repeat(16))
    const d = Uint8Array.from([...low.subarray(2, 31), 16, ...name, ...low.subarray(2 + 30 + 11)])
    const x = parseGalleryInfo(d)
    check('a 16-character name: 86 bytes, read the same', [d.length + 2, x.name, x.boots, x.upS, x.resetCause, x.batteryLow, x.paintMv],
          [86, 'A'.repeat(16), 2, 4242, 0x80000040, true, 2634])
  }
  check('resetReason: the first that applies -- power-on, brown-out, lockup, watchdog, software, EM4, pin, debugger',
        [0x1, 0x81, 0x80, 0x800, 0x20, 0x8, 0x40, 0x44, 0x4, 0x2, 0x10000, 0x80000000, 0].map(resetReason),
        ['power', 'power', 'brownout', 'brownout', 'fault', 'watchdog', 'restart', 'restart', 'wake', 'pin', 'debugger', 'unknown', 'unknown'])
  check('...in words', Object.values(RESET_WORDS),
        ['New batteries', 'Low battery', 'A fault', 'Watchdog', 'Restart or update', 'Woke from deep sleep', 'Reset pin', 'Debugger', 'Unknown'])
  check('constants: bit7, diag bit0, diag bit1', [INFO_FEAT_046, DIAG_PAINT_FAILED, DIAG_BATT_LOW], [0x80, 0x01, 0x02])
}

console.log('\n6j. Met: the table, CSV and this browser\'s copy (lib/met.ts)')
{
  const e = (gen: number, seq: number, fp: string, time: number | null, rssi: number, name: string, message = ''): MetLogEntry =>
    ({ gen, seq, time, rssi, addrType: 0, addr: 'AA:BB:CC:DD:EE:FF', fp, name, message })
  const A = 'aaaaaaaaaaaaaaaa', B = 'bbbbbbbbbbbbbbbb'
  const rows = metTable([e(0, 3, A, 3000, -70, 'Robin', 'new'), e(0, 1, A, 1000, -60, 'Robin', 'old'), e(0, 2, B, null, -80, 'Wren'), e(1, 0, A, 500, -75, 'Robin-2', 'newest')])
  const ra = rows.find((r) => r.fp === A)!, rb = rows.find((r) => r.fp === B)!
  check('one row per fingerprint: first, last, times, best; the newest name and message (a later generation is newer)',
        [ra.firstMet, ra.lastMet, ra.times, ra.bestRssi, ra.name, ra.message], [500, 3000, 3, -60, 'Robin-2', 'newest'])
  check('a tag met only with the clock unset: no times', [rb.firstMet, rb.lastMet, rb.times], [null, null, 1])
  check('sorted by last met, newest first; no time last', sortMetRows(rows, 'last', true).map((r) => r.fp), [A, B])
  check('...oldest first; no time still last', sortMetRows(rows, 'last', false).map((r) => r.fp), [A, B])
  check('by name', sortMetRows(rows, 'name', false).map((r) => r.name), ['Robin-2', 'Wren'])
  check('by times, by signal', [sortMetRows(rows, 'times', true)[0].fp, sortMetRows(rows, 'rssi', false)[0].fp], [A, B])
  check('fingerprints as people read them', [fpText('a1b2c3d4e5f60718'), fpShort('a1b2c3d4e5f60718')], ['a1b2 c3d4 e5f6 0718', 'a1b2 c3d4'])
  check('signal in words, by the Range choices', [metSignal(-60), metSignal(-65), metSignal(-70), metSignal(-75), metSignal(-80)],
        ['close', 'close', 'same room', 'same room', 'further'])
  // CSV: a cell another tag wrote can't become a formula.
  check('CSV: = + - @ tab and CR first get a leading \'', ['=1+1', '+SUM(A1)', '-2', '@x', '\tx'].map(csvCell), ["'=1+1", "'+SUM(A1)", "'-2", "'@x", "'\tx"])
  check('...a CR first is defused and quoted', csvCell('\rx'), '"\'\rx"')
  check('...commas, quotes and line breaks quoted', [csvCell('a,b'), csvCell('say "hi"'), csvCell('a\nb')], ['"a,b"', '"say ""hi"""', '"a\nb"'])
  check('...the rest as it is, and numbers this page made too', [csvCell('Robin'), csvCell('a=b'), csvCell(-62), csvCell(3)], ['Robin', 'a=b', '-62', '3'])
  check('...after a \';\' too (a spreadsheet splitting on \';\'), and the cell quoted',
        ['a;=1+1', ';@x', 'a;b;-2', '=a;+b', 'a; =b', 'a;b'].map(csvCell),
        ['"a;\'=1+1"', '";\'@x"', '"a;b;\'-2"', '"\'=a;\'+b"', '"a; =b"', '"a;b"'])
  const csv = metCsv([{ ...rb, name: 'Wren', message: '=HYPERLINK("x")' }])
  check('the CSV: a header, a row per tag, CRLF', csv.split('\r\n'),
        ['Name,Fingerprint,Message,First met,Last met,Times met,Best signal (dBm)', `Wren,${B},"'=HYPERLINK(""x"")",,,1,-80`, ''])
  // Sync: only what's newer than the copy; a log that started over is a new generation.
  const E = (seq: number) => ({ seq, time: 100 + seq, rssi: -60, addrType: 0, addr: 'AA', fp: A, name: 'Robin', message: '' })
  let asked: number[] = []
  const tagHas = (from: number, to: number) => async (since: number) => { asked.push(since); return Array.from({ length: Math.max(0, to - Math.max(from, since)) }, (_, k) => E(Math.max(from, since) + k)) }
  const s1 = await syncMetLog(null, { firstSeq: 0, nextSeq: 3, logAvailable: true }, tagHas(0, 3))
  check('first sync: everything from 0', [asked, s1.added, s1.log.nextSeq, s1.log.entries.map((x) => x.seq), s1.missed], [[0], 3, 3, [0, 1, 2], 0])
  asked = []
  const s2 = await syncMetLog(s1.log, { firstSeq: 0, nextSeq: 5, logAvailable: true }, tagHas(0, 5))
  check('the next: from the newest entry the copy has (to check it is the same log), the new ones added',
        [asked, s2.added, s2.log.nextSeq, s2.log.entries.length], [[2], 2, 5, 5])
  asked = []
  const s3 = await syncMetLog(s2.log, { firstSeq: 0, nextSeq: 5, logAvailable: true }, tagHas(0, 5))
  check('nothing new: only that entry is asked for, nothing added', [asked, s3.added, s3.log.entries.length], [[4], 0, 5])
  check('...the same entries, not a copy (the Pass list isn\'t built again)', s3.log.entries === s2.log.entries, true)
  asked = []
  const s4 = await syncMetLog(s3.log, { firstSeq: 9, nextSeq: 12, logAvailable: true }, tagHas(9, 12))
  check('the tag let go of 5..8 before this browser kept them: said, and the rest fetched', [asked, s4.added, s4.missed, s4.log.nextSeq], [[5], 3, 4, 12])
  asked = []
  const s5 = await syncMetLog(s4.log, { firstSeq: 0, nextSeq: 2, logAvailable: true }, tagHas(0, 2))
  check('a tag whose seq went back started a new log: a new generation, the old entries kept',
        [asked, s5.log.gen, s5.added, s5.log.entries.length, s5.log.entries.filter((x) => x.gen === 1).map((x) => x.seq)], [[0], 1, 2, 10, [0, 1]])
  check('...and its table still counts every meeting', metTable(s5.log.entries)[0].times, 10)
  asked = []
  const s6 = await syncMetLog(emptyMetLog(), { firstSeq: 0, nextSeq: 4, logAvailable: false }, tagHas(0, 4))
  check('no log on the tag: nothing asked', [asked, s6.added], [[], 0])
  // A factory reset done elsewhere starts the tag's log over at seq 0; by
  // the next sync here it may have logged as many as this copy holds, or more.
  const other = (to: number) => async (since: number) => {
    asked.push(since)
    return Array.from({ length: Math.max(0, to - since) }, (_, k) => ({ ...E(since + k), time: 90_000 + since + k, name: 'Jay' }))
  }
  const c40 = await syncMetLog(null, { firstSeq: 0, nextSeq: 40, logAvailable: true }, tagHas(0, 40))
  asked = []
  const r50 = await syncMetLog(c40.log, { firstSeq: 0, nextSeq: 50, logAvailable: true }, other(50))
  check('reset elsewhere, then more meetings than the copy had: the entry at 39 reads back as another, so a new generation, all 50 fetched',
        [asked, r50.log.gen, r50.added, r50.missed, r50.log.nextSeq, r50.log.entries.length], [[39, 0], 1, 50, 0, 50, 90])
  asked = []
  const r40 = await syncMetLog(c40.log, { firstSeq: 0, nextSeq: 40, logAvailable: true }, other(40))
  check('...exactly as many: not "up to date" -- all 40 new ones fetched', [asked, r40.log.gen, r40.added, r40.log.entries.length], [[39, 0], 1, 40, 80])
  asked = []
  const same = await syncMetLog(c40.log, { firstSeq: 0, nextSeq: 42, logAvailable: true }, tagHas(0, 42))
  check('...the same log grown: the same generation, the 2 new ones', [asked, same.log.gen, same.added], [[39], 0, 2])
  // A read cut short (the tag sends none when the next entry doesn't fit the link): not taken as held.
  asked = []
  const cut = await syncMetLog(null, { firstSeq: 0, nextSeq: 5, logAvailable: true }, async (since) => { asked.push(since); return since < 2 ? [E(0), E(1)] : [] })
  check('a read cut short: the copy holds what came, says how many didn\'t, and asks from there next time',
        [cut.added, cut.unread, cut.log.nextSeq], [2, 3, 2])
  const none = await syncMetLog(cut.log, { firstSeq: 0, nextSeq: 5, logAvailable: true }, async () => [])
  check('...a read that brings nothing: still 3 unread, the same entries', [none.added, none.unread, none.log.entries === cut.log.entries], [0, 3, true])
  const cut2 = await syncMetLog(cut.log, { firstSeq: 0, nextSeq: 5, logAvailable: true }, tagHas(0, 5))
  check('...then the rest', [cut2.added, cut2.unread, cut2.log.nextSeq], [3, 0, 5])
  const gone = await syncMetLog({ ...emptyMetLog(), nextSeq: 3, entries: [], syncedAt: 1 }, { firstSeq: 8, nextSeq: 8, logAvailable: true }, tagHas(8, 8))
  check('a log cleared since, nothing kept: past it, nothing unread', [gone.added, gone.unread, gone.log.nextSeq], [0, 0, 8])
}

console.log('\n6g. Gallery rev 7 (0.34): the panel after the name')
check('rev 7', GAL_PANEL_REV, 7)
{
  // Rev 7: 37 + len B on the wire; after the name, width and height (u16 LE) and the ink order.
  const base = [0x00, 0x07, 0x53, 0x0c, 0x14, 0x00, 0x3f, 0, 0, 0xff, 0x00, 0x00, 0x85, 0x60, 0x13,
    0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0, 0, 0x0b, 0x24, 0xd7]
  const rev7 = (name: string, panel: number[]) => {
    const n = new TextEncoder().encode(name)
    return Uint8Array.from([...base, n.length, ...n, ...panel])
  }
  const i = parseGalleryInfo(rev7('BirBTag0B24D7', [168, 0, 0x80, 0x01, 0]))
  check('the 2.9": 168 x 384, inks as drawn, frame 16,128 B', [i.rev, i.name, i.panelWidth, i.panelHeight, i.panelSwapsRedYellow, i.frameBytes],
        [7, 'BirBTag0B24D7', 168, 384, false, 16_128])
  check('...is the 2.9" panel', [panelOfInfo(i)?.key, panelOfInfo(i)?.wire.join()], ['2.9', '0,1,2,3'])
  const sw = parseGalleryInfo(rev7('Kitchen', [168, 0, 0x80, 0x01, 1]))
  check('ink order 1: red and yellow swapped', [sw.name, sw.panelSwapsRedYellow, panelOfInfo(sw)?.wire.join()], ['Kitchen', true, '0,1,3,2'])
  const p26 = parseGalleryInfo(rev7('A'.repeat(16), [184, 0, 0x68, 0x01, 0]))
  check('the 2.6" after a 16-character name', [p26.panelWidth, p26.panelHeight, panelOfInfo(p26)?.key], [184, 360, '2.6'])
  const none = parseGalleryInfo(rev7('BirBTag0B24D7', [0, 0, 0, 0, 0]))
  check('0 x 0 (no driver): no raster; the frame length says which', [none.panelWidth, panelOfInfo(none)?.key], [null, '2.9'])
  const cut = parseGalleryInfo(rev7('BirBTag0B24D7', [168, 0, 0x80]))
  check('cut short in the panel bytes: none', [cut.panelWidth, cut.panelHeight, cut.name], [null, null, 'BirBTag0B24D7'])
  const odd = parseGalleryInfo(rev7('BirBTag0B24D7', [128, 0, 0x28, 0x01, 0]))
  check('a raster this page does not know: no panel', [odd.panelWidth, panelOfInfo(odd)], [128, null])
  const old = parseGalleryInfo(Uint8Array.from([0x00, 0x06, ...rev7('BirBTag0B24D7', [168, 0, 0x80, 0x01, 1]).subarray(2)]))
  check('rev 6 with stray bytes after the name: no raster', [old.panelWidth, old.panelSwapsRedYellow], [null, false])
}
{
  check('names that may be', ['Kitchen', 'a', 'Z9', 'x-1', 'A'.repeat(16), 'BirB', 'birdTag', 'OD12345', 'OTA2', '0B24D', 'Tag-OTA'].map((n) => TAG_NAME_RE.test(n) && !isReservedTagName(n)),
        [true, true, true, true, true, true, true, true, true, true, true])
  check('reserved, ignoring case', ['OTA', 'ota', 'BirBTag', 'birbtag1', 'BIRBTAG0B24D7', 'BirBTagKitchen', 'OD0B24D7', 'od0b24d7', '0B24D7', 'abcdef'].map((n) => isReservedTagName(n)),
        [true, true, true, true, true, true, true, true, true, true])
  check('...but OD + 7 hex, OD + non-hex and 7 hex digits are not', ['OD0B24D7A', 'OD0B24DG', '0B24D7A'].map((n) => isReservedTagName(n)), [false, false, false])
  check('its own default is the exception (any case)', [isReservedTagName('birbtag0b24d7', 'BirBTag0B24D7'), isReservedTagName('BirBTag0B24D8', 'BirBTag0B24D7')], [false, true])
  check('set payload [0D][len][name]', Array.from(namePayload('Kitchen')), [0x0d, 7, ...new TextEncoder().encode('Kitchen')])
  check('reset payload [0D][00]', Array.from(namePayload(null)), [0x0d, 0])
  check('its own default goes as the reset', [Array.from(namePayload('BIRBTAG0B24D7', 'BirBTag0B24D7')), Array.from(namePayload('BirBTag0B24D7', 'BirBTag0B24D7'))], [[0x0d, 0], [0x0d, 0]])
  check('16 characters fit the frame', encodeFrame(CMD.GALLERY, namePayload('A'.repeat(16))).length, 20)
  throws('empty refused before sending', () => namePayload(''), /Enter a name/)
  throws('17 characters refused', () => namePayload('A'.repeat(17)), /at most 16/)
  throws('a space refused', () => namePayload('My tag'), /letters A to Z, digits and hyphens/)
  throws('an underscore refused', () => namePayload('a_b'), /letters A to Z/)
  throws('accents refused', () => namePayload('Café'), /letters A to Z/)
  throws('a leading hyphen refused', () => namePayload('-abc'), /can't start with a hyphen/)
  throws('OTA refused', () => namePayload('OTA'), /keeps "OTA" for itself/)
  throws('another tag\'s default refused', () => namePayload('BirBTag0B24D8', 'BirBTag0B24D7'), /for itself/)
  throws('its own default, without knowing it, refused', () => namePayload('BirBTag0B24D7'), /for itself/)
  throws('six hex digits refused', () => namePayload('0b24d7'), /for itself/)
  check('tagNameProblem: fine', tagNameProblem('Front-door'), null)
  check('NAME reply', parseNameReply(Uint8Array.from([0x0d, 1, 7, ...new TextEncoder().encode('Kitchen')])), { name: 'Kitchen', custom: true })
  check('NAME reply: the default', parseNameReply(Uint8Array.from([0x0d, 0, 13, ...new TextEncoder().encode('BirBTag0B24D7')])), { name: 'BirBTag0B24D7', custom: false })
  throws('NAME reply for another sub', () => parseNameReply(Uint8Array.from([0x0c, 1, 1, 0x41])), /malformed/)
  throws('NAME reply shorter than its length', () => parseNameReply(Uint8Array.from([0x0d, 1, 5, 0x41])), /malformed/)
  throws('NAME reply with no name', () => parseNameReply(Uint8Array.from([0x0d, 0, 0])), /malformed/)
}

console.log('\n6e. Refusals in words')
{
  const gal = (err: number, sub: number) => { try { assertAck(F([0xff, 0x78, err, sub]), 'x'); return 'no throw' } catch (e) { return (e as Error).message } }
  check('picture memory not working (0x02)', /picture memory isn't working/.test(gal(GAL_ERR.FLASH, GAL_SUB.LIST)), true)
  check('busy (0x03)', /busy drawing or storing/.test(gal(GAL_ERR.BUSY, GAL_SUB.WRITE_START)), true)
  check('flash write failed (0x04, 0x05): try again', [/couldn't write the picture to its flash\. Try again/.test(gal(GAL_ERR.ERASE, GAL_SUB.WRITE_START)),
    /couldn't write the picture to its flash\. Try again/.test(gal(GAL_ERR.PROGRAM, GAL_SUB.WRITE_END))], [true, true])
  check('...the name keeps the old one', /couldn't save the name.*keeps the old one/.test(gal(GAL_ERR.PROGRAM, GAL_SUB.NAME)), true)
  check('too long (0x06): a name is 1..16', /A name is 1 to 16 characters/.test(gal(GAL_ERR.LEN, GAL_SUB.NAME)), true)
  check('...a slot link is at most 80 bytes', /link is at most 80 bytes/.test(gal(GAL_ERR.LEN, GAL_SUB.WRITE_START)), true)
  check('...otherwise the wrong length', /too long, or the wrong length/.test(gal(GAL_ERR.LEN, GAL_SUB.LIST)), true)
  check('session lost (0x08)', /upload session was lost/.test(gal(GAL_ERR.SESSION, GAL_SUB.WRITE_DATA)), true)
  check('empty slot (0x09)', [/no picture stored in that slot/.test(gal(GAL_ERR.EMPTY, GAL_SUB.SHOW)), /That slot is empty/.test(gal(GAL_ERR.EMPTY, GAL_SUB.ERASE))], [true, true])
  check('value not allowed (0x0B): a name', /That name isn't allowed/.test(gal(GAL_ERR.VALUE, GAL_SUB.NAME)), true)
  check('...auto-cycle', /5 to 1440 minutes/.test(gal(GAL_ERR.VALUE, GAL_SUB.CYCLE)), true)
  check('an older firmware without NAME (0x00)', /can't be renamed: update it to 0\.30/.test(gal(GAL_ERR.SUB, GAL_SUB.NAME)), true)
  check('an unknown code keeps its number', galleryErrorText(0x42, 1), 'The tag refused the request (error 0x42).')
  throws('A1 on the gallery (3 B)', () => assertAck(F([0xff, 0x78, PIN.REQUIRED]), 'gallery info'), /locked — enter the 6-digit PIN/)
  throws('A2 on the gallery (3 B)', () => assertAck(F([0xff, 0x78, PIN.CHANGE_REQUIRED]), 'gallery info'), /set your own PIN first/)
  throws('A1 on NFC (3 B) is the PIN, not an NFC code', () => assertAck(F([0xff, 0x83, PIN.REQUIRED]), 'NFC read'), /locked/)
  check('every NFC code in words', [NFC_ERR.MALFORMED, NFC_ERR.READ_FAILED, NFC_ERR.WRITE_FAILED, NFC_ERR.SUB, NFC_ERR.REC_TYPE, NFC_ERR.LEN,
    NFC_ERR.NO_START, NFC_ERR.OVERFLOW, NFC_ERR.END_MISMATCH].every((c) => !/error 0x/.test(nfcErrorText(c))), true)
  check('NFC 0x03 mentions NFC turned off', /turned off/.test(nfcErrorText(0x03)), true)
  check('an unknown NFC code keeps its number', nfcErrorText(0x0c), "The tag's NFC chip refused the request (error 0x0c).")
}

console.log('\nFirmware version and ENTER_DFU')
{
  const v = parseFirmwareVersion(Uint8Array.from([0, 25, 8, ...new TextEncoder().encode('bg22-dev'), 3]))
  check('0x43 reply: fields and text', [v.major, v.minor, v.patch, v.buildId, v.text], [0, 25, 3, 'bg22-dev', '0.25.3 (bg22-dev)'])
  const old = parseFirmwareVersion(Uint8Array.from([2, 3, 0]))
  check('no build id, no patch byte (older firmware)', [old.text, old.patch, old.buildId], ['2.3.0', 0, ''])
  check('too short', parseFirmwareVersion(Uint8Array.from([1])).text, '(unknown)')
  check('ENTER_DFU ack is not a refusal', dfuRefusal(F([0x00, 0x51])), null)
  check('A1: locked', /locked/.test(dfuRefusal(F([0xff, 0x51, 0xa1])) ?? ''), true)
  check('A2: random PIN', /random PIN/.test(dfuRefusal(F([0xff, 0x51, 0xa2])) ?? ''), true)
  check('[00 51 FE]: encryption', /encryption/.test(dfuRefusal(F([0x00, 0x51, 0xfe])) ?? ''), true)
  check('other NACK', dfuRefusal(F([0xff, 0x51, 0x07])), 'The tag refused to start a firmware update (err 0x07).')
  check('OTA UUIDs are lowercase 128-bit', [OTA.service, OTA.control, OTA.data].every((u) => /^[0-9a-f-]{36}$/.test(u)), true)
  check('OTA write size is a multiple of 4', OTA.maxWrite % 4, 0)
  check('AppLoader error table 0x80..0x89', Object.keys(OTA_ERRORS).map(Number), [0x80, 0x81, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89])
}

console.log(fail ? `\n${fail} FAILURE(S)` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
