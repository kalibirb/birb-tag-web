/**
 * Turning a tag's pictures half a turn (lib/slotturn.ts): the frame and live
 * layout maths, then through the real OdLink against the simulated tag.
 * node --experimental-strip-types src/sim/slotturn.test.ts
 */
import { OdLink } from '../lib/transport.ts'
import { crc32, type SlotOpts } from '../lib/protocol.ts'
import { INK, INK_RGB, PANELS, packPanelNative, type Ink, type Orientation, type Panel } from '../lib/panel.ts'
import { decodeLayout, encodeLayout, liveMaxWidth, validateLayout } from '../lib/live.ts'
import { isHalfTurn, turnFrame, turnLive, turnMessage, turnSlots, turnTagSlots } from '../lib/slotturn.ts'
import type { SlotLinkJob } from '../lib/slotlink.ts'
import { installMemoryStorage } from '../lib/teststorage.ts'
import { SimTag, type SimSnapshot, type SimStore } from './tag.ts'
import { simBluetoothDevice } from './device.ts'
import { checker, sunset, ticket } from './samples.ts'

installMemoryStorage()

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(label: string, cond: () => boolean, ms = 8000) {
  const t0 = Date.now()
  while (!cond()) {
    if (Date.now() - t0 > ms) { console.log(`  [FAIL] ${label} (timed out)`); fail++; return }
    await sleep(20)
  }
  console.log(`  [PASS] ${label}`)
}
const same = (a: Uint8Array | null | undefined, b: Uint8Array | null | undefined) => !!a && !!b && a.length === b.length && a.every((v, i) => v === b[i])
class MemStore implements SimStore {
  snap: SimSnapshot | null = null
  load() { return this.snap }
  save(s: SimSnapshot) { this.snap = s }
}

console.log('The maths')
{
  const palette = ([INK.BLACK, INK.WHITE, INK.YELLOW, INK.RED] as Ink[]).map((k) => { const [r, g, b] = INK_RGB[k]; return { r, g, b } })
  for (const panel of PANELS) {
    const pack = (o: Orientation, idx: Uint8Array) => packPanelNative(idx, palette, o, panel)
    const idx = Uint8Array.from({ length: panel.nativeWidth * panel.nativeHeight }, () => Math.floor(Math.random() * 4))
    check(`${panel.key}": a picture drawn the native way, turned, is the one drawn flipped`, same(turnFrame(pack('portrait', idx)), pack('portrait-flipped', idx)), true)
    check(`${panel.key}": ...and the one drawn turned a quarter, turned, is the other quarter`, same(turnFrame(pack('landscape', idx)), pack('landscape-flipped', idx)), true)
    const f = pack('portrait', idx)
    check(`${panel.key}": turned twice, the same frame`, same(turnFrame(turnFrame(f)), f), true)
  }
  check('half turns: 0-2 and 1-3 only', [isHalfTurn(0, 2), isHalfTurn(3, 1), isHalfTurn(0, 1), isHalfTurn(2, 3), isHalfTurn(1, 1)], [true, true, false, false, false])
  const panel = PANELS[2]
  const live = encodeLayout({ rot: 1, periodMin: 5, boxes: [{ x: 3, y: 40, w: 120, scale: 2, ink: 0, fill: 1, align: 0, tpl: '{time24}' }] }, liveMaxWidth(panel))
  const t = turnLive(live)
  check('a live layout turned: rot 1 to 3, the boxes as they were, still valid', [decodeLayout(t).rot, JSON.stringify(decodeLayout(t).boxes) === JSON.stringify(decodeLayout(live).boxes), validateLayout(t)], [3, true, null])
  check('...and the one it came from untouched', decodeLayout(live).rot, 1)
  check('the message: turned, missing, failed', turnMessage({ turned: [0, 1], missing: [4], failed: [{ slot: 2, error: 'Slot 3 holds another picture now.' }] }),
        "Turned 2 pictures on the tag to match. Slot 5 couldn't be read from the tag: send it again. Slot 3 didn't turn: Slot 3 holds another picture now.")
  check('...one turned, two missing', turnMessage({ turned: [3], missing: [0, 6], failed: [] }), "Turned 1 picture on the tag to match. Slots 1, 7 couldn't be read from the tag: send them again.")
  check('...nothing on the tag: nothing said', turnMessage({ turned: [], missing: [], failed: [] }), '')
}

type Handler = (c: unknown, p: Uint8Array) => Promise<void>
/** The sim's gallery handler, wrapped: WRITE_STARTs and SHOWs counted, and
 *  the 3rd WRITE_DATA of each of the next `times` stores refused. */
function tap(tag: SimTag) {
  const inner = tag as unknown as { gallery: Handler; send: (c: unknown, b: number[]) => void; ws: unknown }
  const gallery = inner.gallery.bind(tag)
  const t = { starts: 0, shows: [] as number[], left: 0, k: 0, reads: 0, old: false }
  inner.gallery = async (c, p) => {
    if (p[0] === 0x02) { t.starts++; t.k = 0 }
    if (p[0] === 0x05) t.shows.push(p[1])
    if (p[0] === 0x16) {
      t.reads++
      if (t.old) { inner.send(c, [0xff, 0x78, 0x00, 0x16]); return }   // before 0.53: E_SUB
    }
    if (p[0] === 0x03 && t.left > 0 && ++t.k === 3) {
      t.left--
      inner.ws = null
      inner.send(c, [0xff, 0x78, 0x05, 0x03])
      return
    }
    return gallery(c, p)
  }
  return t
}

const PIN = '424242'
const PLAIN = 1, LIVE = 3, OTHER = 5, EMPTY = 6

async function suite(screen: '2.6' | '4.2', uid: number) {
  console.log(`The ${screen}" tag`)
  const tag = new SimTag(new MemStore(), { uid, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000, quietMs: 300 } })
  if (screen !== '2.6') tag.setScreen(screen)
  await until(`a ${screen}" tag boots`, () => tag.getView().phase === 'advertising' && !tag.getView().busy && !tag.getView().inputBlocked, 20_000)
  tag.seedPin(PIN)
  const panel: Panel = tag.getView().panel
  const plain = sunset(panel), card = ticket(panel), other = checker(panel)
  const layout = encodeLayout({
    rot: 0, periodMin: 5,
    boxes: [{ x: 0, y: 40, w: Math.min(panel.nativeWidth, liveMaxWidth(panel)), scale: 4, ink: 0, fill: null, align: 1, tpl: '{time24}' }],
  }, liveMaxWidth(panel))
  tag.seedSlot(PLAIN, plain, 'https://example.org/plain')
  tag.seedSlot(LIVE, card, '', layout)
  tag.seedSlot(OTHER, other, '')
  tag.seedScreen(card, LIVE)
  const w = tap(tag)
  const link = new OdLink()
  await link.attach(simBluetoothDevice(tag))
  await link.unlock(PIN)
  const info = await link.galleryInfo()
  const opts: SlotOpts = { out: true, press: OTHER, tap: 0xff, timeMin: 0, backMin: 30 }
  await link.galleryOpts({ slot: PLAIN, opts }, info.slotCount)
  const optsBefore = JSON.stringify((await link.galleryOpts()).slots)
  /* This browser has PLAIN's and LIVE's frames, not OTHER's. */
  const had: Record<number, Uint8Array> = { [PLAIN]: plain, [LIVE]: card }
  const heard: number[] = []

  const r = await turnSlots(link, {
    slotCount: info.slotCount,
    frameOf: async (s) => had[s.slot] ?? null,
    onTurned: async (s, from, to) => { heard.push(s.slot); check(`...slot ${s.slot + 1} heard with its frame and the turned one`, [same(from, had[s.slot]), same(to, turnFrame(had[s.slot]))], [true, true]) },
  })
  check('turned the two it has, left the one it lacks, the empty one not looked at', [r.turned, r.missing, r.failed, heard], [[PLAIN, LIVE], [OTHER], [], [PLAIN, LIVE]])
  const sp = (await link.gallerySlot(PLAIN))!, sl = (await link.gallerySlot(LIVE))!, so = (await link.gallerySlot(OTHER))!, se = (await link.gallerySlot(EMPTY))!
  check('the plain slot: the turned frame, its link kept, still plain', [sp.crc32, sp.url, sp.live], [crc32(turnFrame(plain)), 'https://example.org/plain', false])
  check('the live slot: the turned frame, its layout turned (rot 2), still live', [sl.crc32, sl.live, same(await link.readLive(LIVE), turnLive(layout))], [crc32(turnFrame(card)), true, true])
  check('the slot it lacks and the empty one as they were', [so.crc32, se.used], [crc32(other), false])
  check('slot options kept', JSON.stringify((await link.galleryOpts()).slots), optsBefore)
  check('the slot on screen shown again, so it repaints turned', w.shows, [LIVE])

  console.log('  A store that fails once is tried again')
  {
    had[PLAIN] = turnFrame(plain)
    w.left = 1
    const s0 = w.starts
    const r2 = await turnSlots(link, { slotCount: info.slotCount, frameOf: async (s) => (s.slot === PLAIN ? had[PLAIN] : null) })
    check('...turned back on the second try', [r2.turned, r2.failed, w.starts - s0, (await link.gallerySlot(PLAIN))!.crc32], [[PLAIN], [], 2, crc32(plain)])
  }

  console.log('  Failing twice: the slot left empty, and its job kept to put it back')
  {
    had[PLAIN] = plain
    w.left = 2
    let kept: SlotLinkJob | null = null
    const r3 = await turnSlots(link, { slotCount: info.slotCount, frameOf: async (s) => (s.slot === PLAIN ? had[PLAIN] : null), keep: async (j) => { kept = j } })
    const k = kept as SlotLinkJob | null
    check('...failed, said why', [r3.turned, r3.failed.map((f) => f.slot)], [[], [PLAIN]])
    check('...the job: the turned frame, its link', [k?.slot, same(k?.frame, turnFrame(plain)), k?.url, k?.live], [PLAIN, true, 'https://example.org/plain', null])
    check('...the slot empty now', (await link.gallerySlot(PLAIN))!.used, false)
  }

  console.log('  READ_SLOT: a slot\'s frame read back')
  {
    const s = (await link.gallerySlot(OTHER))!
    const got = await link.galleryReadSlot(OTHER)
    check('...the whole frame, as LIST\'s CRC says', [got?.length, crc32(got!) === s.crc32, same(got, other)], [panel.frameBytes, true, true])
    check('...an empty slot: null', await link.galleryReadSlot(EMPTY), null)
  }

  console.log('  This browser has none of them: each read back from the tag, and turned')
  {
    const was = await Promise.all([1, 3, 5].map(async (i) => (await link.gallerySlot(i))!))
    const r5 = await turnTagSlots(link, panel, info.slotCount, { chipId: null, device: null }, 'portrait-flipped')
    const now = await Promise.all([1, 3, 5].map(async (i) => (await link.gallerySlot(i))!))
    check('...every used slot turned', [r5.turned, r5.missing, r5.failed], [[LIVE, OTHER], [], []])
    check('...each now holds its own frame turned', now.filter((s) => s.used).map((s, i) => s.crc32 !== was.filter((x) => x.used)[i].crc32), [true, true])
    check('...the checker turned', (await link.gallerySlot(OTHER))!.crc32, crc32(turnFrame(other)))
  }

  console.log('  An older tag (E_SUB): asked once, the rest left as they were')
  {
    w.old = true
    const r0 = w.reads, s0 = w.starts
    const r6 = await turnTagSlots(link, panel, info.slotCount, { chipId: null, device: null }, 'portrait')
    w.old = false
    check('...none turned, both named, one READ_SLOT, nothing stored', [r6.turned, r6.missing, w.reads - r0, w.starts - s0], [[], [LIVE, OTHER], 1, 0])
  }

  console.log('  A frame that isn\'t the slot\'s is never sent')
  {
    const s0 = w.starts
    const r4 = await turnSlots(link, { slotCount: info.slotCount, frameOf: async (s) => (s.slot === LIVE ? plain : null) })
    check('...counted as not in this browser, nothing stored', [r4.turned, r4.missing.includes(LIVE), w.starts - s0], [[], true, 0])
  }
  await link.disconnect()
  tag.dispose()
}

await suite('2.6', 0x0b0001)
await suite('4.2', 0x0b0002)

console.log(fail ? `\n${fail} FAILED` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
