/** Procedural sample pictures for the demo's slots, drawn for rot 0, where
 *  native (x, y) is what the viewer sees. */
import { DEFAULT_PANEL, type Panel } from '../lib/panel.ts'

/** A frame for `panel` from an ink (0 black, 1 white, 2 yellow, 3 red) at each native pixel. */
function paint(panel: Panel, fn: (x: number, y: number) => number): Uint8Array {
  const { nativeWidth: W, nativeHeight: H, rowBytes } = panel
  const f = new Uint8Array(panel.frameBytes)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    f[y * rowBytes + (x >> 2)] |= (panel.wire[fn(x, y) & 3] & 3) << (6 - 2 * (x & 3))
  }
  return f
}

/** Four ink bands, top to bottom. */
export const bands = (p: Panel = DEFAULT_PANEL) => paint(p, (_x, y) => [0, 2, 3, 1][Math.floor(y / (p.nativeHeight / 4))])

/** A red sun over yellow sand, black horizon line. */
export const sunset = (p: Panel = DEFAULT_PANEL) => paint(p, (x, y) => {
  const W = p.nativeWidth, H = p.nativeHeight
  const dx = x - W * 0.5, dy = y - H * 0.47
  if (y > H * 0.74) return 2
  if (Math.abs(y - H * 0.74) < 3) return 0
  return dx * dx + dy * dy < 56 * 56 ? 3 : 1
})

/** A black-and-white checker with a red frame. */
export const checker = (p: Panel = DEFAULT_PANEL) => paint(p, (x, y) => {
  if (x < 8 || y < 8 || x >= p.nativeWidth - 8 || y >= p.nativeHeight - 8) return 3
  return ((x >> 4) + (y >> 4)) & 1 ? 0 : 1
})

/** A backdrop for the demo's live text. */
export const ticket = (p: Panel = DEFAULT_PANEL) => paint(p, (_x, y) => {
  const H = p.nativeHeight
  return y >= H - 60 ? 2 : y >= H - 62 ? 0 : 1
})

/** A little house: Home Assistant's picture in the simulator. */
export const house = (p: Panel = DEFAULT_PANEL) => paint(p, (x, y) => {
  const W = p.nativeWidth, H = p.nativeHeight
  const cx = W / 2, top = H * 0.3, eave = H * 0.45, floor = H * 0.72, half = W * 0.38
  if (y >= eave && y < floor && Math.abs(x - cx) < half * 0.8) {
    return Math.abs(x - cx - half * 0.3) < W * 0.08 && y > eave + H * 0.05 && y < eave + H * 0.12 ? 2 : 0
  }
  if (y >= top && y < eave && Math.abs(x - cx) < ((y - top) / (eave - top)) * half) return 3
  return y >= floor && y < floor + 3 ? 0 : 1
})
