/**
 * Check a firmware file (.gbl) before it goes anywhere near the tag.
 *
 * The tag's AppLoader writes the image straight over the running app as it
 * arrives (there is no second slot) and only checks the CRC after the last
 * byte, so a bad file is found out only once the old firmware is gone. What
 * the bootloader would reject, and some things it would accept but that would
 * hurt the tag, is checked here first.
 *
 * GBL format (Silicon Labs, btl_gbl_format.h): little-endian u32 tags,
 * [tagId][length][payload of length bytes], in the order
 *   HEADER, APPLICATION, [METADATA], PROG/ERASEPROG..., END(crc).
 * The END tag's CRC is plain CRC-32 (zlib) over every byte before the CRC.
 *
 * The tag's bootloader: Gecko v3.2, app area 0x12000.., no storage slot, no
 * signing enforced. NVM3 settings at 0x50000, which it would write over.
 */
import { crc32 } from './protocol.ts'

/** SL_APPLICATION_PRODUCT_ID a BirB Tag build carries: ASCII "BIRB-TAG-FW-V001". */
export const BIRB_PRODUCT_ID: Uint8Array = new TextEncoder().encode('BIRB-TAG-FW-V001')
/** The product id of test images for the simulated tag (src/sim/firmware.ts,
 *  npm run firmware:sim): random program data, so never for a real tag. */
export const SIM_PRODUCT_ID: Uint8Array = new TextEncoder().encode('BIRB-TAG-SIM-001')

export interface GblInfo {
  /** File size in bytes. */
  size: number
  /** CRC-32 of the file minus its last 4 bytes: what the END tag should hold. */
  crc: number
  /** The END tag is last and its CRC matches. */
  crcOk: boolean
  /** The END tag was reached, so crcOk means something. */
  crcChecked: boolean
  /** An APPLICATION tag was parsed, so version / productId are real. */
  hasApp: boolean
  /** ApplicationData.type; 0x20 = Bluetooth application. */
  appType: number
  /** ApplicationData.version: (major << 8) | minor on release builds, 1 on local ones. */
  version: number
  /** "0.25", or "unstamped build" (version 1). */
  versionText: string
  /** ApplicationData.productId (16 B). */
  productId: Uint8Array
  isBirbTag: boolean
  /** SIM_PRODUCT_ID: only the simulated tag may take it. */
  isSim: boolean
  signed: boolean
  encrypted: boolean
  /** Flash range the program data covers, [start, end); null if none found. */
  progStart: number | null
  progEnd: number | null
  /** Any entry here means: do not upload this file. */
  errors: string[]
  /** Worth telling the user; the file can still be uploaded. */
  warnings: string[]
}

/** Tag ids (btl_gbl_format.h). */
export const GBL_TAG = {
  HEADER: 0x03a617eb,
  APPLICATION: 0xf40a0af4,
  BOOTLOADER: 0xf50909f5,
  SE_UPGRADE: 0x5ea617eb,
  METADATA: 0xf60808f6,
  PROG: 0xfe0101fe,
  ERASEPROG: 0xfd0303fd,
  PROG_LZ4: 0xfd0505fd,
  PROG_LZMA: 0xfd0707fd,
  END: 0xfc0404fc,
  ENC_HEADER: 0xfb0505fb,
  ENC_INIT: 0xfa0606fa,
  ENC_GBL_DATA: 0xf90707f9,
  ENC_METADATA: 0xf80808f8,
  SIGNATURE: 0xf70a0af7,
  CERTIFICATE: 0xf30b0bf3,
  VERSION_DEPENDENCY: 0x76a617eb,
} as const

/** Where the app lives. It may not reach NVM3 at 0x50000: the tag's settings,
 *  PIN-independent config and the gallery index would be overwritten. */
export const APP_AREA = { start: 0x12000, end: 0x50000 } as const

/** ApplicationData.type bit for a Bluetooth application. */
const APP_TYPE_BLUETOOTH_APP = 0x20
/** EFR32BG22: 32 KiB RAM at 0x20000000. */
const RAM = { start: 0x2000_0000, end: 0x2000_8000 }

const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0
const hex = (n: number, w = 5) => `0x${n.toString(16).toUpperCase().padStart(w, '0')}`
const tagName = (id: number) =>
  (Object.entries(GBL_TAG).find(([, v]) => v === id)?.[0] ?? `unknown ${hex(id, 8)}`).replace(/_/g, ' ')

/** "0.25" from (major << 8) | minor; 1 (or 0): "unstamped build". */
export function gblVersionText(v: number): string {
  if (v <= 1) return 'unstamped build'
  return `${v >>> 8}.${v & 0xff}`
}

/** Bytes up to and including the END tag, or null if the tag chain never
 *  reaches one. The AppLoader ignores whatever follows END (the 0xFF padding of
 *  a final write), so this is the image it actually installs. */
export function gblLength(bytes: Uint8Array): number | null {
  let off = 0
  while (off + 8 <= bytes.length) {
    const id = u32(bytes, off), len = u32(bytes, off + 4)
    const next = off + 8 + len
    if (next > bytes.length) return null
    if (id === GBL_TAG.END) return next
    off = next
  }
  return null
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])

/** Parse and validate. Never throws: fatal problems land in `errors`. */
export function parseGbl(bytes: Uint8Array): GblInfo {
  const errors: string[] = []
  const warnings: string[] = []
  const info: GblInfo = {
    size: bytes.length, crc: 0, crcOk: false, crcChecked: false, hasApp: false, appType: 0, version: 0, versionText: 'unknown',
    productId: new Uint8Array(16), isBirbTag: false, isSim: false, signed: false, encrypted: false,
    progStart: null, progEnd: null, errors, warnings,
  }
  if (bytes.length >= 4) info.crc = crc32(bytes.subarray(0, bytes.length - 4))

  if (bytes.length < 16 || u32(bytes, 0) !== GBL_TAG.HEADER) {
    errors.push('Not a GBL firmware file (no GBL header). Pick the .gbl from the firmware build.')
    return info
  }

  let off = 0
  let endAt = -1
  let sawApp = false
  let sawProg = false
  let firstProgAddr: number | null = null
  let vectors: Uint8Array | null = null
  const ranges: [number, number][] = []

  while (off < bytes.length) {
    if (off + 8 > bytes.length) { errors.push(`The file ends inside a tag header at byte ${off}: it is truncated.`); break }
    const id = u32(bytes, off), len = u32(bytes, off + 4)
    const p = off + 8
    if (p + len > bytes.length) {
      errors.push(`The ${tagName(id)} tag at byte ${off} runs past the end of the file: it is truncated.`)
      break
    }
    const body = bytes.subarray(p, p + len)

    if (off === 0) {
      // HEADER: [version][type]. Version must be 3.x; type bit0 = encrypted,
      // bit8 = signed.
      if (len !== 8) { errors.push(`The GBL header is ${len} B, expected 8.`); break }
      const ver = u32(body, 0), type = u32(body, 4)
      if ((ver & 0xff00_0000) !== 0x0300_0000) errors.push(`GBL format version ${hex(ver, 8)} is not 3.x.`)
      info.encrypted = (type & 0x1) !== 0
      info.signed = (type & 0x100) !== 0
      if (info.encrypted) errors.push("The image is encrypted; the tag's bootloader has no key for it. Use an unencrypted build.")
      if (info.signed) warnings.push("The image is signed. The tag's bootloader doesn't require signatures, but it may reject one it has no key for.")
    } else switch (id) {
      case GBL_TAG.APPLICATION: {
        if (sawApp) { errors.push('The file has two APPLICATION tags.'); break }
        sawApp = true
        if (sawProg) errors.push('The APPLICATION tag comes after the program data.')
        if (len !== 28) { errors.push(`The APPLICATION tag is ${len} B, expected 28.`); break }
        info.appType = u32(body, 0)
        info.version = u32(body, 4)
        info.versionText = gblVersionText(info.version)
        info.productId = new Uint8Array(body.subarray(12, 28))
        info.isBirbTag = sameBytes(info.productId, BIRB_PRODUCT_ID)
        info.isSim = sameBytes(info.productId, SIM_PRODUCT_ID)
        if ((info.appType & APP_TYPE_BLUETOOTH_APP) === 0) {
          errors.push(`This is not a Bluetooth application image (type ${hex(info.appType, 2)}, expected 0x20).`)
        }
        break
      }
      case GBL_TAG.PROG:
      case GBL_TAG.ERASEPROG: {
        if (len < 4) { errors.push(`A program tag at byte ${off} is too short.`); break }
        const addr = u32(body, 0)
        const n = len - 4
        if (!sawProg) {
          firstProgAddr = addr
          if (n >= 8) vectors = body.subarray(4, 12)
        }
        sawProg = true
        ranges.push([addr, addr + n])
        break
      }
      case GBL_TAG.METADATA:
        break
      case GBL_TAG.SIGNATURE:
      case GBL_TAG.CERTIFICATE:
        if (!info.signed) errors.push(`The file has a ${tagName(id)} tag but its header doesn't say it is signed.`)
        break
      case GBL_TAG.END:
        endAt = off
        if (len !== 4) errors.push(`The END tag is ${len} B, expected 4.`)
        break
      case GBL_TAG.HEADER:
        errors.push(`A second GBL header at byte ${off}.`)
        break
      case GBL_TAG.BOOTLOADER:
        errors.push('The file upgrades the bootloader. That erases the app and is not supported here.')
        break
      case GBL_TAG.SE_UPGRADE:
        errors.push('The file upgrades the Secure Element firmware. Not supported here.')
        break
      case GBL_TAG.PROG_LZ4:
      case GBL_TAG.PROG_LZMA:
        errors.push("The image is compressed; the tag's bootloader can't decompress it. Build the GBL without --compress.")
        break
      case GBL_TAG.ENC_HEADER:
      case GBL_TAG.ENC_INIT:
      case GBL_TAG.ENC_GBL_DATA:
      case GBL_TAG.ENC_METADATA:
        errors.push("The image is encrypted; the tag's bootloader has no key for it. Use an unencrypted build.")
        break
      case GBL_TAG.VERSION_DEPENDENCY:
        errors.push("The file has a version-dependency tag, which the tag's bootloader can't parse.")
        break
      default:
        errors.push(`Unknown GBL tag ${hex(id, 8)} at byte ${off}.`)
    }
    off = p + len
    if (endAt >= 0) break
  }

  // END must be there, be last, and carry the CRC of everything before it.
  if (endAt < 0) {
    if (!errors.some((e) => e.includes('truncated'))) errors.push('The file has no END tag: it is truncated or damaged.')
  } else if (off !== bytes.length) {
    errors.push(`${bytes.length - off} B follow the END tag. The file is damaged, or not a plain GBL.`)
  } else if (bytes.length - endAt === 12) {
    info.crcChecked = true
    info.crcOk = u32(bytes, bytes.length - 4) === info.crc
    if (!info.crcOk) errors.push('CRC mismatch: the file is damaged (a partial download?). Get it again.')
  }

  info.hasApp = sawApp
  if (!sawApp) errors.push('The file has no APPLICATION tag.')
  if (!sawProg) {
    errors.push('The file has no program data.')
  } else {
    info.progStart = Math.min(...ranges.map((r) => r[0]))
    info.progEnd = Math.max(...ranges.map((r) => r[1]))
    if (firstProgAddr !== APP_AREA.start) {
      errors.push(`The program starts at ${hex(firstProgAddr ?? 0)}, not at the tag's app area ${hex(APP_AREA.start)}: built for another bootloader?`)
    }
    if (ranges.some(([a, b]) => a < APP_AREA.start || b > APP_AREA.end)) {
      const worst = ranges.find(([a, b]) => a < APP_AREA.start || b > APP_AREA.end)!
      errors.push(worst[1] > APP_AREA.end
        ? `The program reaches ${hex(info.progEnd)}, past ${hex(APP_AREA.end)}: it would overwrite the tag's stored settings.`
        : `Program data at ${hex(worst[0])} is below the app area (${hex(APP_AREA.start)}): it would hit the bootloader.`)
    }
    // Cortex-M vector table: initial SP inside RAM, reset handler a Thumb
    // (odd) address inside the image. A partial or wrongly linked image fails.
    if (!vectors) {
      errors.push('The program data is too short to hold a vector table.')
    } else if (firstProgAddr === APP_AREA.start) {
      const sp = u32(vectors, 0), rv = u32(vectors, 4)
      if (sp < RAM.start || sp > RAM.end) errors.push(`The initial stack pointer ${hex(sp, 8)} is not in RAM: not an app for this chip.`)
      const entry = rv & ~1
      if ((rv & 1) === 0 || entry < info.progStart || entry >= info.progEnd) {
        errors.push(`The reset vector ${hex(rv, 8)} does not point into the image.`)
      }
    }
  }

  if (sawApp) {
    if (info.isSim) {
      warnings.push('Test firmware for the simulated tag only.')
    } else if (!info.isBirbTag) {
      warnings.push(info.productId.every((b) => b === 0)
        ? "The file doesn't say it is BirB Tag firmware (no product id). Make sure it is: stock OpenDisplay firmware has no PIN and no gallery."
        : 'The file is marked for another product, not the BirB Tag.')
    }
    if (info.version <= 1) {
      warnings.push("The file carries no version number (a local build): you'll see which version it is once it's installed.")
    }
  }
  return info
}
