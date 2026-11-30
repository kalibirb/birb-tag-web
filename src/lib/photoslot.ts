/**
 * What stands in a template's photo slot until a picture's added: a head and
 * shoulders in exact inks at the frame's own size, so it needs no dithering.
 * An ordinary picture (Layer.blank marks it), but drawn in whole pixels however
 * its frame changes (image.ts drawPhotos), so those inks stay the only ones.
 *
 * No DOM until photoFile: the drawing runs in Node tests.
 */
import { INK_CODE } from './compose.ts'
import { INK_RGB } from './panel.ts'
import type { TemplatePhoto } from './templates.ts'

/** How big the head and shoulders are, in `s` below. */
const HEAD = { r: 0.2, up: 0.64 }
const SHOULDERS = { rx: 0.42, ry: 0.38 }
/** How far the figure may reach past a tall frame's sides, so it isn't lost at the bottom. */
const OVER = 1.2

/** One byte a pixel, 1 where the figure is, standing on the bottom edge of a w x h frame, in its middle. */
export function figureMask(w: number, h: number): Uint8Array {
  const s = Math.min(w * OVER, h), mid = (w - 1) / 2, out = new Uint8Array(w * h)
  const r = HEAD.r * s, headY = h - HEAD.up * s, rx = SHOULDERS.rx * s, ry = SHOULDERS.ry * s
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - mid
      if (dx * dx + (y - headY) ** 2 <= r * r || (dx / rx) ** 2 + ((y - h) / ry) ** 2 <= 1) out[y * w + x] = 1
    }
  }
  return out
}

/** RGBA, `figure` on `field`, as this frame has it. */
export function figurePixels({ frame: { w, h }, field, figure }: TemplatePhoto): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(w * h * 4), on = INK_RGB[INK_CODE[figure]], off = INK_RGB[INK_CODE[field]]
  figureMask(w, h).forEach((m, i) => { out.set(m ? on : off, i * 4); out[i * 4 + 3] = 255 })
  return out
}

/** The placeholder as a file, for the path every picture takes (Create.tsx readPicture). */
export async function photoFile(photo: TemplatePhoto): Promise<File> {
  const { w, h } = photo.frame, c = document.createElement('canvas')
  c.width = w; c.height = h
  c.getContext('2d')!.putImageData(new ImageData(figurePixels(photo), w, h), 0, 0)
  const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/png'))
  c.width = 0; c.height = 0
  if (!blob) throw new Error("The photo slot couldn't be drawn.")
  return new File([blob], 'Photo', { type: 'image/png' })
}
