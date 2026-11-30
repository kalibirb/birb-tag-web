/**
 * Where an image sits on the screen: zoom, rotation and position. Pure
 * geometry (no DOM), so the tests run it in Node.
 *
 * The photo's centre sits at the screen centre plus (x, y) display pixels,
 * turned `rotate` degrees clockwise about that centre, and scaled by `zoom`
 * times the cover scale, so zoom 1, rotate 0, x = y = 0 is a plain crop-to-fill.
 *
 * An image can have a frame: a window on the screen it shows through, which
 * the picture pans, zooms and turns behind.
 */
import type { Size } from './panel.ts'

export interface PhotoTransform {
  /** 1 = just covers the screen when upright. */
  zoom: number
  /** Degrees clockwise, -180 < rotate <= 180. */
  rotate: number
  /** The photo centre's offset from the screen centre, display pixels. */
  x: number
  y: number
}

export const PHOTO_IDENTITY: PhotoTransform = { zoom: 1, rotate: 0, x: 0, y: 0 }
export const ZOOM_MIN = 0.1
export const ZOOM_MAX = 8

/** A window an image shows through, in whole display pixels from its top-left corner. Round with w != h is an ellipse. */
export interface PhotoFrame {
  round: boolean
  x: number
  y: number
  w: number
  h: number
}

/** The smallest a frame gets, display px. */
export const FRAME_MIN = 32
/** Less than framedZoomMin gives any picture: what a file's zoom is held to before its picture's size is known. */
export const ZOOM_LEAST = 1e-6

const RAD = Math.PI / 180
/** Display pixels of the photo that always stay on the screen, however far it's dragged. */
const KEEP = 24

export const isIdentity = (t: PhotoTransform) => t.zoom === 1 && t.rotate === 0 && t.x === 0 && t.y === 0

/** Into (-180, 180]. */
export function normalizeDeg(d: number): number {
  const r = ((d % 360) + 360) % 360
  return r > 180 ? r - 360 : r
}

/** Screen pixels per photo pixel at zoom 1: the upright photo just covers the screen. */
export function coverScale(sw: number, sh: number, W: number, H: number): number {
  return Math.max(W / sw, H / sh)
}

/** The zoom at which the photo, turned `deg`, just covers the whole screen. */
export function fillZoom(sw: number, sh: number, W: number, H: number, deg: number): number {
  const c = Math.abs(Math.cos(deg * RAD)), s = Math.abs(Math.sin(deg * RAD))
  // The screen, turned back by -deg, must fit inside the photo.
  const k = Math.max((W * c + H * s) / sw, (W * s + H * c) / sh)
  return k / coverScale(sw, sh, W, H)
}

/** The zoom at which the whole photo, turned `deg`, just fits on the screen. */
export function fitZoom(sw: number, sh: number, W: number, H: number, deg: number): number {
  const c = Math.abs(Math.cos(deg * RAD)), s = Math.abs(Math.sin(deg * RAD))
  const k = Math.min(W / (sw * c + sh * s), H / (sw * s + sh * c))
  return k / coverScale(sw, sh, W, H)
}

/** Zoom within range, an angle in (-180, 180], and at least KEEP pixels of the photo left on the screen. */
export function clampTransform(t: PhotoTransform, sw: number, sh: number, W: number, H: number): PhotoTransform {
  const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number.isFinite(t.zoom) ? t.zoom : 1))
  const rotate = normalizeDeg(Number.isFinite(t.rotate) ? t.rotate : 0)
  const k = coverScale(sw, sh, W, H) * zoom
  // Half the turned photo's width and height, then leave at least KEEP px of it on screen.
  const c = Math.abs(Math.cos(rotate * RAD)), s = Math.abs(Math.sin(rotate * RAD))
  const hx = ((sw * c + sh * s) * k) / 2, hy = ((sw * s + sh * c) * k) / 2
  const mx = W / 2 + hx - Math.min(KEEP, hx), my = H / 2 + hy - Math.min(KEEP, hy)
  const x = Number.isFinite(t.x) ? Math.min(mx, Math.max(-mx, t.x)) : 0
  const y = Number.isFinite(t.y) ? Math.min(my, Math.max(-my, t.y)) : 0
  return { zoom, rotate, x, y }
}

/**
 * Canvas matrix [a, b, c, d, e, f] taking photo pixels (origin top-left) to
 * screen pixels: ctx.setTransform(...m) then drawImage(photo, 0, 0).
 */
export function photoMatrix(sw: number, sh: number, W: number, H: number, t: PhotoTransform): [number, number, number, number, number, number] {
  const k = coverScale(sw, sh, W, H) * t.zoom
  const cos = Math.cos(t.rotate * RAD) * k, sin = Math.sin(t.rotate * RAD) * k
  const cx = W / 2 + t.x, cy = H / 2 + t.y
  // Screen = centre + R*k*(p - photo centre)
  return [cos, sin, -sin, cos, cx - cos * (sw / 2) + sin * (sh / 2), cy - sin * (sw / 2) - cos * (sh / 2)]
}

/** The photo's centre on the screen, and its width and height there before it's turned, in display pixels. */
export function photoRect(sw: number, sh: number, W: number, H: number, t: PhotoTransform): { cx: number; cy: number; w: number; h: number } {
  const k = coverScale(sw, sh, W, H) * t.zoom
  return { cx: W / 2 + t.x, cy: H / 2 + t.y, w: sw * k, h: sh * k }
}

/** Whether the screen point (px, py) is on the photo, turned and all, or within `slop` px of its edge. */
export function photoHit(sw: number, sh: number, W: number, H: number, t: PhotoTransform,
                         px: number, py: number, slop = 0): boolean {
  const { cx, cy, w, h } = photoRect(sw, sh, W, H, t)
  // Turn the point back about the photo's centre: then the photo is an upright box.
  const a = -t.rotate * RAD, dx = px - cx, dy = py - cy
  const u = dx * Math.cos(a) - dy * Math.sin(a), v = dx * Math.sin(a) + dy * Math.cos(a)
  return Math.abs(u) <= w / 2 + slop && Math.abs(v) <= h / 2 + slop
}

/** The screen point (px, py) in the photo's own pixels (origin top-left): off the photo, it's outside 0..sw, 0..sh. */
export function photoPoint(sw: number, sh: number, W: number, H: number, t: PhotoTransform,
                           px: number, py: number): [number, number] {
  const k = coverScale(sw, sh, W, H) * t.zoom
  const a = -t.rotate * RAD, dx = px - (W / 2 + t.x), dy = py - (H / 2 + t.y)
  return [(dx * Math.cos(a) - dy * Math.sin(a)) / k + sw / 2, (dx * Math.sin(a) + dy * Math.cos(a)) / k + sh / 2]
}

/** A small copy of a photo's alpha channel, `w` by `h` cells over the whole photo: 0 is see-through. */
export interface AlphaMask { w: number; h: number; a: Uint8Array }
/** Alpha from which a cell counts as showing: a faint shadow or glow doesn't. */
const SHOWS = 16

/**
 * Whether the screen point (px, py) is on a part of the photo that shows, or
 * within `slop` display px of one, so what's under see-through parts can be
 * picked. Without a mask the photo shows all over.
 */
export function photoHitOpaque(mask: AlphaMask | null, sw: number, sh: number, W: number, H: number, t: PhotoTransform,
                               px: number, py: number, slop = 0): boolean {
  if (!photoHit(sw, sh, W, H, t, px, py, slop)) return false
  if (!mask) return true
  const [u, v] = photoPoint(sw, sh, W, H, t, px, py)
  const r = slop / (coverScale(sw, sh, W, H) * t.zoom)          // the slop in photo pixels
  const mx = mask.w / sw, my = mask.h / sh
  const i0 = Math.max(0, Math.floor((u - r) * mx)), i1 = Math.min(mask.w - 1, Math.floor((u + r) * mx))
  const j0 = Math.max(0, Math.floor((v - r) * my)), j1 = Math.min(mask.h - 1, Math.floor((v + r) * my))
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) if (mask.a[j * mask.w + i] >= SHOWS) return true
  }
  return false
}

/** Zoom by `factor` about the screen point (px, py), which stays put, down to `least`. */
export function zoomAbout(t: PhotoTransform, factor: number, px: number, py: number, W: number, H: number, least = ZOOM_MIN): PhotoTransform {
  const zoom = Math.min(ZOOM_MAX, Math.max(least, t.zoom * factor))
  const f = zoom / t.zoom
  const cx = W / 2 + t.x, cy = H / 2 + t.y
  return { ...t, zoom, x: px + (cx - px) * f - W / 2, y: py + (cy - py) * f - H / 2 }
}

/**
 * Two fingers: from where they went down (a0, b0) to where they are now
 * (a1, b1). The photo moves, scales and turns with them, so the points under
 * the fingers stay under the fingers. Down to zoom `least`.
 */
export function pinch(t0: PhotoTransform, a0: [number, number], b0: [number, number],
                      a1: [number, number], b1: [number, number], W: number, H: number, least = ZOOM_MIN): PhotoTransform {
  const d0x = b0[0] - a0[0], d0y = b0[1] - a0[1]
  const d1x = b1[0] - a1[0], d1y = b1[1] - a1[1]
  const len0 = Math.hypot(d0x, d0y), len1 = Math.hypot(d1x, d1y)
  if (len0 < 1 || len1 < 1) return t0
  const zoom = Math.min(ZOOM_MAX, Math.max(least, t0.zoom * (len1 / len0)))
  const f = zoom / t0.zoom
  const turn = Math.atan2(d1y, d1x) - Math.atan2(d0y, d0x)
  const m0x = (a0[0] + b0[0]) / 2, m0y = (a0[1] + b0[1]) / 2
  const m1x = (a1[0] + b1[0]) / 2, m1y = (a1[1] + b1[1]) / 2
  // The photo centre, seen from the first midpoint, turned and scaled onto the new one.
  const vx = W / 2 + t0.x - m0x, vy = H / 2 + t0.y - m0y
  const cos = Math.cos(turn) * f, sin = Math.sin(turn) * f
  return {
    zoom,
    rotate: normalizeDeg(t0.rotate + turn / RAD),
    x: m1x + vx * cos - vy * sin - W / 2,
    y: m1y + vx * sin + vy * cos - H / 2,
  }
}

/** Whether the screen point (px, py) is in the frame, or within `slop` px of its edge. */
export function inFrame(f: PhotoFrame, px: number, py: number, slop = 0): boolean {
  const a = f.w / 2 + slop, b = f.h / 2 + slop, dx = px - (f.x + f.w / 2), dy = py - (f.y + f.h / 2)
  return f.round ? (dx / a) ** 2 + (dy / b) ** 2 <= 1 : Math.abs(dx) <= a && Math.abs(dy) <= b
}

/** A round frame's pixels, row by row, each [y, first x, last x + 1]: those with their middle in it. */
export function frameRows(f: PhotoFrame): [number, number, number][] {
  const a = f.w / 2, b = f.h / 2, rows: [number, number, number][] = []
  for (let r = 0; r < f.h; r++) {
    const lo = Math.max(0, Math.ceil(a - a * Math.sqrt(Math.max(0, 1 - ((r + 0.5 - b) / b) ** 2)) - 0.5))
    if (2 * lo < f.w) rows.push([f.y + r, f.x + lo, f.x + f.w - lo])
  }
  return rows
}

/**
 * Whole pixels, all of it on the screen, at least FRAME_MIN each way: too big
 * or too small it's scaled, keeping w:h, and a shape too long for that gives
 * way to the screen's edges and FRAME_MIN.
 */
export function clampFrame(f: PhotoFrame, W: number, H: number): PhotoFrame {
  const num = (v: number, dflt: number) => (Number.isFinite(v) ? v : dflt)
  const w0 = Math.max(1, num(f.w, FRAME_MIN)), h0 = Math.max(1, num(f.h, FRAME_MIN))
  const down = Math.min(1, W / w0, H / h0)
  const k = down * Math.max(1, FRAME_MIN / (w0 * down), FRAME_MIN / (h0 * down))
  const w = Math.round(Math.min(W, w0 * k)), h = Math.round(Math.min(H, h0 * k))
  return { round: f.round, x: Math.round(Math.min(W - w, Math.max(0, num(f.x, 0)))), y: Math.round(Math.min(H - h, Math.max(0, num(f.y, 0)))), w, h }
}

/** The frame an image starts with: square on the picture's centre, about 80 % of the screen's short side, an even size so its middle is a whole pixel. */
export function startFrame(t: PhotoTransform, W: number, H: number): PhotoFrame {
  const side = 2 * Math.round(Math.min(W, H) * 0.4)
  return clampFrame({ round: false, x: W / 2 + t.x - side / 2, y: H / 2 + t.y - side / 2, w: side, h: side }, W, H)
}

/** The frame `side` px wide about its centre, the same shape. */
export function resizeFrame(f: PhotoFrame, side: number, W: number, H: number): PhotoFrame {
  const w = side, h = (f.h * side) / f.w
  return clampFrame({ ...f, x: f.x + (f.w - w) / 2, y: f.y + (f.h - h) / 2, w, h }, W, H)
}

/** The widths a frame of this shape can be, for the Frame size slider: even, so it lands on its steps, from FRAME_MIN each way up to the screen. */
export function frameSides(f: PhotoFrame, W: number, H: number): [number, number] {
  return [2 * Math.ceil(Math.max(FRAME_MIN, (FRAME_MIN * f.w) / f.h) / 2), 2 * Math.floor(Math.min(W, (H * f.w) / f.h) / 2)]
}

/** The frame as a circle: on the same box if that's square, otherwise the biggest about its centre. */
export function circleFrame(f: PhotoFrame): PhotoFrame {
  const side = f.w === f.h ? f.w : 2 * Math.floor(Math.min(f.w, f.h) / 2)
  return { round: true, x: Math.round(f.x + (f.w - side) / 2), y: Math.round(f.y + (f.h - side) / 2), w: side, h: side }
}

/**
 * The least a framed picture zooms: ZOOM_MIN goes by the screen, and a long
 * picture can need less to fit a frame, so less again if that's what all of
 * it takes, at any turn, in the smallest frame.
 */
export const framedZoomMin = (sw: number, sh: number, W: number, H: number) => Math.min(ZOOM_MIN, FRAME_MIN / Math.hypot(sw, sh) / coverScale(sw, sh, W, H))
const framedZoom = (zoom: number, sw: number, sh: number, W: number, H: number) => Math.min(ZOOM_MAX, Math.max(framedZoomMin(sw, sh, W, H), zoom))

/**
 * The picture, turned `deg`, centred on the frame and just covering it
 * ('cover') or all of it just inside ('contain'). A round frame goes by its
 * curve, not its box: turning a picture takes nothing more to cover a circle,
 * and all of a picture in one means its corners too. Up to ZOOM_MAX, so a tiny
 * picture may stay smaller than a big frame.
 */
export function frameFit(sw: number, sh: number, W: number, H: number, f: PhotoFrame, how: 'cover' | 'contain', deg = 0): PhotoTransform {
  const cos = Math.cos(deg * RAD), sin = Math.sin(deg * RAD), c = Math.abs(cos), s = Math.abs(sin)
  const a = f.w / 2, b = f.h / 2
  let k: number
  if (how === 'cover') {
    // How far the frame reaches along each of the picture's own axes.
    k = f.round ? Math.max(2 * Math.hypot(a * c, b * s) / sw, 2 * Math.hypot(a * s, b * c) / sh)
      : Math.max((f.w * c + f.h * s) / sw, (f.w * s + f.h * c) / sh)
  } else if (f.round) {
    // How far a corner of the picture, at scale 1, lies out along the curve (1 is on it).
    const out = (x: number, y: number) => Math.hypot((x * cos - y * sin) / a, (x * sin + y * cos) / b)
    k = 1 / Math.max(out(sw / 2, sh / 2), out(sw / 2, -sh / 2))
  } else k = Math.min(f.w / (sw * c + sh * s), f.h / (sw * s + sh * c))
  return {
    zoom: framedZoom(k / coverScale(sw, sh, W, H), sw, sh, W, H),
    rotate: normalizeDeg(deg), x: f.x + a - W / 2, y: f.y + b - H / 2,
  }
}

/**
 * As clampTransform, but within the frame, not the screen: a part of the
 * picture stays at least KEEP pixels inside the circle within the frame (or
 * at its middle, in a small one).
 */
export function clampFramed(t: PhotoTransform, f: PhotoFrame, sw: number, sh: number, W: number, H: number): PhotoTransform {
  const zoom = framedZoom(Number.isFinite(t.zoom) ? t.zoom : 1, sw, sh, W, H)
  const rotate = normalizeDeg(Number.isFinite(t.rotate) ? t.rotate : 0)
  const fx = f.x + f.w / 2 - W / 2, fy = f.y + f.h / 2 - H / 2      // the frame's centre, as x and y give the photo's
  const x = Number.isFinite(t.x) ? t.x : fx, y = Number.isFinite(t.y) ? t.y : fy
  // The frame's centre seen from the photo's, along the photo's own axes.
  const cos = Math.cos(rotate * RAD), sin = Math.sin(rotate * RAD), k = coverScale(sw, sh, W, H) * zoom
  const u = (fx - x) * cos + (fy - y) * sin, v = (fy - y) * cos - (fx - x) * sin
  const hw = (sw * k) / 2, hh = (sh * k) / 2
  // How far that centre is off the photo, and how far it may be.
  const ou = Math.max(0, Math.abs(u) - hw), ov = Math.max(0, Math.abs(v) - hh), off = Math.hypot(ou, ov)
  const r = Math.min(f.w, f.h) / 2, reach = r - Math.min(KEEP, r)
  if (off <= reach + 1e-9) return { zoom, rotate, x, y }
  const nu = Math.sign(u) * (Math.abs(u) - ou + (ou * reach) / off), nv = Math.sign(v) * (Math.abs(v) - ov + (ov * reach) / off)
  return { zoom, rotate, x: fx - (nu * cos - nv * sin), y: fy - (nu * sin + nv * cos) }
}

/**
 * A framed picture taken from one screen to another, the frame moved by
 * (dx, dy) on the way: the frame comes out whole on the new screen, and what
 * shows in it stays what showed. A zoom held at its limit keeps what's at the
 * frame's middle.
 */
export function carryFrame(t: PhotoTransform, f: PhotoFrame, sw: number, sh: number, from: Size, to: Size, dx: number, dy: number): { t: PhotoTransform; frame: PhotoFrame } {
  const frame = clampFrame({ ...f, x: f.x + dx, y: f.y + dy }, to.width, to.height)
  const scale = Math.min(frame.w / f.w, frame.h / f.h)          // less than 1 if it had to shrink
  const fx = f.x + f.w / 2 - from.width / 2, fy = f.y + f.h / 2 - from.height / 2
  const nx = frame.x + frame.w / 2 - to.width / 2, ny = frame.y + frame.h / 2 - to.height / 2
  const wanted = t.zoom * (coverScale(sw, sh, from.width, from.height) / coverScale(sw, sh, to.width, to.height)) * scale
  const zoom = framedZoom(wanted, sw, sh, to.width, to.height), by = (zoom / wanted) * scale - 1
  return {
    frame,
    t: clampFramed({
      ...t,
      zoom,
      // `by` first: on the same screen it's 0, so x and y come back to the bit.
      x: t.x + (nx - fx) + (t.x - fx) * by,
      y: t.y + (ny - fy) + (t.y - fy) * by,
    }, frame, sw, sh, to.width, to.height),
  }
}

/**
 * What a tap at (px, py) lands on, among `images`, bottom to top: the top one
 * that `shows` there. Failing that, or where that's only the background
 * (`covers`), the top frame there over it, so a see-through picture moved out
 * of its frame can still be tapped.
 */
export function imageAtPoint<L extends { frame?: PhotoFrame }>(images: readonly L[], shows: (l: L) => boolean, covers: (l: L) => boolean,
                                                               px: number, py: number, slop: number): L | null {
  const i = images.findLastIndex(shows), top = images[i]
  if (top && !covers(top)) return top
  return images.slice(i + 1).findLast((l) => l.frame && inFrame(l.frame, px, py, slop)) ?? top ?? null
}
