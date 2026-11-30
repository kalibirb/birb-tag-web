import {
  FRAME_MIN, PHOTO_IDENTITY, ZOOM_LEAST, ZOOM_MAX, ZOOM_MIN, carryFrame, circleFrame, clampFrame, clampFramed, clampTransform, coverScale, fillZoom, fitZoom, frameFit, frameRows,
  frameSides, framedZoomMin, imageAtPoint, inFrame, normalizeDeg, photoHit, photoHitOpaque, photoMatrix, photoPoint, photoRect, pinch, resizeFrame, startFrame, zoomAbout,
  type AlphaMask, type PhotoFrame, type PhotoTransform,
} from './photofit.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps
type M = ReturnType<typeof photoMatrix>
const fwd = (m: M, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
const back = (m: M, X: number, Y: number): [number, number] => {
  const det = m[0] * m[3] - m[1] * m[2]
  return [(m[3] * (X - m[4]) - m[2] * (Y - m[5])) / det, (-m[1] * (X - m[4]) + m[0] * (Y - m[5])) / det]
}

// A landscape photo on a portrait screen, and a portrait one on a landscape screen.
const CASES = [
  { sw: 400, sh: 300, W: 184, H: 360 },
  { sw: 300, sh: 800, W: 360, H: 184 },
]

console.log('1. Identity is crop-to-fill')
{
  const { sw, sh, W, H } = CASES[0]
  const m = photoMatrix(sw, sh, W, H, PHOTO_IDENTITY)
  const k = coverScale(sw, sh, W, H)
  check('scale is the cover scale, no turn', [m[0], m[1], m[2], m[3]], [k, 0, 0, k])
  check('centred: top-left at ((W - sw k) / 2, (H - sh k) / 2)', [near(m[4], (W - sw * k) / 2), near(m[5], (H - sh * k) / 2)], [true, true])
}

console.log('\n2. Angles')
check('normalizeDeg', [180, -180, 190, 540, -90, 0, 359.5].map(normalizeDeg), [180, 180, -170, 180, -90, 0, -0.5])

console.log('\n3. Fill covers the screen, Fit shows all of the photo, at any angle')
for (const { sw, sh, W, H } of CASES) {
  for (const deg of [0, 37, 90, -120, 180]) {
    const tag = `${sw}x${sh} on ${W}x${H} at ${deg}°`
    const inPhoto = (t: PhotoTransform, slack = 1e-6) => {
      const m = photoMatrix(sw, sh, W, H, t)
      return [[0, 0], [W, 0], [0, H], [W, H]].every(([X, Y]) => {
        const [x, y] = back(m, X, Y)
        return x >= -slack && y >= -slack && x <= sw + slack && y <= sh + slack
      })
    }
    const onScreen = (t: PhotoTransform, slack = 1e-6) => {
      const m = photoMatrix(sw, sh, W, H, t)
      return [[0, 0], [sw, 0], [0, sh], [sw, sh]].every(([x, y]) => {
        const [X, Y] = fwd(m, x, y)
        return X >= -slack && Y >= -slack && X <= W + slack && Y <= H + slack
      })
    }
    const fill = fillZoom(sw, sh, W, H, deg), fit = fitZoom(sw, sh, W, H, deg)
    check(`${tag}: fill covers every screen corner, 1% less doesn't`,
          [inPhoto({ zoom: fill, rotate: deg, x: 0, y: 0 }), inPhoto({ zoom: fill * 0.99, rotate: deg, x: 0, y: 0 })], [true, false])
    check(`${tag}: fit keeps every photo corner on screen, 1% more doesn't`,
          [onScreen({ zoom: fit, rotate: deg, x: 0, y: 0 }), onScreen({ zoom: fit * 1.01, rotate: deg, x: 0, y: 0 })], [true, false])
  }
  check(`${sw}x${sh}: fill at 0° is zoom 1`, near(fillZoom(sw, sh, W, H, 0), 1), true)
}

console.log('\n4. Zoom about a point keeps that point put')
for (const { sw, sh, W, H } of CASES) {
  const t0: PhotoTransform = { zoom: 1.3, rotate: 25, x: 12, y: -30 }
  const p: [number, number] = [W * 0.3, H * 0.7]
  const t1 = zoomAbout(t0, 1.8, p[0], p[1], W, H)
  const a = back(photoMatrix(sw, sh, W, H, t0), ...p), b = back(photoMatrix(sw, sh, W, H, t1), ...p)
  check(`${sw}x${sh}: same photo pixel under the pointer`, [near(a[0], b[0], 1e-6), near(a[1], b[1], 1e-6)], [true, true])
  check(`${sw}x${sh}: zoom multiplied`, near(t1.zoom, 1.3 * 1.8), true)
}
check('zoom stays in range', [zoomAbout(PHOTO_IDENTITY, 1000, 0, 0, 184, 360).zoom, zoomAbout(PHOTO_IDENTITY, 1e-6, 0, 0, 184, 360).zoom], [ZOOM_MAX, ZOOM_MIN])

console.log('\n5. Two fingers: the photo stays under both')
for (const { sw, sh, W, H } of CASES) {
  const t0: PhotoTransform = { zoom: 0.9, rotate: -10, x: 5, y: 8 }
  const a0: [number, number] = [40, 60], b0: [number, number] = [120, 150]
  const a1: [number, number] = [30, 90], b1: [number, number] = [150, 120]      // spread, turned, moved
  const t1 = pinch(t0, a0, b0, a1, b1, W, H)
  const m0 = photoMatrix(sw, sh, W, H, t0), m1 = photoMatrix(sw, sh, W, H, t1)
  const pa0 = back(m0, ...a0), pa1 = back(m1, ...a1), pb0 = back(m0, ...b0), pb1 = back(m1, ...b1)
  check(`${sw}x${sh}: first finger's photo pixel follows it`, [near(pa0[0], pa1[0], 1e-6), near(pa0[1], pa1[1], 1e-6)], [true, true])
  check(`${sw}x${sh}: second finger's photo pixel follows it`, [near(pb0[0], pb1[0], 1e-6), near(pb0[1], pb1[1], 1e-6)], [true, true])
}
check('fingers on top of each other: no change', pinch(PHOTO_IDENTITY, [5, 5], [5, 5], [9, 9], [20, 20], 184, 360), PHOTO_IDENTITY)

console.log('\n6. Clamping')
{
  const { sw, sh, W, H } = CASES[0]
  const c = clampTransform({ zoom: 50, rotate: 270, x: 1e9, y: -1e9 }, sw, sh, W, H)
  // Turned -90°: the photo is sh wide and sw tall on the screen.
  const k = coverScale(sw, sh, W, H) * ZOOM_MAX
  check('zoom, angle and position kept sensible', [c.zoom, c.rotate, near(c.x, W / 2 + (sh * k) / 2 - 24), near(c.y, -(H / 2 + (sw * k) / 2 - 24))],
        [ZOOM_MAX, -90, true, true])
  check('nonsense becomes the default', clampTransform({ zoom: NaN, rotate: Infinity, x: NaN, y: NaN }, sw, sh, W, H), PHOTO_IDENTITY)
  for (const [deg, x, y] of [[0, 1e9, 0], [0, -1e9, 0], [30, 0, 1e9], [-75, -1e9, -1e9]]) {
    check(`dragged far away at ${deg}°: 24 px of the photo stay on screen`, (() => {
      const t = clampTransform({ zoom: 0.5, rotate: deg, x, y }, sw, sh, W, H)
      const m = photoMatrix(sw, sh, W, H, t)
      const pts = [[0, 0], [sw, 0], [0, sh], [sw, sh]].map(([px, py]) => fwd(m, px, py))
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1])
      // The photo's box overlaps the screen by 24 px in each direction it was pushed.
      return Math.min(...xs) <= W - 24 + 1e-6 && Math.max(...xs) >= 24 - 1e-6 && Math.min(...ys) <= H - 24 + 1e-6 && Math.max(...ys) >= 24 - 1e-6
    })(), true)
  }
}

console.log('\n7. Hit-testing a placed photo')
for (const { sw, sh, W, H } of CASES) {
  for (const t of [{ zoom: 0.4, rotate: 0, x: -20, y: 30 }, { zoom: 0.55, rotate: 37, x: 15, y: -10 }, { zoom: 0.3, rotate: -120, x: 0, y: 0 }]) {
    const tag = `${sw}x${sh} on ${W}x${H} at ${t.rotate}°`
    const m = photoMatrix(sw, sh, W, H, t)
    // Photo pixels just inside and just outside each edge, seen on the screen.
    const at = (x: number, y: number) => photoHit(sw, sh, W, H, t, ...fwd(m, x, y))
    check(`${tag}: centre and near each corner hit`, [at(sw / 2, sh / 2), at(2, 2), at(sw - 2, 2), at(2, sh - 2), at(sw - 2, sh - 2)],
          [true, true, true, true, true])
    const out = 6 / (coverScale(sw, sh, W, H) * t.zoom)          // 6 screen px outside the edge, in photo px
    check(`${tag}: 6 px outside each edge misses`, [at(-out, sh / 2), at(sw + out, sh / 2), at(sw / 2, -out), at(sw / 2, sh + out)],
          [false, false, false, false])
    const [X, Y] = fwd(m, -out, sh / 2)
    check(`${tag}: ...and hits with 8 px of slop`, photoHit(sw, sh, W, H, t, X, Y, 8), true)
    const r = photoRect(sw, sh, W, H, t)
    const [cx, cy] = fwd(m, sw / 2, sh / 2)
    check(`${tag}: its rectangle is centred on the photo's centre`, [near(r.cx, cx), near(r.cy, cy)], [true, true])
  }
}

console.log('\n8. Back into the photo, and its see-through parts')
for (const { sw, sh, W, H } of CASES) {
  const t = { zoom: 0.45, rotate: 28, x: -12, y: 20 }
  const m = photoMatrix(sw, sh, W, H, t)
  check(`${sw}x${sh}: photoPoint undoes photoMatrix`, [[0, 0], [sw, sh], [37.5, 120.25]].every(([x, y]) => {
    const [u, v] = photoPoint(sw, sh, W, H, t, ...fwd(m, x, y))
    return near(u, x) && near(v, y)
  }), true)
  // A mask 4 cells across: only the left half of the photo shows.
  const mask: AlphaMask = { w: 4, h: 4, a: Uint8Array.from({ length: 16 }, (_, i) => (i % 4 < 2 ? 255 : 0)) }
  const at = (x: number, y: number, slop = 0) => photoHitOpaque(mask, sw, sh, W, H, t, ...fwd(m, x, y), slop)
  check(`${sw}x${sh}: the part that shows hits, the see-through part doesn't`, [at(sw * 0.2, sh / 2), at(sw * 0.8, sh / 2)], [true, false])
  const px = 1 / (coverScale(sw, sh, W, H) * t.zoom)            // one screen pixel, in photo px
  check(`${sw}x${sh}: just past the edge of what shows misses, with slop hits`,
        [at(sw / 2 + 4 * px, sh / 2), at(sw / 2 + 4 * px, sh / 2, 6)], [false, true])
  check(`${sw}x${sh}: without a mask it's the rectangle`,
        photoHitOpaque(null, sw, sh, W, H, t, ...fwd(m, sw * 0.8, sh / 2)), true)
  check(`${sw}x${sh}: off the photo misses whatever the mask`, at(-20 * px, sh / 2, 3), false)
  const faint: AlphaMask = { w: 1, h: 1, a: Uint8Array.of(8) }
  check(`${sw}x${sh}: a faint glow doesn't count as showing`, photoHitOpaque(faint, sw, sh, W, H, t, ...fwd(m, sw / 2, sh / 2)), false)
}

/* Every screen a tag has, both ways round. */
const SCREENS: [number, number][] = [[184, 360], [360, 184], [168, 384], [384, 168], [400, 300], [300, 400]]
const ANGLES = [0, 37, 45, 90, -120, 180]
/** Ordinary pictures, and ones far longer than any a phone takes. */
const PICTURES: [number, number][] = [[400, 300], [300, 800], [500, 500], [2048, 40], [40, 2048]]
const box = (x: number, y: number, w: number, h: number, round = false): PhotoFrame => ({ round, x, y, w, h })
/** Points all over a frame, its edge too. */
const framePoints = (f: PhotoFrame) => {
  const pts: [number, number][] = []
  for (let i = 0; i <= 24; i++) {
    const a = (i / 24) * 2 * Math.PI, ex = Math.cos(a), ey = Math.sin(a)
    const k = f.round ? 1 : 1 / Math.max(Math.abs(ex), Math.abs(ey))        // out to the box's edge, not its circle
    for (const r of [0, 0.5, 1]) pts.push([f.x + f.w / 2 + ex * k * r * f.w / 2, f.y + f.h / 2 + ey * k * r * f.h / 2])
  }
  return pts
}
/** How far the frame's centre is from the picture, 0 when it's on it. */
const offPicture = (sw: number, sh: number, W: number, H: number, t: PhotoTransform, f: PhotoFrame) => {
  const [u, v] = photoPoint(sw, sh, W, H, t, f.x + f.w / 2, f.y + f.h / 2)
  const k = coverScale(sw, sh, W, H) * t.zoom
  return Math.hypot(Math.max(0, -u, u - sw), Math.max(0, -v, v - sh)) * k
}

/** Whether any of the picture shows in the frame, looked for from both sides: a small one in a big frame, a small frame on a big one. */
const shows = (sw: number, sh: number, W: number, H: number, t: PhotoTransform, f: PhotoFrame) => {
  const m = photoMatrix(sw, sh, W, H, t), n = 40
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
    if (inFrame(f, ...fwd(m, (sw * i) / n, (sh * j) / n))) return true
    if (inFrame(f, f.x + (f.w * i) / n, f.y + (f.h * j) / n) && photoHit(sw, sh, W, H, t, f.x + (f.w * i) / n, f.y + (f.h * j) / n)) return true
  }
  return false
}

console.log('\n9. In a frame')
{
  const sq = box(10, 20, 40, 60), el = { ...sq, round: true }
  check('a square frame is its box, edges in', [inFrame(sq, 10, 20), inFrame(sq, 50, 80), inFrame(sq, 30, 50)], [true, true, true])
  check('...and nothing outside', [inFrame(sq, 9.5, 50), inFrame(sq, 50.5, 50), inFrame(sq, 30, 19.5), inFrame(sq, 30, 80.5)], [false, false, false, false])
  check('slop reaches past each edge', [inFrame(sq, 7, 50, 3), inFrame(sq, 53, 50, 3), inFrame(sq, 6, 50, 3)], [true, true, false])
  check('a round frame has no corners', [inFrame(el, 12, 22), inFrame(el, 48, 78), inFrame(el, 30, 50)], [false, false, true])
  check('...and reaches its edges at their middles', [inFrame(el, 10, 50), inFrame(el, 50, 50), inFrame(el, 30, 20), inFrame(el, 30, 80)], [true, true, true, true])
  check('...and slop past them', [inFrame(el, 8, 50), inFrame(el, 8, 50, 3)], [false, true])
}

console.log('\n10. A frame stays whole on the screen')
{
  const whole = (f: PhotoFrame, W: number, H: number) => [f.x, f.y, f.w, f.h].every(Number.isInteger) && f.x >= 0 && f.y >= 0 && f.x + f.w <= W && f.y + f.h <= H
    && f.w >= FRAME_MIN && f.h >= FRAME_MIN
  for (const [W, H] of SCREENS) {
    for (const f of [box(-50, -50, 20, 20), box(1e6, 1e6, 100, 100), box(10.4, 20.6, 90.2, 90.2), box(0, 0, 5000, 5000), box(0, 0, 1e7, 3), box(5, 5, 3, 1e7), box(1, 1, 0, 0), box(NaN, Infinity, NaN, -Infinity)]) {
      check(`${W}x${H}: ${JSON.stringify(f)} comes out whole, on it, big enough`, whole(clampFrame(f, W, H), W, H), true)
    }
  }
  check('one that fits is left alone', clampFrame(box(10, 20, 100, 80, true), 184, 360), box(10, 20, 100, 80, true))
  check('...and round stays round', clampFrame(box(500, 500, 900, 900, true), 184, 360).round, true)
  check('too big keeps its shape: 300 x 100 on a 184 wide screen', clampFrame(box(0, 0, 300, 100), 184, 360), box(0, 0, 184, 61))
  check('too small keeps its shape: 16 x 8 to 64 x 32', clampFrame(box(0, 0, 16, 8), 184, 360), box(0, 0, 64, 32))
  check('too long to keep it gives way to the edge and the least', clampFrame(box(0, 0, 1000, 10), 184, 360), box(0, 0, 184, 32))
  check('pushed in from the far corner, the size kept', clampFrame(box(170, 350, 50, 50), 184, 360), box(134, 310, 50, 50))
}

console.log('\n11. The frame an image starts with, and a new size')
{
  check('a square on the middle of a covering picture, 80 % of the short side', startFrame(PHOTO_IDENTITY, 184, 360), box(18, 106, 148, 148))
  check('...of a wide screen too', startFrame(PHOTO_IDENTITY, 360, 184), box(106, 18, 148, 148))
  check('on the picture\'s centre when that\'s elsewhere', startFrame({ zoom: 1, rotate: 0, x: -20, y: 30 }, 400, 300), box(-20 + 200 - 120, 30 + 150 - 120, 240, 240))
  check('...and still whole on the screen when that isn\'t', startFrame({ zoom: 1, rotate: 0, x: 1000, y: -1000 }, 184, 360), box(36, 0, 148, 148))
  check('resized about its centre', resizeFrame(box(50, 100, 80, 80, true), 40, 184, 360), box(70, 120, 40, 40, true))
  check('...its shape kept', resizeFrame(box(0, 0, 100, 50), 80, 184, 360), box(10, 5, 80, 40))
  check('...pushed in at an edge', resizeFrame(box(0, 0, 40, 40), 100, 184, 360), box(0, 0, 100, 100))
  check('...and never under the least', resizeFrame(box(50, 50, 40, 40), 2, 184, 360).w, FRAME_MIN)
  // The Frame size slider goes from where a drag started, so up and back ends where it began.
  for (const [f, W, H] of [[box(21, 213, 142, 142, true), 184, 360], [box(0, 0, 168, 192), 168, 384], [box(0, 0, 192, 168), 384, 168], [box(100, 200, 80, 80), 184, 360]] as [PhotoFrame, number, number][]) {
    const [lo, hi] = frameSides(f, W, H)
    check(`${f.w} x ${f.h} on ${W} x ${H}: to each end and back, the same to the pixel`, [resizeFrame(f, hi, W, H), resizeFrame(f, lo, W, H), resizeFrame(f, f.w, W, H)].at(-1), f)
  }
  check('the slider: a square goes from the least up to the short side', [frameSides(box(0, 0, 80, 80), 184, 360), frameSides(box(0, 0, 80, 80), 400, 300)], [[FRAME_MIN, 184], [FRAME_MIN, 300]])
  check('...a frame wider than the short side reaches its own width', frameSides(box(0, 0, 192, 168), 384, 168)[1], 192)
  check('...a tall one stops where its height runs out', frameSides(box(0, 0, 200, 300), 400, 300)[1], 200)
  check('...and at its top it\'s all of that', resizeFrame(box(48, 42, 96, 84), 192, 384, 168), box(0, 0, 192, 168))
  check('...its foot is the least the shape goes to, each way', [frameSides(box(0, 0, 192, 168), 384, 168)[0], resizeFrame(box(0, 0, 192, 168), 38, 384, 168).h >= FRAME_MIN, frameSides(box(0, 0, 200, 300), 400, 300)[0]], [38, true, FRAME_MIN])
  check('Round: a square keeps its box', circleFrame(box(30, 40, 100, 100)), box(30, 40, 100, 100, true))
  check('...a tall frame takes the circle in its middle', circleFrame(box(0, 0, 200, 300)), box(0, 50, 200, 200, true))
  check('...a wide one too', circleFrame(box(0, 0, 192, 168)), box(12, 0, 168, 168, true))
  check('...an odd one stays whole and even', circleFrame(box(1, 2, 57, 80)), box(2, 14, 56, 56, true))
}

console.log('\n12. Fitting a picture to its frame, at any angle')
for (const [W, H] of SCREENS) {
  for (const [sw, sh] of PICTURES) {
    for (const round of [false, true]) {
      const f = box(Math.round(W * 0.1), Math.round(H * 0.2), Math.round(Math.min(W, H) * 0.6), Math.round(Math.min(W, H) * 0.6), round)
      for (const deg of ANGLES) {
        const tag = `${sw}x${sh} on ${W}x${H}, ${round ? 'round' : 'square'} at ${deg}°`
        const cover = frameFit(sw, sh, W, H, f, 'cover', deg), contain = frameFit(sw, sh, W, H, f, 'contain', deg)
        const covers = (t: PhotoTransform) => framePoints(f).every(([x, y]) => photoHit(sw, sh, W, H, t, x, y, 1e-6))
        const m = (t: PhotoTransform) => photoMatrix(sw, sh, W, H, t)
        const shown = (t: PhotoTransform) => [[0, 0], [sw, 0], [0, sh], [sw, sh]].every(([x, y]) => inFrame(f, ...fwd(m(t), x, y), 1e-6))
        const centred = (t: PhotoTransform) => { const r = photoRect(sw, sh, W, H, t); return near(r.cx, f.x + f.w / 2) && near(r.cy, f.y + f.h / 2) }
        check(`${tag}: cover is centred and covers`, [centred(cover), cover.rotate === normalizeDeg(deg), covers(cover)], [true, true, true])
        if (cover.zoom > ZOOM_MIN) check(`${tag}: ...and 1% less doesn't`, covers({ ...cover, zoom: cover.zoom * 0.99 }), false)
        check(`${tag}: contain is centred`, centred(contain), true)
        check(`${tag}: all of it is in the frame, 1% more isn't`, [shown(contain), shown({ ...contain, zoom: contain.zoom * 1.01 })], [true, false])
      }
    }
  }
}
{
  const f = box(40, 40, 100, 100, true)
  check('a circle takes the same zoom to cover at any turn', near(frameFit(400, 300, 184, 360, f, 'cover', 45).zoom, frameFit(400, 300, 184, 360, f, 'cover').zoom), true)
  check('...a square takes more turned', frameFit(400, 300, 184, 360, { ...f, round: false }, 'cover', 45).zoom > frameFit(400, 300, 184, 360, f, 'cover', 45).zoom * 1.3, true)
  const el = box(20, 40, 140, 60, true)
  for (const deg of [0, 30, -30, 90]) {
    const t = frameFit(300, 200, 184, 360, el, 'contain', deg)
    check(`an ellipse holds all of a picture at ${deg}°`, [[0, 0], [300, 0], [0, 200], [300, 200]].every(([x, y]) => inFrame(el, ...fwd(photoMatrix(300, 200, 184, 360, t), x, y), 1e-6)), true)
    const c = frameFit(300, 200, 184, 360, el, 'cover', deg)
    check(`...and a picture covers an ellipse at ${deg}°`, framePoints(el).every(([x, y]) => photoHit(300, 200, 184, 360, c, x, y, 1e-6)), true)
  }
  check('zoom stays in range, whatever a frame asks', [frameFit(4000, 3000, 184, 360, box(0, 0, 32, 32), 'contain').zoom >= framedZoomMin(4000, 3000, 184, 360), frameFit(8, 6, 184, 360, box(0, 0, 32, 32), 'cover').zoom <= ZOOM_MAX], [true, true])
  // A 4:1 panorama and a 40:1 strip in a template's 110 px frame, and in the smallest there is, at any turn.
  for (const [sw, sh] of [[1600, 400], [2048, 51], [4096, 16]]) for (const size of [110, FRAME_MIN]) for (const round of [true, false]) for (const deg of [0, 30, 90]) {
    const f2 = box(37, 150, size, size, round), t = frameFit(sw, sh, 184, 360, f2, 'contain', deg)
    check(`Fit all: ${sw}x${sh} in ${size} px, ${round ? 'round' : 'square'}, ${deg}°: all of it, and the most that does`,
          [[[0, 0], [sw, 0], [0, sh], [sw, sh]].every(([x, y]) => inFrame(f2, ...fwd(photoMatrix(sw, sh, 184, 360, t), x, y), 1e-6)), clampFramed(t, f2, sw, sh, 184, 360).zoom === t.zoom], [true, true])
  }
  check('a framed picture goes no lower than it needs', framedZoomMin(600, 800, 184, 360) < ZOOM_MIN && framedZoomMin(600, 800, 184, 360) > 0.05, true)
  check('...never above ZOOM_MIN, whatever the picture', [[40, 30], [600, 800], [4, 4]].every(([sw, sh]) => framedZoomMin(sw, sh, 184, 360) <= ZOOM_MIN), true)
  check('...never under what a file is held to', framedZoomMin(16384, 1, 400, 300) > ZOOM_LEAST, true)
  check('zoomAbout goes down to what it\'s told', [zoomAbout({ ...PHOTO_IDENTITY, zoom: 0.11 }, 0.5, 0, 0, 184, 360, 0.02).zoom, zoomAbout({ ...PHOTO_IDENTITY, zoom: 0.03 }, 0.1, 0, 0, 184, 360, 0.02).zoom], [0.055, 0.02])
  check('...as pinch does', pinch({ ...PHOTO_IDENTITY, zoom: 0.11 }, [0, 0], [100, 0], [0, 0], [50, 0], 184, 360, 0.02).zoom, 0.055)
  check('...and a plain picture stops where it always did', pinch({ ...PHOTO_IDENTITY, zoom: 0.11 }, [0, 0], [100, 0], [0, 0], [50, 0], 184, 360).zoom, ZOOM_MIN)
}

console.log('\nA round frame in whole pixels')
for (const f of [box(0, 0, 100, 100, true), box(10, 20, 142, 142, true), box(3, 4, 57, 57, true), box(5, 6, 200, 300, true), box(0, 0, 32, 32, true), box(7, 9, 141, 60, true)]) {
  const rows = frameRows(f), tag = `${f.w} x ${f.h}`
  const on = new Set(rows.flatMap(([y, a, b]) => Array.from({ length: b - a }, (_, i) => `${a + i},${y}`)))
  let wrong = 0
  for (let y = f.y; y < f.y + f.h; y++) for (let x = f.x; x < f.x + f.w; x++) if (on.has(`${x},${y}`) !== inFrame(f, x + 0.5, y + 0.5)) wrong++
  check(`${tag}: exactly the pixels with their middle in the frame`, wrong, 0)
  check(`${tag}: each row even about the middle`, rows.every(([, a, b]) => a - f.x === f.x + f.w - b), true)
  check(`${tag}: top and bottom the same`, rows.map(([, a, b]) => b - a), rows.map(([, a, b]) => b - a).toReversed())
}

console.log('\n13. A picture can\'t be lost from its frame')
for (const [W, H] of SCREENS) {
  for (const [sw, sh] of PICTURES) {
    for (const f of [box(0, 0, FRAME_MIN, FRAME_MIN), box(0, 0, FRAME_MIN, FRAME_MIN, true), box(W - 90, H - 90, 90, 90, true), box(10, 10, 140, 140)]) {
      for (const deg of ANGLES) {
        for (const zoom of [ZOOM_MIN, 0.5, ZOOM_MAX]) {
          const r = Math.min(f.w, f.h) / 2, reach = r - Math.min(24, r)
          const far = [[1e9, 0], [-1e9, 0], [0, 1e9], [0, -1e9], [1e9, 1e9], [-1e9, 1e9], [1e9, -1e9], [-1e9, -1e9]]
          const ok = far.every(([x, y]) => {
            const t = clampFramed({ zoom, rotate: deg, x, y }, f, sw, sh, W, H)
            return offPicture(sw, sh, W, H, t, f) <= reach + 1e-6 && shows(sw, sh, W, H, t, f)
          })
          if (!ok) check(`${sw}x${sh} on ${W}x${H}, frame ${JSON.stringify(f)} at ${deg}°, zoom ${zoom}: stays in the frame`, ok, true)
        }
      }
    }
  }
}
check('every picture, screen, frame, angle and zoom above stays in its frame, every way it\'s dragged', fail, 0)
{
  const f = box(40, 100, 100, 100, true), W = 184, H = 360, sw = 400, sh = 300
  const fx = f.x + f.w / 2 - W / 2, fy = f.y + f.h / 2 - H / 2
  const inside = { zoom: 0.6, rotate: 20, x: fx + 15.25, y: fy - 9.5 }
  check('where it may be, it\'s left exactly', clampFramed(inside, f, sw, sh, W, H), inside)
  const t = clampFramed({ zoom: 0.2, rotate: 30, x: 900, y: -700 }, f, sw, sh, W, H)
  const again = clampFramed(t, f, sw, sh, W, H)
  check('clamped twice is clamped once', [near(again.x, t.x, 1e-9), near(again.y, t.y, 1e-9)], [true, true])
  check('zoom and turn kept in range as clampTransform does', clampFramed({ zoom: 50, rotate: 270, x: fx, y: fy }, f, sw, sh, W, H), { zoom: ZOOM_MAX, rotate: -90, x: fx, y: fy })
  check('nonsense goes to the frame\'s middle', clampFramed({ zoom: NaN, rotate: Infinity, x: NaN, y: NaN }, f, sw, sh, W, H), { zoom: 1, rotate: 0, x: fx, y: fy })
  const off = { zoom: 1, rotate: 0, x: 170, y: 0 }
  check('it goes by the frame, not the screen: a picture off the screen\'s middle is cut to its frame all the same',
        [clampFramed(off, box(0, 0, 32, 32), sw, sh, W, H).x < off.x, clampTransform(off, sw, sh, W, H).x], [true, 170])
}

console.log('\n14. A frame carried to another screen, or moved')
{
  const sw = 400, sh = 300
  const t = { zoom: 0.7, rotate: 25, x: -12.5, y: 18 }, f = box(30, 120, 100, 100, true)
  const a = { width: 184, height: 360 }
  const same = carryFrame(t, f, sw, sh, a, a, 0, 0)
  check('nowhere: nothing changes, to the bit', same, { frame: f, t })
  const moved = carryFrame(t, f, sw, sh, a, a, 7, -9)
  check('moved: frame and picture together', [moved.frame, moved.t], [{ ...f, x: 37, y: 111 }, { ...t, x: t.x + 7, y: t.y - 9 }])
  const stop = carryFrame(t, f, sw, sh, a, a, -500, 0)
  check('...stopped by the edge, the picture stops with it', [stop.frame.x, stop.t.x], [0, t.x - 30])
  const part = carryFrame(t, f, sw, sh, a, a, 2.4, 2.6)
  check('...by whole pixels', [part.frame.x, part.frame.y, part.t.x, part.t.y], [32, 123, t.x + 2, t.y + 3])
  // The same picture pixels in the frame: each point of the old frame against the same place in the new.
  const relation = (from: { width: number; height: number }, to: { width: number; height: number }, dx: number, dy: number, t0: PhotoTransform, f0: PhotoFrame) => {
    const c = carryFrame(t0, f0, sw, sh, from, to, dx, dy), k = c.frame.w / f0.w
    return framePoints(f0).every(([x, y]) => {
      const p = photoPoint(sw, sh, from.width, from.height, t0, x, y)
      const q = photoPoint(sw, sh, to.width, to.height, c.t, c.frame.x + (x - f0.x) * k, c.frame.y + (y - f0.y) * k)
      return near(p[0], q[0], 1e-6) && near(p[1], q[1], 1e-6)
    })
  }
  for (const [W, H] of SCREENS) for (const [W2, H2] of SCREENS) {
    const from = { width: W, height: H }, to = { width: W2, height: H2 }
    const f0 = box(20, 30, 120, 120, true), t0 = frameFit(sw, sh, W, H, f0, 'cover', 30)
    check(`${W}x${H} to ${W2}x${H2}: what showed in the frame still does`, relation(from, to, 0, 0, t0, f0), true)
  }
  check('...a frame that has to shrink takes the picture with it', relation({ width: 400, height: 300 }, { width: 184, height: 360 }, 0, 0, { zoom: 1, rotate: 15, x: 0, y: 0 }, box(40, 20, 260, 260)), true)
  const on = carryFrame(t, f, sw, sh, a, { width: 360, height: 184 }, 0, 0)
  check('...turned, the frame is kept on the screen', [on.frame.y + on.frame.h <= 184, on.frame.w], [true, 100])
  const there = carryFrame(t, f, sw, sh, a, { width: 168, height: 384 }, -8, 12)
  const back = carryFrame(there.t, there.frame, sw, sh, { width: 168, height: 384 }, a, 8, -12)
  check('there and back: where it was', [back.frame, near(back.t.zoom, t.zoom), near(back.t.x, t.x), near(back.t.y, t.y)], [f, true, true, true])
  // Anything but the very same numbers is a new step for Undo, and a step that changes nothing.
  const dragged = { zoom: 0.45925925925925926, rotate: 37, x: 1.0000000000000142, y: 1.000021291333553 }
  const turned = carryFrame(dragged, box(31, 119, 124, 124, true), 600, 800, a, { width: 360, height: 184 }, 0, 0)
  const wide = { width: 360, height: 184 }
  check('carried, then fitted to where it is: not a bit changes (a turn that made a step from nothing)', carryFrame(turned.t, turned.frame, 600, 800, wide, wide, 0, 0), turned)
  let seed = 7
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647
  let settled = 0
  for (let i = 0; i < 2000; i++) {
    const [W, H] = SCREENS[i % SCREENS.length], [W2, H2] = SCREENS[(i * 7 + 3) % SCREENS.length]
    const from = { width: W, height: H }, to = { width: W2, height: H2 }
    const side = 32 + Math.floor(rnd() * 140), f0 = clampFrame(box(rnd() * W, rnd() * H, side, side, i % 2 === 0), W, H)
    const t0 = clampFramed({ zoom: 0.1 + rnd() * 4, rotate: rnd() * 360 - 180, x: (rnd() - 0.5) * 400, y: (rnd() - 0.5) * 400 }, f0, sw, sh, W, H)
    const c1 = carryFrame(t0, f0, sw, sh, from, to, Math.round(rnd() * 20) - 10, Math.round(rnd() * 20) - 10)
    const c2 = carryFrame(c1.t, c1.frame, sw, sh, to, to, 0, 0)
    if (JSON.stringify(c1) === JSON.stringify(c2)) settled++
  }
  check('2000 carries of all sorts settle at once, to the bit', settled, 2000)
  // Held at its limit, a zoom keeps what's at the frame's middle: a big zoom to a screen that wants more, a small one to a screen that wants less.
  const f1 = box(40, 60, 100, 100, true), mid1 = [f1.x + 50, f1.y + 50] as const, wide2 = { width: 400, height: 300 }, tall2 = { width: 184, height: 360 }
  const atMax = clampFramed({ zoom: ZOOM_MAX, rotate: 20, x: -40, y: -50 }, f1, 300, 900, 400, 300)
  const held = carryFrame(atMax, f1, 300, 900, wide2, tall2, 0, 0), q1 = photoPoint(300, 900, 184, 360, held.t, held.frame.x + 50, held.frame.y + 50)
  const p1 = photoPoint(300, 900, 400, 300, atMax, ...mid1)
  check('held at ZOOM_MAX: what\'s at the frame\'s middle stays there', [held.t.zoom, near(p1[0], q1[0], 1e-6), near(p1[1], q1[1], 1e-6)], [ZOOM_MAX, true, true])
  const least = framedZoomMin(600, 200, 184, 360), f3 = box(60, 100, 64, 64, true)
  const atMin = clampFramed({ zoom: least * 1.02, rotate: 0, x: -30, y: -70 }, f3, 600, 200, 184, 360), low = carryFrame(atMin, f3, 600, 200, tall2, wide2, 0, 0)
  const p3 = photoPoint(600, 200, 184, 360, atMin, f3.x + 32, f3.y + 32), q3 = photoPoint(600, 200, 400, 300, low.t, low.frame.x + 32, low.frame.y + 32)
  check('held at the least: so it does there', [near(p3[0], q3[0], 1e-6), near(p3[1], q3[1], 1e-6)], [true, true])
  let strayed = 0
  for (let i = 0; i < 20000; i++) {
    const [W, H] = SCREENS[i % SCREENS.length], [W2, H2] = SCREENS[(i * 5 + 1) % SCREENS.length]
    const from = { width: W, height: H }, to = { width: W2, height: H2 }, side = 32 + 2 * Math.floor(rnd() * 20)
    const f0 = clampFrame(box(rnd() * W, rnd() * H, side, side, i % 2 === 0), W, H), cover = frameFit(600, 800, W, H, f0, 'cover', rnd() * 360 - 180)
    const t0 = clampFramed({ ...cover, zoom: cover.zoom * (1 + rnd()), x: cover.x + (rnd() - 0.5) * 20, y: cover.y + (rnd() - 0.5) * 20 }, f0, 600, 800, W, H)
    const c = carryFrame(t0, f0, 600, 800, from, to, 0, 0)
    const p = photoPoint(600, 800, W, H, t0, f0.x + f0.w / 2, f0.y + f0.h / 2), q = photoPoint(600, 800, W2, H2, c.t, c.frame.x + c.frame.w / 2, c.frame.y + c.frame.h / 2)
    if (Math.hypot(p[0] - q[0], p[1] - q[1]) > 1) strayed++
  }
  check('20000 carries with small frames: what\'s at the frame\'s middle stays within a pixel of the picture', strayed, 0)
}

console.log('\nWhat a tap lands on')
{
  interface L { id: string; frame?: PhotoFrame; shows?: boolean; covers?: boolean }
  const at = (ls: L[], x = 50, y = 50) => imageAtPoint(ls, (l) => !!l.shows, (l) => !!l.covers, x, y, 3)?.id ?? null
  const f = box(20, 20, 60, 60)
  check('the top one that shows', at([{ id: 'a', shows: true }, { id: 'b', shows: true }]), 'b')
  check('nothing there: nothing', at([{ id: 'a' }]), null)
  check('a frame with nothing showing in it is still there to tap', at([{ id: 'a', frame: f }]), 'a')
  check('...only inside it, give or take the slop', [at([{ id: 'a', frame: f }], 82, 50), at([{ id: 'a', frame: f }], 84, 50)], ['a', null])
  check('...round by its curve', at([{ id: 'a', frame: { ...f, round: true } }], 22, 22), null)
  check('what shows comes first: a see-through frame lets what\'s under it be picked', at([{ id: 'a', shows: true }, { id: 'b', frame: f }]), 'a')
  check('...but not the background, or an empty frame over one could never be tapped', at([{ id: 'a', shows: true, covers: true }, { id: 'b', frame: f }]), 'b')
  check('...and a frame under the background stays hidden', at([{ id: 'b', frame: f }, { id: 'a', shows: true, covers: true }]), 'a')
  check('the top of two empty frames', at([{ id: 'a', frame: f }, { id: 'b', frame: f }]), 'b')
}

console.log(fail ? `\n${fail} FAILURE(S)` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
