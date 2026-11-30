/**
 * The firmware-file checks.
 * node --experimental-strip-types src/lib/gbl.test.ts
 */
import { existsSync, readFileSync } from 'node:fs'
import { BIRB_PRODUCT_ID, GBL_TAG, SIM_PRODUCT_ID, gblLength, gblVersionText, parseGbl } from './gbl.ts'
import { crc32 } from './protocol.ts'
import { appImage, appTag, headerTag, packGbl, progTag, sampleGbl, type GblTag } from '../sim/firmware.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}
/** The file is refused, and the reason names the problem. */
const refused = (label: string, bytes: Uint8Array, re: RegExp) => {
  const i = parseGbl(bytes)
  const ok = i.errors.length > 0 && i.errors.some((e) => re.test(e))
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         errors ${JSON.stringify(i.errors)}`)
}

const APP = 0x12000
const prog = (n = 8192, o: { sp?: number; reset?: number } = {}) => progTag(APP, appImage(n, o))
const good = (): GblTag[] => [headerTag(), appTag({ version: 0x0019 }), prog()]

console.log('1. A good file')
{
  const f = packGbl(good())
  const i = parseGbl(f)
  check('no errors, no warnings', [i.errors, i.warnings], [[], []])
  check('crc ok, and it is the END tag value', [i.crcOk, i.crc, i.size],
        [true, new DataView(f.buffer).getUint32(f.length - 4, true), f.length])
  check('Bluetooth app, version 0.25', [i.appType, i.version, i.versionText], [0x20, 0x19, '0.25'])
  check('BirB product id', [i.isBirbTag, new TextDecoder().decode(i.productId)], [true, 'BIRB-TAG-FW-V001'])
  check('program range', [i.progStart, i.progEnd], [0x12000, 0x12000 + 8192])
  check('not signed, not encrypted', [i.signed, i.encrypted], [false, false])
  check('gblLength = the whole file', gblLength(f), f.length)
  const padded = new Uint8Array(f.length + 3).fill(0xff); padded.set(f)
  check('gblLength ignores padding after END', gblLength(padded), f.length)
  check('sampleGbl is valid', parseGbl(sampleGbl()).errors, [])
  check('product id constant is 16 B', BIRB_PRODUCT_ID.length, 16)
}

console.log('\n2. Versions')
check('0x0019 -> 0.25', gblVersionText(0x0019), '0.25')
check('0x0203 -> 2.3', gblVersionText(0x0203), '2.3')
check('1 -> unstamped build', gblVersionText(1), 'unstamped build')
{
  const i = parseGbl(packGbl([headerTag(), appTag({ version: 1 }), prog()]))
  check('an unstamped build uploads, with a warning', [i.errors, i.versionText, i.warnings.some((w) => /no version/.test(w))],
        [[], 'unstamped build', true])
  const z = parseGbl(packGbl([headerTag(), appTag({ productId: new Uint8Array(16) }), prog()]))
  check('no product id: a warning, not an error', [z.errors, z.isBirbTag, z.warnings.some((w) => /BirB Tag/.test(w))], [[], false, true])
  const other = parseGbl(packGbl([headerTag(), appTag({ productId: new TextEncoder().encode('SOMEONE-ELSE-FW1') }), prog()]))
  check('another product id: a warning', [other.errors, other.warnings.some((w) => /another product/.test(w))], [[], true])
  const sim = parseGbl(packGbl([headerTag(), appTag({ productId: SIM_PRODUCT_ID }), prog()]))
  check('sim product id: 16 B; sim, not BirB, one warning', [SIM_PRODUCT_ID.length, sim.errors, sim.isSim, sim.isBirbTag, sim.warnings.filter((w) => /simulated tag only|BirB|another product/.test(w))],
        [16, [], true, false, ['Test firmware for the simulated tag only.']])
  check('a BirB image is not sim', parseGbl(packGbl([headerTag(), appTag(), prog()])).isSim, false)
}

console.log('\n3. Every refusal rule')
refused('empty file', new Uint8Array(0), /Not a GBL/)
refused('not a GBL at all', new TextEncoder().encode('<!doctype html><html>...</html>'), /Not a GBL/)
refused('header of the wrong size', packGbl([{ id: GBL_TAG.HEADER, payload: new Uint8Array(12) }, appTag(), prog()]), /header is 12 B/)
refused('GBL format 2', packGbl([{ id: GBL_TAG.HEADER, payload: Uint8Array.from([0, 0, 0, 2, 0, 0, 0, 0]) }, appTag(), prog()]), /not 3\.x/)
refused('encrypted (header bit 0)', packGbl([headerTag(1), appTag(), prog()]), /encrypted/)
{
  const signed = parseGbl(packGbl([headerTag(0x100), appTag(), prog(), { id: GBL_TAG.SIGNATURE, payload: new Uint8Array(64) }]))
  check('signed: allowed with a warning', [signed.errors, signed.signed, signed.warnings.some((w) => /signed/.test(w))], [[], true, true])
}
refused('signature tag without the signed bit', packGbl([...good(), { id: GBL_TAG.SIGNATURE, payload: new Uint8Array(64) }]), /doesn't say it is signed/)
refused('no APPLICATION tag', packGbl([headerTag(), prog()]), /no APPLICATION/)
refused('APPLICATION tag of the wrong size', packGbl([headerTag(), { id: GBL_TAG.APPLICATION, payload: new Uint8Array(24) }, prog()]), /28/)
refused('APPLICATION after the program', packGbl([headerTag(), prog(), appTag()]), /after the program/)
refused('two APPLICATION tags', packGbl([headerTag(), appTag(), appTag(), prog()]), /two APPLICATION/)
refused('not a Bluetooth app (type 0x10, MCU)', packGbl([headerTag(), appTag({ type: 0x10 }), prog()]), /not a Bluetooth application/)
refused('bootloader upgrade', packGbl([headerTag(), appTag(), { id: GBL_TAG.BOOTLOADER, payload: new Uint8Array(16) }, prog()]), /bootloader/)
refused('secure element upgrade', packGbl([headerTag(), appTag(), { id: GBL_TAG.SE_UPGRADE, payload: new Uint8Array(16) }, prog()]), /Secure Element/)
refused('LZ4-compressed program', packGbl([headerTag(), appTag(), { id: GBL_TAG.PROG_LZ4, payload: new Uint8Array(16) }]), /compressed/)
refused('LZMA-compressed program', packGbl([headerTag(), appTag(), { id: GBL_TAG.PROG_LZMA, payload: new Uint8Array(16) }]), /compressed/)
refused('encryption init tag', packGbl([headerTag(), appTag(), { id: GBL_TAG.ENC_INIT, payload: new Uint8Array(16) }, prog()]), /encrypted/)
refused('version dependency tag', packGbl([headerTag(), appTag(), { id: GBL_TAG.VERSION_DEPENDENCY, payload: new Uint8Array(8) }, prog()]), /version-dependency/)
refused('unknown tag', packGbl([headerTag(), appTag(), { id: 0x12345678, payload: new Uint8Array(4) }, prog()]), /Unknown GBL tag 0x12345678/)
refused('no program data', packGbl([headerTag(), appTag()]), /no program data/)
refused('program starts below the app area', packGbl([headerTag(), appTag(), progTag(0x10000, appImage(8192))]), /not at the tag's app area/)
refused('program starts above 0x12000', packGbl([headerTag(), appTag(), progTag(0x14000, appImage(8192, { reset: 0x14f91 }))]), /not at the tag's app area/)
refused('program reaches NVM3 (0x50000)', packGbl([headerTag(), appTag(), prog(), progTag(0x4f000, new Uint8Array(0x2000))]), /overwrite the tag's stored settings/)
refused('a later range below the app area', packGbl([headerTag(), appTag(), prog(), progTag(0x8000, new Uint8Array(16))]), /below the app area/)
refused('program too short for a vector table', packGbl([headerTag(), appTag(), progTag(APP, new Uint8Array(4))]), /vector table/)
refused('stack pointer outside RAM', packGbl([headerTag(), appTag(), prog(8192, { sp: 0x1000_0000 })]), /stack pointer/)
refused('stack pointer past the end of RAM', packGbl([headerTag(), appTag(), prog(8192, { sp: 0x2000_8004 })]), /stack pointer/)
refused('reset vector even (not Thumb)', packGbl([headerTag(), appTag(), prog(8192, { reset: 0x12f90 })]), /reset vector/)
refused('reset vector outside the image', packGbl([headerTag(), appTag(), prog(8192, { reset: 0x40001 })]), /reset vector/)
refused('erased flash (reset 0xFFFFFFFF)', packGbl([headerTag(), appTag(), prog(8192, { reset: 0xffffffff })]), /reset vector/)
refused('no END tag', packGbl(good(), { noEnd: true }), /no END tag/)
refused('CRC mismatch', packGbl(good(), { badCrc: true }), /CRC mismatch/)
{
  const f = packGbl(good())
  const flipped = f.slice(); flipped[200] ^= 0x40
  refused('one flipped bit in the program', flipped, /CRC mismatch/)
  refused('truncated mid-program', f.subarray(0, 4000), /truncated/)
  refused('truncated inside a tag header', f.subarray(0, f.length - 14), /truncated/)
  const tail = new Uint8Array(f.length + 4); tail.set(f)
  refused('bytes after END', tail, /follow the END tag/)
  const endLen = f.slice(); new DataView(endLen.buffer).setUint32(endLen.length - 8, 8, true)
  refused('END tag of the wrong size', endLen, /END tag is 8 B|truncated/)
  const twoHeaders = packGbl([headerTag(), appTag(), headerTag(), prog()])
  refused('a second header', twoHeaders, /second GBL header/)
}
{
  const i = parseGbl(packGbl(good(), { badCrc: true }))
  check('crcOk false, crc still computed', [i.crcOk, i.crc !== 0], [false, true])
}

console.log('\n4. A real build (BIRB_GBL=<path to a firmware .gbl>)')
const real = process.env.BIRB_GBL ?? ''
if (!real || !existsSync(real)) {
  console.log(`  [SKIP] ${real ? `no file at ${real}` : 'BIRB_GBL not set'}`)
} else {
  const f = new Uint8Array(readFileSync(real))
  const i = parseGbl(f)
  check('no errors', i.errors, [])
  check('CRC matches the END tag', [i.crcOk, i.crc === crc32(f.subarray(0, f.length - 4))], [true, true])
  check('Bluetooth app type', i.appType, 0x20)
  check('program from 0x12000, below NVM3', [i.progStart, (i.progEnd ?? 0x50000) <= 0x50000], [0x12000, true])
  check('unsigned, unencrypted', [i.signed, i.encrypted], [false, false])
  console.log(`         ${f.length} B, version ${i.version} (${i.versionText}), program 0x${i.progStart?.toString(16)}..0x${i.progEnd?.toString(16)}, `
    + `crc 0x${i.crc.toString(16)}, ${i.isBirbTag ? 'BirB product id' : 'no BirB product id'}`)
  for (const w of i.warnings) console.log(`         warning: ${w}`)
  check('gblLength = file size (nothing after END)', gblLength(f), f.length)
}

console.log(fail ? `\n${fail} FAILED` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
