/**
 * Firmware files for the simulator and the tests: GBLs laid out the way
 * `commander gbl create --app` writes them (HEADER, APPLICATION, one ERASEPROG
 * at 0x12000, END + CRC-32), with a plausible Cortex-M vector table, so the
 * page's checks (lib/gbl.ts) and the simulated AppLoader accept them. The
 * pieces are exported so tests can build broken ones.
 */
import { crc32 } from '../lib/protocol.ts'
import { APP_AREA, BIRB_PRODUCT_ID, GBL_TAG } from '../lib/gbl.ts'

export interface GblTag { id: number; payload: Uint8Array }

const u32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]

/** HEADER: GBL format 3.0, type bits (1 = encrypted, 0x100 = signed). */
export const headerTag = (type = 0): GblTag =>
  ({ id: GBL_TAG.HEADER, payload: Uint8Array.from([...u32(0x0300_0000), ...u32(type)]) })

/** APPLICATION: [type][version][capabilities][productId:16]. */
export function appTag(o: { type?: number; version?: number; productId?: Uint8Array } = {}): GblTag {
  const p = new Uint8Array(28)
  p.set(u32(o.type ?? 0x20), 0)
  p.set(u32(o.version ?? 1), 4)
  p.set((o.productId ?? BIRB_PRODUCT_ID).subarray(0, 16), 12)
  return { id: GBL_TAG.APPLICATION, payload: p }
}

/** PROG / ERASEPROG: [flash address][data]. */
export function progTag(addr: number, data: Uint8Array, erase = true): GblTag {
  const p = new Uint8Array(4 + data.length)
  p.set(u32(addr), 0)
  p.set(data, 4)
  return { id: erase ? GBL_TAG.ERASEPROG : GBL_TAG.PROG, payload: p }
}

/** Program bytes: vector table (initial SP, reset handler), then filler. */
export function appImage(size: number, o: { sp?: number; reset?: number; seed?: number } = {}): Uint8Array {
  const d = new Uint8Array(Math.max(8, size))
  let x = (o.seed ?? 0x5eed) >>> 0
  for (let i = 8; i < d.length; i++) { x = (x * 1103515245 + 12345) >>> 0; d[i] = (x >>> 16) & 0xff }
  d.set(u32(o.sp ?? 0x2000_0ac8), 0)
  d.set(u32(o.reset ?? ((APP_AREA.start + Math.min(0xf90, d.length - 2)) | 1)), 4)
  return d
}

/** Pack tags and close with END, whose CRC-32 covers every byte before it. */
export function packGbl(tags: GblTag[], o: { badCrc?: boolean; noEnd?: boolean } = {}): Uint8Array {
  const body = tags.reduce((n, t) => n + 8 + t.payload.length, 0)
  const out = new Uint8Array(body + (o.noEnd ? 0 : 12))
  let off = 0
  for (const t of tags) {
    out.set(u32(t.id), off)
    out.set(u32(t.payload.length), off + 4)
    out.set(t.payload, off + 8)
    off += 8 + t.payload.length
  }
  if (!o.noEnd) {
    out.set(u32(GBL_TAG.END), off)
    out.set(u32(4), off + 4)
    const crc = crc32(out.subarray(0, off + 8))
    out.set(u32(o.badCrc ? crc ^ 1 : crc), off + 8)
  }
  return out
}

/** A valid BirB Tag firmware file: `version` is (major << 8) | minor, `size`
 *  the program bytes. */
export function sampleGbl(o: { version?: number; size?: number; productId?: Uint8Array; seed?: number } = {}): Uint8Array {
  return packGbl([
    headerTag(),
    appTag({ version: o.version ?? 0x0033, productId: o.productId }),
    progTag(APP_AREA.start, appImage(o.size ?? 24 * 1024, { seed: o.seed })),
  ])
}
