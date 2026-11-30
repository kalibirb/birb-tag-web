/** The 3D tags' cases: their sizes, that the meshes are whole, how they turn, and where their buttons are. */
import { DEFAULT_ORIENTATION, PANELS, displaySize, type PanelKey } from '../lib/panel.ts'
import { MAT, MODELS, STRIDE, eyeAt, hitsButton, rollOf, turn, type Pose } from './model3d.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}
const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d
const span = (a: number[]) => a.reduce((r, x) => [Math.min(r[0], x), Math.max(r[1], x)], [Infinity, -Infinity])
const wide = (a: number[]) => { const s = span(a); return round(s[1] - s[0]) }
const at = (yaw: number, pitch: number, roll = 0, zoom = 1): Pose => ({ yaw, pitch, roll, zoom })

check('every panel has one', PANELS.map((p) => MODELS[p.key].size.map((x) => round(x, 2))), PANELS.map((p) => ({
  '4.2': [98, 83.6, 12.4], '2.9': [41.3, 85.9, 10.45], '2.6': [42.5, 79.2, 10.45] } as Record<PanelKey, number[]>)[p.key]))

for (const panel of PANELS) {
  const key = panel.key, t = MODELS[key], shape = displaySize(DEFAULT_ORIENTATION, panel)
  console.log(`The 3D tag, ${key}"`)
  const { v, i } = t.mesh(), n = v.length / STRIDE, all = [...Array(n).keys()]
  const of = (mats: number[], k: number) => all.filter((j) => mats.includes(v[j * STRIDE + 8])).map((j) => v[j * STRIDE + k])
  const [W, H] = t.size, X = W / 2, Y = H / 2
  // The small ones' rim round the button is part of the case, and stands out of it.
  const body = [MAT.plate, MAT.inner, MAT.cover, MAT.hole, MAT.logo, MAT.led]
  const big = [span(of([MAT.case], 0))[0], span(of([MAT.case], 0))[1] - (t.white ? 0.85 : 0), ...span(of([MAT.case], 1)), span(of([MAT.case], 2))[0], span(of([MAT.plate], 2))[1]]
  check('the mesh is that big', [-X, X, -Y, Y, t.block, t.front].every((x, j) => Math.abs(x - big[j]) < 0.02), true)
  check('...and nothing but the case and the button is out of it', [0, 1].map((k) => span(of(body, k)).every((x) => Math.abs(x) <= [X + (t.white ? 0.9 : 0.1), Y + 0.1][k])), [true, true])
  check('the glass: its size, and the panel\'s own shape', [wide(of([MAT.screen], 0)), wide(of([MAT.screen], 1)),
    Math.abs(wide(of([MAT.screen], 0)) / wide(of([MAT.screen], 1)) - shape.width / shape.height) < 0.01],
    { '4.2': [84.8, 63.6, true], '2.9': [29.6, 67.6, true], '2.6': [30.7, 60, true] }[key])
  check('...just off the plate, in the middle', [round(v[all.find((j) => v[j * STRIDE + 8] === MAT.screen)! * STRIDE + 2] - t.front, 2), Math.abs(span(of([MAT.screen], 0)).reduce((a, b) => a + b)) < 0.01], [0.03, true])
  check('the LED is above it', span(of([MAT.led], 1))[0] > span(of([MAT.screen], 1))[1], true)
  check('every index is a vertex, in threes, and 16 bits hold them', [i.length % 3, Math.max(...i) < n, n < 65536], [0, true, true])
  check('every normal is a unit', all.every((j) => Math.abs(Math.hypot(v[j * STRIDE + 3], v[j * STRIDE + 4], v[j * STRIDE + 5]) - 1) < 1e-5), true)
  check('nothing is not a number', v.every(Number.isFinite), true)
  const logo = all.filter((j) => v[j * STRIDE + 8] === MAT.logo)
  check('the logo faces the back, the right way round as seen there', [logo.every((j) => v[j * STRIDE + 5] === -1),
    v[logo[0] * STRIDE] > v[logo[1] * STRIDE], v[logo[0] * STRIDE + 6] < v[logo[1] * STRIDE + 6]], [true, true, true])
  check('...and is on the cover', [0, 1].map((k) => { const a = span(of([MAT.logo], k)), b = span(of([MAT.cover], k)); return a[0] > b[0] && a[1] < b[1] }), [true, true])
  check('the button is where theirs are', t.white ? [t.button.x0 === X, t.button.y1 < -Y + 18, t.button.y0 > -Y + 8] : [t.button.y1 === -Y, t.button.x1 < 0, true], [true, true, true])
  check('...and in the mesh', [0, 1, 2].map((k) => { const b = span(of([MAT.button], k)), w = [[t.button.x0, t.button.x1], [t.button.y0, t.button.y1], [t.button.z0, t.button.z1]][k]; return b[0] <= w[0] + 1e-4 && Math.abs(b[1] - w[1]) < 0.5 }), [true, true, true])
  // A cut's inside is its edge, or within it: never outside, where it would show through nothing.
  check('what is inside a cut is inside it', all.filter((j) => v[j * STRIDE + 8] === MAT.inner).every((j) => {
    const [x, y, z] = [v[j * STRIDE], v[j * STRIDE + 1], v[j * STRIDE + 2]]
    return t.cuts.some((c) => { const k = (x - c.x0) / (c.x1 - c.x0); return k > -1e-4 && k < 1 + 1e-4 && Math.abs(y - c.y) < c.h0 + (c.h1 - c.h0) * k + 1e-4 && z < c.z0 + (c.z1 - c.z0) * k + 1e-4 })
  }), true)

  /** Every corner of the case, as far out as the view goes (1 = its edge). */
  const D = t.size[2] / 2
  const out = (p: Pose, a: number) => {
    const e = eyeAt(a, p, t), tan = Math.tan(13 * Math.PI / 180), m = turn(p)
    let far = 0
    for (const x of [-X, Math.max(X, t.button.x1)]) for (const y of [-Y, Y]) for (const z of [-D, D]) {
      const q = [0, 3, 6].map((r) => m[r] * x + m[r + 1] * y + m[r + 2] * z)
      far = Math.max(far, Math.abs(q[0] / (e - q[2])) / (tan * a), Math.abs(q[1] / (e - q[2])) / tan)
    }
    return far
  }
  const worst = (a: number) => Math.max(...[0, 1, 2, 3].flatMap((r) => [...Array(24).keys()].flatMap((y) => [-1.35, -0.8, 0, 0.5, 1.35].map((p) => out(at(y * Math.PI / 12, p, r * Math.PI / 2), a)))))
  check('however it is turned it stays in view: wide, square, tall, and a phone', [4 / 3, 1, 0.6, 0.46, 2.1].map((a) => worst(a) <= 1), [true, true, true, true, true])
  check('...and face on it fills most of it', [4 / 3, 0.46].map((a) => out(at(0, 0), a) > 0.7), [true, true])

  const found = (p: Pose, slack = 1) => { const hits: number[][] = []; for (let x = -100; x <= 100; x += 2) for (let y = -100; y <= 100; y += 2) if (hitsButton(x / 100, y / 100, 4 / 3, p, t, slack)) hits.push([x, y]); return hits }
  if (t.white) {
    const right = found(at(-0.9, 0))
    check('turned to its right side the button can be pressed, low on it', [right.length > 3, right.every(([x, y]) => x > 0 && y < -20)], [true, true])
    check('...face on too, just', found(at(0, 0)).length > 0, true)
    check('...from the back it is on the left', (() => { const h = found(at(Math.PI + 0.4, 0)); return h.length > 0 && h.every(([x]) => x < 0) })(), true)
    check('...from its left, the case is in the way', found(at(1.2, 0)).length, 0)
    check('a finger has more room', found(at(-0.9, 0), 3).length > right.length, true)
  } else {
    const below = found(at(0, -1))
    check('from below the button can be pressed, left of the middle and low', [below.length > 3, below.every(([x, y]) => x < -20 && y < 0)], [true, true])
    check('...from the back it is on the right', (() => { const h = found(at(Math.PI, -0.4)); return h.length > 0 && h.every(([x]) => x > 20) })(), true)
    check('...from above, the case is in the way', found(at(0, 1.2)).length, 0)
    check('a finger has more room', found(at(0, -1), 3).length > below.length, true)
  }
  check('the middle of the glass is not it', hitsButton(0, 0, 4 / 3, at(0, 0), t, 3), false)
}

console.log('How it turns')
const apply = (p: Pose, x: number, y: number, z: number) => { const m = turn(p); return [0, 3, 6].map((r) => round(m[r] * x + m[r + 1] * y + m[r + 2] * z, 3)) }
check('turn: at rest as it is', apply(at(0, 0), 1, 2, 3), [1, 2, 3])
check('...left and right about the upright', apply(at(Math.PI / 2, 0), 0, 5, 1), [1, 5, 0])
check('...a drag down tips the top towards you', apply(at(0, Math.PI / 2), 0, 1, 0), [0, 0, 1])
check('...the roll first: mounted on its side, its right edge is up', apply(at(0, 0, rollOf('landscape')), 1, 0, 0), [0, 1, 0])
check('the ways up', (['portrait', 'landscape', 'portrait-flipped', 'landscape-flipped'] as const).map((o) => round(rollOf(o) / Math.PI * 180, 0)), [0, 90, 180, -90])

console.log(fail ? `\n${fail} FAILURE(S)` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
