/**
 * The tag in 3D (experimental): drag to spin it, pinch to come closer, press
 * its button with a tap. The glass and the LED are the simulated tag's own,
 * live. model3d.ts has the cases and draws them.
 *
 * It is all in a <dialog>: an open one in the panel as any box is, a modal one
 * (the top layer, over everything) for full screen. The canvas stays where it
 * is, so nothing is made again. A phone hides its own bars too where it can
 * (an iPhone can't).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { faExpand, faRotate, faXmark } from '@fortawesome/free-solid-svg-icons'
import { DEFAULT_ORIENTATION, displaySize, type Orientation } from '../lib/panel.ts'
import { cx } from '../components/ui.tsx'
import { Icon } from '../components/icons.tsx'
import { useGlass } from './glass.ts'
import { MODELS, Tag3d, drawLogo, hitsButton, rollOf, type Vec3 } from './model3d.ts'
import type { SimView } from './tag.ts'

const REST = { yaw: -0.36, pitch: 0.18 }
const TILT = 1.35
const ease = (t: number) => 1 - (1 - t) ** 3

/** An LED colour ('#rrggbb' or 'rgb(r, g, b)') as 0..1, or dark. */
function rgbOf(c: string | null): Vec3 {
  if (!c) return [0, 0, 0]
  const hex = /^#([0-9a-f]{6})$/i.exec(c)
  if (hex) { const n = parseInt(hex[1], 16); return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255] }
  const m = c.match(/[\d.]+/g)
  return m && m.length >= 3 ? [Number(m[0]) / 255, Number(m[1]) / 255, Number(m[2]) / 255] : [0, 0, 0]
}

const ROUND = 'grid place-items-center rounded-block bg-[#141311]/80 text-[#f1eee6] hover:bg-[#141311]'

export default function Sim3d({ view, orientation, led, big, down, onPress, onFail, bar }: {
  view: SimView; orientation: Orientation; led: string | null; big?: boolean
  /** The button is in (here, or on the panel). */
  down: boolean
  /** The tag's button, down and up; null while it can't be pressed. */
  onPress: ((down: boolean) => void) | null
  /** No WebGL 2 here. */
  onFail: () => void
  /** Along the bottom in full screen. */
  bar: ReactNode
}) {
  const box = useRef<HTMLDialogElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const under = useRef<HTMLDivElement>(null)
  const [full, setFull] = useState(false)
  const model = MODELS[view.panel.key]
  const cv = useRef<HTMLCanvasElement>(null)
  const glass = useRef<HTMLCanvasElement>(null)
  const tag = useRef<Tag3d | null>(null)
  const frame = useRef(0)
  const dirty = useRef(true)
  /** Turning on after a drag (a fling), or to a pose asked for. */
  const move = useRef<{ vy: number; vp: number; at: number } | { from: [number, number, number]; to: [number, number, number]; at: number } | null>(null)
  const pose = useRef({ ...REST, roll: rollOf(orientation), zoom: 1 })
  const points = useRef(new Map<number, { x: number; y: number }>())
  const drag = useRef<{ t: number; vy: number; vp: number; gap: number } | null>(null)
  const pressing = useRef<number | null>(null)
  /** The last touch was on the button: two of those are presses, not a double-click. */
  const tapped = useRef(false)
  const { width, height } = displaySize(DEFAULT_ORIENTATION, view.panel)
  const win = useCallback(() => cv.current?.ownerDocument.defaultView, [])
  const fail = useRef(onFail)
  const isDown = useRef(down)
  const light = useRef<Vec3>([0, 0, 0])
  useEffect(() => { fail.current = onFail })

  /** How much of the canvas the bar is under (on a short screen it's beside the tag: see its classes). */
  const foot = useCallback(() => {
    const c = cv.current, b = under.current
    return c && b && (win()?.innerHeight ?? 0) > 500 ? Math.max(0, c.clientHeight - b.offsetTop) : 0
  }, [win])

  /** Draw again on the next frame of the window it is in, and go on while it turns by itself. */
  const need = useCallback(() => {
    const w = win()
    if (!w || frame.current) return
    const step = () => {
      frame.current = 0
      const t = tag.current
      if (!t) return
      const p = pose.current, mv = move.current, now = performance.now()
      if (mv && 'to' in mv) {
        const k = Math.min(1, (now - mv.at) / 420), e = ease(k)
        p.yaw = mv.from[0] + (mv.to[0] - mv.from[0]) * e
        p.pitch = mv.from[1] + (mv.to[1] - mv.from[1]) * e
        p.zoom = mv.from[2] + (mv.to[2] - mv.from[2]) * e
        if (k >= 1) move.current = null
      } else if (mv) {
        const dt = Math.min(50, now - mv.at), f = Math.exp(-dt / 320)
        mv.at = now
        p.yaw += mv.vy * dt; p.pitch = Math.max(-TILT, Math.min(TILT, p.pitch + mv.vp * dt))
        mv.vy *= f; mv.vp *= f
        if (Math.abs(mv.vy) + Math.abs(mv.vp) < 2e-5) move.current = null
      }
      const want = isDown.current ? 1 : 0
      if (Math.abs(t.press - want) > 0.01) t.press += (want - t.press) * 0.5
      else t.press = want
      if (dirty.current && glass.current) { dirty.current = false; t.set('screen', glass.current) }
      t.pose = p
      t.led = light.current
      t.draw(Math.min(2.5, w.devicePixelRatio || 1), foot())
      if (move.current || t.press !== want) frame.current = w.requestAnimationFrame(step)
    }
    frame.current = w.requestAnimationFrame(step)
  }, [win, foot])

  const onGlass = useCallback(() => { dirty.current = true; need() }, [need])
  useGlass(glass, view, DEFAULT_ORIENTATION, onGlass, win)

  // The renderer: made with the canvas, and again if the browser takes its context away and gives it back.
  useEffect(() => {
    const c = cv.current
    if (!c) return
    let logo: HTMLCanvasElement | null = null, off = false
    const make = () => {
      try { tag.current = new Tag3d(c, model) } catch { fail.current(); return }
      logo ??= document.createElement('canvas')
      drawLogo(logo, model.logo)
      tag.current.set('logo', logo)
      dirty.current = true
      need()
    }
    make()
    // The logo's own letters, once they are here.
    void Promise.all(['900 112px "Urbanist Variable"', '800 70px "Urbanist Variable"'].map((f) => document.fonts.load(f, 'BirB Tag'))).then(() => {
      if (off || !logo || !tag.current) return
      drawLogo(logo, model.logo)
      tag.current.set('logo', logo)
      need()
    }).catch(() => {})
    const lost = (e: Event) => { e.preventDefault(); tag.current = null }
    c.addEventListener('webglcontextlost', lost)
    c.addEventListener('webglcontextrestored', make)
    const w = c.ownerDocument.defaultView ?? window
    const ro = new w.ResizeObserver(() => need())
    ro.observe(c)
    // Another screen, or the browser's zoom: the size is the same, the pixels are not.
    let mq: MediaQueryList | null = null
    const sharp = () => {
      mq?.removeEventListener('change', sharp)
      mq = w.matchMedia(`(resolution: ${w.devicePixelRatio}dppx)`)
      mq.addEventListener('change', sharp)
      need()
    }
    sharp()
    // A pinch on a trackpad (the wheel with ctrl) comes closer; a plain wheel scrolls the panel.
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      pose.current.zoom = Math.max(0.8, Math.min(3, pose.current.zoom * Math.exp(-e.deltaY / 180)))
      need()
    }
    c.addEventListener('wheel', wheel, { passive: false })
    return () => {
      off = true
      c.removeEventListener('webglcontextlost', lost)
      c.removeEventListener('webglcontextrestored', make)
      c.removeEventListener('wheel', wheel)
      ro.disconnect()
      mq?.removeEventListener('change', sharp)
      if (frame.current) w.cancelAnimationFrame(frame.current)
      frame.current = 0
      tag.current?.dispose()
      tag.current = null
    }
  }, [need, model])

  // In the panel, or over everything.
  useLayoutEffect(() => {
    const d = box.current, c = cv.current
    if (!d) return
    if (!full) { d.setAttribute('open', ''); return }
    d.close()
    d.showModal()
    const html = d.ownerDocument.documentElement, overflow = html.style.overflow
    html.style.overflow = 'hidden'
    return () => {
      html.style.overflow = overflow
      d.close()
      c?.focus({ preventScroll: true })
    }
  }, [full])
  // The whole screen, on a phone: leaving that (its back gesture) leaves this.
  useEffect(() => {
    const el = stage.current, doc = el?.ownerDocument
    if (!full || !el || !doc) return
    let mine = false, gone = false
    if (doc.defaultView?.matchMedia('(pointer: coarse)').matches) {
      Promise.resolve(el.requestFullscreen?.({ navigationUI: 'hide' })).then(() => {
        if (gone) { if (doc.fullscreenElement === el) void doc.exitFullscreen().catch(() => {}) } else mine = doc.fullscreenElement === el
      }).catch(() => {})
    }
    const change = () => { if (doc.fullscreenElement === el) mine = true; else if (mine) setFull(false) }
    doc.addEventListener('fullscreenchange', change)
    return () => {
      gone = true
      doc.removeEventListener('fullscreenchange', change)
      if (doc.fullscreenElement === el) void doc.exitFullscreen().catch(() => {})
    }
  }, [full])

  useEffect(() => { light.current = rgbOf(led); need() }, [led, need])
  useEffect(() => { isDown.current = down; need() }, [down, need])
  useEffect(() => { pose.current.roll = rollOf(orientation); need() }, [orientation, need])

  const calm = () => !!win()?.matchMedia('(prefers-reduced-motion: reduce)').matches
  const go = (yaw: number, pitch: number, zoom = 1) => {
    const p = pose.current
    if (calm()) { move.current = null; p.yaw = yaw; p.pitch = pitch; p.zoom = zoom } else move.current = { from: [p.yaw, p.pitch, p.zoom], to: [yaw, pitch, zoom], at: performance.now() }
    need()
  }
  /** The same pose, as few turns away as can be. */
  const near = (yaw: number) => yaw + Math.round((pose.current.yaw - yaw) / (2 * Math.PI)) * 2 * Math.PI
  const over = () => {
    const back = Math.cos(pose.current.yaw) < 0
    go(near(back ? REST.yaw : Math.PI + REST.yaw), REST.pitch)
  }
  const face = () => go(near(0), 0)

  const letGo = useCallback((id?: number) => {
    if (pressing.current === null || (id !== undefined && pressing.current !== id)) return
    pressing.current = null
    onPress?.(false)
  }, [onPress])
  useEffect(() => { if (!onPress) letGo() }, [onPress, letGo])
  const held = useRef(letGo)
  useEffect(() => { held.current = letGo })
  useEffect(() => () => held.current(), [])

  const at = (e: PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), h = r.height - foot()
    return { nx: ((e.clientX - r.left) / r.width) * 2 - 1, ny: 1 - ((e.clientY - r.top) / h) * 2, aspect: r.width / h }
  }
  const gapOf = () => { const [a, b] = [...points.current.values()]; return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0 }
  const onDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const { nx, ny, aspect } = at(e)
    if (onPress && !points.current.size && hitsButton(nx, ny, aspect, pose.current, model, e.pointerType === 'mouse' ? 0.8 : 3)) {
      // The panel's button lets go as it loses the focus: that first.
      e.currentTarget.focus({ preventScroll: true })
      tapped.current = true
      pressing.current = e.pointerId
      onPress(true)
      return
    }
    tapped.current = false
    move.current = null
    points.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    drag.current = { t: performance.now(), vy: 0, vp: 0, gap: gapOf() }
  }
  const onMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const was = points.current.get(e.pointerId), d = drag.current
    if (!was || !d) {
      const { nx, ny, aspect } = at(e)
      e.currentTarget.style.cursor = pressing.current === null && onPress && hitsButton(nx, ny, aspect, pose.current, model) ? 'pointer' : 'grab'
      return
    }
    const p = pose.current, now = performance.now(), dx = e.clientX - was.x, dy = e.clientY - was.y
    points.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (points.current.size > 1) {
      const g = gapOf()
      if (d.gap && g) p.zoom = Math.max(0.8, Math.min(3, p.zoom * g / d.gap))
      d.gap = g
      need()
      return
    }
    const k = 4.2 / Math.min(e.currentTarget.clientWidth, 420) / Math.sqrt(p.zoom)
    const dt = Math.max(1, now - d.t)
    p.yaw += dx * k
    p.pitch = Math.max(-TILT, Math.min(TILT, p.pitch + dy * k))
    d.vy = d.vy * 0.5 + (dx * k / dt) * 0.5; d.vp = d.vp * 0.5 + (dy * k / dt) * 0.5
    d.t = now
    e.currentTarget.style.cursor = 'grabbing'
    need()
  }
  const onUp = (e: PointerEvent<HTMLCanvasElement>) => {
    letGo(e.pointerId)
    const d = drag.current
    if (!points.current.delete(e.pointerId) || !d) return
    e.currentTarget.style.cursor = 'grab'
    if (points.current.size) { d.gap = 0; d.vy = d.vp = 0; d.t = performance.now(); return }
    drag.current = null
    if (e.type === 'pointerup' && !calm() && performance.now() - d.t < 60) { move.current = { vy: d.vy, vp: d.vp, at: performance.now() }; need() }
  }
  const onKey = (e: KeyboardEvent<HTMLCanvasElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const s = 0.2, p = pose.current
    const by = ({ ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, -s], ArrowDown: [0, s] } as Record<string, [number, number]>)[e.key]
    if (by) { move.current = null; p.yaw += by[0]; p.pitch = Math.max(-TILT, Math.min(TILT, p.pitch + by[1])); need() }
    else if (e.key === '+' || e.key === '=') { p.zoom = Math.min(3, p.zoom * 1.15); need() }
    else if (e.key === '-') { p.zoom = Math.max(0.8, p.zoom / 1.15); need() }
    else if (e.key === 'Home') face()
    else return
    e.preventDefault()
  }

  // The box keeps its place in the panel while full. On a short screen it leaves some of the panel to scroll by.
  return (
    <div className={cx('relative overflow-hidden rounded-[5px] border-2 border-ink', big ? 'h-[min(60vh,560px)]' : 'aspect-[4/3] [@media(max-height:500px)]:aspect-auto [@media(max-height:500px)]:h-28')}>
      <dialog ref={box} aria-label={full ? 'The tag in 3D' : undefined} role={full ? undefined : 'presentation'}
              onCancel={(e) => { e.preventDefault(); setFull(false) }} onClose={() => { if (full && !box.current?.open) setFull(false) }}
              className={cx('inset-0 m-0 block h-full max-h-none w-full max-w-none overflow-hidden border-0 bg-[#8d8880] p-0 text-ink', full ? 'fixed' : 'absolute')}>
        <div ref={stage} className="relative h-full w-full overflow-hidden bg-[radial-gradient(ellipse_at_50%_35%,#e4e0d7,#b9b4a9_55%,#8d8880)]">
          <canvas ref={cv} tabIndex={0} role="img" aria-label="The tag in 3D: drag or use the arrow keys to spin it"
                  title={full ? undefined : 'Drag to spin. Double-click: face on'}
                  onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onLostPointerCapture={onUp}
                  onDoubleClick={() => { if (!tapped.current) face() }} onKeyDown={onKey}
                  className="absolute inset-0 h-full w-full cursor-grab touch-none outline-offset-[-4px] drop-shadow-[0_10px_9px_rgb(0_0_0/0.38)]" />
          <canvas ref={glass} hidden width={width} height={height} />
          {full ? (
            <>
              <button type="button" aria-label="Close" title="Close" onClick={() => setFull(false)}
                      className={cx(ROUND, 'absolute right-[max(0.75rem,env(safe-area-inset-right))] top-[max(0.75rem,env(safe-area-inset-top))] h-11 w-11 text-[16px]')}>
                <Icon icon={faXmark} />
              </button>
              <div ref={under} className={cx('absolute inset-x-0 bottom-[max(0.75rem,env(safe-area-inset-bottom))] mx-auto flex w-full max-w-[26rem] items-center gap-2 px-3',
                '[@media(max-height:500px)]:left-auto [@media(max-height:500px)]:right-[env(safe-area-inset-right)] [@media(max-height:500px)]:w-40')}>
                {bar}
                <button type="button" aria-label="Turn over" title="Turn over" onClick={over} className={cx(ROUND, 'h-11 w-11 shrink-0 text-[16px]')}>
                  <Icon icon={faRotate} />
                </button>
              </div>
            </>
          ) : (
            <div className="absolute bottom-2 right-2 flex gap-1.5">
              <button type="button" aria-label="Turn over" title="Turn over" onClick={over} className={cx(ROUND, 'h-8 w-8 text-[13px]')}>
                <Icon icon={faRotate} />
              </button>
              <button type="button" aria-label="Full screen" title="Full screen" onClick={() => setFull(!!box.current?.showModal)} className={cx(ROUND, 'h-8 w-8 text-[13px]')}>
                <Icon icon={faExpand} />
              </button>
            </div>
          )}
        </div>
      </dialog>
    </div>
  )
}
