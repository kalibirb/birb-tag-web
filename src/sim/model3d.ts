/**
 * The tag as a solid thing: its case, measured, as a mesh, and the small
 * WebGL 2 renderer that shows it (Sim3d.tsx spins it).
 *
 * Millimetres, the tag facing +z with its LED at the top: x right, y up, the
 * middle of the case at 0. All three are a thin slab under a glossy plate with
 * a raised battery block on the back. The 4.2" (98.0 x 83.6 x 12.4) is black,
 * its button on the edge opposite the LED; the 2.66" (42.5 x 79.2 x 10.45) and
 * the 2.9" (41.3 x 85.9 x 10.45) are white, and theirs is low on the right.
 */
import type { Orientation, PanelKey } from '../lib/panel.ts'
import { BIRB_MARK } from '../lib/bootscreen.ts'

export type Vec3 = readonly [number, number, number]
export interface Box { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number }

/** What a surface is made of (the shader's `m`). `inner` is the case again, inside a cut. */
export const MAT = { case: 0, plate: 1, screen: 2, led: 3, logo: 4, mark: 5, hole: 6, cover: 7, button: 8, inner: 9 } as const
type Mat = (typeof MAT)[keyof typeof MAT]

/** Position 3, normal 3, uv 2, material 1. */
export const STRIDE = 9
export interface Mesh { v: Float32Array; i: Uint16Array }

/** Cut out of the case (the shader leaves it undrawn; the mesh has the inside): x0..x1, as far from y as h0 there to h1 there, at the back of z0..z1. */
export interface Cut { x0: number; x1: number; y: number; h0: number; h1: number; z0: number; z1: number }

export interface Model {
  /** The case, as published: across, up and down, through. */
  size: Vec3
  /** z of the front, of the slab's back and of the block's. */
  front: number; back: number; block: number
  /** The battery block. */
  x0: number; x1: number; y0: number; y1: number
  /** y of the LED's window, over the middle of the glass. */
  led: number
  white: boolean
  /** The part of the button outside the case, and the way it goes in. */
  button: Box; push: Vec3
  cuts: Cut[]
  logo: 'row' | 'stack'
  mesh: () => Mesh
}

const mid = (m: Model) => (m.front + m.block) / 2
/** What can be in front of the button, for a press. */
const solids = (m: Model): Box[] => {
  const X = m.size[0] / 2, Y = m.size[1] / 2
  return [{ x0: -X, x1: X, y0: -Y, y1: Y, z0: m.back, z1: m.front }, { x0: m.x0, x1: m.x1, y0: m.y0, y1: m.y1, z0: m.block, z1: m.back }]
}

// ---------------------------------------------------------------------- mesh
class Build {
  v: number[] = []
  i: number[] = []
  add(p: Vec3, n: Vec3, m: Mat, u = 0, w = 0): number {
    this.v.push(...p, ...n, u, w, m)
    return this.v.length / STRIDE - 1
  }
  quad(p: [Vec3, Vec3, Vec3, Vec3], n: Vec3, m: Mat, uv: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]]) {
    const k = p.map((q, j) => this.add(q, n, m, uv[j][0], uv[j][1]))
    this.i.push(k[0], k[1], k[2], k[0], k[2], k[3])
  }
  /** A flat rectangle facing the front (+1) or the back (-1); its uv runs from the top left as seen. */
  face(x0: number, x1: number, y0: number, y1: number, z: number, dir: 1 | -1, m: Mat) {
    const [l, r] = dir > 0 ? [x0, x1] : [x1, x0]
    this.quad([[l, y1, z], [r, y1, z], [r, y0, z], [l, y0, z]], [0, 0, dir], m)
  }
  /** A block with corners of radius r (seen from the front) and edges rounded by e, front and back; or lying along x, its front to the right. */
  prism(box: Box, r: number, e: number, m: Mat, { front = e, back = e, along = 'z' as 'z' | 'x' } = {}) {
    const C = 6, E = 4
    const b = along === 'z' ? box : { x0: box.y0, x1: box.y1, y0: box.z0, y1: box.z1, z0: box.x0, z1: box.x1 }
    const set = (p: Vec3): Vec3 => along === 'z' ? p : [p[2], p[0], p[1]]
    const ring = (inset: number, z: number, t: number, nz: number): number[] => {
      const out: number[] = []
      const rr = Math.max(0.01, r - inset)
      for (const [cx, cy, a0] of [[b.x1 - r, b.y1 - r, 0], [b.x0 + r, b.y1 - r, 1], [b.x0 + r, b.y0 + r, 2], [b.x1 - r, b.y0 + r, 3]]) {
        for (let k = 0; k <= C; k++) {
          const a = (a0 + k / C) * Math.PI / 2, c = Math.cos(a), s = Math.sin(a)
          out.push(this.add(set([cx + c * rr, cy + s * rr, z]), set([c * t, s * t, nz]), m))
        }
      }
      return out
    }
    const rings: number[][] = []
    for (let k = 0; k <= E; k++) { const a = (k / E) * Math.PI / 2; rings.push(ring(back * (1 - Math.sin(a)), b.z0 + back * (1 - Math.cos(a)), Math.sin(a), -Math.cos(a))) }
    for (let k = E; k >= 0; k--) { const a = (k / E) * Math.PI / 2; rings.push(ring(front * (1 - Math.sin(a)), b.z1 - front * (1 - Math.cos(a)), Math.sin(a), Math.cos(a))) }
    for (let k = 0; k + 1 < rings.length; k++) {
      const p = rings[k], q = rings[k + 1]
      for (let j = 0; j < p.length; j++) { const n = (j + 1) % p.length; this.i.push(p[j], p[n], q[n], p[j], q[n], q[j]) }
    }
    for (const cap of [rings[0], rings[rings.length - 1]]) for (let j = 1; j + 1 < cap.length; j++) this.i.push(cap[0], cap[j], cap[j + 1])
  }
  /** Any flat four corners, in turn round it. */
  flat(p: [Vec3, Vec3, Vec3, Vec3], m: Mat) {
    const u = [0, 1, 2].map((k) => p[1][k] - p[0][k]), v = [0, 1, 2].map((k) => p[2][k] - p[0][k])
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n)
    this.quad(p, [n[0] / l, n[1] / l, n[2] / l], m)
  }
  done(): Mesh { return { v: new Float32Array(this.v), i: new Uint16Array(this.i) } }
}

const D = 0.03                                      // one face just off another

// --------------------------------------------------------------------- 4.2"
function big(): Model {
  const W = 98, H = 83.6, X = W / 2, Y = H / 2
  const FRONT = 4, BACK = -4, BLOCK = -8.4
  /* The battery block: this far in from the LED edge, down to here. */
  const BLOCK_TOP = Y - 3.1, BLOCK_FOOT = Y - 31.6
  /* 6.9 mm wide on the bottom edge. */
  const button: Box = { x0: -X + 8.1, x1: -X + 15, y0: -Y - 1.5, y1: -Y, z0: -2, z1: 0.8 }
  return {
    size: [W, H, FRONT - BLOCK], front: FRONT, back: BACK, block: BLOCK, x0: -X, x1: X, y0: BLOCK_FOOT, y1: BLOCK_TOP,
    led: Y - 5.15, white: false, button, push: [0, 1, 0], cuts: [], logo: 'row',
    mesh: () => bigMesh(X, Y, FRONT, BACK, BLOCK, BLOCK_TOP, BLOCK_FOOT, button),
  }
}
function bigMesh(X: number, Y: number, FRONT: number, BACK: number, BLOCK: number, BLOCK_TOP: number, BLOCK_FOOT: number, button: Box): Mesh {
  const b = new Build()
  /* On the back, from the left as you look at it (so from the right at the front). */
  const bx = (mm: number) => X - mm

  // The slab, and the glossy plate over its whole front (a hair smaller: the line between them).
  b.prism({ x0: -X, x1: X, y0: -Y, y1: Y, z0: BACK, z1: FRONT - 1.3 }, 1.3, 0.5, MAT.case, { front: 0.15 })
  b.prism({ x0: -X + 0.15, x1: X - 0.15, y0: -Y + 0.15, y1: Y - 0.15, z0: FRONT - 1.35, z1: FRONT }, 1.2, 0.5, MAT.plate, { back: 0.1 })
  // The glass, 84.8 x 63.6, and the LED's window above it, in the middle.
  b.face(-42.4, 42.4, -31.7, 31.9, FRONT + D, 1, MAT.screen)
  b.prism({ x0: -1.3, x1: 1.3, y0: Y - 5.9, y1: Y - 4.4, z0: FRONT - 0.2, z1: FRONT + 0.06 }, 0.5, 0.04, MAT.led)

  // The battery block, the groove along the LED edge (and its clip), the recess under the block's foot.
  b.prism({ x0: -X, x1: X, y0: BLOCK_FOOT, y1: BLOCK_TOP, z0: BLOCK, z1: BACK + 1 }, 1, 0.4, MAT.case, { front: 0 })
  b.prism({ x0: -X + 1.2, x1: X - 1.2, y0: BLOCK_TOP - 0.4, y1: BLOCK_TOP + 0.9, z0: BACK - 1.1, z1: BACK + 0.5 }, 0.3, 0.25, MAT.hole)
  b.prism({ x0: -1.6, x1: 1.6, y0: BLOCK_TOP - 0.5, y1: BLOCK_TOP + 1.5, z0: BACK - 1.7, z1: BACK + 0.5 }, 0.5, 0.3, MAT.case)
  b.prism({ x0: -X + 1, x1: X - 1, y0: BLOCK_FOOT - 0.5, y1: BLOCK_FOOT + 0.5, z0: BACK - 0.5, z1: BACK + 0.5 }, 0.3, 0.2, MAT.hole)
  b.prism({ x0: -X + 1, x1: X - 1, y0: BLOCK_FOOT - 0.03, y1: BLOCK_FOOT + 1, z0: BLOCK + 0.6, z1: BACK + 0.5 }, 0.02, 0.01, MAT.hole)

  // The battery cover: the gap round it, the cover, the slot it opens by (the cover's tongue in it), its tabs at the foot and the top.
  const cl = bx(81.7), cr = bx(16.9), ct = BLOCK_TOP - 0.9, cb = BLOCK_TOP - 27.2
  b.prism({ x0: cl - 0.35, x1: cr + 0.35, y0: cb - 0.35, y1: ct + 0.35, z0: BLOCK - 0.02, z1: BLOCK + 0.2 }, 1.7, 0.01, MAT.hole)
  b.prism({ x0: cl, x1: cr, y0: cb, y1: ct, z0: BLOCK - 0.12, z1: BLOCK + 0.2 }, 1.5, 0.1, MAT.cover, { front: 0 })
  b.prism({ x0: bx(17.1), x1: bx(12.8), y0: BLOCK_TOP - 21, y1: BLOCK_TOP - 6.6, z0: BLOCK - 0.16, z1: BLOCK + 0.2 }, 0.4, 0.01, MAT.hole)
  b.prism({ x0: bx(18.5), x1: bx(15.3), y0: BLOCK_TOP - 20.7, y1: BLOCK_TOP - 6.9, z0: BLOCK - 0.18, z1: BLOCK + 0.2 }, 0.4, 0.06, MAT.cover, { front: 0 })
  b.prism({ x0: bx(65), x1: bx(33.6), y0: BLOCK_FOOT - 1.4, y1: BLOCK_FOOT + 0.6, z0: BLOCK + 0.15, z1: BLOCK + 1.9 }, 0.2, 0.2, MAT.cover)
  for (const [l, r] of [[34, 46.5], [49.5, 62]]) {
    b.prism({ x0: bx(r), x1: bx(l), y0: BLOCK_TOP - 0.4, y1: BLOCK_TOP + 0.7, z0: BLOCK + 0.25, z1: BLOCK + 0.95 }, 0.15, 0.12, MAT.cover)
  }
  // The logo, where the maker's was.
  const lw = 52, lh = lw / LOGO_RATIO.row, lx = (cl + cr) / 2, ly = (ct + cb) / 2
  b.face(lx - lw / 2, lx + lw / 2, ly - lh / 2, ly + lh / 2, BLOCK - 0.12 - D, -1, MAT.logo)

  // The line across the back, the mark over the button, the button and the recess it stands in.
  b.face(-X + 1.5, X - 1.5, BLOCK_FOOT - 12.85, BLOCK_FOOT - 12.65, BACK - D, -1, MAT.hole)
  b.face(button.x0 + 2, button.x0 + 5, -Y + 1.1, -Y + 2.2, BACK - D, -1, MAT.mark)
  b.prism({ x0: button.x0 - 0.8, x1: button.x1 + 0.8, y0: -Y - 0.04, y1: -Y + 1, z0: button.z0 - 0.6, z1: button.z1 + 0.6 }, 0.02, 0.02, MAT.hole)
  b.prism({ ...button, y1: -Y + 0.4 }, 0.9, 0.7, MAT.button)
  return b.done()
}

// ------------------------------------------------------------ 2.66" and 2.9"
/** What differs between the two small ones: the case, the glass, the LED from its edge, the cover from the LED edge, the foot's tabs, the button from the far edge. */
interface Small { w: number; h: number; gw: number; gh: number; led: number; cover: number; foot: number; button: number; rim: number }
function small(p: Small): Model {
  const X = p.w / 2, Y = p.h / 2
  const FRONT = 2.9, BACK = FRONT - 5.8, BLOCK = FRONT - 10.45
  /* The block: 31.3 wide and the whole length, 3.55 from the edge with the clip. */
  const x0 = -X + 3.55, x1 = x0 + 31.3, cx = (x0 + x1) / 2
  const by = -Y + p.button
  const button: Box = { x0: X, x1: X + 1.65, y0: by - 2.85, y1: by + 2.85, z0: FRONT - 5.3, z1: FRONT - 2.9 }
  const slotTop = Y - p.cover + 4.25, slotFoot = Y - p.cover + 1
  const cuts: Cut[] = [
    // The notch between the tabs: a V in the ledge, a channel up the block's wall.
    { x0: -X, x1: -X + 4.3, y: 0, h0: 3, h1: 1.25, z0: BACK + 1.1, z1: BACK },
    // The slot the cover opens by.
    { x0: cx - 7.8, x1: cx + 7.8, y: (slotTop + slotFoot) / 2, h0: (slotTop - slotFoot) / 2, h1: (slotTop - slotFoot) / 2, z0: BLOCK + 1.6, z1: BLOCK + 1.6 },
  ]
  return {
    size: [p.w, p.h, FRONT - BLOCK], front: FRONT, back: BACK, block: BLOCK, x0, x1, y0: -Y, y1: Y,
    led: Y - p.led, white: true, button, push: [-1, 0, 0], cuts, logo: 'stack',
    mesh: () => smallMesh(p, { X, Y, FRONT, BACK, BLOCK, x0, x1, by, slotTop, slotFoot }, button, cuts),
  }
}
function smallMesh(p: Small, m: Record<'X' | 'Y' | 'FRONT' | 'BACK' | 'BLOCK' | 'x0' | 'x1' | 'by' | 'slotTop' | 'slotFoot', number>, button: Box, cuts: Cut[]): Mesh {
  const b = new Build()
  const { X, Y, FRONT, BACK, BLOCK, x0, x1, by, slotTop, slotFoot } = m, cx = (x0 + x1) / 2

  // The slab, the plate over it, the glass, the LED's window.
  b.prism({ x0: -X, x1: X, y0: -Y, y1: Y, z0: BACK, z1: FRONT - 1.3 }, 1.5, 0.35, MAT.case, { front: 0.1 })
  b.prism({ x0: -X + 0.1, x1: X - 0.1, y0: -Y + 0.1, y1: Y - 0.1, z0: FRONT - 1.35, z1: FRONT }, 1.45, 0.4, MAT.plate, { back: 0.05 })
  b.face(-p.gw / 2, p.gw / 2, -p.gh / 2, p.gh / 2, FRONT + D, 1, MAT.screen)
  b.prism({ x0: -1.6, x1: 1.6, y0: Y - p.led - 0.88, y1: Y - p.led + 0.88, z0: FRONT - 0.2, z1: FRONT + 0.05 }, 0.85, 0.03, MAT.led)

  // The battery block, the tabs along the clip edge (a gap for the notch) and the one along the other.
  b.prism({ x0, x1, y0: -Y - D / 2, y1: Y + D / 2, z0: BLOCK, z1: BACK + 1 }, 1.4, 0.4, MAT.case, { front: 0 })
  for (const [y0, y1] of [[-16.65, -2], [2, 16.65]]) {
    b.prism({ x0: x0 - 1.3, x1: x0 + 0.7, y0, y1, z0: BLOCK + 0.1, z1: BLOCK + 1.8 }, 0.3, 0.3, MAT.cover, { front: 0.9 })
  }
  b.prism({ x0: x1 - 0.5, x1: x1 + 1.35, y0: -p.foot / 2, y1: p.foot / 2, z0: BLOCK + 0.1, z1: BLOCK + 1.8 }, 0.3, 0.3, MAT.cover, { front: 0.9 })

  // The notch's inside: its ramp down to the edge, its sides, the channel's end.
  const n = cuts[0], at = (x: number) => n.h0 + (n.h1 - n.h0) * (x - n.x0) / (n.x1 - n.x0), low = (x: number) => n.z0 + (n.z1 - n.z0) * (x - n.x0) / (n.x1 - n.x0)
  b.flat([[n.x0, n.h0, n.z0], [n.x1, n.h1, n.z1], [n.x1, -n.h1, n.z1], [n.x0, -n.h0, n.z0]], MAT.inner)
  for (const s of [-1, 1]) {
    b.flat([[n.x0, s * n.h0, n.z0], [n.x0, s * n.h0, BACK], [x0, s * at(x0), BACK], [x0, s * at(x0), low(x0)]], MAT.inner)
    b.flat([[x0, s * at(x0), low(x0)], [x0, s * at(x0), BLOCK], [n.x1, s * n.h1, BLOCK], [n.x1, s * n.h1, n.z1]], MAT.inner)
  }
  b.flat([[n.x1, -n.h1, n.z1], [n.x1, n.h1, n.z1], [n.x1, n.h1, BLOCK], [n.x1, -n.h1, BLOCK]], MAT.inner)

  // The cover, the gap round it, its tongue in the slot, and the slot's inside: down a ramp to its floor.
  const ct = Y - p.cover, cb = ct - 65, c0 = cx - 14.7, c1 = cx + 14.7, s = cuts[1], floor = BLOCK + 1.5
  b.prism({ x0: c0 - 0.28, x1: c1 + 0.28, y0: cb - 0.28, y1: ct + 0.28, z0: BLOCK - 0.02, z1: BLOCK + 0.1 }, 1.7, 0.01, MAT.hole)
  b.prism({ x0: c0, x1: c1, y0: cb, y1: ct, z0: BLOCK - 0.2, z1: BLOCK + 0.2 }, 1.5, 0.15, MAT.cover, { front: 0 })
  b.prism({ x0: s.x0 + 0.3, x1: s.x1 - 0.3, y0: ct - 1, y1: slotFoot + 0.05, z0: BLOCK - 0.2, z1: floor }, 0.2, 0.15, MAT.cover, { front: 0 })
  b.flat([[s.x0, slotTop, BLOCK + 0.5], [s.x1, slotTop, BLOCK + 0.5], [s.x1, slotTop - 1.9, floor], [s.x0, slotTop - 1.9, floor]], MAT.inner)
  b.flat([[s.x0, slotTop - 1.9, floor], [s.x1, slotTop - 1.9, floor], [s.x1, slotFoot, floor], [s.x0, slotFoot, floor]], MAT.inner)
  b.flat([[s.x0, slotTop, BLOCK], [s.x1, slotTop, BLOCK], [s.x1, slotTop, BLOCK + 0.5], [s.x0, slotTop, BLOCK + 0.5]], MAT.inner)
  for (const x of [s.x0, s.x1]) b.flat([[x, slotTop, BLOCK], [x, slotFoot, BLOCK], [x, slotFoot, floor], [x, slotTop, floor]], MAT.inner)
  // The logo, where the maker's print was.
  const lw = 22, lh = lw / LOGO_RATIO.stack
  b.face(cx - lw / 2, cx + lw / 2, (ct + cb) / 2 - lh / 2, (ct + cb) / 2 + lh / 2, BLOCK - 0.2 - D, -1, MAT.logo)

  // Behind the button: the raised pad with its mark, the rim it stands in, the gap in that, and the button.
  b.prism({ x0: x1 - 0.5, x1: X + 0.1, y0: by - p.rim / 2 - 0.3, y1: by + p.rim / 2 + 0.3, z0: BACK - 1.2, z1: BACK + 0.6 }, 0.8, 0.9, MAT.case, { front: 0 })
  b.face(X - 2, X - 0.95, by - 1.55, by + 1.55, BACK - 1.2 - D, -1, MAT.mark)
  b.prism({ x0: X - 0.6, x1: X + 0.85, y0: by - p.rim / 2, y1: by + p.rim / 2, z0: FRONT - 6.3, z1: FRONT - 1.9 }, 1.9, 0.55, MAT.case, { back: 0, along: 'x' })
  b.prism({ x0: X, x1: X + 0.87, y0: button.y0 - 0.22, y1: button.y1 + 0.22, z0: button.z0 - 0.22, z1: button.z1 + 0.22 }, 1.2, 0.01, MAT.hole, { along: 'x' })
  b.prism({ ...button, x0: X - 0.4 }, 1, 0.35, MAT.button, { back: 0, along: 'x' })
  return b.done()
}

export const MODELS: Record<PanelKey, Model> = {
  '4.2': big(),
  '2.9': small({ w: 41.3, h: 85.9, gw: 29.6, gh: 67.6, led: 4.65, cover: 10.4, foot: 31.4, button: 13.65, rim: 8.9 }),
  '2.6': small({ w: 42.5, h: 79.2, gw: 30.7, gh: 60, led: 4.9, cover: 7, foot: 29.4, button: 14.1, rim: 8.9 }),
}

// ---------------------------------------------------------------------- turn
/** How far the tag is turned in the hand so this way up reads upright (anticlockwise, the LED edge up at 0). */
export const rollOf = (o: Orientation): number =>
  o === 'landscape' ? Math.PI / 2 : o === 'portrait-flipped' ? Math.PI : o === 'landscape-flipped' ? -Math.PI / 2 : 0

export interface Pose { yaw: number; pitch: number; roll: number; zoom: number }
/** The pose as a 3 x 3 turn, row by row: the roll first, then left and right, then up and down. */
export function turn({ yaw, pitch, roll }: Pose): number[] {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll)
  // Rx(pitch) Ry(yaw) Rz(roll)
  return [cy * cr, -cy * sr, sy, cp * sr + sp * sy * cr, cp * cr - sp * sy * sr, -sp * cy, sp * sr - cp * sy * cr, sp * cr + cp * sy * sr, cp * cy]
}

const FOV = 26 * Math.PI / 180
const TAN = Math.tan(FOV / 2)
/** How far the eye is: far enough for the tag face on, with room round it, and for all of it however it's turned now. */
export function eyeAt(aspect: number, p: Pose, t: Model): number {
  const X = t.size[0] / 2, Y = t.size[1] / 2
  const side = Math.abs(Math.sin(p.roll)) > 0.7, hw = side ? Y : X, hh = side ? X : Y
  let e = Math.max(hh * 1.3, hw * 1.2 / aspect) / TAN
  const m = turn(p)
  for (const x of [-X, Math.max(X, t.button.x1)]) for (const y of [Math.min(-Y, t.button.y0), Y]) for (const z of [t.block - mid(t), t.front - mid(t)]) {
    const qx = m[0] * x + m[1] * y + m[2] * z, qy = m[3] * x + m[4] * y + m[5] * z, qz = m[6] * x + m[7] * y + m[8] * z
    e = Math.max(e, Math.abs(qx) * 1.04 / (TAN * aspect) + qz, Math.abs(qy) * 1.04 / TAN + qz)
  }
  return e / p.zoom
}

/** Where a ray from the eye through (nx, ny) (-1..1) first meets a box, or Infinity. */
function meets(o: Vec3, d: Vec3, b: Box): number {
  let a = -Infinity, z = Infinity
  for (const [k, lo, hi] of [[0, b.x0, b.x1], [1, b.y0, b.y1], [2, b.z0, b.z1]] as const) {
    if (Math.abs(d[k]) < 1e-9) { if (o[k] < lo || o[k] > hi) return Infinity; continue }
    const p = (lo - o[k]) / d[k], q = (hi - o[k]) / d[k]
    a = Math.max(a, Math.min(p, q)); z = Math.min(z, Math.max(p, q))
  }
  return z >= Math.max(a, 0) ? Math.max(a, 0) : Infinity
}

/** Whether that point of the view is the tag's button (with `slack` mm round it, for a finger). */
export function hitsButton(nx: number, ny: number, aspect: number, p: Pose, t: Model, slack = 1): boolean {
  const m = turn(p), e = eyeAt(aspect, p, t)
  const back = (x: number, y: number, z: number): [number, number, number] =>
    [m[0] * x + m[3] * y + m[6] * z, m[1] * x + m[4] * y + m[7] * z, m[2] * x + m[5] * y + m[8] * z]
  const o = back(0, 0, e); o[2] += mid(t)
  const d = back(nx * TAN * aspect, ny * TAN, -1)
  const { x0, x1, y0, y1, z0, z1 } = t.button
  // Room all round it but into the case.
  const hit = meets(o, d, { x0: x0 - (t.push[0] < 0 ? 0 : slack), x1: x1 + slack, y0: y0 - slack, y1: y1 + (t.push[1] > 0 ? 0 : slack), z0: z0 - slack, z1: z1 + slack })
  return hit < Infinity && solids(t).every((s) => meets(o, d, s) > hit - 0.2)
}

// ---------------------------------------------------------------------- logo
/** The logo on the back: the bird, "BirB" and the Tag chip as the app's header has them: in a row, in white on the black
 *  case; or as the tag's boot screen has them, in black on the white ones. Across by up and down. */
export const LOGO_RATIO = { row: 3.5, stack: 0.96 }
export function drawLogo(cv: HTMLCanvasElement, kind: Model['logo']): void {
  const h = kind === 'row' ? 192 : 400, w = Math.round(h * LOGO_RATIO[kind])
  cv.width = w; cv.height = h
  const c = cv.getContext('2d')
  if (!c) return
  const white = '#f1eee6', black = '#141311', px: Record<string, string> = { w: white, r: '#d2392b', y: '#f0bd2b' }
  const font = (s: number, wt: number) => `${wt} ${s}px "Urbanist Variable", system-ui, sans-serif`
  const bird = (x: number, y: number, s: number) => BIRB_MARK.forEach((row, j) => [...row].forEach((ch, i) => {
    if (px[ch]) { c.fillStyle = px[ch]; c.fillRect(x + i * s, y + j * s, s + 0.4, s + 0.4) }
  }))
  c.textBaseline = 'alphabetic'
  c.font = font(112, 900)
  const word = c.measureText('BirB').width
  c.font = font(70, 800)
  const tag = c.measureText('Tag').width, pad = 16, gap = 18, mark = 168
  /* "BirB" and the chip, 112 px high letters, from x on, y the middle. */
  const words = (x: number, y: number, ink: string) => {
    c.fillStyle = ink
    c.font = font(112, 900)
    c.fillText('BirB', x, y + 38)
    c.fillStyle = '#f0bd2b'
    c.fillRect(x + word + gap, y - 44, tag + pad * 2, 88)
    c.fillStyle = black
    c.font = font(70, 800)
    c.fillText('Tag', x + word + gap + pad, y + 24)
  }
  const wide = word + gap + tag + pad * 2
  if (kind === 'row') {
    const total = mark + gap + wide, k = Math.min(1, (w - 8) / total)
    c.translate((w - total * k) / 2, h / 2)
    c.scale(k, k)
    bird(0, -5.5 * 14, 14)
    words(mark + gap, 0, white)
    return
  }
  const tile = 270
  c.fillStyle = black
  c.fillRect((w - tile) / 2, 4, tile, tile)
  bird((w - 12 * 20) / 2, 4 + (tile - 12 * 20) / 2, 20)
  const k = Math.min(1, (w - 8) / wide)
  c.translate((w - wide * k) / 2, 4 + tile + 18 + 46)
  c.scale(k, k)
  words(0, 0, black)
}

// ------------------------------------------------------------------ renderer
const VERT = `#version 300 es
in vec3 aPos; in vec3 aNor; in vec2 aUv; in float aMat;
uniform mat3 uTurn; uniform vec4 uView; uniform vec3 uPress; uniform float uMid;
out vec3 vP; centroid out vec3 vN; out vec2 vUv; out vec3 vO; flat out int vM;
void main() {
  vec3 p = aPos;
  if (int(aMat + .5) == 8) p += uPress;
  vO = p;
  vec3 q = uTurn * vec3(p.xy, p.z - uMid);
  vP = q; vN = uTurn * aNor; vUv = aUv; vM = int(aMat + .5);
  float n = max(2., uView.z - 80.), f = uView.z * 2. + 200., z = q.z - uView.z;
  gl_Position = vec4(q.x * uView.x, q.y * uView.y - z * uView.w, (f + n) / (n - f) * z + 2. * f * n / (n - f), -z);
}`
const FRAG = `#version 300 es
precision highp float;
in vec3 vP; centroid in vec3 vN; in vec2 vUv; in vec3 vO; flat in int vM;
uniform sampler2D uScreen; uniform sampler2D uLogo; uniform vec3 uLed; uniform vec4 uView;
uniform bool uWhite; uniform vec4 uBlock; uniform vec3 uBack; uniform vec3 uHalf; uniform vec4 uCutA[2]; uniform vec3 uCutB[2];  // uHalf: the case's, and the LED's y
out vec4 o;
float hash(vec3 p) { p = fract(p * .3183099 + vec3(.11, .17, .13)); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float box(vec2 p, vec2 c, vec2 h, float s) { vec2 d = smoothstep(h + s, h - s, abs(p - c)); return d.x * d.y; }
// The room: a lit ceiling, a window to the upper left, a strip to the right, a warm floor.
vec3 room(vec3 d) {
  vec3 c = mix(vec3(.035, .03, .028), vec3(.13, .13, .14), smoothstep(-.6, .9, d.y));
  if (d.z > .02) {
    vec2 p = d.xy / d.z;
    c += vec3(2.4, 2.35, 2.25) * box(p, vec2(-.95, 1.05), vec2(.42, .5), .06);
    c += vec3(.9, .95, 1.05) * box(p, vec2(1.75, .25), vec2(.2, 1.1), .1);
  }
  c += vec3(.4) * smoothstep(.5, 1., d.y);
  return c;
}
void main() {
  if (vM == 0) for (int k = 0; k < 2; k++) {
    vec4 a = uCutA[k]; vec3 b = uCutB[k]; float t = (vO.x - a.x) / (a.y - a.x);
    if (t > -.01 && t < 1. && abs(vO.y - b.x) < mix(a.z, a.w, t) && vO.z < mix(b.y, b.z, t)) discard;
  }
  vec3 N = normalize(vN), V = normalize(vec3(0., 0., uView.z) - vP);
  if (dot(N, V) < 0.) N = -N;
  vec3 base = vec3(.0172, .0155, .014); float rough = .62, f0 = .04, grain = 1., emit = 0.; vec3 glow = vec3(0.);
  if (vM == 1) { base = vec3(.0022); rough = .03; grain = 0.; }
  else if (vM == 2) { base = texture(uScreen, vUv).rgb; base *= base; rough = .05; grain = 0.; }
  else if (vM == 3) { float on = max(uLed.r, max(uLed.g, uLed.b)); base = mix(vec3(.42, .41, .39), vec3(.1), on); glow = uLed * uLed * 2.2; rough = .25; grain = 0.; }
  else if (vM == 4) { vec4 t = texture(uLogo, vUv); vec3 k = t.rgb * t.rgb; base = mix(vec3(.0152, .0137, .0124), k * .8, t.a); rough = mix(.56, .7, t.a); grain = 1. - t.a; }
  else if (vM == 5) { base = vec3(.5, .5, .49); rough = .6; grain = 0.; }
  else if (vM == 6) { base = vec3(.0018); rough = .55; grain = 0.; }
  else if (vM == 7) { base = vec3(.0152, .0137, .0124); rough = .56; }
  else if (vM == 8) { base = vec3(.007); rough = .36; grain = 0.; }
  if (uWhite) {
    vec3 w = vec3(.6, .592, .57);
    rough = .5; grain = .12;
    if (vM == 0 || vM == 9) base = w;
    else if (vM == 1) {
      // Printed white under a clear plate, whose sides show.
      vec2 e = uHalf.xy - abs(vO.xy);
      base = w * mix(.8, 1.03, smoothstep(.2, .75, min(e.x, e.y))) * mix(.4, 1., smoothstep(uBack.z - .45, uBack.z - .05, vO.z));
      rough = .03; grain = 0.;
    }
    else if (vM == 2) { base *= .8; rough = .05; grain = 0.; }
    else if (vM == 3) { base = mix(vec3(.05), vec3(.1), max(uLed.r, max(uLed.g, uLed.b))); rough = .2; grain = 0.; }
    else if (vM == 4) { vec4 t = texture(uLogo, vUv); base = mix(w * .97, t.rgb * t.rgb * .62, t.a); rough = mix(.45, .6, t.a); }
    else if (vM == 5) { base = vec3(.075); grain = 0.; }
    else if (vM == 6) { base = vec3(.2, .195, .185); grain = 0.; }
    else if (vM == 7) { base = w * .97; rough = .45; }
    else { base = w * .95; rough = .3; grain = 0.; }
  }
  // The case's fine sparkle: coarse seen whole, finer close up, never finer than a pixel.
  float h = .5;
  if (grain > 0.) {
    float px = max(length(fwidth(vO)), 1e-4), a = clamp(.3 / px, 0., 1.), b = clamp(.11 / px - .35, 0., 1.);
    h = .5 + (noise(vO / .3) - .5) * a * 1.1 + (noise(vO / .11 + 5.) - .5) * b * .9;
    vec3 j = vec3(noise(vO / .3 + 7.), noise(vO / .3 + 13.), noise(vO / .3 + 23.)) - .5;
    base *= 1. + grain * (h - .5) * .45;
    N = normalize(N + j * .14 * grain * a);
  }
  // Corners the light doesn't reach: under the block's foot, along the groove by the LED edge.
  // and the slot, the gap round the cover, the hollow at the foot and the button's recess.
  float ao = vM == 9 ? .74 : 1.;
  if (uWhite) {
    if (vM == 0 && vO.z < uBack.x + .3 && vO.z > uBack.y + 1.) {
      // From the block's outline (its corners round): the ledge by it, its walls by the ledge, not its ends.
      vec2 q = abs(vO.xy - (uBlock.xz + uBlock.yw) * .5) - (uBlock.yw - uBlock.xz) * .5 + 1.4;
      float side = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - 1.4;
      ao = side > .03 ? mix(.62, 1., smoothstep(0., 3., side))
        : mix(1., mix(.66, 1., smoothstep(0., 3., uBack.x - vO.z)), smoothstep(0., 1.4, uHalf.y - abs(vO.y)));
      ao = mix(ao, 1., smoothstep(1.6, 3.6, uBack.x - vO.z));
    }
  } else {
    if (vM == 6 && ((vO.z < -4.2 && vO.y < 38.25) || vO.y < -41.)) ao = .08;
    if (vM == 0 && vO.z < -3.6) {
      if (vO.y < uBlock.z) ao = mix(.3, 1., smoothstep(0., 6., uBlock.z - vO.y));
      if (vO.y > uBlock.w) ao = mix(.35, 1., smoothstep(0., 2.6, vO.y - uBlock.w));
    }
  }
  vec3 K = normalize(vec3(-.5, .75, .75)), F = normalize(vec3(.8, .1, .6));
  float kd = max(dot(N, K), 0.), fd = max(dot(N, F), 0.);
  vec3 light = vec3(.42, .42, .44) * (.65 + .35 * N.y) + vec3(1.5, 1.45, 1.38) * kd + vec3(.34, .36, .42) * fd;
  if (uWhite && vM != 2) light += vec3(.16, .155, .15);
  float nv = max(dot(N, V), 0.), fr = f0 + (1. - f0) * pow(1. - nv, 5.) * (1. - rough * .75);
  vec3 R = reflect(-V, N), c;
  if (vM == 2) { c = base * (light * .4 + .34) + fr * room(R); }
  else {
    float pw = exp2(10. * (1. - rough) + 1.);
    float ks = pow(max(dot(N, normalize(K + V)), 0.), pw) * (pw + 8.) / 26.;
    float fs = pow(max(dot(N, normalize(F + V)), 0.), pw) * (pw + 8.) / 26.;
    vec3 soft = mix(vec3(.12, .12, .125), vec3(.46), smoothstep(-.5, 1., R.y));
    vec3 spec = rough < .1 ? fr * room(R) : fr * soft * (1.1 - rough * .5) + f0 * (ks * vec3(1.5, 1.45, 1.38) + fs * vec3(.5, .52, .6)) * .55;
    c = base * light + spec * (1. + (h - .5) * 1.1 * grain);
  }
  c = c * ao + glow;
  if (vM == 1) { float d = length(vO.xy - vec2(0., uHalf.z)); c += uLed * uLed * .8 * exp(-d * d / 6.); }
  c = uWhite && vM != 2 && vM != 3 ? 1.06 * (1. - exp(-1.35 * c)) : c / (1. + c * .12);
  o = vec4(pow(max(c, 0.), vec3(1. / 2.2)), 1.);
}`

/** The tag on a canvas. Throws where there's no WebGL 2. */
export class Tag3d {
  private gl: WebGL2RenderingContext
  private cv: HTMLCanvasElement
  private loc: Record<string, WebGLUniformLocation | null> = {}
  private tex: { screen: WebGLTexture | null; logo: WebGLTexture | null }
  private gone: (() => void)[] = []
  private count: number
  pose: Pose = { yaw: 0, pitch: 0, roll: 0, zoom: 1 }
  led: Vec3 = [0, 0, 0]
  /** How far the button is in, 0..1. */
  press = 0

  private model: Model

  constructor(cv: HTMLCanvasElement, model: Model) {
    const mesh = model.mesh()
    this.model = model
    const gl = cv.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: true })
    if (!gl) throw new Error('no WebGL 2')
    this.gl = gl
    this.cv = cv
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src); gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s) ?? 'shader')
      return s
    }
    const p = gl.createProgram()!, vs = sh(gl.VERTEX_SHADER, VERT), fs = sh(gl.FRAGMENT_SHADER, FRAG)
    gl.attachShader(p, vs); gl.attachShader(p, fs); gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p) ?? 'program')
    gl.useProgram(p)
    const vao = gl.createVertexArray(), vb = gl.createBuffer(), ib = gl.createBuffer()
    gl.bindVertexArray(vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, mesh.v, gl.STATIC_DRAW)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.i, gl.STATIC_DRAW)
    this.count = mesh.i.length
    for (const [name, n, at] of [['aPos', 3, 0], ['aNor', 3, 3], ['aUv', 2, 6], ['aMat', 1, 8]] as const) {
      const l = gl.getAttribLocation(p, name)
      if (l < 0) continue
      gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, n, gl.FLOAT, false, STRIDE * 4, at * 4)
    }
    for (const u of ['uTurn', 'uView', 'uPress', 'uMid', 'uScreen', 'uLogo', 'uLed', 'uWhite', 'uBlock', 'uBack', 'uHalf', 'uCutA', 'uCutB']) this.loc[u] = gl.getUniformLocation(p, u)
    gl.enable(gl.DEPTH_TEST)
    this.tex = { screen: this.texture(0, gl.NEAREST), logo: this.texture(1, gl.LINEAR) }
    gl.uniform1i(this.loc.uScreen, 0); gl.uniform1i(this.loc.uLogo, 1)
    gl.uniform1f(this.loc.uMid, mid(model))
    gl.uniform1i(this.loc.uWhite, model.white ? 1 : 0)
    gl.uniform4f(this.loc.uBlock, model.x0, model.x1, model.y0, model.y1)
    gl.uniform3f(this.loc.uBack, model.back, model.block, model.front)
    gl.uniform3f(this.loc.uHalf, model.size[0] / 2, model.size[1] / 2, model.led)
    // Without a cut, one that nothing is in.
    const cut = [0, 1].map((k): Cut => model.cuts[k] ?? { x0: 1000, x1: 1001, y: 0, h0: 0, h1: 0, z0: -1000, z1: -1000 })
    gl.uniform4fv(this.loc.uCutA, cut.flatMap((c) => [c.x0, c.x1, c.h0, c.h1]))
    gl.uniform3fv(this.loc.uCutB, cut.flatMap((c) => [c.y, c.z0, c.z1]))
    this.gone.push(() => { gl.deleteProgram(p); gl.deleteShader(vs); gl.deleteShader(fs); gl.deleteBuffer(vb); gl.deleteBuffer(ib); gl.deleteVertexArray(vao) },
      () => { gl.deleteTexture(this.tex.screen); gl.deleteTexture(this.tex.logo) })
  }

  private texture(unit: number, mag: number): WebGLTexture | null {
    const gl = this.gl, t = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, unit ? 0 : 255]))
    for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_MAG_FILTER, mag]]) gl.texParameteri(gl.TEXTURE_2D, k, v)
    gl.generateMipmap(gl.TEXTURE_2D)
    const a = gl.getExtension('EXT_texture_filter_anisotropic')
    if (a) gl.texParameterf(gl.TEXTURE_2D, a.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(a.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number))
    return t
  }

  /** New pixels for the glass or the logo. */
  set(which: 'screen' | 'logo', src: HTMLCanvasElement): void {
    const gl = this.gl
    gl.activeTexture(which === 'screen' ? gl.TEXTURE0 : gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, this.tex[which])
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src)
    gl.generateMipmap(gl.TEXTURE_2D)
  }

  /** Draw it, at the size the canvas has on screen; in the middle of what is above the lowest `foot` pixels of it. */
  draw(scale: number, foot = 0): void {
    const gl = this.gl, cv = this.cv
    const w = Math.max(1, Math.round(cv.clientWidth * scale)), h = Math.max(1, Math.round(cv.clientHeight * scale))
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h }
    const part = 1 - Math.min(0.5, foot / Math.max(1, cv.clientHeight))
    const a = w / (h * part), e = eyeAt(a, this.pose, this.model), m = turn(this.pose)
    gl.viewport(0, 0, w, h)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    gl.uniformMatrix3fv(this.loc.uTurn, true, m)
    gl.uniform4f(this.loc.uView, 1 / (TAN * a), part / TAN, e, 1 - part)
    const [px, py, pz] = this.model.push, k = this.press * 0.7
    gl.uniform3f(this.loc.uPress, px * k, py * k, pz * k)
    gl.uniform3f(this.loc.uLed, this.led[0], this.led[1], this.led[2])
    gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_SHORT, 0)
  }

  dispose(): void { this.gone.forEach((f) => f()); this.gone = [] }
}
