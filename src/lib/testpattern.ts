/**
 * The colour test picture: every hue across the width, light to dark down the
 * height, then a grey ramp and the four pure inks.
 */
import type { Size } from './panel.ts'

function hsl(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
    : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x]
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)]
}

/** The four inks, in their pure colours, for the swatch strip. */
const INKS: [number, number, number][] = [[0, 0, 0], [255, 255, 255], [255, 255, 0], [255, 0, 0]]

/** RGBA pixels for a screen this size (display px: displaySize). */
export function testPatternPixels({ width: W, height: H }: Size): { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> } {
  const data = new Uint8ClampedArray(W * H * 4)
  const field = Math.round(H * 0.72)          // the rainbow
  const ramp = Math.round(H * 0.86)           // then the grey ramp; then the inks
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let px: [number, number, number]
      if (y === field || y === ramp) px = [0, 0, 0]                 // thin rules between sections
      else if (y < field) px = hsl((x / (W - 1)) * 359.9, 1, 0.94 - 0.84 * (y / (field - 1)))
      else if (y < ramp) { const v = Math.round((x / (W - 1)) * 255); px = [v, v, v] }
      else px = INKS[Math.min(3, Math.floor((x / W) * 4))]
      const i = (y * W + x) * 4
      data[i] = px[0]; data[i + 1] = px[1]; data[i + 2] = px[2]; data[i + 3] = 255
    }
  }
  return { width: W, height: H, data }
}

/** The same, as ImageData (browser only). */
export function testPattern(size: Size): ImageData {
  const { width, height, data } = testPatternPixels(size)
  return new ImageData(data, width, height)
}
