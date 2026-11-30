/**
 * A stored slot's frame, made again from its preview, so its link can be
 * changed without remaking the picture. The link rides on WRITE_START, which
 * erases the slot, and the tag takes the slot back only with the whole frame
 * streamed again under the CRC-32 it had (live-spec 2.15); no opcode reads a
 * frame back. So this browser needs the exact bytes.
 *
 * The preview cache (lib/cache.ts) keeps a PNG per frame CRC. A picture of at
 * most four colours is packed every way it can map onto the panel (each
 * orientation of its size, each assignment of its colours to inks, the tag's
 * ink order), and the one whose CRC-32 is the slot's is the frame. A preview
 * with live values painted in, or from a palette that gave two inks one
 * colour, matches none: then there is no frame, never a wrong one.
 *
 * Pure: no DOM, no IndexedDB. The PNG is decoded by the caller.
 */
import { crc32 } from './protocol.ts'
import { INK, INK_RGB, ORIENTATIONS, displaySize, packPanelNative, type Ink, type Orientation, type Panel } from './panel.ts'

/** RGBA pixels, row-major: an ImageData, or anything shaped like one. */
export interface Pixels { width: number; height: number; data: ArrayLike<number> }

/** What the tag says the slot holds: LIST's frame CRC, INFO's frame length. */
export interface FrameWant { crc32: number; frameBytes: number }

/** The four inks in INK order, as a palette packPanelNative resolves to
 *  themselves (inksByRank: darkest black, lightest white, the greener of
 *  the two left yellow) -- so a picture's index i packs as ink i. */
const INK_PALETTE = ([INK.BLACK, INK.WHITE, INK.YELLOW, INK.RED] as Ink[]).map((k) => {
  const [r, g, b] = INK_RGB[k]
  return { r, g, b }
})

/** Every way to give `k` colours an ink each, no ink twice: 4, 12, 24 or 24 ways. */
function assignments(k: number): Ink[][] {
  const out: Ink[][] = []
  const walk = (at: Ink[]) => {
    if (at.length === k) { out.push(at); return }
    for (const ink of [INK.BLACK, INK.WHITE, INK.YELLOW, INK.RED] as Ink[]) if (!at.includes(ink)) walk([...at, ink])
  }
  walk([])
  return out
}

/** The orientations whose display size is w x h on this panel: two (a view
 *  and its flip), or none. */
export function viewsOfSize(w: number, h: number, panel: Panel): Orientation[] {
  return ORIENTATIONS.map((o) => o.key).filter((o) => {
    const s = displaySize(o, panel)
    return s.width === w && s.height === h
  })
}

/**
 * The frame a preview shows, or null: only a frame whose CRC-32 is
 * `want.crc32` and whose length is `want.frameBytes` (and the panel's) comes
 * back. Null for a picture of more than four colours, of a size the panel
 * has no view of, or that no orientation and ink assignment packs to.
 */
export function frameFromPreview(px: Pixels, want: FrameWant, panel: Panel): Uint8Array | null {
  if (panel.frameBytes !== want.frameBytes) return null
  const n = px.width * px.height
  if (!n || px.data.length !== n * 4) return null
  const views = viewsOfSize(px.width, px.height, panel)
  if (!views.length) return null

  // Each pixel's colour, by its first appearance; alpha too, so a pixel that
  // isn't opaque is a colour of its own (Create's previews are opaque).
  const colours: number[] = []
  const idx = new Uint8Array(n)
  const d = px.data
  for (let i = 0; i < n; i++) {
    const c = ((d[i * 4] << 24) | (d[i * 4 + 1] << 16) | (d[i * 4 + 2] << 8) | d[i * 4 + 3]) >>> 0
    let k = colours.indexOf(c)
    if (k < 0) {
      if (colours.length === 4) return null
      k = colours.push(c) - 1
    }
    idx[i] = k
  }

  const ways = assignments(colours.length)
  // The geometry is packed once per view, through the packer itself, with
  // the colour indices as the codes (an identity wire); each assignment is
  // then a byte table over its four 2-bit fields.
  const geometry: Panel = { ...panel, wire: [0, 1, 2, 3] }
  for (const o of views) {
    const base = packPanelNative(idx, INK_PALETTE, o, geometry)
    for (const inkOf of ways) {
      const code = [0, 1, 2, 3].map((k) => panel.wire[inkOf[k] ?? INK.WHITE] & 3)
      const lut = new Uint8Array(256)
      for (let b = 0; b < 256; b++) {
        lut[b] = (code[(b >> 6) & 3] << 6) | (code[(b >> 4) & 3] << 4) | (code[(b >> 2) & 3] << 2) | code[b & 3]
      }
      const out = new Uint8Array(base.length)
      for (let i = 0; i < base.length; i++) out[i] = lut[base[i]]
      if (out.length === want.frameBytes && crc32(out) === want.crc32) return out
    }
  }
  return null
}
