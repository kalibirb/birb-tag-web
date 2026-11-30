/**
 * Save link (lib/slotlink.ts) through the real OdLink against the simulated
 * tag, and what this browser forgets with an erase.
 * node --experimental-strip-types src/sim/slotlink.test.ts
 */
import { NotErased, OdLink, eraseThenForget } from '../lib/transport.ts'
import { GAL_SUB, crc32, SLOT_NEXT, type SlotOpts } from '../lib/protocol.ts'
import { type Panel } from '../lib/panel.ts'
import { encodeLayout, liveMaxWidth } from '../lib/live.ts'
import { SlotLinkError, findSlotFrame, jobsWanted, saveSlotLink, type SlotLinkJob } from '../lib/slotlink.ts'
import { installMemoryStorage } from '../lib/teststorage.ts'
import { SimTag, type SimSnapshot, type SimStore } from './tag.ts'
import { simBluetoothDevice } from './device.ts'
import { bands, checker, house, sunset, ticket } from './samples.ts'

installMemoryStorage()

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}
const rejects = async <T,>(label: string, p: Promise<T>, re: RegExp): Promise<unknown> => {
  try { await p; console.log(`  [FAIL] ${label} (resolved)`); fail++; return null }
  catch (e) {
    const ok = re.test((e as Error).message)
    if (!ok) fail++
    console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` -> ${(e as Error).message}`}`)
    return e
  }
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

const PIN = '424242'
const PLAIN = 2, LIVE = 5, OTHER = 7
const OPTS_PLAIN: SlotOpts = { out: true, press: OTHER, tap: 0xff, timeMin: 0, backMin: 30 }
const OPTS_LIVE: SlotOpts = { out: false, press: SLOT_NEXT, tap: 0xff, timeMin: 60, backMin: 0 }

type Handler = (c: unknown, p: Uint8Array) => Promise<void>
/** The sim's gallery and NFC handlers, wrapped: WRITE_STARTs counted, and a
 *  fault that may take a request instead (true: taken, no reply from it). */
function tap(tag: SimTag) {
  const inner = tag as unknown as { gallery: Handler; nfcCmd: Handler; send: (c: unknown, b: number[]) => void; ws: unknown }
  const gallery = inner.gallery.bind(tag), nfc = inner.nfcCmd.bind(tag)
  const t = {
    starts: 0,
    fault: null as ((p: Uint8Array, c: unknown) => boolean) | null,
    nfcFault: null as ((c: unknown) => boolean) | null,
    /** The 3rd WRITE_DATA of each of the next `times` stores answers E_PROGRAM,
     *  the session closed -- a page that wouldn't program. */
    nackData(times: number) {
      let left = times, k = 0
      t.fault = (p, c) => {
        if (p[0] === 0x02) k = 0
        if (p[0] !== 0x03 || left <= 0 || ++k !== 3) return false
        left--
        inner.ws = null
        inner.send(c, [0xff, 0x78, 0x05, 0x03])
        return true
      }
    },
  }
  inner.gallery = async (c, p) => {
    if (p[0] === 0x02) t.starts++
    if (t.fault?.(p, c)) return
    return gallery(c, p)
  }
  inner.nfcCmd = async (c, p) => {
    if (t.nfcFault?.(c)) return
    return nfc(c, p)
  }
  return t
}

async function suite(screen: '2.6' | '4.2', uid: number) {
  const tag = new SimTag(new MemStore(), { uid, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000, quietMs: 300 } })
  if (screen !== '2.6') tag.setScreen(screen)
  await until(`a ${screen}" tag boots`, () => tag.getView().phase === 'advertising' && !tag.getView().busy && !tag.getView().inputBlocked, 20_000)
  tag.seedPin(PIN)
  const panel: Panel = tag.getView().panel
  const plain = sunset(panel), card = ticket(panel)
  const layout = encodeLayout({
    rot: 0, periodMin: 5,
    boxes: [
      { x: 0, y: 40, w: Math.min(panel.nativeWidth, liveMaxWidth(panel)), scale: 4, ink: 0, fill: null, align: 1, tpl: '{time24}' },
      { x: 4, y: panel.nativeHeight - 30, w: 120, scale: 2, ink: 3, fill: 1, align: 0, tpl: 'BATT {battV}V' },
    ],
  }, liveMaxWidth(panel))
  tag.seedSlot(PLAIN, plain, 'https://old.example/plain')
  tag.seedSlot(LIVE, card, '', layout)
  tag.seedSlot(OTHER, checker(panel), '')
  const w = tap(tag)
  const link = new OdLink()
  await link.attach(simBluetoothDevice(tag))
  await link.unlock(PIN)
  const info = await link.galleryInfo()
  check('the tag answers: its frame length, slot options', [info.frameBytes, info.canSlotOptions], [panel.frameBytes, true])
  await link.galleryOpts({ slot: PLAIN, opts: OPTS_PLAIN }, info.slotCount)
  await link.galleryOpts({ slot: LIVE, opts: OPTS_LIVE }, info.slotCount)
  const optsBefore = JSON.stringify((await link.galleryOpts()).slots)
  const optsKept = async () => JSON.stringify((await link.galleryOpts()).slots) === optsBefore
  const slot = async (i: number) => (await link.gallerySlot(i))!
  const seqOf = async (i: number) => (await slot(i)).seq

  console.log('  a. A plain slot, not on screen')
  {
    tag.seedScreen(checker(panel), OTHER)
    const nfcWas = tag.getView().nfcUrl
    const s0 = w.starts
    const r = await saveSlotLink(link, { slot: PLAIN, frame: plain, url: 'https://new.example/p' })
    const s = await slot(PLAIN)
    check('...stored once, the same CRC, the new link, still plain', [w.starts - s0, s.crc32, s.url, s.live], [1, crc32(plain), 'https://new.example/p', false])
    check('...what LIST says comes back with it', [r.slot.crc32, r.slot.url], [crc32(plain), 'https://new.example/p'])
    check('...its slot options as they were', await optsKept(), true)
    check('...not on screen: the NFC chip left as it was', [r.nfc, tag.getView().nfcUrl], ['untouched', nfcWas])
  }

  console.log('  b. A live slot on screen')
  {
    tag.seedScreen(card, LIVE)
    const r = await saveSlotLink(link, { slot: LIVE, frame: card, url: 'https://new.example/live' })
    const s = await slot(LIVE)
    check('...the same CRC, the new link, still live', [s.crc32, s.url, s.live], [crc32(card), 'https://new.example/live', true])
    check('...its live layout byte for byte', same(await link.readLive(LIVE), layout), true)
    check('...its slot options as they were', await optsKept(), true)
    check('...on screen: the chip has the new link now', [r.nfc, tag.getView().nfcUrl], ['written', 'https://new.example/live'])
  }

  console.log('  c. The link removed')
  {
    const r = await saveSlotLink(link, { slot: LIVE, frame: card, url: '' })
    const s = await slot(LIVE)
    check('...no link, the same CRC, still live', [s.url, s.hasUrl, s.crc32, s.live], ['', false, crc32(card), true])
    check('...the layout and options kept', [same(await link.readLive(LIVE), layout), await optsKept()], [true, true])
    check('...the chip left as it is, as showing a slot without a link does', [r.nfc, tag.getView().nfcUrl], ['untouched', 'https://new.example/live'])
  }

  console.log('  d. On screen, the chip write fails: saved all the same')
  {
    let once = true
    w.nfcFault = (c) => { if (!once) return false; once = false; (tag as unknown as { send: (c: unknown, b: number[]) => void }).send(c, [0xff, 0x83, 0xff, 0x03]); return true }
    const r = await saveSlotLink(link, { slot: LIVE, frame: card, url: 'https://new.example/again' })
    w.nfcFault = null
    check('...the link saved, the chip not', [(await slot(LIVE)).url, r.nfc, tag.getView().nfcUrl], ['https://new.example/again', 'failed', 'https://new.example/live'])
  }

  console.log('  e. A frame that isn\'t the slot\'s is never sent')
  {
    const s0 = w.starts, seq = await seqOf(PLAIN)
    await rejects('...another picture for the plain slot', saveSlotLink(link, { slot: PLAIN, frame: card, url: 'https://x.example' }), /holds another picture now/)
    const empty = 6                             // every tag has it (the 4.2" has 8)
    const stale: SlotLinkJob = { slot: empty, frame: plain, live: null, url: '' }
    await rejects('...an empty slot without a store of its own to put back', saveSlotLink(link, { slot: empty, frame: plain, url: 'https://x.example' }), /is empty now/)
    await rejects('...or with one for another slot', saveSlotLink(link, { slot: empty, frame: plain, url: 'https://x.example', kept: { ...stale, slot: PLAIN } }), /is empty now/)
    await rejects('...or of another picture', saveSlotLink(link, { slot: empty, frame: plain, url: 'https://x.example', kept: { ...stale, frame: card } }), /is empty now/)
    const s = await slot(PLAIN)
    check('...no WRITE_START, the slot as it was', [w.starts - s0, s.crc32, s.url, s.seq, (await slot(empty)).used], [0, crc32(plain), 'https://new.example/p', seq, false])
  }

  console.log('  f. The live layout won\'t read: nothing is written')
  {
    const s0 = w.starts
    let once = true
    w.fault = (p, c) => {
      if (p[0] !== 0x09 || !once) return false
      once = false
      ;(tag as unknown as { send: (c: unknown, b: number[]) => void }).send(c, [0xff, 0x78, 0x02, 0x09])
      return true
    }
    await rejects('...READ_LIVE refused', saveSlotLink(link, { slot: LIVE, frame: card, url: 'https://x.example' }), /./)
    w.fault = null
    const s = await slot(LIVE)
    check('...no WRITE_START, the slot as it was', [w.starts - s0, s.crc32, s.url, s.live], [0, crc32(card), 'https://new.example/again', true])
  }

  console.log('  g. A store that fails partway is tried again at once')
  {
    const s0 = w.starts
    w.nackData(1)
    const kept: { starts: number; job: SlotLinkJob | null }[] = []
    const keep = async (job: SlotLinkJob | null) => { kept.push({ starts: w.starts - s0, job }) }
    const r = await saveSlotLink(link, { slot: LIVE, frame: card, url: 'https://new.example/retry', keep })
    w.fault = null
    const s = await slot(LIVE)
    check('...two WRITE_STARTs, the second stores it', [w.starts - s0, s.crc32, s.url, s.live, r.slot.used], [2, crc32(card), 'https://new.example/retry', true, true])
    check('...layout and options kept', [same(await link.readLive(LIVE), layout), await optsKept()], [true, true])
    check('...the job kept before each WRITE_START, with its bytes, then let go',
          kept.map((k) => [k.starts, k.job && same(k.job.frame, card) && same(k.job.live, layout) && k.job.url]),
          [[0, 'https://new.example/retry'], [1, 'https://new.example/retry'], [2, null]])
  }

  console.log('  h. Failing twice: the slot is empty, and the job puts it back')
  {
    const s0 = w.starts
    w.nackData(2)
    let last: SlotLinkJob | null | undefined
    const e = await rejects('...says so', saveSlotLink(link, { slot: LIVE, frame: card, url: 'https://new.example/twice', keep: async (j) => { last = j } }),
                            /^Slot 6 is empty now: Save link puts its picture back\.$/)
    w.fault = null
    check('...tried twice, the slot empty', [w.starts - s0, (await slot(LIVE)).used], [2, false])
    const job = e instanceof SlotLinkError ? e.job : null
    check('...the job holds its bytes: the frame, the layout, the link', [job?.slot, same(job?.frame, card), same(job?.live, layout), job?.url],
          [LIVE, true, true, 'https://new.example/twice'])
    check('...and stays kept (IndexedDB, for after a reload)', !!last && same(last.frame, card) && same(last.live, layout), true)
    check('...a slot list leaves it while the slot is empty', !!job && !!jobsWanted({ [LIVE]: job }, [await slot(LIVE)])[LIVE], true)
    if (job) {
      await rejects('...another slot\'s Save link doesn\'t take it', saveSlotLink(link, { slot: OTHER, frame: card, url: 'https://x.example', kept: job }), /holds another picture now/)
      check('...still empty, the job still good', [(await slot(LIVE)).used, same(job.frame, card)], [false, true])
      const r = await saveSlotLink(link, { slot: LIVE, frame: job.frame, url: job.url, kept: job, onScreen: true, keep: async (j) => { last = j } })
      check('...Save link again: the job let go', last, null)
      const s = await slot(LIVE)
      check('...Save link again: put back, the same CRC, the link, live', [s.crc32, s.url, s.live], [crc32(card), 'https://new.example/twice', true])
      check('...layout and options as they were', [same(await link.readLive(LIVE), layout), await optsKept()], [true, true])
      check('...still on screen: the chip has the link', [r.nfc, tag.getView().nfcUrl], ['written', 'https://new.example/twice'])
    }
  }

  console.log('  i. The link drops partway: put back once it is up again')
  {
    let k = 0
    w.fault = (p) => {
      if (p[0] === 0x02) k = 0
      if (p[0] !== 0x03 || ++k !== 3) return false
      w.fault = null
      tag.outOfRange(300)
      return true
    }
    const e = await rejects('...says it may be empty', saveSlotLink(link, { slot: PLAIN, frame: plain, url: 'https://new.example/drop' }), /^Slot 3 may be empty now: Save link puts its picture back\.$/)
    check('...the link is down', link.getState().phase, 'lost')
    check('...the tag closed the upload: the slot empty', tag.getView().used[PLAIN], false)
    check('...reconnected', await link.reconnect(), 'owner')
    const job = e instanceof SlotLinkError ? e.job : null
    if (job) {
      await saveSlotLink(link, { slot: PLAIN, frame: job.frame, url: job.url, kept: job })
      const s = await slot(PLAIN)
      check('...put back: the same CRC, the link, plain', [s.crc32, s.url, s.live], [crc32(plain), 'https://new.example/drop', false])
      check('...its options as they were', await optsKept(), true)
    } else check('...a job to put it back', job, 'a job')
  }

  console.log('  j. Save link, and a Replace sent right behind it: the Replace\'s picture stays')
  {
    const other = bands(panel)
    const s0 = w.starts
    const saved = saveSlotLink(link, { slot: PLAIN, frame: plain, url: 'https://race.example/1' })
    const replaced = link.galleryStore(PLAIN, other, 'https://replace.example/')
    const [a, b] = await Promise.allSettled([saved, replaced])
    const s = await slot(PLAIN)
    check('...both went through, in the order pressed', [a.status, b.status, w.starts - s0], ['fulfilled', 'fulfilled', 2])
    check('...the slot holds the Replace\'s picture and link', [s.crc32, s.url], [crc32(other), 'https://replace.example/'])
    check('...Save link\'s own read was its own store\'s', a.status === 'fulfilled' && [a.value.slot.crc32, a.value.slot.url], [crc32(plain), 'https://race.example/1'])
  }

  console.log('  k. A Replace, and a Save link sent right behind it: never put over it')
  {
    const s0 = w.starts
    const replaced = link.galleryStore(PLAIN, plain, 'https://replace.example/2')
    const saved = saveSlotLink(link, { slot: PLAIN, frame: bands(panel), url: 'https://race.example/2' })
    const [a, b] = await Promise.allSettled([replaced, saved])
    check('...Save link refused', [a.status, b.status, b.status === 'rejected' && /holds another picture now/.test((b.reason as Error).message)], ['fulfilled', 'rejected', true])
    const s = await slot(PLAIN)
    check('...one WRITE_START, the Replace\'s; its picture and link there', [w.starts - s0, s.crc32, s.url], [1, crc32(plain), 'https://replace.example/2'])
  }

  console.log('  l. A live slot: a Replace with another layout sent right behind Save link keeps its layout')
  {
    const layout2 = encodeLayout({
      rot: 0, periodMin: 15,
      boxes: [{ x: 8, y: 8, w: 96, scale: 2, ink: 0, fill: null, align: 0, tpl: '{tempC}C' }],
    }, liveMaxWidth(panel))
    const saved = saveSlotLink(link, { slot: LIVE, frame: card, url: 'https://race.example/live' })
    const replaced = link.galleryStore(LIVE, card, 'https://replace.example/live', layout2)
    const [a, b] = await Promise.allSettled([saved, replaced])
    const s = await slot(LIVE)
    check('...both went through; the Replace\'s link and layout there', [a.status, b.status, s.url, same(await link.readLive(LIVE), layout2)],
          ['fulfilled', 'fulfilled', 'https://replace.example/live', true])
    // And the other way round: Save link reads the Replace's layout, and keeps it.
    const replaced2 = link.galleryStore(LIVE, card, '', layout)
    const saved2 = saveSlotLink(link, { slot: LIVE, frame: card, url: 'https://race.example/live2' })
    await Promise.all([replaced2, saved2])
    const s2 = await slot(LIVE)
    check('...Replace first: Save link keeps the layout the Replace stored', [s2.url, same(await link.readLive(LIVE), layout)], ['https://race.example/live2', true])
    check('...options kept through it all', await optsKept(), true)
  }

  console.log('  m. A Clear sent right behind Save link: the slot stays cleared')
  {
    const extra = 1
    await link.galleryStore(extra, house(panel), 'https://house.example/')
    let last: SlotLinkJob | null | undefined
    const saved = saveSlotLink(link, { slot: extra, frame: house(panel), url: 'https://race.example/clear', keep: async (j) => { last = j } })
    const cleared = link.galleryErase(extra)
    const [a, b] = await Promise.allSettled([saved, cleared])
    check('...Save link saved (its read was before the Clear), the Clear cleared', [a.status, b.status, (await slot(extra)).used], ['fulfilled', 'fulfilled', false])
    check('...no job left to put it back', last, null)
  }

  await link.disconnect()
  tag.dispose()
}

/** An erase, and what this browser forgets with it (eraseThenForget). */
async function erases() {
  const tag = new SimTag(new MemStore(), { uid: 0x5a10e5, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000, quietMs: 300 } })
  const ready = () => tag.getView().phase === 'advertising' && !tag.getView().busy && !tag.getView().inputBlocked && !tag.away
  await until('a tag boots', ready, 20_000)
  tag.seedPin(PIN)
  const SLOT = 3
  const frame = sunset(tag.getView().panel)
  const stored = () => tag.getView().used[SLOT]
  const w = tap(tag), device = simBluetoothDevice(tag), link = new OdLink()
  const up = async () => {
    await until('...its link back', ready)
    await link.attach(device)
    await link.unlock(PIN)
    await link.galleryInfo()
  }
  /** The next request with this sub isn't answered: `then`, no reply. Says what it took. */
  const swallow = (sub: number, then: () => void = () => {}) => {
    const took = { n: 0 }
    w.fault = (p) => { if (p[0] !== sub) return false; w.fault = null; took.n++; then(); return true }
    return took
  }
  const busy = (on: boolean) => { (tag as unknown as { galBusy: boolean }).galBusy = on }
  const outcome = async (erase: () => Promise<void>) => {
    let forgot = 0
    const err = await eraseThenForget(erase, async () => { forgot++ }).then(() => null, (e: Error) => e)
    return { forgot, notErased: err instanceof NotErased, message: err?.message ?? null }
  }
  const gone = (m: string | null) => /dropped|disconnected|timed out/i.test(m ?? '')
  tag.seedSlot(SLOT, frame, '')
  await up()

  console.log('  a. Clear this slot')
  busy(true)
  let r = await outcome(() => link.galleryErase(SLOT))
  busy(false)
  check('the tag answers BUSY: nothing forgotten, its words for the toast, the slot as it was',
    [r.forgot, r.notErased, /busy/i.test(r.message ?? ''), stored()], [0, true, true, true])
  r = await outcome(() => link.galleryErase(99))
  check('no such slot, a refusal too: nothing forgotten', [r.forgot, r.notErased], [0, true])
  const silent = swallow(GAL_SUB.ERASE)
  r = await outcome(() => link.galleryErase(SLOT))
  check('no answer at all: forgotten, for it may have been erased', [silent.n, r.forgot, r.notErased, /timed out/.test(r.message ?? '')], [1, 1, false, true])
  const away = swallow(GAL_SUB.ERASE, () => tag.outOfRange(50))
  r = await outcome(() => link.galleryErase(SLOT))
  check('the link lost before an answer: forgotten', [away.n, r.forgot, r.notErased, gone(r.message)], [1, 1, false, true])
  await up()
  const before = swallow(GAL_SUB.INFO, () => tag.outOfRange(50))
  r = await outcome(() => link.galleryErase(SLOT))
  check('the link lost before it was sent: never asked, nothing forgotten', [before.n, r.forgot, r.notErased, gone(r.message), stored()], [1, 0, true, true, true])
  r = await outcome(() => link.galleryErase(SLOT))
  check('...no link at all: nothing forgotten', [r.forgot, r.notErased], [0, true])
  await up()
  r = await outcome(() => link.galleryErase(SLOT))
  check('erased: forgotten once, no error', [r.forgot, r.notErased, r.message, stored()], [1, false, null, false])

  console.log('  b. Factory reset')
  tag.seedSlot(SLOT, frame, '')
  await link.galleryInfo()
  const phase = link.getState().phase
  busy(true)
  r = await outcome(() => link.factoryReset())
  busy(false)
  check('the tag answers BUSY: nothing forgotten, its words for the toast, the slot and the link as they were',
    [r.forgot, r.notErased, /busy/i.test(r.message ?? ''), stored(), link.getState().phase], [0, true, true, true, phase])
  await link.galleryInfo()
  const reset = swallow(GAL_SUB.FACTORY_RESET, () => tag.outOfRange(50))
  r = await outcome(() => link.factoryReset())
  check('the link lost before an answer: forgotten', [reset.n, r.forgot, r.notErased, gone(r.message)], [1, 1, false, true])
  await up()
  r = await outcome(() => link.factoryReset())
  check('erased: forgotten once, no error', [r.forgot, r.notErased, r.message], [1, false, null])
  await until('...the tag comes back with nothing in the slot', () => ready() && !stored(), 8000)

  await link.disconnect()
  tag.dispose()
}

console.log('1. Where the frame comes from (no IndexedDB, no canvas here: Create\'s picture only)')
{
  const p = (await import('../lib/panel.ts')).PANEL_26
  const f = sunset(p)
  const want = { crc32: crc32(f), frameBytes: f.length }
  check('Create\'s picture, its CRC the slot\'s: it', same(await findSlotFrame(want, p, { design: f }), f), true)
  check('another picture, no cache, no preview to decode: null', await findSlotFrame(want, p, { design: ticket(p), preview: 'data:image/png;base64,AAAA' }), null)
}

console.log('2. Which kept jobs a slot list still wants')
{
  const p = (await import('../lib/panel.ts')).PANEL_26
  const x = sunset(p), y = ticket(p)
  const job = (slot: number, url: string) => ({ slot, frame: x, live: null, url })
  const at = (slot: number, used: boolean, crc: number, url: string) => ({ slot, used, crc32: crc, seq: 1, hasUrl: !!url, url, live: false })
  const jobs = { 0: job(0, 'https://n/0'), 1: job(1, 'https://n/1'), 2: job(2, 'https://n/2'), 3: job(3, 'https://n/3'), 4: job(4, 'https://n/4') }
  const got = jobsWanted(jobs, [
    at(0, false, 0, ''),                         // empty: wanted
    at(1, true, crc32(y), ''),                   // another picture there: not
    at(2, true, crc32(x), 'https://n/2'),        // its picture with its link: stored after all
    at(3, true, crc32(x), 'https://old/3'),      // its picture, the old link: a list from before its WRITE_START
  ])
  check('empty and not yet stored kept; another picture, or stored, gone; a slot not listed kept', Object.keys(got), ['0', '3', '4'])
}

console.log('\n3. Save link on the 2.66"')
await suite('2.6', 0x5a1001)
console.log('\n4. Save link on the 4.2" (another slot layout: link 0x7600, layout 0x7700)')
await suite('4.2', 0x5a1042)
console.log('\n5. What goes with an erase')
await erases()

console.log(fail ? `\n${fail} FAILED` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
