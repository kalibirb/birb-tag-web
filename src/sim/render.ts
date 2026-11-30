/** Panel frames -> pixels, in the colours of real e-paper rather than pure sRGB. */
import { unpackPanelNative, displaySize, type Orientation, type Panel } from '../lib/panel.ts'

/* Ink (INK value) -> RGB as the glass actually looks: warm white, soft black. */
export const GLASS: [number, number, number][] = [
  [30, 29, 27],      // 0 black
  [238, 235, 225],   // 1 white
  [226, 186, 40],    // 2 yellow
  [190, 50, 38],     // 3 red
]

export function frameToImageData(frame: Uint8Array, o: Orientation, panel: Panel): ImageData {
  const { width, height } = displaySize(o, panel)
  const inks = unpackPanelNative(frame, o, panel)
  const img = new ImageData(width, height)
  for (let i = 0; i < inks.length; i++) {
    const c = GLASS[inks[i]] ?? GLASS[1]
    img.data[i * 4] = c[0]; img.data[i * 4 + 1] = c[1]; img.data[i * 4 + 2] = c[2]; img.data[i * 4 + 3] = 255
  }
  return img
}

/** One flat ink over the whole panel (for the refresh flash). */
export function solid(o: Orientation, panel: Panel, ink: number): ImageData {
  const { width, height } = displaySize(o, panel)
  const img = new ImageData(width, height)
  const c = GLASS[ink]
  for (let i = 0; i < width * height; i++) {
    img.data[i * 4] = c[0]; img.data[i * 4 + 1] = c[1]; img.data[i * 4 + 2] = c[2]; img.data[i * 4 + 3] = 255
  }
  return img
}

export function invert(img: ImageData): ImageData {
  const out = new ImageData(img.width, img.height)
  for (let i = 0; i < img.data.length; i += 4) {
    out.data[i] = 255 - img.data[i]; out.data[i + 1] = 255 - img.data[i + 1]
    out.data[i + 2] = 255 - img.data[i + 2]; out.data[i + 3] = 255
  }
  return out
}

/** A PNG data URL of a frame, as the app's Create pane would have made. */
export function frameToDataUrl(frame: Uint8Array, o: Orientation, panel: Panel): string {
  const img = frameToImageData(frame, o, panel)
  const c = document.createElement('canvas')
  c.width = img.width; c.height = img.height
  c.getContext('2d')!.putImageData(img, 0, 0)
  return c.toDataURL('image/png')
}
