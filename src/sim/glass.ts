/** The tag's glass on a canvas: the picture it shows, and a refresh as e-paper does it. */
import { useEffect, type RefObject } from 'react'
import { displaySize, type Orientation } from '../lib/panel.ts'
import { frameToImageData, invert, solid } from './render.ts'
import type { SimView } from './tag.ts'

/** Keep `ref`'s canvas drawn, calling `drawn` after each change (each frame of a refresh). `frames`: the window to
 *  run frames on, if not the canvas's own (a panel in a window of its own runs while this page is hidden). */
export function useGlass(ref: RefObject<HTMLCanvasElement | null>, view: Pick<SimView, 'screen' | 'paint' | 'panel'>, orientation: Orientation,
  drawn?: () => void, frames?: () => Window | null | undefined) {
  const { screen, paint, panel } = view
  const { width, height } = displaySize(orientation, panel)
  useEffect(() => {
    const cv = ref.current
    const ctx = cv?.getContext('2d')
    if (!cv || !ctx) return
    const still = frameToImageData(screen, orientation, panel)
    if (!paint) { ctx.putImageData(still, 0, 0); drawn?.(); return }

    // An e-paper refresh: inverse, black, white, the colour passes, then the
    // new picture settling in.
    const next = frameToImageData(paint.to, orientation, panel)
    const stages: ImageData[] = [invert(still), solid(orientation, panel, 0), solid(orientation, panel, 1),
      solid(orientation, panel, 3), solid(orientation, panel, 2), solid(orientation, panel, 1)]
    const win = frames?.() ?? cv.ownerDocument.defaultView ?? window
    const nextCanvas = cv.ownerDocument.createElement('canvas')
    nextCanvas.width = width; nextCanvas.height = height
    nextCanvas.getContext('2d')!.putImageData(next, 0, 0)
    let raf = 0
    const draw = () => {
      const t = Math.min(1, (performance.now() - paint.startedAt) / paint.ms)
      if (t < 0.6) {
        ctx.putImageData(stages[Math.min(stages.length - 1, Math.floor((t / 0.6) * stages.length))], 0, 0)
      } else {
        ctx.putImageData(stages[stages.length - 1], 0, 0)
        ctx.globalAlpha = Math.min(1, (t - 0.6) / 0.3)
        ctx.drawImage(nextCanvas, 0, 0)
        ctx.globalAlpha = 1
      }
      drawn?.()
      if (t < 1) raf = win.requestAnimationFrame(draw)
    }
    draw()
    return () => win.cancelAnimationFrame(raf)
  }, [ref, screen, paint, orientation, panel, width, height, drawn, frames])
}
