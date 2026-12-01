/**
 * The real OdLink transport against the simulated tag, end to end.
 * node --experimental-strip-types src/sim/sim.test.ts
 */
import { createHash } from 'node:crypto'
import { LINK_TIMING, OdLink, cleanName, link as appLink, type TagTimeout } from '../lib/transport.ts'
import {
  crc32, OTA, TIMEOUT, metCertMessage, panelOfInfo, parseGalleryInfo, parseMetRead, resetReason, SLOT_OPTS_DEFAULT, type MetSettings,
} from '../lib/protocol.ts'
import { PANEL_26, PANEL_29, PANEL_42, displaySize, orientationLabel, packPanelNative, panelFor, unpackPanelNative, type Panel } from '../lib/panel.ts'
import { decodeLayout, encodeLayout, liveMaxWidth, liveStrings, paintLowBattery, readingsNow, renderLive, type LiveLayout } from '../lib/live.ts'
import { configSummary, parseConfig, sampleConfigBlob } from '../lib/config.ts'
import {
  OTA_TIMING, OtaError, confirmAppLoader, recoverFromBootloader, updateFirmware, updateNeedsAndroid, type OtaProgress, type OtaStage,
} from '../lib/ota.ts'
import { DEFAULT_SETTINGS, SimTag, rgb332, type SimSnapshot, type SimStore } from './tag.ts'
import { simBluetoothDevice, simBrowserMemory, simChooser, simDeviceId, type SimDevice } from './device.ts'
import { linkGate } from '../lib/gate.ts'
import { sampleGbl } from './firmware.ts'
import { renderBootScreen, whiteFrame as whiteFrameBytes } from './boot.ts'
import { bootUrl } from '../lib/bootscreen.ts'
import { tagLinkFrom } from '../lib/taglink.ts'
import { tagNameProblem } from '../lib/protocol.ts'
import { installMemoryStorage } from '../lib/teststorage.ts'
import { makeSimIssuer, metAdvertBytes, metAdvertSigned, metFingerprint, p256Sign, parseMetAdvert, simForgery, simNeighbour, type SimMetTag } from './met.ts'
import { emptyMetLog, syncMetLog } from '../lib/met.ts'

/* An issuer's two MET_KEY requests: a new key ([01]), then its certificate
 * ([02]). The app only reads the key's status; these test the simulator's side. */
const issuerLink = (l: OdLink) => ({
  metNewKey: () => l.metKeyRound(Uint8Array.of(0x12, 1), 'make a Pass key'),
  metInstallCertificate: (cert: Uint8Array) => l.metKeyRound(Uint8Array.of(0x12, 2, ...cert), 'install the certificate'),
})

// localStorage in memory, so the paths that read back what the page keeps per tag run.
const storage = installMemoryStorage()

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}
const rejects = async (label: string, p: Promise<unknown>, re: RegExp) => {
  try { await p; console.log(`  [FAIL] ${label} (resolved)`); fail++ }
  catch (e) {
    const ok = re.test((e as Error).message)
    if (!ok) fail++
    console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` -> ${(e as Error).message}`}`)
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
// A computer that sleeps (a closed lid on battery, which caffeinate -i doesn't
// stop) freezes the timers, and every wait then times out at once: said here,
// so such a failure isn't taken for the tag's.
let hostTick = Date.now()
setInterval(() => {
  const late = Date.now() - hostTick - 1000
  if (late > 3000) console.log(`  [HOST] timers stalled ${Math.round(late / 1000)} s (the computer slept?): a timed check here can fail for that alone`)
  hostTick = Date.now()
}, 1000).unref()
async function until(label: string, cond: () => boolean, ms = 8000) {
  const t0 = Date.now()
  while (!cond()) {
    if (Date.now() - t0 > ms) { console.log(`  [FAIL] ${label} (timed out)`); fail++; return }
    await sleep(20)
  }
  console.log(`  [PASS] ${label}`)
}
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i])

/** Raw frames straight into the tag, one reply awaited per frame: for the
 *  error codes OdLink never provokes. */
async function raw(t: SimTag, frames: number[][]): Promise<number[][]> {
  const got: number[][] = []
  const l = t.connect((b) => got.push(Array.from(b)), () => {})
  const out: number[][] = []
  for (const f of frames) {
    const n = got.length
    try { await l.write(Uint8Array.from(f)) } catch { /* the tag dropped the link (sleep, reboot) */ }
    const t0 = Date.now()
    while (got.length === n && Date.now() - t0 < 2000) await sleep(5)
    out.push(got[n] ?? [])
  }
  l.close()
  await sleep(30)
  return out
}
const hexs = (a: number[]) => a.map((b) => b.toString(16).padStart(2, '0')).join(' ')

class MemStore implements SimStore {
  snap: SimSnapshot | null = null
  load() { return this.snap }
  save(s: SimSnapshot) { this.snap = s }
}

const frame = (seed: number) => {
  const f = new Uint8Array(16560)
  for (let i = 0; i < f.length; i++) f[i] = (i * 7 + seed * 31) & 0xff
  return f
}

const store = new MemStore()
const tag = new SimTag(store, { uid: 0xabcdef, settings: { refreshMs: 80, timeScale: 0.05, capMs: 600_000 } })
const link = new OdLink()
const phase = () => link.getState().phase

console.log('1. Power-on boot')
await until('tag boots and advertises', () => tag.getView().phase === 'advertising')
check('name from uid', tag.name, 'BirBTagABCDEF')
check('random PIN, change pending', [/^\d{6}$/.test(tag.currentPin ?? ''), tag.getView().mustChange], [true, true])
const randomPin = tag.currentPin!

console.log('\n2. Connect: before the PIN, only the version and the battery')
await link.attach(simBluetoothDevice(tag))
check('link ready', phase(), 'ready')
const msd = await link.readMsd()
check('MSD temp / battery / rebooted', [msd.chipC, msd.batteryMv, msd.rebooted], [23.5, 2960, true])
{
  const v = await link.firmwareVersion()
  check('firmware version: the stock sim build is the firmware it emulates', [v.text, v.major, v.minor, v.patch, v.buildId], ['0.50.0 (bg22-sim)', 0, 50, 0, 'bg22-sim'])
}
await rejects('INFO is locked', link.galleryInfo(), /locked/)
await rejects('the slot list is locked', link.galleryList(12), /locked/)
await rejects('READ_LIVE is locked', link.readLive(0), /locked/)
await rejects('the config is locked', link.readConfig(), /locked/)
await rejects('the NFC tag is locked', link.readNfc(), /locked/)
await link.disconnect()
{
  const r = await raw(tag, [[0x00, 0x78, 0x00], [0x00, 0x78, 0x01, 0], [0x00, 0x40], [0x00, 0x83, 0x00], [0x00, 0x73, 0x21], [0x12, 0x34]])
  check('raw: INFO, LIST, CONFIG_READ, NFC read, LED, an unknown opcode -> A1',
        r.map(hexs), ['ff 78 a1', 'ff 78 a1', 'ff 40 a1', 'ff 83 a1', 'ff 73 a1', 'ff 34 a1'])
}
await link.attach(simBluetoothDevice(tag))

console.log('\n3. PIN: locked, wrong, random -> forced change')
await rejects('push while locked', link.pushFrame(frame(1)), /locked — enter the 6-digit PIN/)
await rejects('wrong PIN', link.unlock(randomPin === '000000' ? '111111' : '000000'), /didn't work/)
check('fail counted', tag.getView().fails, 1)
await link.unlock(randomPin)
check('mustChangePin after random PIN', link.getState().mustChangePin, true)
await rejects('push before the change', link.pushFrame(frame(1)), /set your own PIN first/)
await rejects('same PIN refused client-side', link.setPin(randomPin), /different PIN/)
await rejects('reads wait for your own PIN too', link.galleryInfo(), /set your own PIN first/)
await link.setPin('246810')
check('PIN changed', [tag.currentPin, tag.getView().mustChange, link.getState().mustChangePin], ['246810', false, false])
const info = await link.galleryInfo()
check('gallery info', [info.slotCount, info.currentSlot, info.frameBytes, info.ready], [12, null, 16560, true])
{
  const cfg = (await link.readConfig())!
  check('config read: the sample blob (579 B)', [cfg.length, same(cfg, sampleConfigBlob())], [579, true])
  const d = parseConfig(cfg)
  check('...decodes: CRC ok, System first, SOL M3 board', [d.ok, d.crcOk, d.packets[0]?.id, d.board?.model], [true, true, 0x01, 'M3 Silabs Pro'])
  check('...and Save device config says what it holds (setup takes it)', configSummary(d),
        { text: '2.6-inch screen, button, LED, NFC and memory chip (579 B)', problems: [], secrets: [] })
}

console.log('\n4. Direct push')
const A = frame(2)
await link.pushFrame(A)
check('screen shows the pushed frame', same(tag.getView().screen, A), true)

console.log('\n5. Gallery store / list / show / erase')
const B = frame(3), C = frame(4)
check('store slot 0 returns crc', await link.galleryStore(0, B, 'https://birb.tag/a'), crc32(B))
await link.galleryStore(2, C)
const list = await link.galleryList(12)
check('list: 12 slots, 0 and 2 used', [list.length, list.filter((s) => s.used).map((s) => s.slot)], [12, [0, 2]])
check('list: slot 0 url', [list[0].hasUrl, list[0].url], [true, 'https://birb.tag/a'])
await link.galleryShow(2)
await until('slot 2 painted', () => tag.getView().cur === 2 && !tag.getView().busy)
check('screen is slot 2', same(tag.getView().screen, C), true)
await link.galleryShow(0)
await until('slot 0 painted', () => tag.getView().cur === 0 && !tag.getView().busy)
check('showing a slot writes its NFC url', tag.getView().nfcUrl, 'https://birb.tag/a')
await rejects('show an empty slot: said in words', link.galleryShow(5), /no picture stored in that slot/)

console.log('\n6. Deaf while repainting')
tag.setSettings({ refreshMs: 500 })
await link.galleryShow(2)
const t0 = Date.now()
await link.readMsd()
check('a read waits out the repaint', Date.now() - t0 >= 400, true)
tag.setSettings({ refreshMs: 80 })
await until('idle again', () => !tag.getView().busy)

console.log('\n7. NFC, LED')
await link.writeNfcUrl('https://example.com/hi')
check('NFC read back', new TextDecoder().decode((await link.readNfc())!.data), 'https://example.com/hi')
// Flashes are ~2 ms at this brightness, as on the chip: watch changes, don't poll.
const seen = new Set<string>()
const unsub = tag.subscribe(() => { const c = tag.getView().led; if (c) seen.add(c) })
await link.ledActivate(Uint8Array.from([0x21, 0x03, 0x52, 0x0a, 0, 0, 0, 0, 0, 0, 0x00, 0x00]))
await until('LED flashes blue', () => seen.has('rgb(0, 0, 255)'), 1500)
unsub()
await link.ledStop()
check('LED off after stop', tag.getView().led, null)

console.log('\n8. Button gestures')
await link.galleryErase(2)
check('erase', (await link.galleryList(12)).filter((s) => s.used).map((s) => s.slot), [0])
await link.galleryStore(3, C)
await tag.tap(1)                                   // cur 0 -> next occupied: 3
await until('one tap shows the next slot', () => tag.getView().cur === 3 && !tag.getView().busy, 6000)
{
  // Two taps wake the tag: nothing repainted, fast advertising for a minute,
  // two blue blinks. Here a link busy moments ago is kept, advertising stays
  // off, and the minute starts when that link closes (section 26).
  const screen = tag.getView().screen
  const leds: (string | null)[] = []
  let paints = 0
  const off = tag.subscribe(() => {
    const v = tag.getView()
    if (leds[leds.length - 1] !== v.led) leds.push(v.led)
    if (v.paint) paints++
  })
  const t0 = Date.now()
  await tag.tap(2)
  await until('two taps settle: the wake', () => tag.getView().log.some((l) => l === '[BIRB][GAL] 2 taps: wake'), 2000)
  await until('...its LED done', () => !tag.getView().busy && !tag.getView().inputBlocked, 2000)
  off()
  check('two taps: the slot and the screen stay, nothing painted',
    [tag.getView().cur, same(tag.getView().screen, screen), paints], [3, true, 0])
  check('...two blue blinks with a dark gap between', leds.filter((c) => c !== null), ['rgb(0, 0, 255)', 'rgb(0, 0, 255)'])
  const fast = tag.getView().advFastUntil
  check('...no minute stamped at the press while connected (the boot boost was older)', fast === null || fast < t0 + 59_000, true)
  check('...it waits for the link to close', tag.getView().wakeDue, true)
  check('...a busy link is kept: still connected, advertising off meanwhile',
    [tag.getView().phase, tag.advertising, phase(), tag.getView().log.some((l) => l.startsWith('[OD] double press: closing'))],
    ['connected', false, 'ready', false])
}
await tag.tap(3)
await until('three taps: boot screen, cur cleared', () => tag.getView().cur === 0xff && !tag.getView().busy, 6000)
await until('...and the NFC tag points at the connect link again (it held https://example.com/hi)',
  () => tag.getView().nfcUrl === bootUrl(tag.name), 2000)
await tag.longPress()
await until('hold: first occupied slot', () => tag.getView().cur === 0 && !tag.getView().busy, 6000)

console.log('\n9. Reboot keeps the owner PIN, and skips the boot screen')
const before = tag.getView().screen
await link.reboot()
await until('link lost on reboot', () => phase() === 'lost', 3000)
await until('tag back', () => tag.getView().phase === 'advertising')
check('PIN kept', [tag.currentPin, tag.getView().mustChange], ['246810', false])
check('screen untouched (quiet boot)', same(tag.getView().screen, before), true)
await link.attach(simBluetoothDevice(tag))
await link.unlock('246810')
check('own PIN unlocks fully', link.getState().mustChangePin, false)

console.log('\n10. Lockout survives a reboot; batteries clear it, and keep the owner\'s PIN (0.31)')
await link.disconnect()
await link.attach(simBluetoothDevice(tag))
for (let i = 0; i < 5; i++) await link.unlock('999999').catch(() => {})
check('locked out after 5', tag.getView().lockedOut, true)
await rejects('right PIN refused while locked out', link.unlock('246810'), /didn't work/)
await link.disconnect()
{
  const glass = tag.getView().screen
  let paints = 0
  const off = tag.subscribe(() => { if (tag.getView().paint) paints++ })
  tag.powerCycle()
  await until('cold boot done', () => tag.getView().phase === 'advertising')
  off()
  check("new batteries: the owner's PIN back from flash, nothing to change, the tries and the lockout gone",
        [tag.currentPin, tag.getView().mustChange, tag.getView().lockedOut, tag.getView().fails, tag.getView().pinKept], ['246810', false, false, 0, true])
  {
    // New batteries paint the boot screen as three presses do, with the owner's PIN.
    const v = tag.getView()
    const boot = renderBootScreen(PANEL_26, { name: tag.name, fw: `FW ${v.fw.split(' ')[0]}`, pin: '246810' })
    check('...the boot screen with that PIN (0.41), as three presses show it, its link on the NFC chip',
      [paints, same(v.screen, glass), same(v.screen, boot), v.cur, v.nfcUrl, v.nfcBootLink], [1, false, true, 0xff, bootUrl(tag.name), true])
  }
  check('...logged', tag.getView().log.some((l) => l === "[BIRB][AUTH] owner's PIN 246810 restored from flash"), true)
  await link.attach(simBluetoothDevice(tag))
  await link.unlock('246810')
  check('...and the old PIN unlocks it fully', [link.getState().unlocked, link.getState().mustChangePin], [true, false])
  await link.disconnect()
}
check('slots survive the batteries (flash)', tag.getView().used.filter(Boolean).length, 2)

console.log('\n11. Five-minute cap (shortened)')
tag.setSettings({ capMs: 1200 })
await link.attach(simBluetoothDevice(tag))
await until('tag closes the link at the cap', () => phase() === 'lost', 4000)
tag.setSettings({ capMs: 300_000 })

console.log('\n11b. Review fixes: SHOW FF/FE, drop mid-upload, LED semantics, reload mid-refresh')
await link.attach(simBluetoothDevice(tag))
await link.unlock(tag.currentPin!)
if (link.getState().mustChangePin) await link.setPin('246811')
const usedNow = tag.getView().used.map((u, i) => (u ? i : -1)).filter((i) => i >= 0)
const curBefore = tag.getView().cur
await link.galleryShow(0xff)
await until('SHOW FF paints the next occupied slot', () => !tag.getView().busy && tag.getView().cur !== curBefore && usedNow.includes(tag.getView().cur))
await rejects('SHOW FE is refused (E_EMPTY)', link.galleryShow(0xfe), /no picture stored in that slot/)

// A battery pull mid-upload fails the transfer at once, not after a timeout.
tag.setSettings({ refreshMs: 80 })
const t1 = Date.now()
const push = link.pushFrame(frame(9))
setTimeout(() => tag.powerCycle(), 60)
await rejects('push fails when the tag loses power', push, /disconnect|GATT/i)
check('...promptly (under 2 s)', Date.now() - t1 < 2000, true)
await until('tag back after the batteries', () => tag.getView().phase === 'advertising')
await link.attach(simBluetoothDevice(tag))
check('the link works after reconnecting', (await link.readMsd()).companyId, 0x2446)
await link.unlock(tag.currentPin!)
await link.setPin('246812')

// LED: a short 0x73 stops the running pattern; STOP with another instance is
// fine once nothing runs.
await link.ledActivate(Uint8Array.from([0x21, 0x03, 0x12, 0x00, 0, 0, 0, 0, 0, 0, 0xfe, 0x00]))
await link.ledActivate(Uint8Array.from([0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))   // mode 0: nothing runs
await link.ledStop(1)
console.log('  [PASS] STOP(1) after the pattern was replaced does not NACK')

// LED is dark during a refresh: pattern flashes every 100 ms, refresh 700 ms.
tag.setSettings({ refreshMs: 700 })
let litDuringPaint = 0
const unsub2 = tag.subscribe(() => { const v = tag.getView(); if (v.paint && v.led) litDuringPaint++ })
await link.ledActivate(Uint8Array.from([0xf1, 0xe0, 0x1f, 0x00, 0, 0, 0, 0, 0, 0, 0xfe, 0x00]))
await sleep(250)
await link.galleryShow(usedNow[0])
await until('refresh started', () => tag.getView().paint !== null, 2000)
await until('refresh done', () => tag.getView().paint === null && !tag.getView().busy, 4000)
unsub2()
check('no LED flash while the panel refreshes', litDuringPaint, 0)
await link.ledStop()

// A reload mid-refresh restores the finished result, as the real tag would.
const target = usedNow[usedNow.length - 1] === tag.getView().cur ? usedNow[0] : usedNow[usedNow.length - 1]
await link.galleryShow(target)
await until('refresh in flight', () => tag.getView().paint !== null, 2000)
tag.flush()
const mid = new SimTag(store)
check('restored mid-refresh: shows the target slot', [mid.getView().cur, mid.getView().busy], [target, null])
mid.dispose()
await until('original finishes too', () => tag.getView().paint === null && !tag.getView().busy, 4000)
tag.setSettings({ refreshMs: 80 })
await link.disconnect()

console.log('\n12. A page reload restores the tag as it was')
const again = new SimTag(store)
check('same tag, same PIN', [again.name, again.currentPin], [tag.name, tag.currentPin])
check('same slots', again.getView().used, tag.getView().used)
again.dispose()

console.log('\n13. Live text and the tag clock')
const store2 = new MemStore()
const t2 = new SimTag(store2, { uid: 0x10ce11, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
const l2 = new OdLink()
const phase2 = () => l2.getState().phase
await until('second tag boots', () => t2.getView().phase === 'advertising')
await l2.attach(simBluetoothDevice(t2))
await rejects('TIME is PIN-gated, even to read', l2.timeGet(), /locked/)
await l2.unlock(t2.currentPin!)
const UTC0 = 1_790_000_040              // a whole minute: the displayed minute holds for 60 s
await rejects('TIME wants the random PIN replaced first', l2.timeSet(UTC0, -300), /set your own PIN first/)
await l2.setPin('135790')
let gi = await l2.galleryInfo()
check('INFO rev 9, clock not set, nothing live', [gi.rev, gi.clockSet, gi.utc, gi.tzMin, gi.livePeriodMin], [9, false, null, 0, 0])
check('READ_LIVE of an empty slot -> null', await l2.readLive(0), null)
const ts = await l2.timeSet(UTC0, -300)
check('TIME set echoes the clock', [ts.set, ts.utc - UTC0 <= 1, ts.tzMin], [true, true, -300])
const tg = await l2.timeGet()
check('TIME read', [tg.set, tg.utc >= UTC0 && tg.utc - UTC0 < 5, tg.tzMin], [true, true, -300])
gi = await l2.galleryInfo()
check('INFO carries the clock (flag bit4, utc, tz)', [gi.clockSet, gi.utc !== null && gi.utc - UTC0 < 5, gi.tzMin], [true, true, -300])

console.log('\n13b. Store with a layout, LIST flag, READ_LIVE, show')
const white = new Uint8Array(16560).fill(0x55)
const layoutA: LiveLayout = {
  rot: 1, periodMin: 0,
  boxes: [
    { x: 4, y: 4, w: 200, scale: 2, ink: 3, fill: null, align: 0, tpl: 'T {tempC}°C' },
    { x: 0, y: 60, w: 360, scale: 6, ink: 0, fill: 2, align: 1, tpl: '{time24} {weekday}' },
  ],
}
const blobA = encodeLayout(layoutA)
check('store with live returns the frame crc', await l2.galleryStore(4, white, 'https://birb.tag/live', blobA), crc32(white))
await l2.galleryStore(5, frame(7))
const blob256 = encodeLayout({ rot: 0, periodMin: 0, boxes: Array.from({ length: 5 }, (_, i) => (
  { x: 0, y: i * 20, w: 184, scale: 1, ink: 0 as const, fill: null, align: 0 as const, tpl: 'ABCDEFGHIJ'.repeat(4) })) })
check('a full 256 B layout', blob256.length, 256)
await l2.galleryStore(7, white, '', blob256)
const ls = await l2.galleryList(12)
check('LIST: slot 4 live + url, slot 5 plain, slot 7 live',
      [ls[4].live, ls[4].url, ls[5].used, ls[5].live, ls[7].live, ls[6].live], [true, 'https://birb.tag/live', true, false, true, false])
const backA = await l2.readLive(4)
check('READ_LIVE round trip', !!backA && same(backA, blobA), true)
check('...decodes to the layout', decodeLayout(backA!), layoutA)
check('256 B reads back through four READ_LIVE replies', same((await l2.readLive(7))!, blob256), true)
check('READ_LIVE of a plain slot and an empty slot', [await l2.readLive(5), await l2.readLive(6)], [null, null])

await l2.galleryShow(4)
await until('live slot 4 painted', () => t2.getView().cur === 4 && !t2.getView().busy)
{
  const clk = t2.clockNow()!
  const rd = readingsNow(23.5, 2960)
  const loc = new Date((UTC0 - 300 * 60) * 1000)
  const hhmm = `${String(loc.getUTCHours()).padStart(2, '0')}:${String(loc.getUTCMinutes()).padStart(2, '0')}`
  const wd = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][loc.getUTCDay()]
  check('the tag expands the tokens with its own readings and clock', liveStrings(blobA, rd, clk), ['T 23.5°C', `${hhmm} ${wd}`])
  check('the glass = the frame with the live text drawn over it', same(t2.getView().screen, renderLive(white, blobA, rd, clk, PANEL_26)), true)
  check('...red text on the white frame', unpackPanelNative(t2.getView().screen, 'landscape', PANEL_26).some((i) => i === 3), true)
}
gi = await l2.galleryInfo()
check('INFO: slot 4 on screen, on-show-only live -> period 0', [gi.currentSlot, gi.livePeriodMin, t2.getView().live?.periodMin], [4, 0, 0])
const blob5 = encodeLayout({ ...layoutA, periodMin: 5 })
await l2.galleryStore(8, white, '', blob5)
await l2.galleryShow(8)
await until('slot 8 painted', () => t2.getView().cur === 8 && !t2.getView().busy)
check('INFO: live period of the slot on screen', (await l2.galleryInfo()).livePeriodMin, 5)
await l2.galleryStore(8, white)
check('re-storing a slot without a layout clears its live flag', [(await l2.galleryList(12))[8].live, await l2.readLive(8)], [false, null])

console.log('\n13c. Raw frames: WRITE_LIVE / TIME / READ_LIVE errors')
await l2.disconnect()
{
  const pin = [...new TextEncoder().encode('135790')]
  const wlen = [0xb0, 0x40, 0, 0], wcrc = [...new Uint8Array(new Uint32Array([crc32(white)]).buffer)]
  const chunks: number[][] = []
  for (let o = 0; o < 16560; o += 240) chunks.push([0x00, 0x78, 0x03, ...white.subarray(o, o + 240)])
  const junk = Array.from({ length: 200 }, (_, i) => (i * 37) & 0xff)
  const r = await raw(t2, [
    [0x00, 0x79, ...pin],
    [0x00, 0x78, 0x07, 0x00, 1, 2],                               // no session
    [0x00, 0x78, 0x08, 0, 0, 0, 0, 0, 0],                         // utc 0
    [0x00, 0x78, 0x08, 0x80, 0x6d, 0x38, 0x38, 0x85, 0x03],       // 2000-01-01, tz 901
    [0x00, 0x78, 0x08, 1, 2],                                     // neither read nor set
    [0x00, 0x78, 0x09, 12, 0],                                    // slot out of range
    [0x00, 0x78, 0x09, 4, 200],                                   // past the end of the layout
    [0x00, 0x78, 0x02, 10, ...wlen, ...wcrc],                     // WRITE_START slot 10
    [0x00, 0x78, 0x07, 5, 1, 2, 3],                               // off must be 0
    [0x00, 0x78, 0x07, 0, 1, 2, 3],
    [0x00, 0x78, 0x07, 3, ...junk],
    [0x00, 0x78, 0x07, 203, ...junk.slice(0, 60)],                // 263 > 256
    ...chunks,
    [0x00, 0x78, 0x04],                                           // END: layout invalid
    [0x00, 0x78, 0x01, 10],
  ])
  check('unlock', hexs(r[0]), '00 79 00')
  check('WRITE_LIVE outside a session -> E_SESSION', hexs(r[1]), 'ff 78 08 07')
  check('TIME before 2000 -> E_LEN', hexs(r[2]), 'ff 78 06 08')
  check('TIME tz 901 -> E_LEN', hexs(r[3]), 'ff 78 06 08')
  check('TIME with 2 bytes -> E_LEN', hexs(r[4]), 'ff 78 06 08')
  check('READ_LIVE slot 12 -> E_SLOT', hexs(r[5]), 'ff 78 01 09')
  check('READ_LIVE past the end: total, no data', hexs(r[6]), `00 78 09 04 c8 ${hexs([blobA.length & 0xff, blobA.length >> 8])}`)
  check('WRITE_START', hexs(r[7]), '00 78 02')
  check('WRITE_LIVE at the wrong offset -> E_LEN', hexs(r[8]), 'ff 78 06 07')
  check('WRITE_LIVE acks the received count', [hexs(r[9]), hexs(r[10])], ['00 78 07 03 00', '00 78 07 cb 00'])
  check('WRITE_LIVE past 256 B -> E_LEN', hexs(r[11]), 'ff 78 06 07')
  check('WRITE_END with an invalid layout -> E_LEN', hexs(r[12 + chunks.length]), 'ff 78 06 04')
  check('...and the slot is left empty', r[13 + chunks.length].slice(0, 5), [0x00, 0x78, 0x01, 10, 0x00])
  const locked = await raw(t2, [[0x00, 0x78, 0x08], [0x00, 0x78, 0x07, 0], [0x00, 0x78, 0x09, 4, 0], [0x00, 0x78, 0x00]])
  check('locked: TIME, WRITE_LIVE, READ_LIVE and INFO all gated (A1)',
        locked.map(hexs), ['ff 78 a1', 'ff 78 a1', 'ff 78 a1', 'ff 78 a1'])
}

console.log('\n13d. Scheduled refresh: held while connected, skipped when unchanged')
await l2.attach(simBluetoothDevice(t2))
await l2.unlock('135790')
t2.setSettings({ liveMinuteMs: 150 })          // a tag minute every 150 ms
const tempBlob = encodeLayout({ rot: 1, periodMin: 1, boxes: [
  { x: 10, y: 10, w: 300, scale: 4, ink: 0, fill: 1, align: 0, tpl: '{tempC}°C {battPct}%' }] })
await l2.galleryStore(9, white, '', tempBlob)
await l2.galleryShow(9)
await until('slot 9 shown', () => t2.getView().cur === 9 && !t2.getView().busy)
check('INFO: period 1', (await l2.galleryInfo()).livePeriodMin, 1)
const glass = (c: number) => renderLive(white, tempBlob, readingsNow(c, 2960), null, PANEL_26)
const st0 = { ...t2.getView().liveStats }
t2.setSettings({ tempC: 30 })
await sleep(700)                                // ~4 tag minutes
check('connected: the wake is held, nothing repainted', [t2.getView().liveStats.repaints - st0.repaints, t2.getView().live?.pending], [0, true])
check('...the glass still shows 23.5', same(t2.getView().screen, glass(23.5)), true)
let advertisingWhileRepainting = 0, sawRepaint = 0
const unsub3 = t2.subscribe(() => { if (t2.getView().liveRepainting) { sawRepaint++; if (t2.advertising) advertisingWhileRepainting++ } })
await l2.disconnect()
await until('the phone leaves: the held wake repaints', () => t2.getView().liveStats.repaints === st0.repaints + 1 && !t2.getView().busy, 4000)
check('...with the new reading', same(t2.getView().screen, glass(30)), true)
check('not advertising while it repaints', [sawRepaint > 0, advertisingWhileRepainting], [true, 0])
unsub3()
const st1 = { ...t2.getView().liveStats }
await sleep(900)                                // ~6 tag minutes, nothing changes
const st2 = { ...t2.getView().liveStats }
check('unchanged text: timed wakes skip the repaint', [st2.repaints - st1.repaints, st2.skips - st1.skips >= 3], [0, true])
t2.setSettings({ tempC: 31 })
await until('a changed reading repaints at the next wake', () => t2.getView().liveStats.repaints === st1.repaints + 1 && !t2.getView().busy, 3000)
check('...31.0', same(t2.getView().screen, glass(31)), true)
{
  // Aligned to the tag's local minute: the next wake is due at a whole minute.
  const lv = t2.getView().live
  const c = t2.clockNow()!
  const inTagSecs = lv?.due != null ? (lv.due - Date.now()) / 1000 * t2.getView().clockRate : -1
  const nextLocal = c.utc + c.tzMin * 60 + inTagSecs
  check('next wake falls on a whole local minute', Math.abs(nextLocal - Math.round(nextLocal / 60) * 60) < 2, true)
}

console.log('\n13e. A direct write and the boot-screen recall disarm it')
await l2.attach(simBluetoothDevice(t2))
await l2.unlock('135790')
const D = frame(11)
await l2.pushFrame(D)
gi = await l2.galleryInfo()
check('direct write: no current slot, nothing live', [gi.currentSlot, gi.livePeriodMin, t2.getView().live], [null, 0, null])
await l2.disconnect()
const st3 = { ...t2.getView().liveStats }
t2.setSettings({ tempC: 12 })
await sleep(800)
check('...no live refresh paints over the pushed picture', [t2.getView().liveStats.repaints - st3.repaints, same(t2.getView().screen, D)], [0, true])
await l2.attach(simBluetoothDevice(t2))
await l2.unlock('135790')
await l2.galleryShow(9)
await until('slot 9 back on screen', () => t2.getView().cur === 9 && !t2.getView().busy && t2.getView().live !== null)
await l2.disconnect()
await t2.tap(3)
await until('three taps: boot screen, timer off', () => t2.getView().cur === 0xff && t2.getView().live === null && !t2.getView().busy, 6000)

console.log('\n13f. The clock: survives reboot, EM4 and a page reload; lost with the batteries')
t2.setSettings({ liveMinuteMs: 60_000 })
await l2.attach(simBluetoothDevice(t2))
await l2.unlock('135790')
const clockBefore = t2.clockNow()!.utc
await l2.reboot()
await until('link lost on reboot', () => phase2() === 'lost', 3000)
await until('tag back', () => t2.getView().phase === 'advertising')
await l2.attach(simBluetoothDevice(t2))
await l2.unlock('135790')
gi = await l2.galleryInfo()
check('clock survives a reboot (BURTC)', [gi.clockSet, gi.utc !== null && gi.utc >= clockBefore, gi.tzMin], [true, true, -300])
check('...the slot on screen does not', [gi.currentSlot, gi.livePeriodMin], [null, 0])
await l2.disconnect()
{
  const pin = [...new TextEncoder().encode('135790')]
  const r = await raw(t2, [[0x00, 0x79, ...pin], [0x00, 0x53]])
  check('deep sleep', [hexs(r[1]), t2.getView().phase], ['00 53', 'asleep'])
  t2.wake()
  await until('EM4 wake', () => t2.getView().phase === 'advertising')
  check('clock survives EM4', t2.clockNow()?.tzMin, -300)
}
t2.flush()
{
  const re = new SimTag(store2)
  check('page reload: clock still counting, layouts kept', [re.clockNow() !== null && re.clockNow()!.utc >= clockBefore, re.getView().liveSlots.filter(Boolean).length], [true, 3])
  re.dispose()
  // A save from before live text loads, with nothing live and no clock.
  const old = JSON.parse(JSON.stringify(store2.snap)) as Record<string, unknown> & { slots: (Record<string, unknown> | null)[]; settings: Record<string, unknown> }
  delete old.clock; delete old.liveArm; delete old.settings.liveMinuteMs
  for (const sl of old.slots) if (sl) delete sl.live
  const legacy = new SimTag({ load: () => old as unknown as SimSnapshot, save: () => {} })
  check('old save loads: no clock, no live slots, default speed',
        [legacy.clockNow(), legacy.getView().liveSlots.some(Boolean), legacy.getSettings().liveMinuteMs], [null, false, 60_000])
  legacy.dispose()
}
t2.powerCycle()
await until('cold boot', () => t2.getView().phase === 'advertising')
check("batteries out: the owner's PIN kept (0.31)", [t2.currentPin, t2.getView().mustChange], ['135790', false])
await l2.attach(simBluetoothDevice(t2))
await l2.unlock('135790')
gi = await l2.galleryInfo()
check('batteries out: clock lost', [gi.clockSet, gi.utc, gi.tzMin], [false, null, 0])
check('...layouts survive in flash', (await l2.galleryList(12)).filter((x) => x.live).map((x) => x.slot), [4, 7, 9])
await l2.disconnect()
t2.dispose()

console.log('\n13g. Which way up: ORIENT in NVM3, INFO rev 3')
{
  const store5 = new MemStore()
  const t5 = new SimTag(store5, { uid: 0x0e1e27, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
  const l5 = new OdLink()
  await until('tag boots', () => t5.getView().phase === 'advertising')
  await l5.attach(simBluetoothDevice(t5))
  await rejects('locked: ORIENT is PIN-gated', l5.galleryOrientation(1), /locked/)
  await l5.unlock(t5.currentPin!)
  await rejects('random PIN: refused until the owner picks one', l5.galleryOrientation(1), /set your own PIN first/)
  await l5.setPin('112358')
  let i5 = await l5.galleryInfo()
  check('INFO rev 9: keeps an orientation, none stored yet', [i5.rev, i5.storesOrientation, i5.rot, t5.getView().orient], [9, true, null, null])
  check('set landscape: the reply echoes it', await l5.galleryOrientation(1), 1)
  i5 = await l5.galleryInfo()
  check('INFO carries it', [i5.storesOrientation, i5.rot, t5.getView().orient], [true, 1, 1])
  const writes = () => t5.getView().log.filter((l) => l.startsWith('[BIRB][ORIENT]')).length
  const w0 = writes()
  check('the same value again: acked, not rewritten (flash wear)', [await l5.galleryOrientation(1), writes() - w0], [1, 0])
  check('portrait-flipped', await l5.galleryOrientation(2), 2)
  check('forget: null, and INFO says none', [await l5.galleryOrientation(null), (await l5.galleryInfo()).rot], [null, null])
  check('set it again', await l5.galleryOrientation(3), 3)
  await l5.disconnect()

  const pin = [...new TextEncoder().encode('112358')]
  const r = await raw(t5, [
    [0x00, 0x78, 0x0a, 0x00],                     // locked
    [0x00, 0x79, ...pin],
    [0x00, 0x78, 0x0a],                           // no rot
    [0x00, 0x78, 0x0a, 0x01, 0x02],               // one byte too many
    [0x00, 0x78, 0x0a, 0x04],
    [0x00, 0x78, 0x0a, 0xfe],
    [0x00, 0x78, 0x0a, 0x03],                     // unchanged
    [0x00, 0x78, 0x00],
    [0x00, 0x78, 0x0a, 0xff],                     // forget
    [0x00, 0x78, 0x00],
    [0x00, 0x78, 0x0a, 0x00],
  ])
  check('locked -> A1', hexs(r[0]), 'ff 78 a1')
  check('[0A] alone -> E_LEN', hexs(r[2]), 'ff 78 06 0a')
  check('[0A][01][02] -> E_LEN', hexs(r[3]), 'ff 78 06 0a')
  check('rot 4 -> E_VALUE 0x0B', hexs(r[4]), 'ff 78 0b 0a')
  check('rot 0xFE -> E_VALUE 0x0B', hexs(r[5]), 'ff 78 0b 0a')
  check('...and the stored value is untouched', hexs(r[6]), '00 78 0a 03')
  check('INFO: 70 B + the name (BirBTag0E1E27; rev 9, the panel, the Home Assistant slot, Met, then 0.41\'s tail, 0.43\'s and 0.46\'s), the rot at 25', [r[7].length, r[7][25]], [70 + 13, 3])
  check('...the panel: 184 x 360, inks as drawn; Home Assistant\'s slot: 11; features (HA, an issuer, 0.41, 0.43, 0.45, 0.46), Met off with a log, next seq 0; '
        + 'Smart Power on, a day, no cycle limit; the setup screen not hidden, no return pending',
        Array.from(r[7].slice(32 + 13, 32 + 13 + 23)), [184, 0, 0x68, 0x01, 0, 11, 0xdb, 0x04, 0, 0, 0, 0, 0x01, 0x20, 0x1c, 0, 0, 0, 0, 0, 0xff, 0, 0])
  check('...then its first boot since the batteries went in (a power-on), and no paint failed',
        [Array.from(r[7].slice(32 + 13 + 23, 32 + 13 + 31)), r[7][32 + 13 + 35]], [[0x01, 0, 0, 0, 0x01, 0, 0, 0], 0])
  check('0xFF forgets it: echoes FF', hexs(r[8]), '00 78 0a ff')
  check('INFO after forgetting: FF', r[9][25], 0xff)
  check('portrait (0) is stored, not "none"', hexs(r[10]), '00 78 0a 00')
  const lockedInfo = await raw(t5, [[0x00, 0x78, 0x00]])
  check('INFO is gated: a locked phone reads nothing', hexs(lockedInfo[0]), 'ff 78 a1')

  await l5.attach(simBluetoothDevice(t5))
  await l5.unlock('112358')
  await l5.galleryOrientation(1)
  await l5.reboot()
  await until('link lost on reboot', () => l5.getState().phase === 'lost', 3000)
  await until('back after the reboot', () => t5.getView().phase === 'advertising')
  await l5.attach(simBluetoothDevice(t5))
  await l5.unlock('112358')
  check('survives a reboot', (await l5.galleryInfo()).rot, 1)
  await l5.disconnect()
  t5.powerCycle()
  await until('cold boot', () => t5.getView().phase === 'advertising')
  await l5.attach(simBluetoothDevice(t5))
  await l5.unlock('112358')
  check("new batteries keep the owner's PIN (0.31): nothing to replace", [t5.getView().mustChange, l5.getState().mustChangePin], [false, false])
  i5 = await l5.galleryInfo()
  check('survives the batteries (NVM3), like the PIN; the clock does not', [i5.rot, i5.clockSet], [1, false])
  await l5.disconnect()
  t5.flush()
  const re5 = new SimTag(store5)
  check('survives a page reload', re5.getView().orient, 1)
  re5.dispose()
  const old5 = JSON.parse(JSON.stringify(store5.snap)) as SimSnapshot
  delete old5.orient
  const legacy5 = new SimTag({ load: () => old5, save: () => {} })
  check('a save from before it loads with none', legacy5.getView().orient, null)
  legacy5.dispose()
  t5.dispose()
}

// ------------------------------------------------------------------- OTA
/** An OtaError from `p`, or null (and a FAIL) if it resolved or threw something else. */
async function otaFails(label: string, p: Promise<unknown>, want: { stage: OtaStage; stuck: boolean; re: RegExp }): Promise<OtaError | null> {
  try { await p } catch (e) {
    const ok = e instanceof OtaError && e.stage === want.stage && e.stuckInBootloader === want.stuck && want.re.test(e.message)
    if (!ok) fail++
    console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}${ok ? '' : ` -> ${e instanceof OtaError ? `${e.stage}/${e.stuckInBootloader}: ` : ''}${(e as Error).message}`}`)
    return e instanceof OtaError ? e : null
  }
  console.log(`  [FAIL] ${label} (resolved)`); fail++
  return null
}
/** The distinct stages, in the order they were first reported. */
const stagesOf = (ps: OtaProgress[]) => ps.map((p) => p.stage).filter((s, i, a) => i === 0 || a[i - 1] !== s)
const pad4 = (n: number) => Math.ceil(n / 4) * 4
const toBytes = (x: BufferSource) => (ArrayBuffer.isView(x) ? new Uint8Array(x.buffer, x.byteOffset, x.byteLength) : new Uint8Array(x))

console.log('\n14. Firmware update through the AppLoader (the real OdLink + lib/ota.ts)')
Object.assign(OTA_TIMING, {
  dfuCloseMs: 500, settleMs: 30, reconnectMs: 3000, connectMs: 3000, discoverMs: 400, retryMs: 40, restoreMs: 1500,
  startDelayMs: 0, endDelayMs: 0, chunkMs: 3000, endMs: 3000, closeMs: 20, appBackMs: 6000, releaseMs: 2000,
})
const store3 = new MemStore()
const t3 = new SimTag(store3, { uid: 0x07a0f1, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
const dev3 = simBluetoothDevice(t3)
const sd3 = dev3 as unknown as SimDevice
await until('OTA tag boots', () => t3.getView().phase === 'advertising')
await appLink.attach(dev3)
const fw51 = sampleGbl({ version: 0x0033, size: 20_001 })          // 20,077 B: exercises the 0xFF padding
check('test image: not a multiple of 4', fw51.length % 4 !== 0, true)
const none = () => {}

console.log('\n14a. Refused while locked, or on the random PIN; a bad file never reaches the tag')
await otaFails('locked: refused before anything is sent', updateFirmware(fw51, { onProgress: none }), { stage: 'check', stuck: false, re: /Unlock the tag/ })
await rejects('the tag itself refuses ENTER_DFU while locked (A1)', appLink.enterBootloader(), /locked: unlock it with the 6-digit PIN/)
check('...and the link is untouched', [appLink.getState().phase, t3.getView().phase], ['ready', 'connected'])
await appLink.unlock(t3.currentPin!)
await otaFails('random PIN: refused', updateFirmware(fw51, { onProgress: none }), { stage: 'check', stuck: false, re: /Set your own PIN/ })
await rejects('the tag refuses ENTER_DFU on the random PIN (A2)', appLink.enterBootloader(), /random PIN from its screen/)
await appLink.setPin('314159')
check('session PIN remembered (memory only)', [appLink.sessionPin, appLink.sessionPinFor(dev3)], ['314159', '314159'])
const bad = fw51.slice(); bad[5000] ^= 0x01
await otaFails('a corrupted file is refused before DFU', updateFirmware(bad, { onProgress: none }), { stage: 'check', stuck: false, re: /CRC mismatch/ })
check('...the tag never left its app', [t3.getView().phase, appLink.getState().phase, t3.getView().fw], ['connected', 'ready', '0.50.0 (bg22-sim)'])

console.log('\n14b. Happy path: every stage, progress per chunk, back unlocked on 0.51')
{
  await appLink.galleryOrientation(2)
  const ps: OtaProgress[] = []
  const r = await updateFirmware(fw51, { onProgress: (p) => ps.push(p) })
  check('versions before and after', r, { versionBefore: '0.50.0 (bg22-sim)', versionAfter: '0.51.0 (bg22-sim+ota)' })
  check('stages in order', stagesOf(ps), ['check', 'enter', 'reconnect', 'start', 'send', 'finish', 'reboot', 'verify', 'done'])
  const sends = ps.filter((p) => p.stage === 'send' && p.sent > 0)
  check('one progress report per 244 B chunk, rising to the padded size',
        [sends.length, sends.every((p, i) => i === 0 || p.sent > sends[i - 1].sent), sends.at(-1)?.sent, sends.at(-1)?.total],
        [Math.ceil(pad4(fw51.length) / 244), true, pad4(fw51.length), pad4(fw51.length)])
  check('link back: ready, unlocked again with the session PIN', [appLink.getState().phase, appLink.getState().unlocked, appLink.getState().mustChangePin], ['ready', true, false])
  check('the tag: new firmware, same PIN, app intact', [t3.getView().fw, t3.currentPin, t3.getView().phase, t3.getView().ota], ['0.51.0 (bg22-sim+ota)', '314159', 'connected', null])
  check('the AppLoader verified it', t3.getView().log.some((l) => /image verified: 20077 B, GBL version 0.51/.test(l)), true)
  check('device name back to the app name', dev3.name, t3.name)
  check('the app works after the update', (await appLink.readMsd()).companyId, 0x2446)
  check('the stored orientation survives the update (NVM3)', (await appLink.galleryInfo()).rot, 2)
}

console.log('\n14c. Fast mode: 7 writes without response, then 1 with')
{
  const d = sd3.gatt.otaData
  let acked = 0, unacked = 0
  const wr = d.writeValueWithResponse.bind(d), wo = d.writeValueWithoutResponse.bind(d)
  d.writeValueWithResponse = (x) => { acked++; return wr(x) }
  d.writeValueWithoutResponse = (x) => { unacked++; return wo(x) }
  const fw52 = sampleGbl({ version: 0x0034, size: 30_000, seed: 27 })
  const r = await updateFirmware(fw52, { onProgress: none, fast: true })
  const n = Math.ceil(pad4(fw52.length) / 244)
  check('fast: new version', r.versionAfter, '0.52.0 (bg22-sim+ota2)')
  const want = Math.floor(n / 8) + ((n - 1) % 8 !== 7 ? 1 : 0)       // i % 8 === 7, and the last
  check('every 8th and the last acknowledged', [acked, unacked], [want, n - want])
  d.writeValueWithResponse = wr
  d.writeValueWithoutResponse = wo
}

const fw53 = sampleGbl({ version: 0x0035, size: 30_000, seed: 28 })
console.log('\n14d. The link drops mid-transfer: stuck in the bootloader, recovered with the same device')
{
  let dropped = false
  const e = await otaFails('link lost at ~8 KB', updateFirmware(fw53, {
    onProgress: (p) => { if (p.stage === 'send' && p.sent > 8000 && !dropped) { dropped = true; sd3.gatt.disconnect() } },
  }), { stage: 'send', stuck: true, re: /connection dropped at [\d,]+ of/ })
  check('...stuck flag set', e?.stuckInBootloader, true)
  check('the tag waits in its AppLoader as "OTA", app overwritten', [t3.getView().phase, dev3.name, t3.getView().ota?.appIntact, t3.getView().ota?.connected], ['bootloader', 'OTA', false, false])
  check('the link is idle, not "lost"', [appLink.getState().phase, appLink.getState().error], ['idle', null])
  t3.leaveBootloader()
  check('"Leave DFU" cannot bring it back now', t3.getView().phase, 'bootloader')
  await rejects('connecting the app says so', appLink.attach(dev3), /in its bootloader/)
  check('...and that connect-and-leave did not boot anything', t3.getView().phase, 'bootloader')
  {
    // The update dialog closed with the tag stuck: the page's reconnect.
    const retry = LINK_TIMING.retryMs
    LINK_TIMING.retryMs = 100
    let connects = 0
    const connect = sd3.gatt.connect.bind(sd3.gatt)
    sd3.gatt.connect = () => { connects++; return connect() }
    const r = await appLink.reconnect()
    const s = appLink.getState()
    check('reconnect() to a tag stuck in its bootloader: three tries, then it stops and says why',
      [r, connects, s.phase, /in its bootloader/.test(s.error ?? ''), s.tag?.id, s.reconnecting], ['failed', 3, 'lost', true, dev3.id, false])
    await rejects('ensureOnline() says so too, not "couldn\'t reach"', appLink.ensureOnline(), /in its bootloader/)
    sd3.gatt.connect = connect
    LINK_TIMING.retryMs = retry
    check('...and nothing booted', t3.getView().phase, 'bootloader')
  }
  const ps: OtaProgress[] = []
  const r = await recoverFromBootloader(dev3, fw53, { onProgress: (p) => ps.push(p) })
  check('recovered: app back on the new version', [r.versionAfter, t3.getView().phase], ['0.53.0 (bg22-sim+ota3)', 'connected'])
  check('recovery stages', stagesOf(ps), ['reconnect', 'start', 'send', 'finish', 'reboot', 'verify', 'done'])
  check('PIN survived (BURAM), unlocked again', [t3.currentPin, appLink.getState().unlocked], ['314159', true])
}

console.log('\n14e. Batteries pulled mid-transfer: still the AppLoader, after another pull too')
{
  let pulled = false
  await otaFails('power lost at ~8 KB', updateFirmware(fw51, {
    onProgress: (p) => { if (p.stage === 'send' && p.sent > 8000 && !pulled) { pulled = true; t3.powerCycle() } },
  }), { stage: 'send', stuck: true, re: /connection dropped/ })
  check('AppLoader after the power-on reset', [t3.getView().phase, t3.getView().ota?.appIntact], ['bootloader', false])
  t3.powerCycle()
  check('another battery pull: still the AppLoader', t3.getView().phase, 'bootloader')
  t3.flush()
  const re = new SimTag(store3)
  check('a page reload keeps it there', [re.getView().phase, re.getView().ota?.appIntact], ['bootloader', false])
  re.dispose()
  const r = await recoverFromBootloader(dev3, fw51, { onProgress: none })
  check('recovered', [r.versionAfter, t3.getView().phase], ['0.51.0 (bg22-sim+ota4)', 'connected'])
  check("batteries kept the owner's PIN: unlocked again, no wrong try",
        [appLink.getState().unlocked, t3.getView().mustChange, t3.getView().fails, t3.currentPin], [true, false, 0, '314159'])
}

console.log('\n14f. Cancelled: before any data (back to the old app) and mid-transfer (stuck)')
{
  const ac = new AbortController()
  await otaFails('abort while reconnecting', updateFirmware(fw53, {
    signal: ac.signal, onProgress: (p) => { if (p.stage === 'reconnect') ac.abort() },
  }), { stage: 'reconnect', stuck: false, re: /Nothing was written/ })
  await until('the old app boots again', () => t3.getView().phase === 'advertising')
  check('...same version', t3.getView().fw, '0.51.0 (bg22-sim+ota4)')
  await appLink.attach(dev3)
  await appLink.unlock('314159')

  const ac2 = new AbortController()
  await otaFails('abort mid-transfer', updateFirmware(fw53, {
    signal: ac2.signal, onProgress: (p) => { if (p.stage === 'send' && p.sent > 5000) ac2.abort() },
  }), { stage: 'send', stuck: true, re: /Cancelled mid-transfer/ })
  check('stuck in the AppLoader', [t3.getView().phase, t3.getView().ota?.appIntact], ['bootloader', false])
  const r = await recoverFromBootloader(dev3, fw53, { onProgress: none })
  check('recovered after the abort', [r.versionAfter, appLink.getState().unlocked], ['0.53.0 (bg22-sim+ota5)', true])

  // Update mode entered and nothing sent: the AppLoader boots the old app
  // once a phone leaves it, so a reconnect gets there on a later try.
  await appLink.enterBootloader()
  await until('in the AppLoader, the old app whole', () => t3.getView().phase === 'bootloader' && t3.getView().ota?.appIntact === true)
  const retry = LINK_TIMING.retryMs
  LINK_TIMING.retryMs = 100
  check('reconnect(): its first try boots the old app, a later one unlocks it', await appLink.reconnect(), 'owner')
  LINK_TIMING.retryMs = retry
  check('...the same firmware, the owner again', [t3.getView().fw, appLink.getState().unlocked, appLink.getState().error], ['0.53.0 (bg22-sim+ota5)', true, null])

  // Batteries pulled on the way into update mode: the tag comes back on its
  // app with the owner's PIN, and the update puts the link back (restoreApp).
  let pulled = false
  await otaFails('power lost before the bootloader: nothing written', updateFirmware(fw53, {
    onProgress: (p) => { if (p.stage === 'reconnect' && !pulled) { pulled = true; t3.powerCycle() } },
  }), { stage: 'reconnect', stuck: false, re: /./ })
  check('the link put back, unlocked: the PIN kept through the batteries',
    [appLink.getState().phase, appLink.getState().unlocked, t3.getView().fails, appLink.sessionPinFor(dev3)], ['ready', true, 0, '314159'])
}

console.log('\n14g. The simulated AppLoader, raw GATT')
{
  const g = sd3.gatt
  const NF = /NotFoundError/
  const nameOf = async (p: Promise<unknown>) => { try { await p; return 'ok' } catch (e) { return `${(e as Error).name}: ${(e as Error).message}` } }
  check('app mode: 0x2446 only', [await nameOf(g.getPrimaryService(0x2446)), NF.test(await nameOf(g.getPrimaryService(OTA.service)))], ['ok', true])
  const d = await appLink.enterBootloader()
  check('ENTER_DFU hands the device over, acked; link idle, no error',
        [d.device === dev3, d.acked, appLink.getState().phase, appLink.getState().error], [true, true, 'idle', null])
  await until('AppLoader advertising', () => t3.getView().phase === 'bootloader')
  await g.connect()
  check('bootloader: OTA service only', [NF.test(await nameOf(g.getPrimaryService(0x2446))), await nameOf(g.getPrimaryService(OTA.service))], [true, 'ok'])
  const svc = await g.getPrimaryService(OTA.service)
  check('unknown characteristic -> NotFoundError', NF.test(await nameOf(svc.getCharacteristic('00002a00-0000-1000-8000-00805f9b34fb'))), true)
  const ctrl = g.otaCtrl, data = g.otaData
  check('data before 0x00 is refused (0x81)', /0x81/.test(await nameOf(data.writeValueWithResponse(new Uint8Array(244)))), true)
  check('the control point takes no write-without-response', /NotSupportedError/.test(await nameOf(ctrl.writeValueWithoutResponse(Uint8Array.of(0)))), true)
  const pad = (b: Uint8Array) => { const x = new Uint8Array(pad4(b.length)).fill(0xff); x.set(b); return x }
  const writeAll = async (img: Uint8Array<ArrayBuffer>) => {
    const out: string[] = []
    for (let o = 0; o < img.length; o += 244) out.push(await nameOf(data.writeValueWithResponse(img.subarray(o, o + 244))))
    return out
  }
  await ctrl.writeValueWithResponse(Uint8Array.of(0x00))
  const half = pad(fw51).subarray(0, 244 * 40)
  await writeAll(half)
  await until('the panel shows the received count', () => t3.getView().ota?.received === half.length, 1000)
  check('0x03 on half an image: rejected (0x80, incomplete)', /0x80/.test(await nameOf(ctrl.writeValueWithResponse(Uint8Array.of(0x03)))), true)
  check('...the reason is shown', /incomplete/.test(t3.getView().ota?.error ?? ''), true)
  await ctrl.writeValueWithResponse(Uint8Array.of(0x00))                 // start over on the same link
  check('0x00 again starts over', [t3.getView().ota?.state, t3.getView().ota?.received], ['receiving', 0])
  const corrupt = fw51.slice(); corrupt[3000] ^= 0x80
  const res = await writeAll(pad(corrupt))
  check('a corrupted image: the write with the END tag is refused (0x80), the rest acked',
        [res.slice(0, -1).every((r) => r === 'ok'), /NotSupportedError.*0x80/.test(res.at(-1)!)], [true, true])
  const verdict = await nameOf(ctrl.writeValueWithResponse(Uint8Array.of(0x03)))
  check('...and 0x03 says so too', [/NotSupportedError/.test(verdict), /0x80/.test(verdict)], [true, true])
  check('...state rejected, still the AppLoader', [t3.getView().ota?.state, t3.getView().phase], ['rejected', 'bootloader'])
  g.disconnect()
  check('disconnect after a rejected image: stays in the AppLoader', [t3.getView().phase, t3.getView().ota?.appIntact], ['bootloader', false])
  const r = await recoverFromBootloader(dev3, fw51, { onProgress: none })
  check('...a good image brings it back', r.versionAfter, '0.51.0 (bg22-sim+ota6)')

  // Connect and leave without data: the old app boots (sim panel "Leave DFU" too).
  await appLink.enterBootloader()
  await g.connect()
  await (await g.getPrimaryService(OTA.service)).getCharacteristic(OTA.control)
  await g.otaCtrl.writeValueWithResponse(Uint8Array.of(0x00))     // 0x00 alone erases nothing
  g.disconnect()
  await until('connect + 0x00 + leave: the old app boots', () => t3.getView().phase === 'advertising')
  check('...same firmware', t3.getView().fw, '0.51.0 (bg22-sim+ota6)')
  await appLink.attach(dev3)
  await appLink.unlock('314159')
  await appLink.enterBootloader()
  await until('in the AppLoader', () => t3.getView().phase === 'bootloader')
  t3.leaveBootloader()
  await until('"Leave DFU" while the app is whole: boots it', () => t3.getView().phase === 'advertising')
  check('0x04 closes the link from the tag side', await (async () => {
    await appLink.attach(dev3); await appLink.unlock('314159'); await appLink.enterBootloader()
    await until('AppLoader again', () => t3.getView().phase === 'bootloader')
    let closed = false
    dev3.addEventListener('gattserverdisconnected', () => { closed = true }, { once: true })
    await g.connect()
    await g.otaCtrl.writeValueWithResponse(Uint8Array.of(0x04))
    await sleep(50)
    return [closed, g.connected]
  })(), [true, false])
  await until('...and it went back to the app', () => t3.getView().phase === 'advertising')
}

console.log('\n14h. The link drops as 0x03 goes out: the image was complete, so the new app boots anyway')
{
  await appLink.attach(dev3)
  await appLink.unlock('314159')
  const c = sd3.gatt.otaCtrl
  const orig = c.writeValueWithResponse.bind(c)
  c.writeValueWithResponse = async (x) => {
    if (toBytes(x)[0] === 0x03) { sd3.gatt.disconnect(); throw new DOMException('GATT Server is disconnected.', 'NetworkError') }
    return orig(x)
  }
  const ps: OtaProgress[] = []
  const r = await updateFirmware(fw53, { onProgress: (p) => ps.push(p) })
  c.writeValueWithResponse = orig
  check('confirmed by the version after the reboot', [r.versionAfter, t3.getView().phase], ['0.53.0 (bg22-sim+ota7)', 'connected'])
  check('...and the progress said the last step was uncertain', ps.some((p) => p.stage === 'reboot' && /link dropped/.test(p.message)), true)
}

console.log('\n14j. Stop before update mode changes nothing; Stop while waiting after the install is still a success')
{
  if (appLink.getState().phase !== 'ready') { await appLink.attach(dev3); await appLink.unlock('314159') }
  const fw54 = sampleGbl({ version: 0x0036, size: 12_000 })
  const ac = new AbortController()
  await otaFails('stopped while reading the version', updateFirmware(fw54, {
    signal: ac.signal, onProgress: (p) => { if (p.stage === 'check') ac.abort() },
  }), { stage: 'check', stuck: false, re: /Nothing was changed/ })
  check('...no update mode: the tag and the link are untouched',
        [t3.getView().phase, appLink.getState().phase, appLink.getState().unlocked], ['connected', 'ready', true])

  const ac2 = new AbortController()
  const r = await updateFirmware(fw54, { signal: ac2.signal, onProgress: (p) => { if (p.stage === 'verify') ac2.abort() } })
  check('stopped while waiting to reconnect: reported as installed, version unknown', r.versionAfter, null)
  await until('the new firmware boots anyway', () => t3.getView().phase === 'advertising' && /^0\.54\.0/.test(t3.getView().fw))
  await appLink.attach(dev3)
  await appLink.unlock('314159')
}

/** A GATT lookup that never answers until the link drops, as Chrome's can. */
const hangUntilDrop = (d: BluetoothDevice) => new Promise<never>((_, reject) => {
  d.addEventListener('gattserverdisconnected',
    () => reject(new DOMException('GATT Server is disconnected. Cannot retrieve services.', 'NetworkError')), { once: true })
})
const isApp = (u: number | string) => u === 0x2446 || String(u).startsWith('00002446')
/** Connections the AppLoader accepts, from now on. */
const countAppLoaderLinks = () => {
  const orig = t3.otaConnect.bind(t3)
  const n = { links: 0, stop: () => { t3.otaConnect = orig } }
  t3.otaConnect = (closed) => { n.links++; return orig(closed) }
  return n
}
const ready = async () => {
  if (appLink.getState().phase !== 'ready') { await appLink.attach(dev3); await appLink.unlock('314159') }
}
const fw55 = sampleGbl({ version: 0x0037, size: 12_000, seed: 30 })

console.log('\n14k. A Mac that keeps the app\'s services (firmware before 0.28): one AppLoader link, a clear stop, nothing changed')
{
  await ready()
  t3.seedFirmware(0, 27)                  // reports 0.27: to the app, a build with no Service Changed
  const fwBefore = t3.getView().fw
  t3.setSettings({ staleGatt: true })
  const n = countAppLoaderLinks()
  const ps: OtaProgress[] = []
  const t0 = Date.now()
  const e = await otaFails('stops at the bootloader and says why', updateFirmware(fw55, { onProgress: (p) => ps.push(p) }),
    { stage: 'reconnect', stuck: false, re: /old copy of the tag's Bluetooth services[\s\S]*nothing was changed[\s\S]*from Chrome on Android/ })
  n.stop()
  check('...flagged as the stale copy, not stuck', [e?.staleServices, e?.stuckInBootloader], [true, false])
  check('ONE link to the AppLoader and no second attempt',
        [n.links, ps.filter((p) => p.stage === 'reconnect' && /^Connecting/.test(p.message)).length], [1, 1])
  check('...no reconnect loop (well inside reconnectMs)', Date.now() - t0 < OTA_TIMING.reconnectMs, true)
  check('the tag went back to its old firmware', [t3.getView().fw, t3.getView().phase], [fwBefore, 'connected'])
  check('the link is back as it was: ready, unlocked', [appLink.getState().phase, appLink.getState().unlocked], ['ready', true])

  // On 0.28 or later (it has Service Changed): a copy kept regardless -- restart
  // Bluetooth and try again; not flagged as the stale copy.
  t3.seedFirmware(0, 28)
  await ready()
  const e28 = await otaFails('0.28: the browser still kept its copy', updateFirmware(fw55, { onProgress: none }),
    { stage: 'reconnect', stuck: false, re: /still showed the tag's normal Bluetooth services[\s\S]*nothing was changed[\s\S]*try again/ })
  check('...not the stale-copy case', e28?.staleServices, false)
  for (const x of [e, e28]) check('...no cable in the message', /cable|plug/i.test(x?.message ?? 'cable'), false)

  // An iPhone or iPad (Bluefy): updates don't work there, so no "try again".
  await ready()
  const ownUA = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Bluefy',
    platform: 'iPhone', maxTouchPoints: 5 } })
  try {
    check('an iPhone gets its own warning, not the Mac one', updateNeedsAndroid({ major: 0, minor: 27 }), false)
    const eIOS = await otaFails('an iPhone: it says the update could not start', updateFirmware(fw55, { onProgress: none }),
      { stage: 'reconnect', stuck: false, re: /^The update couldn't start[\s\S]*nothing was changed\.$/ })
    check('...and not to try again', eIOS?.staleServices, true)
  } finally {
    if (ownUA) Object.defineProperty(globalThis, 'navigator', ownUA)
    else delete (globalThis as { navigator?: unknown }).navigator
  }
  t3.seedFirmware(0, 27)
  await ready()

  // The recovery chooser's check: on such a browser the AppLoader can't be told from the app.
  await appLink.enterBootloader()
  await until('in the AppLoader, still shown under its app name', () => t3.getView().phase === 'bootloader' && dev3.name === t3.name)
  await rejects("the picker's check says it is running its app (a plain Error, not the chooser's NotFoundError)",
    confirmAppLoader(dev3).catch((x: Error) => { throw new Error(`${x.name}: ${x.message}`) }), /^Error: This tag isn't waiting in update mode/)
  await until('...and that look boots the old app', () => t3.getView().phase === 'advertising')
  t3.setSettings({ staleGatt: false })
  await ready()

  // A fresh browser: the check finds the AppLoader and hands it over connected.
  await appLink.enterBootloader()
  await until('AppLoader again', () => t3.getView().phase === 'bootloader')
  const m = countAppLoaderLinks()
  await confirmAppLoader(dev3)
  check("the picker's check: the AppLoader, left connected", [sd3.gatt.connected, t3.getView().ota?.connected], [true, true])
  const r = await recoverFromBootloader(dev3, fw55, { onProgress: none })
  m.stop()
  check('...and the update goes through on that same link', [r.versionAfter, m.links], ['0.55.0 (bg22-sim+ota9)', 1])
  await rejects('the check on a tag running its app', confirmAppLoader(dev3), /running its normal firmware/)
  await ready()
}

console.log('\n14l. Hangs time out: discovery on the AppLoader link, and putting the app link back')
{
  await ready()
  const g = sd3.gatt
  const orig = g.getPrimaryService.bind(g)
  g.getPrimaryService = (u) => (u === OTA.service ? hangUntilDrop(dev3) : orig(u))
  const n = countAppLoaderLinks()
  const t0 = Date.now()
  await otaFails('the update service never answers', updateFirmware(fw55, { onProgress: none }),
    { stage: 'reconnect', stuck: false, re: /couldn't find its update service \(looking for the update service: no answer[\s\S]*nothing was changed/ })
  n.stop()
  g.getPrimaryService = orig
  check('...after discoverMs, on ONE link', [Date.now() - t0 < OTA_TIMING.reconnectMs, n.links], [true, 1])
  check('...the tag is on its old firmware, the link back', [t3.getView().fw, appLink.getState().phase, appLink.getState().unlocked],
        ['0.55.0 (bg22-sim+ota9)', 'ready', true])

  t3.setSettings({ staleGatt: true })
  let restoring = false
  g.getPrimaryService = (u) => (restoring && isApp(u) ? hangUntilDrop(dev3) : orig(u))
  const t1 = Date.now()
  await otaFails('putting the app link back hangs: the error still comes', updateFirmware(fw55, {
    onProgress: (p) => { if (p.stage === 'reconnect') restoring = true },
  }), { stage: 'reconnect', stuck: false, re: /still showed the tag's normal Bluetooth services/ })
  const took = Date.now() - t1
  g.getPrimaryService = orig
  t3.setSettings({ staleGatt: false })
  check('...within restoreMs', took < OTA_TIMING.restoreMs + 1500, true)
  check('...the half-made link is cancelled: idle, not stuck connecting', [appLink.getState().phase === 'connecting', g.connected], [false, false])
  await ready()
}

console.log('\n14m. The ENTER_DFU write fails as the link goes: entered all the same')
{
  await ready()
  const c = sd3.gatt.chr
  const orig = c.writeValueWithResponse.bind(c)
  // The browser reports the failed write first; the tag gets it and drops the link just after.
  c.writeValueWithResponse = async (x) => {
    const b = toBytes(x)
    if (b[0] === 0x00 && b[1] === 0x51) {
      setTimeout(() => { void orig(x).catch(() => {}) }, 100)
      throw new DOMException('GATT operation failed for unknown reason.', 'NetworkError')
    }
    return orig(x)
  }
  const fw56 = sampleGbl({ version: 0x0038, size: 12_000, seed: 31 })
  const r = await updateFirmware(fw56, { onProgress: none })
  check('updated', r.versionAfter, '0.56.0 (bg22-sim+ota10)')

  // The write fails and the link stays up: a real failure, nothing changed.
  c.writeValueWithResponse = async (x) => {
    const b = toBytes(x)
    if (b[0] === 0x00 && b[1] === 0x51) throw new DOMException('GATT operation failed for unknown reason.', 'NetworkError')
    return orig(x)
  }
  await otaFails('a failed write with the link still up', updateFirmware(fw55, { onProgress: none }),
    { stage: 'enter', stuck: false, re: /GATT operation failed/ })
  c.writeValueWithResponse = orig
  check('...the tag and the link are untouched', [t3.getView().phase, appLink.getState().phase, t3.getView().fw],
        ['connected', 'ready', '0.56.0 (bg22-sim+ota10)'])
}

console.log('\n14i. Old saves: a config that does not decode is replaced')
{
  t3.flush()
  const old = JSON.parse(JSON.stringify(store3.snap)) as SimSnapshot
  const junk = new Uint8Array(289); junk[2] = 1
  for (let i = 3; i < junk.length; i++) junk[i] = (i * 97) & 0xff
  old.config = btoa(String.fromCharCode(...junk))
  delete old.fw
  const t4 = new SimTag({ load: () => old, save: () => {} })
  const l4 = new OdLink()
  await until('old save boots', () => t4.getView().phase === 'advertising')
  await l4.attach(simBluetoothDevice(t4))
  await l4.unlock(t4.currentPin!)
  if (l4.getState().mustChangePin) await l4.setPin('314160')
  check('config replaced by the sample', same((await l4.readConfig())!, sampleConfigBlob()), true)
  check('no saved firmware: the stock sim build', (await l4.firmwareVersion()).text, '0.50.0 (bg22-sim)')
  await l4.disconnect()
  t4.dispose()
}
await appLink.disconnect()
t3.dispose()

console.log('\n15. Names: the tag is shown by the name the browser reports')
{
  const t6 = new SimTag(new MemStore(), { uid: 0x0b24d7, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
  await until('tag boots', () => t6.getView().phase === 'advertising')
  const d6 = simBluetoothDevice(t6)
  Object.defineProperty(d6, 'name', { get: () => 'OD0B24D7' })     // a Mac's copy of an older default name
  const l6 = new OdLink()
  await l6.attach(d6)
  check('an old name from the browser is shown as it is', l6.getState().deviceName, 'OD0B24D7')
  await l6.disconnect()
  t6.dispose()
}

console.log('\n16. Factory reset: owner only, wipes the tag back to new batteries')
{
  const t7 = new SimTag(new MemStore(), { uid: 0x0fac70, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
  await until('tag boots', () => t7.getView().phase === 'advertising')
  check('power-on: the NFC tag points at the connect link', t7.getView().nfcUrl, bootUrl(t7.name))
  const d7 = simBluetoothDevice(t7)
  const l7 = new OdLink()
  await l7.attach(d7)
  await l7.unlock(t7.currentPin!)
  await rejects('refused on the random PIN (must choose your own first)', l7.factoryReset(), /PIN/i)
  await l7.setPin('135790')
  check('INFO rev 5 says it can', (await l7.galleryInfo()).canFactoryReset, true)
  t7.seedSlot(0, whiteFrameBytes(PANEL_26), 'https://example.com/slot0')
  t7.seedSlot(5, whiteFrameBytes(PANEL_26))
  t7.seedOrientation(1)
  t7.seedCycle(60)
  t7.seedClock(1_790_000_000, -240)
  await l7.disconnect()

  const pinBefore = t7.currentPin
  const W = [0x57, 0x49, 0x50, 0x45]
  const [locked] = await raw(t7, [[0x00, 0x78, 0x0b, ...W]])
  check('locked: refused with "PIN required"', hexs(locked), 'ff 78 a1')
  const unlock = [0x00, 0x79, ...Array.from(new TextEncoder().encode('135790'))]
  const r = await raw(t7, [unlock, [0x00, 0x78, 0x0b], [0x00, 0x78, 0x0b, 0x57, 0x49, 0x50, 0x58], [0x00, 0x78, 0x0b, ...W, 0x00]])
  check('bad length -> E_LEN, wrong magic -> E_VALUE, too long -> E_LEN',
        [hexs(r[1]), hexs(r[2]), hexs(r[3])], ['ff 78 06 0b', 'ff 78 0b 0b', 'ff 78 06 0b'])
  check('...and nothing was wiped', [t7.getView().used[0], t7.getView().orient, t7.currentPin], [true, 1, pinBefore])

  await l7.attach(d7)
  await l7.unlock('135790')
  await l7.factoryReset()
  check('the link lets go quietly (no "lost")', [l7.getState().phase, l7.getState().error], ['idle', null])
  await until('the tag resets and comes back', () => t7.getView().phase === 'advertising' && !t7.getView().busy, 6000)
  const v = t7.getView()
  check('every slot erased', v.used.some(Boolean), false)
  check('orientation, auto-cycle and clock forgotten', [v.orient, v.cycleMin, v.clock], [null, 0, null])
  check('a fresh random PIN that must be changed', [v.pin !== '135790', v.mustChange, v.pinKept], [true, true, false])
  check('boot screen shown, NFC points at the connect link', [same(v.screen, renderBootScreen(PANEL_26, { name: t7.name, fw: `FW ${v.fw.split(' ')[0]}`, pin: v.pin })), v.nfcUrl],
        [true, bootUrl(t7.name)])
  t7.powerCycle()
  await until('then new batteries: back', () => t7.getView().phase === 'advertising' && !t7.getView().busy, 6000)
  check("...the owner's PIN is gone from flash too: a random PIN again, never 135790",
    [t7.getView().mustChange, t7.currentPin !== '135790', t7.getView().log.some((l) => /restored from flash/.test(l))], [true, true, false])
  t7.dispose()
}

console.log('\n17. Auto-cycle: owner only, steps through the stored pictures, never over a phone or a new PIN')
{
  const store8 = new MemStore()
  const opts8 = { uid: 0x0c7c1e, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000, liveMinuteMs: 40 } }
  const t8 = new SimTag(store8, opts8)                 // a tag minute is 40 ms: 5 min = 200 ms
  await until('tag boots', () => t8.getView().phase === 'advertising')
  const d8 = simBluetoothDevice(t8)
  const l8 = new OdLink()
  await l8.attach(d8)
  await l8.unlock(t8.currentPin!)
  await l8.setPin('246802')
  const i0 = await l8.galleryInfo()
  check('INFO rev 9: can cycle, off by default', [i0.rev, i0.canCycle, i0.cycleMin], [9, true, 0])
  await l8.disconnect()
  t8.seedSlot(0, frame(1)); t8.seedSlot(4, frame(2)); t8.seedSlot(9, frame(3))

  const [lockedR] = await raw(t8, [[0x00, 0x78, 0x0c, 5, 0]])
  check('locked -> A1', hexs(lockedR), 'ff 78 a1')
  const pin8 = Array.from(new TextEncoder().encode('246802'))
  const r = await raw(t8, [
    [0x00, 0x79, ...pin8],
    [0x00, 0x78, 0x0c], [0x00, 0x78, 0x0c, 5], [0x00, 0x78, 0x0c, 5, 0, 0],
    [0x00, 0x78, 0x0c, 4, 0], [0x00, 0x78, 0x0c, 0xa1, 0x05],
    [0x00, 0x78, 0x0c, 0xa0, 0x05],
    [0x00, 0x78, 0x00],
    [0x00, 0x78, 0x0c, 0, 0],
  ])
  check('short or long -> E_LEN', [hexs(r[1]), hexs(r[2]), hexs(r[3])], ['ff 78 06 0c', 'ff 78 06 0c', 'ff 78 06 0c'])
  check('4 min and 1441 min -> E_VALUE', [hexs(r[4]), hexs(r[5])], ['ff 78 0b 0c', 'ff 78 0b 0c'])
  check('1440 min (a day) is kept and echoed (0.41: then no time limit, none left)', hexs(r[6]), '00 78 0c a0 05 00 00 00 00')
  check('INFO: 70 B + the name (rev 9, 0.46), the minutes at 26..27', [r[7].length, r[7][26], r[7][27]], [70 + 13, 0xa0, 0x05])
  check('0 turns it off', hexs(r[8]), '00 78 0c 00 00 00 00 00 00')
  check('...nothing moved meanwhile', t8.getView().cur, 0xff)

  let sawStep = 0, advertisingWhileStepping = 0
  const unsub8 = t8.subscribe(() => { if (t8.getView().cycleRepainting) { sawStep++; if (t8.advertising) advertisingWhileStepping++ } })
  await l8.attach(d8)
  await l8.unlock('246802')
  check('galleryCycle(5) -> 5', (await l8.galleryCycle(5)).minutes, 5)
  check('INFO says 5 min', (await l8.galleryInfo()).cycleMin, 5)
  await sleep(600)                                      // three periods
  check('held while a phone is connected: the boot screen stays', [t8.getView().cur, t8.getView().cycleDue], [0xff, null])
  await l8.disconnect()
  await until('the phone gone: the first stored picture goes up', () => t8.getView().cur === 0 && !t8.getView().busy)
  await until('...then slot 5', () => t8.getView().cur === 4 && !t8.getView().busy)
  await until('...then slot 10', () => t8.getView().cur === 9 && !t8.getView().busy)
  await until('...and round to slot 1 again', () => t8.getView().cur === 0 && !t8.getView().busy)
  check('advertising paused for each step', [sawStep > 0, advertisingWhileStepping], [true, 0])
  unsub8()
  t8.flush()
  t8.dispose()

  const t9 = new SimTag(store8, opts8)
  await until('saved with the sim: back after a page reload', () => t9.getView().phase === 'advertising' && t9.getView().cycleMin === 5)
  t9.powerCycle()
  await until('kept in NVM3: back after new batteries', () => t9.getView().phase === 'advertising' && !t9.getView().busy && t9.getView().cycleMin === 5)
  const d9 = simBluetoothDevice(t9)
  const l9 = new OdLink()
  await l9.attach(d9)
  await l9.unlock('246802')
  check("new batteries keep the owner's PIN (0.31): nothing to change", l9.getState().mustChangePin, false)
  await l9.disconnect()
  await until('...so cycling carries on at once, from the first picture', () => t9.getView().cur === 0 && !t9.getView().busy)

  t9.seedCycle(0)
  const still = t9.getView().cur
  await sleep(600)
  check('off: stays put', [t9.getView().cur, t9.getView().cycleDue], [still, null])
  t9.dispose()
}

const enc = (x: string) => Array.from(new TextEncoder().encode(x))

console.log('\n18. Rename: NAME in NVM3, INFO rev 6, the boot screen and the NFC boot link')
{
  const store10 = new MemStore()
  const t10 = new SimTag(store10, { uid: 0x0a11ce, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
  await until('tag boots', () => t10.getView().phase === 'advertising' && !t10.getView().busy)
  const dflt = 'BirBTag0A11CE'
  check('the default name', [t10.name, t10.getView().customName], [dflt, false])
  check('power-on: the NFC chip holds the boot link', [t10.getView().nfcUrl, t10.getView().nfcBootLink], [bootUrl(dflt), true])
  const d10 = simBluetoothDevice(t10)
  const l10 = new OdLink()
  await l10.attach(d10)
  await rejects('locked: NAME is PIN-gated', l10.galleryName('Kitchen'), /locked/)
  await l10.unlock(t10.currentPin!)
  await rejects('random PIN: refused until the owner picks one', l10.galleryName('Kitchen'), /set your own PIN first/)
  await l10.setPin('112233')
  let i10 = await l10.galleryInfo()
  check('INFO rev 9: chip id, the default name, not custom, can rename, idle timeout',
        [i10.rev, i10.chipId, i10.name, i10.customName, i10.canRename, i10.idleTimeout], [9, '0A11CE', dflt, false, true, true])
  const memo10 = () => JSON.parse(storage.getItem(`birb.name.${d10.id}`) ?? 'null') as unknown
  check('the page keeps the name the tag said for its address, with its chip id', memo10(), { name: dflt, fromTag: true, chipId: '0A11CE' })
  const screenBefore = t10.getView().screen
  check('rename: the reply echoes the name now in effect', await l10.galleryName('Kitchen'), { name: 'Kitchen', custom: true })
  check('...the page shows it at once, for the work tag too', [l10.getState().deviceName, l10.getState().tag?.name], ['Kitchen', 'Kitchen'])
  check('...and keeps it, with the same chip id', memo10(), { name: 'Kitchen', fromTag: true, chipId: '0A11CE' })
  i10 = await l10.galleryInfo()
  check('INFO: the new name, bit5 set, same chip id', [i10.name, i10.customName, i10.chipId], ['Kitchen', true, '0A11CE'])
  check('the GAP name changes at once', [t10.name, t10.getView().name, d10.name], ['Kitchen', 'Kitchen', 'Kitchen'])
  check('a rename does not repaint the screen', same(t10.getView().screen, screenBefore), true)
  check('...and the NFC chip waits while the phone is connected', t10.getView().nfcUrl, bootUrl(dflt))
  const nameWrites = () => t10.getView().log.filter((l) => l.startsWith('[BIRB][NAME]')).length
  const w0 = nameWrites()
  check('the same name again: acked, not rewritten (flash wear)', [await l10.galleryName('Kitchen'), nameWrites() - w0], [{ name: 'Kitchen', custom: true }, 0])
  await rejects('a bad name never reaches the tag', l10.galleryName('a_b'), /letters A to Z/)
  check('...nothing was sent', nameWrites() - w0, 0)
  await l10.disconnect()
  await until('the phone gone: the NFC boot link is rewritten with the new name', () => t10.getView().nfcUrl === bootUrl('Kitchen') && !t10.getView().busy)

  const pin10 = enc('112233')
  const setName = (x: string) => [0x00, 0x78, 0x0d, x.length, ...enc(x)]
  const kitchen = hexs([0x00, 0x78, 0x0d, 1, 7, ...enc('Kitchen')])
  const r = await raw(t10, [
    [0x00, 0x78, 0x0d],                              // 0 locked
    [0x00, 0x79, ...pin10],                          // 1
    [0x00, 0x78, 0x0d],                              // 2 read
    setName('OTA'), setName('BirBTag1'), setName('0B24D7'), setName('OD0B24D7'), setName('a_b'), setName('-abc'),   // 3..8
    setName('A'.repeat(17)),                         // 9 17 characters
    [0x00, 0x78, 0x0d, 5, ...enc('abc')],            // 10 says 5, sends 3
    [0x00, 0x78, 0x0d, 3, ...enc('abcd')],           // 11 says 3, sends 4
    [0x00, 0x78, 0x0d, 0x00, 0x41],                  // 12 a reset with a stray byte
    setName('ota'), setName('birbtag0a11cf'),        // 13, 14 reserved in any case
    [0x00, 0x78, 0x0d],                              // 15 still Kitchen
    setName('A'.repeat(16)),                         // 16
    setName(dflt.toLowerCase()),                     // 17 its own default: the reset
    setName('Front-door'),                           // 18
    [0x00, 0x78, 0x0d, 0x00],                        // 19 reset
    [0x00, 0x78, 0x0d, 0x00],                        // 20 reset again
  ])
  check('locked -> A1', hexs(r[0]), 'ff 78 a1')
  check('read: 00 78 0D | custom | len | name', hexs(r[2]), kitchen)
  check('OTA, BirBTag1, 0B24D7, OD0B24D7, a_b, -abc -> E_VALUE', r.slice(3, 9).map(hexs), new Array(6).fill('ff 78 0b 0d'))
  check('17 characters, a length that does not match, a reset with more -> E_LEN', r.slice(9, 13).map(hexs), new Array(4).fill('ff 78 06 0d'))
  check('reserved names in lower case -> E_VALUE', r.slice(13, 15).map(hexs), ['ff 78 0b 0d', 'ff 78 0b 0d'])
  check('...and the name is untouched', hexs(r[15]), kitchen)
  check('16 characters', hexs(r[16]), hexs([0x00, 0x78, 0x0d, 1, 16, ...enc('A'.repeat(16))]))
  check('its own default, in lower case: accepted as the reset', hexs(r[17]), hexs([0x00, 0x78, 0x0d, 0, 13, ...enc(dflt)]))
  check('Front-door', hexs(r[18]), hexs([0x00, 0x78, 0x0d, 1, 10, ...enc('Front-door')]))
  check('RESET: back to the default', hexs(r[19]), hexs([0x00, 0x78, 0x0d, 0, 13, ...enc(dflt)]))
  check('...again: the same answer', hexs(r[20]), hexs(r[19]))
  await until('the phone gone: the boot link follows the last name', () => t10.getView().nfcUrl === bootUrl(dflt) && !t10.getView().busy)

  // Only the boot link is rewritten: a record a phone wrote is left alone.
  await l10.attach(d10)
  await l10.unlock('112233')
  await l10.writeNfcUrl('https://example.com/mine')
  check('Porch', await l10.galleryName('Porch'), { name: 'Porch', custom: true })
  await l10.disconnect()
  await sleep(300)
  check("a phone's own NFC record is left alone by a rename", [t10.getView().nfcUrl, t10.getView().nfcBootLink], ['https://example.com/mine', false])

  await t10.tap(3)
  await until('three taps: the boot screen, and its link on the NFC chip, with the new name',
    () => t10.getView().cur === 0xff && !t10.getView().busy && t10.getView().nfcUrl === bootUrl('Porch'), 6000)
  {
    const v = t10.getView()
    const fw = `FW ${v.fw.split(' ')[0]}`
    check('...the screen: the new name, and a QR code to its link', [same(v.screen, renderBootScreen(PANEL_26, { name: 'Porch', fw, pin: v.pin })),
      same(v.screen, renderBootScreen(PANEL_26, { name: dflt, fw, pin: v.pin }))], [true, false])
  }
  check('a 16-character name draws too', renderBootScreen(PANEL_26, { name: 'ABCDEFGH-1234567', fw: 'FW 0.30.0', pin: '123456' }).length, 16560)

  t10.flush()
  const re10 = new SimTag(store10)
  check('page reload: the name kept', [re10.name, re10.getView().customName], ['Porch', true])
  re10.dispose()
  const old10 = JSON.parse(JSON.stringify(store10.snap)) as SimSnapshot
  delete old10.name
  const legacy10 = new SimTag({ load: () => old10, save: () => {} })
  check('a save from before it: the default name', legacy10.name, dflt)
  legacy10.dispose()
  const bad10 = new SimTag({ load: () => ({ ...old10, name: 'OTA' }), save: () => {} })
  check('a reserved name in store is ignored, and logged', [bad10.name, bad10.getView().log.some((l) => /stored name unusable/.test(l))], [dflt, true])
  bad10.dispose()

  t10.powerCycle()
  await until('new batteries: back', () => t10.getView().phase === 'advertising' && !t10.getView().busy)
  check("the name survives the batteries (NVM3); the owner's PIN too, so a quiet boot and the chip keeps its link",
    [t10.name, t10.getView().mustChange, t10.getView().nfcUrl], ['Porch', false, bootUrl('Porch')])

  // A Mac keeps the first name it saw; the tag's own INFO puts it right.
  t10.setSettings({ staleGatt: true })
  const l10b = new OdLink()
  await l10b.attach(d10)
  check('a browser that kept the first name still reports it', d10.name, dflt)
  await l10b.unlock(t10.currentPin!)
  await l10b.setPin('112233')
  await l10b.galleryInfo()
  check("INFO rev 6: the page shows the tag's own name", [l10b.getState().deviceName, l10b.getState().tag?.name], ['Porch', 'Porch'])
  t10.setSettings({ staleGatt: false })
  await l10b.factoryReset()
  await until('factory reset: wiped and back', () => t10.getView().phase === 'advertising' && !t10.getView().busy, 6000)
  check('...the default name again, on the boot screen and the NFC link', [t10.name, t10.getView().customName, t10.getView().nfcUrl], [dflt, false, bootUrl(dflt)])
  check('...and the page let go of the tag', [l10b.getState().phase, l10b.getState().tag], ['idle', null])
  check('...and forgot the name it kept for its address', storage.getItem(`birb.name.${d10.id}`), null)
  t10.dispose()
}

console.log('\n19. Connection timeout and reconnect: work is not lost')
Object.assign(LINK_TIMING, { capMs: 1500, idleMs: 1500, ceilingMs: 9000, slackMs: 400, connectMs: 1000, retryMs: 100, rebootMs: 1500, pickMs: 2500 })
{
  const t11 = new SimTag(new MemStore(), { uid: 0x1d1e00, settings: { refreshMs: 60, timeScale: 0.05, capMs: 1500 } })
  await until('tag boots', () => t11.getView().phase === 'advertising' && !t11.getView().busy)
  const d11 = simBluetoothDevice(t11)
  const l11 = new OdLink()
  const st = () => l11.getState()

  await l11.attach(d11)
  const t0 = Date.now()
  const keep = setInterval(() => { void l11.readMsd().catch(() => {}) }, 300)
  await until('a locked link closes at the cap, reads or not', () => st().phase === 'lost', 4000)
  clearInterval(keep)
  check('...after the cap', Date.now() - t0 >= 1400, true)
  check("...the page calls it the tag's cap", st().drop, 'cap')
  check('...never unlocked here: nothing to reconnect to', [st().tag, await l11.reconnect()], [null, 'failed'])

  await l11.attach(d11)
  await l11.unlock(t11.currentPin!)
  await l11.setPin('551155')
  const e1 = st().epoch
  check('the owner: a work tag, the epoch moved on', [st().tag?.name, e1 > 0], [t11.name, true])
  check('INFO says the idle timeout (bit6)', (await l11.galleryInfo()).idleTimeout, true)
  const keep2 = setInterval(() => { void l11.readMsd().catch(() => {}) }, 400)
  await sleep(3500)                                   // over twice the cap
  clearInterval(keep2)
  check("the owner's commands keep the link past the cap", [st().phase, t11.getView().ownerLink], ['ready', true])
  await until('quiet: the tag closes it after the idle time', () => st().phase === 'lost', 4000)
  check('...the page calls it idle', st().drop, 'idle')
  check('...and keeps the work tag and the PIN', [st().tag?.name, l11.sessionPinFor(d11)], [t11.name, '551155'])
  check('the tag logged why', t11.getView().log.some((l) => /connection timeout \(idle\)/.test(l)), true)

  const fails0 = t11.getView().fails
  const p1 = l11.reconnect(), p2 = l11.reconnect()
  check('single flight: one reconnect', p1 === p2, true)
  check('reconnect: the owner again, with no PIN typed', [await p1, st().phase, st().unlocked, st().mustChangePin], ['owner', 'ready', true, false])
  check('...the epoch bumped, no try spent, the drop cleared', [st().epoch, t11.getView().fails, st().drop, st().reconnecting], [e1 + 1, fails0, null, false])
  check('...and the link works', (await l11.galleryInfo()).name, t11.name)

  const tc = Date.now()
  const keep3 = setInterval(() => { void l11.readMsd().catch(() => {}) }, 400)
  await until('busy all along: the ceiling (6x the cap) closes it anyway', () => st().phase === 'lost', 14_000)
  clearInterval(keep3)
  check('...after about 9 s', Date.now() - tc >= 8000, true)
  check("...the page calls it the tag's cap", st().drop, 'cap')
  check('the tag logged why', t11.getView().log.some((l) => /connection timeout \(open too long\)/.test(l)), true)
  await l11.ensureOnline()
  check('ensureOnline() brings it back', [st().phase, st().unlocked], ['ready', true])
  await l11.ensureOnline()
  console.log('  [PASS] ensureOnline() on a live owner link resolves at once')

  const e2 = st().epoch
  await l11.reboot()
  await until('reboot: the link goes', () => st().phase === 'lost', 3000)
  check("...called 'reboot', the work tag kept", [st().drop, !!st().tag], ['reboot', true])
  check('reconnect after the reboot', await l11.reconnect(), 'owner')
  check('...the epoch bumped', st().epoch, e2 + 1)

  t11.outOfRange(1500)
  await until('out of range: the link is lost', () => st().phase === 'lost', 2000)
  check("...called 'lost'", st().drop, 'lost')
  const tr = Date.now()
  const pr = l11.reconnect()
  const phases: string[] = []
  const off = l11.subscribe((x) => phases.push(x.phase))
  check('reconnect waits for it, cancelling and retrying its connects', await pr, 'owner')
  off()
  check('...until it is back', Date.now() - tr >= 1000, true)
  check('...its own cancels are not drops: never "lost" meanwhile', phases.includes('lost'), false)

  t11.outOfRange(6000)
  await until('lost again', () => st().phase === 'lost', 2000)
  const rf = await l11.reconnect({ budgetMs: 1200 })
  check('not back within the budget: failed, still lost, the work tag kept', [rf, st().phase, !!st().tag, st().reconnecting], ['failed', 'lost', true, false])
  await rejects('ensureOnline() says so, and what to do', l11.ensureOnline({ budgetMs: 500 }), /^Couldn't reach the tag\. Double-press its button to wake it, then try again\.$/)
  const pd = l11.reconnect()
  await sleep(300)
  check('reconnecting', [st().reconnecting, st().phase], [true, 'connecting'])
  await l11.disconnect()
  check('disconnect() during a reconnect: idle at once, the work tag gone', [st().phase, st().tag, st().reconnecting], ['idle', null, false])
  check('...the reconnect ends as failed', await pd, 'failed')
  await sleep(200)
  check('...and leaves the link idle, with nothing to reconnect to', [st().phase, await l11.reconnect()], ['idle', 'failed'])
  await until('back in range', () => !t11.away, 7000)
  check('the tag was never connected meanwhile', t11.getView().phase, 'advertising')

  await l11.attach(d11)
  await l11.unlock('551155')
  t11.powerCycle()
  await until('batteries out: lost', () => st().phase === 'lost', 2000)
  check("reconnect after new batteries (0.31): the owner's PIN still unlocks it, no try spent",
        [await l11.reconnect(), t11.getView().fails, st().phase, st().unlocked, st().error], ['owner', 0, 'ready', true, null])

  // The PIN changed from another phone meanwhile.
  t11.seedPin('661166')
  t11.outOfRange(300)
  await until('lost again', () => st().phase === 'lost', 2000)
  const rb = await l11.reconnect()
  check('reconnect after the PIN changed elsewhere: exactly one UNLOCK with the old PIN, then locked',
        [rb, t11.getView().fails, st().phase, st().unlocked], ['locked', 1, 'ready', false])
  {
    const e = st().error ?? ''
    check('...says why, for this firmware (0.31): changed elsewhere, or locked after five tries -- batteries out and in, the PIN stays -- and how to see it',
      [/changed \(from another phone/.test(e), /locked itself after five wrong tries/.test(e), /your PIN stays/.test(e),
        /three presses of its button/.test(e), /new batteries bring a new PIN/.test(e)], [true, true, true, true, false])
  }
  check('...the remembered PIN is forgotten', l11.sessionPinFor(d11), null)
  check('no second automatic try', [await l11.reconnect(), t11.getView().fails], ['locked', 1])
  await rejects('ensureOnline() asks for the PIN', l11.ensureOnline(), /Enter the tag's PIN to continue/)
  t11.outOfRange(300)
  await until('lost once more', () => st().phase === 'lost', 2000)
  check('a later reconnect connects but sends no PIN', [await l11.reconnect(), t11.getView().fails, st().phase], ['locked', 1, 'ready'])

  await l11.unlock('661166')
  check('the PIN typed: the owner again', st().tag?.id, d11.id)
  const t12 = new SimTag(new MemStore(), { uid: 0x1d1e01, settings: { refreshMs: 60, timeScale: 0.05, capMs: 1500 } })
  await until('another tag boots', () => t12.getView().phase === 'advertising' && !t12.getView().busy)
  t11.outOfRange(300)
  await until('the first tag lost', () => st().phase === 'lost', 2000)
  const d12 = simBluetoothDevice(t12)
  await l11.attach(d12)
  check('another tag: the work tag is gone', st().tag, null)
  check('...no automatic unlock on it, no PIN for it', [st().unlocked, t12.getView().fails, l11.sessionPinFor(d12)], [false, 0, null])
  check('...no reconnect to the old one', await l11.reconnect(), 'failed')
  await l11.ensureOnline()
  check('...ensureOnline() leaves it to the PIN card', [st().unlocked, t12.getView().fails], [false, 0])
  await l11.disconnect()
  t11.dispose()
  t12.dispose()
}

console.log('\n19b. Stop, the chooser during a reconnect, and a chooser connect that never answers')
{
  const t17 = new SimTag(new MemStore(), { uid: 0x1d1e17, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
  const t18 = new SimTag(new MemStore(), { uid: 0x1d1e18, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
  await until('two tags boot', () => [t17, t18].every((t) => t.getView().phase === 'advertising' && !t.getView().busy))
  const d17 = simBluetoothDevice(t17), d18 = simBluetoothDevice(t18)
  const l = new OdLink()
  const st = () => l.getState()
  await l.attach(d17)
  await l.unlock(t17.currentPin!)
  await l.setPin('171717')

  t17.outOfRange(8000)
  await until('out of range: lost', () => st().phase === 'lost', 2000)
  const ac = new AbortController()
  const p = l.reconnect({ signal: ac.signal })
  await sleep(300)
  check('reconnecting', [st().reconnecting, st().phase], [true, 'connecting'])
  ac.abort()
  check("Stop, through the caller's signal: failed, still lost, no error, the work tag kept",
    [await p, st().phase, st().error, st().reconnecting, st().tag?.id], ['failed', 'lost', null, false, d17.id])

  let give = d18
  Object.defineProperty(navigator, 'bluetooth', { value: { requestDevice: async () => give }, configurable: true })
  const pr = l.reconnect()
  await sleep(300)
  await rejects('attach() while a reconnect runs is refused', l.attach(d18), /Already connected, or connecting/)
  check('...and the reconnect goes on', st().reconnecting, true)
  await l.pick()
  check('pick() during a reconnect: the reconnect ends failed', await pr, 'failed')
  await sleep(200)
  check('...and leaves the new link alone: up, on the other tag, the old work tag gone',
    [st().phase, st().reconnecting, st().error, st().tag, st().deviceName], ['ready', false, null, null, t18.name])
  check('...no automatic unlock on it', [st().unlocked, t18.getView().fails, l.sessionPinFor(d18)], [false, 0, null])
  await l.disconnect()

  // Chrome's connect() can wait forever: the chooser's keeps trying for
  // pickMs, each attempt bounded by connectMs, then says what to do.
  give = d17
  const sd17 = d17 as unknown as SimDevice
  let tries = 0
  const connect17 = sd17.gatt.connect.bind(sd17.gatt)
  sd17.gatt.connect = () => { tries++; return connect17() }
  let waitSeen: { since: number; until: number } | null = null
  const offWait = l.subscribe((x) => { if (x.connectWait) waitSeen = x.connectWait })
  const t0 = Date.now()
  await rejects('pick(): a tag that never answers is given up after pickMs', l.pick(), /Couldn't reach the tag/)
  offWait()
  sd17.gatt.connect = connect17
  const took = Date.now() - t0
  check('...after about pickMs (2.5 s here), trying again meanwhile', [took >= 2300, took < 4000, tries >= 2], [true, true, true])
  check('...the wait was shown: since when, until when', waitSeen !== null && (waitSeen as { until: number; since: number }).until - (waitSeen as { until: number; since: number }).since === LINK_TIMING.pickMs, true)
  check('...the link idle, the wait over, the error says what to do', [st().phase, st().connectWait, st().error],
    ['idle', null, "Couldn't reach the tag. Double-press its button to wake it, then try again."])
  const pp = l.pick()
  await sleep(200)
  check('connecting, and waiting', [st().phase, st().connectWait !== null], ['connecting', true])
  await l.disconnect()
  check('disconnect() while the chooser connect waits: idle at once', [st().phase, st().error, st().connectWait], ['idle', null, null])
  await rejects('...that pick ends', pp, /./)
  await sleep(50)
  check('...and leaves the link idle, with no error of its own', [st().phase, st().error, st().deviceName], ['idle', null, null])
  const ac2 = new AbortController()
  const ps = l.pick(null, { signal: ac2.signal })
  await sleep(200)
  ac2.abort()
  await rejects("Stop, through pick()'s signal", ps, /cancelled/)
  check('...idle', st().phase, 'idle')
  check('the tag was never connected meanwhile', t17.getView().phase, 'advertising')

  // A tag in a paint (which pauses its advertising) for longer than one
  // attempt: the chooser's connect waits it out.
  give = d18
  t18.seedSlot(0, frame(5))
  t18.setSettings({ refreshMs: 1800 })
  await t18.tap(1)
  await until('the other tag paints a picture shown by its button', () => t18.getView().paint !== null && !t18.advertising, 3000)
  const tp = Date.now()
  await l.pick()
  check('pick() during it: connected once the paint is over, after more than one attempt',
    [st().phase, t18.getView().paint, Date.now() - tp > LINK_TIMING.connectMs], ['ready', null, true])
  await l.disconnect()
  t18.setSettings({ refreshMs: 60 })

  {
    // The name as a Mac or an iPhone may keep it: padded with NULs (or the
    // tail of an older name). Cut at the first NUL.
    check('cleanName: cut at a NUL, blank is none, anything else as it is',
      [cleanName('BlueJayBirb\u0000\u0000\u0000'), cleanName('\u0000\u0000'), cleanName('  '), cleanName(null), cleanName('BlueJayBirb40')],
      ['BlueJayBirb', null, null, null, 'BlueJayBirb40'])
    const t20 = new SimTag(new MemStore(), { uid: 0x1d1e20, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
    await until('a third tag boots', () => t20.getView().phase === 'advertising' && !t20.getView().busy)
    t20.seedPin('202020')
    const d20 = simBluetoothDevice(t20)
    const sd20 = d20 as unknown as SimDevice
    Object.defineProperty(d20, 'name', { get: () => 'BlueJayBirb\u0000\u0000\u0000', configurable: true })
    give = d20
    await l.pick()
    check('pick() of a tag whose name this browser kept NUL-padded: shown without them', [st().phase, st().deviceName], ['ready', 'BlueJayBirb'])
    await l.disconnect()

    const pin20 = Array.from(new TextEncoder().encode('202020'))
    const free = (label: string) => until(label, () => t20.getView().phase === 'advertising' && !t20.getView().busy, 3000)
    await free('...let go')
    await raw(t20, [[0x00, 0x79, ...pin20], [0x00, 0x51]])
    await until('the tag is in its bootloader', () => t20.getView().phase === 'bootloader', 2000)
    let t0 = Date.now()
    await rejects('pick() of a tag in its bootloader fails at once, with what to do', l.pick(), /bootloader/)
    check('...not after the patient wait', [Date.now() - t0 < LINK_TIMING.connectMs, st().phase, st().connectWait], [true, 'idle', null])
    await until('...its AppLoader let go', () => !t20.getView().ota?.connected, 2000)
    t20.leaveBootloader()
    await until('back on its app', () => t20.getView().phase === 'advertising' && !t20.getView().busy, 3000)

    // Asleep: not in reach until a double press wakes it, which the patient
    // connect waits for, by the chooser and attached directly (the dev sim's Connect).
    for (const how of ['pick()', 'attachPatiently()'] as const) {
      await free(`let go (${how})`)
      await raw(t20, [[0x00, 0x79, ...pin20], [0x00, 0x53]])
      await until(`asleep (${how})`, () => t20.getView().phase === 'asleep', 2000)
      const cur = t20.getView().cur
      let paints = 0, waited = false
      const off = t20.subscribe(() => { if (t20.getView().paint) paints++ })
      const offWait = l.subscribe((x) => { if (x.connectWait && x.phase === 'connecting') waited = true })
      t0 = Date.now()
      const tapping = sleep(500).then(() => t20.tap(2))
      await (how === 'pick()' ? l.pick() : l.attachPatiently(d20))
      await tapping                                    // its last press lands after the connect: not on the next sleep
      off(); offWait()
      check(`${how} of a sleeping tag, woken by a double press during the wait: connected, the wait shown, nothing painted`,
        [st().phase, waited, Date.now() - t0 >= 450, t20.getView().cur, paints], ['ready', true, true, cur, 0])
      await l.disconnect()
    }

    // A link that drops as it comes up (here during discovery) is a failed
    // attempt, tried again: never 'lost' meanwhile, the wait shown throughout.
    await free('let go again')
    const gps = sd20.gatt.getPrimaryService.bind(sd20.gatt)
    let first = true
    sd20.gatt.getPrimaryService = (u: number | string) => {
      if (first) { first = false; sd20.gatt.disconnect() }
      return gps(u)
    }
    const seen: { phase: string; error: string | null; wait: boolean }[] = []
    const offSeen = l.subscribe((x) => { seen.push({ phase: x.phase, error: x.error, wait: x.connectWait !== null }) })
    await l.pick()
    offSeen()
    sd20.gatt.getPrimaryService = gps
    const during = seen.slice(0, -1).filter((x) => x.phase === 'connecting')
    check('a drop during the first attempt: tried again and connected, never lost meanwhile',
      [first, st().phase, seen.some((x) => x.phase === 'lost' || x.error === 'Tag disconnected.'), during.length > 0 && during.slice(1).every((x) => x.wait)],
      [false, 'ready', false, true])
    await l.disconnect()
    t20.dispose()
  }
  delete (navigator as { bluetooth?: unknown }).bluetooth
  t17.dispose()
  t18.dispose()
}

console.log('\n20. Memory limits: slot links up to 80 B, NFC records up to 240 B')
{
  const store13 = new MemStore()
  const t13 = new SimTag(store13, { uid: 0x3e3013, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
  await until('tag boots', () => t13.getView().phase === 'advertising' && !t13.getView().busy)
  const d13 = simBluetoothDevice(t13)
  const l13 = new OdLink()
  await l13.attach(d13)
  await l13.unlock(t13.currentPin!)
  await l13.setPin('808080')
  const u80 = 'https://birbtag.com/' + 'x'.repeat(60)
  check('an 80 B slot link is stored', await l13.galleryStore(0, frame(1), u80), crc32(frame(1)))
  check('...and LIST returns it whole', (await l13.galleryList(12))[0].url, u80)
  await rejects('81 B is refused before anything is sent', l13.galleryStore(1, frame(2), u80 + 'y'), /81 bytes; a slot keeps a link of at most 80/)
  await l13.galleryStore(1, frame(2))
  await l13.writeNfcUrl(u80)
  check('an 80 B NFC link reads back', new TextDecoder().decode((await l13.readNfc())!.data), u80)
  await rejects('an 81 B NFC link is refused before sending', l13.writeNfcUrl(u80 + 'y'), /81 bytes; this app writes links of up to 80/)
  await l13.disconnect()
  await sleep(30)                                     // the tag's side of the close runs from its main loop

  const pin13 = enc('808080')
  const wlen = [0xb0, 0x40, 0, 0], wcrc = [...new Uint8Array(new Uint32Array([crc32(frame(3))]).buffer)]
  const r = await raw(t13, [
    [0x00, 0x79, ...pin13],
    [0x00, 0x78, 0x02, 1, ...wlen, ...wcrc, ...enc(u80 + 'y')],     // 1: an 81 B tail
    [0x00, 0x78, 0x00],                                             // 2: INFO
    [0x00, 0x78, 0x03, 1, 2, 3],                                    // 3: WRITE_DATA
    [0x00, 0x78, 0x01, 1],                                          // 4: LIST slot 1
    [0x00, 0x78, 0x02, 2, ...wlen, ...wcrc, ...enc(u80)],           // 5: 80 B: a session opens
    [0x00, 0x78, 0x00],                                             // 6: INFO
  ])
  check('WRITE_START with an 81 B link -> E_LEN', hexs(r[1]), 'ff 78 06 02')
  check('...before any session: INFO flags bit2 clear, WRITE_DATA has none', [(r[2][4] & 4) === 0, hexs(r[3])], [true, 'ff 78 08 03'])
  check('...and slot 1 is untouched', [r[4][4], r[4][14]], [1, 0])
  check('80 B opens one', [hexs(r[5]), (r[6][4] & 4) !== 0], ['00 78 02', true])

  const uri = (n: number) => [0x00, 0x83, 0x01, 0x01, n >> 8, n & 0xff, ...new Array(n).fill(0x61)]
  const half = new Array(120).fill(0x62)
  const n = await raw(t13, [
    [0x00, 0x79, ...pin13],
    uri(235),                                     // 1: a 240 B record
    [0x00, 0x83, 0x00],                           // 2
    uri(236),                                     // 3: 241 B
    [0x00, 0x83, 0x00],                           // 4
    [0x00, 0x83, 0x10, 0x04, 0x00, 241],          // 5: chunked raw 241
    [0x00, 0x83, 0x10, 0x01, 0x00, 236],          // 6: chunked URI 236 -> 241
    [0x00, 0x83, 0x11, 0x61],                     // 7: DATA, no START
    [0x00, 0x83, 0x10, 0x04, 0x00, 240],          // 8: chunked raw 240
    [0x00, 0x83, 0x11, ...half],                  // 9
    [0x00, 0x83, 0x11, ...half],                  // 10
    [0x00, 0x83, 0x12],                           // 11
    [0x00, 0x83, 0x00],                           // 12
    [0x00, 0x83, 0x10, 0x04, 0x00, 0x00],         // 13: total 0
  ])
  check('a 235 B URL (a 240 B record) is written', hexs(n[1]), '00 83 81')
  check('...and read back whole', [n[2].slice(0, 6), n[2].length], [[0x00, 0x83, 0x80, 0x01, 0x00, 235], 6 + 235])
  check('236 B (a 241 B record) -> FF 83 FF 06, nothing written', [hexs(n[3]), n[4].length], ['ff 83 ff 06', 6 + 235])
  check('a chunked START over 240 B -> 06 at once', [hexs(n[5]), hexs(n[6])], ['ff 83 ff 06', 'ff 83 ff 06'])
  check('...no session opened: DATA -> 07', hexs(n[7]), 'ff 83 ff 07')
  check('a 240 B raw record in chunks', [n[8], n[9], n[10], n[11]].map(hexs), ['00 83 82', '00 83 82', '00 83 82', '00 83 81'])
  check('...reads back cut to the 238 data bytes a reply holds', [n[12].slice(0, 6), n[12].length], [[0x00, 0x83, 0x80, 0x04, 0x00, 238], 244])
  check('START with total 0 -> 06', hexs(n[13]), 'ff 83 ff 06')

  // Records the firmware's builder can't make: refused with 03, the chip untouched.
  const b = await raw(t13, [
    [0x00, 0x79, ...pin13],
    [0x00, 0x83, 0x00],                                   // 1: what the chip holds
    [0x00, 0x83, 0x01, 0x01, 0x00, 0x00],                 // 2: a URI of 0 bytes
    [0x00, 0x83, 0x01, 0x04, 0x00, 0x00],                 // 3: a raw record of 0 bytes
    [0x00, 0x83, 0x01, 0x03, 0x00, 0x02, 0x09, 0x41],     // 4: MIME, type_len 9 past the data
    [0x00, 0x83, 0x01, 0x02, 0x00, 0x01, 0x05],           // 5: well-known raw, 1 byte
    [0x00, 0x83, 0x01, 0x02, 0x00, 0x02, 0x00, 0x41],     // 6: well-known raw, type_len 0
    [0x00, 0x83, 0x10, 0x03, 0x00, 0x02],                 // 7: chunked MIME of 2 bytes
    [0x00, 0x83, 0x11, 0x01, 0x41],                       // 8
    [0x00, 0x83, 0x12],                                   // 9: END: refused
    [0x00, 0x83, 0x00],                                   // 10
    [0x00, 0x83, 0x01, 0x03, 0x00, 0x03, 0x01, 0x41, 0x42],   // 11: MIME, type "A", body "B"
    [0x00, 0x83, 0x00],                                   // 12
  ])
  check('a record the tag cannot build -> FF 83 FF 03', b.slice(2, 7).map(hexs), new Array(5).fill('ff 83 ff 03'))
  check('...in chunks too, at END', [b[7], b[8], b[9]].map(hexs), ['00 83 82', '00 83 82', 'ff 83 ff 03'])
  check('...and the chip keeps what it held', [b[10].length > 6, hexs(b[10]) === hexs(b[1])], [true, true])
  check('a well-formed MIME record is written', [hexs(b[11]), hexs(b[12])], ['00 83 81', '00 83 80 03 00 03 01 41 42'])

  // What older firmware left behind: a 250 B record, a 100 B slot link.
  t13.flush()
  const old13 = JSON.parse(JSON.stringify(store13.snap)) as SimSnapshot
  old13.nfc = { rec: 1, data: btoa('h'.repeat(250)) }
  old13.slots[5] = { ...old13.slots[0]!, url: 'https://birbtag.com/' + 'z'.repeat(80) }
  const t14 = new SimTag({ load: () => old13, save: () => {} })
  const o = await raw(t14, [[0x00, 0x79, ...pin13], [0x00, 0x83, 0x00], [0x00, 0x78, 0x01, 5]])
  check('a record over 240 B left by older firmware: read refused (02)', hexs(o[1]), 'ff 83 ff 02')
  check('a 100 B slot link from older firmware reads as none (its flag stays)', [o[2][13] & 2, o[2][14]], [2, 0])
  t14.dispose()
  t13.dispose()
}

console.log('\n20b. Slots are what fits on the flash chip: an unknown size byte is taken as 256 KiB')
{
  const t26 = new SimTag(new MemStore(), { uid: 0x3e3026, jedec: [0xc8, 0x40, 0x0f], settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
  await until('tag boots', () => t26.getView().phase === 'advertising' && !t26.getView().busy)
  const d26 = simBluetoothDevice(t26)
  const l26 = new OdLink()
  await l26.attach(d26)
  await l26.unlock(t26.currentPin!)
  await l26.setPin('262626')
  const i26 = await l26.galleryInfo()
  check('INFO: 6 slots of 20 KiB above the low 128 KiB, the chip as it answered', [i26.slotCount, i26.strideKb, i26.jedec], [6, 20, [0xc8, 0x40, 0x0f]])
  check('LIST gives those 6', (await l26.galleryList(i26.slotCount)).map((x) => x.slot), [0, 1, 2, 3, 4, 5])
  check('the last one takes a picture', await l26.galleryStore(5, frame(9)), crc32(frame(9)))
  await rejects('a 7th does not exist', l26.galleryStore(6, frame(9)), /no slot with that number/)
  await l26.disconnect()
  t26.dispose()
  const count = (size: number) => {
    const t = new SimTag(new MemStore(), { uid: 0x3e3027, jedec: [0x85, 0x60, size], settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
    t.dispose()
    return t.slotCount
  }
  check('256 KiB, 512 KiB (at most 12), 16 MiB, an unknown byte', [0x12, 0x13, 0x18, 0x40].map(count), [6, 12, 12, 6])
}

console.log('\n21. The chooser: a renamed tag, and browsers without manufacturerData filters')
{
  const t15 = new SimTag(new MemStore(), { uid: 0x0c4005, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
  const t16 = new SimTag(new MemStore(), { uid: 0x0c4006, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
  await until('two tags boot', () => [t15, t16].every((t) => t.getView().phase === 'advertising' && !t.getView().busy))
  const calls: BluetoothLEScanFilter[][] = []
  let knowsMfr = true
  /** How a browser that doesn't know manufacturerData refuses it: Chrome's
   *  TypeError by default. */
  let refuseMfr = (): Promise<never> => Promise.reject(
    new TypeError("Failed to execute 'requestDevice' on 'Bluetooth': A filter must restrict the devices in some way."))
  const give = simBluetoothDevice(t15)
  const fake = {
    requestDevice: (o: RequestDeviceOptions): Promise<BluetoothDevice> => {
      const f = (o as { filters: BluetoothLEScanFilter[] }).filters
      calls.push(JSON.parse(JSON.stringify(f)) as BluetoothLEScanFilter[])
      if (!knowsMfr && f.some((x) => x.manufacturerData)) return refuseMfr()
      return Promise.resolve(give)
    },
  }
  Object.defineProperty(navigator, 'bluetooth', { value: fake, configurable: true })
  const l15 = new OdLink()
  await l15.pick()
  check('the chooser: the service, both name prefixes, and the manufacturer data for renamed tags', calls[0],
    [{ services: ['00002446-0000-1000-8000-00805f9b34fb'] }, { namePrefix: 'BirBTag' }, { namePrefix: 'OD' }, { manufacturerData: [{ companyIdentifier: 0x2446 }] }])
  await l15.disconnect()
  knowsMfr = false
  calls.length = 0
  await l15.pick()
  check('a browser without manufacturerData filters: asked once more without it, and connected',
    [calls.length, calls[1]?.some((x) => x.manufacturerData), l15.getState().phase], [2, false, 'ready'])
  await l15.disconnect()
  // iOS's Web Bluetooth browsers are polyfills: other ways of saying the same.
  const refusals: [string, () => Promise<never>][] = [
    ['NotSupportedError', () => Promise.reject(new DOMException('manufacturerData filters are not supported.', 'NotSupportedError'))],
    ['a plain Error', () => Promise.reject(new Error('Invalid filter.'))],
    ['thrown straight away, not a rejected promise', () => { throw new TypeError('Unknown filter member: manufacturerData') }],
  ]
  for (const [how, refuse] of refusals) {
    refuseMfr = refuse
    calls.length = 0
    await l15.pick().catch(() => {})
    check(`refused with ${how}: asked once more without it, and connected`,
      [calls.length, calls[1]?.some((x) => x.manufacturerData), l15.getState().phase], [2, false, 'ready'])
    await l15.disconnect()
  }
  // The chooser was shown (or can't be): never shown a second time.
  const answers: [string, () => Promise<never>][] = [
    ['closed (NotFoundError)', () => Promise.reject(new DOMException('User cancelled the requestDevice() chooser.', 'NotFoundError'))],
    ['cancelled, in another error\'s words', () => Promise.reject(new Error('The user cancelled the scan.'))],
    ['no user gesture (SecurityError)', () => Promise.reject(new DOMException('Must be handling a user gesture to show a permission request.', 'SecurityError'))],
    ['stopped (AbortError)', () => Promise.reject(new DOMException('Aborted.', 'AbortError'))],
  ]
  for (const [how, answer] of answers) {
    refuseMfr = answer
    calls.length = 0
    await rejects(`the chooser ${how}: the pick fails`, l15.pick(), /./)
    check('...asked once, and the link idle', [calls.length, l15.getState().phase], [1, 'idle'])
  }
  calls.length = 0
  knowsMfr = true
  const mfr = [{ companyIdentifier: 0x2446 }]
  await l15.pick({ name: 'Kitchen', id: '0C4005' })
  check("a tag's link to a renamed tag: its exact name, its name as a prefix (a Mac may keep a longer one, so only with the tag's manufacturer data), then its id's",
    calls, [[{ name: 'Kitchen' }, { namePrefix: 'Kitchen', manufacturerData: mfr }, { name: 'BirBTag0C4005' }, { name: 'OD0C4005' }, { name: 'ODKitchen' }, { name: 'ODBirBTag0C4005' }]])
  await l15.disconnect()
  calls.length = 0
  await l15.pick('0C4005')
  check('an id alone, as before: exact names, asked once', calls, [[{ name: 'BirBTag0C4005' }, { name: 'OD0C4005' }, { name: 'ODBirBTag0C4005' }]])
  await l15.disconnect()
  calls.length = 0
  await l15.pick({ name: 'Porch' })
  check('a name alone', calls, [[{ name: 'Porch' }, { namePrefix: 'Porch', manufacturerData: mfr }, { name: 'ODPorch' }]])
  await l15.disconnect()
  knowsMfr = false
  refuseMfr = () => Promise.reject(new TypeError("Failed to execute 'requestDevice' on 'Bluetooth': A filter must restrict the devices in some way."))
  calls.length = 0
  await l15.pick({ name: 'Kitchen', id: '0C4005' })
  check('a browser without manufacturerData filters: the link asked once more, its name as a bare prefix, and connected',
    [calls, l15.getState().phase],
    [[[{ name: 'Kitchen' }, { namePrefix: 'Kitchen', manufacturerData: mfr }, { name: 'BirBTag0C4005' }, { name: 'OD0C4005' }, { name: 'ODKitchen' }, { name: 'ODBirBTag0C4005' }],
      [{ name: 'Kitchen' }, { namePrefix: 'Kitchen' }, { name: 'BirBTag0C4005' }, { name: 'OD0C4005' }, { name: 'ODKitchen' }, { name: 'ODBirBTag0C4005' }]], 'ready'])
  await l15.disconnect()
  {
    // Picked, but not a tag (a name prefix can match anything): no 0x2446
    // and no OTA service. Said at once, as a plain Error -- a NotFoundError
    // would read as a chooser that found nothing ("Renamed it?").
    const other = simBluetoothDevice(t16) as unknown as SimDevice
    other.gatt.getPrimaryService = async (u: number | string): Promise<never> => {
      throw new DOMException(`No Services matching UUID ${String(u)} found in Device.`, 'NotFoundError')
    }
    fake.requestDevice = async () => other as unknown as BluetoothDevice
    const t0 = Date.now()
    let err: Error | null = null
    try { await l15.pick({ name: 'Kitchen' }) } catch (e) { err = e as Error }
    await until('...the half-open link let go', () => t16.getView().phase === 'advertising', 2000)
    check('a device without the tag\'s service: refused at once, as not a tag, not a NotFoundError',
      [/isn't a BirB Tag/.test(err?.message ?? ''), err?.name, Date.now() - t0 < LINK_TIMING.connectMs, l15.getState().phase, /isn't a BirB Tag/.test(l15.getState().error ?? '')],
      [true, 'Error', true, 'idle', true])
  }
  fake.requestDevice = async () => { calls.push([]); throw new DOMException('User cancelled the requestDevice() chooser.', 'NotFoundError') }
  calls.length = 0
  await rejects('a chooser the user closed is not shown again', l15.pick(), /cancelled/)
  check('...once, and the link idle', [calls.length, l15.getState().phase], [1, 'idle'])

  // Replacing the device: the old one's drops no longer reach this link.
  const d15 = simBluetoothDevice(t15), d16 = simBluetoothDevice(t16)
  await l15.attach(d15)
  t15.outOfRange(200)
  await until('the first tag is lost', () => l15.getState().phase === 'lost', 2000)
  await l15.attach(d16)
  d15.dispatchEvent(new Event('gattserverdisconnected'))
  check("the replaced device's disconnect is not this link's", l15.getState().phase, 'ready')
  await l15.disconnect()
  delete (navigator as { bluetooth?: unknown }).bluetooth
  t15.dispose()
  t16.dispose()
}

console.log("\n22. A tag's link to a renamed tag: the tag's own QR code and a link to its new name")
{
  const t22 = new SimTag(new MemStore(), { uid: 0x0c4022, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
  const t23 = new SimTag(new MemStore(), { uid: 0x0c4023, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
  await until('two tags boot', () => [t22, t23].every((t) => t.getView().phase === 'advertising' && !t.getView().busy))
  const d22 = simBluetoothDevice(t22), d23 = simBluetoothDevice(t23)
  // A chooser as a browser shows it: a device some filter matches in every
  // member it has: a name (with staleGatt, the first it saw), a name prefix,
  // the service or the manufacturer data (the app advertises both; the
  // AppLoader, "OTA", neither).
  const calls: string[][] = []
  Object.defineProperty(navigator, 'bluetooth', {
    configurable: true,
    value: {
      requestDevice: async (o: RequestDeviceOptions): Promise<BluetoothDevice> => {
        const filters = (o as { filters: BluetoothLEScanFilter[] }).filters
        calls.push(filters.map((f) => f.name ?? f.namePrefix ?? (f.services ? 'services' : 'manufacturerData')))
        const hit = [d23, d22].find((d) => filters.some((f) => (f.name === undefined || f.name === d.name)
          && (f.namePrefix === undefined || (d.name ?? '').startsWith(f.namePrefix))
          && ((f.services === undefined && f.manufacturerData === undefined) || d.name !== OTA.name)))
        // Nothing listed: the user can only close the chooser.
        if (!hit) throw new DOMException('User cancelled the requestDevice() chooser.', 'NotFoundError')
        return hit
      },
    },
  })
  const l = new OdLink()
  const dflt = t22.name
  const qr = tagLinkFrom(new URL(t22.getView().nfcUrl!).hash)
  check("the tag's QR code and NFC link: its default name and id", qr, { name: dflt, id: '0C4022' })

  await l.pick(qr)
  // The exact default name first (what its own QR code carries), then the same as a prefix with the tag's manufacturer data.
  check('the link finds it', [l.getState().deviceName, calls[0]], [dflt, [dflt, dflt, 'OD0C4022', `OD${dflt}`]])
  await l.unlock(t22.currentPin!)
  await l.setPin('224422')
  await l.galleryInfo()
  check('renamed', await l.galleryName('Kitchen'), { name: 'Kitchen', custom: true })
  await l.disconnect()
  await until('advertising as Kitchen, the old QR code still on the screen', () => t22.name === 'Kitchen' && !t22.getView().busy)

  calls.length = 0
  await l.pick(qr).catch(() => {})
  check("the old QR code on a browser that lists the live name: its names, then the one this page heard", calls[0], [dflt, dflt, 'OD0C4022', 'Kitchen', `OD${dflt}`, 'ODKitchen'])
  check('...and it finds the tag', [l.getState().phase, l.getState().deviceName, t22.getView().phase], ['ready', 'Kitchen', 'connected'])
  await l.disconnect()
  const memo = storage.getItem(`birb.name.${d22.id}`)!
  storage.removeItem(`birb.name.${d22.id}`)
  await rejects('a browser that never heard the new name finds nothing ("Connect a different tag" does)', l.pick(qr), /cancelled/)
  storage.setItem(`birb.name.${d22.id}`, memo)

  const named = tagLinkFrom('#Kitchen')
  check('a link to the new name: the name, no id', named, { name: 'Kitchen', id: null })
  t22.setSettings({ staleGatt: true })              // a Mac: it lists the tag under the first name it saw
  check('this Mac still calls it by its old name', d22.name, dflt)
  calls.length = 0
  await l.pick(named).catch(() => {})
  check("on a Mac: the new name, then the chip's names this page knows", calls[0], ['Kitchen', 'Kitchen', dflt, 'OD0C4022', 'ODKitchen', `OD${dflt}`])
  check('...and it finds the tag, shown by the name the tag said', [l.getState().phase, l.getState().deviceName, t22.getView().phase],
    ['ready', 'Kitchen', 'connected'])
  await l.disconnect()
  storage.removeItem(`birb.name.${d22.id}`)
  await rejects('without what this page heard, the Mac lists nothing for the new name', l.pick(named), /cancelled/)
  t22.setSettings({ staleGatt: false })
  delete (navigator as { bluetooth?: unknown }).bluetooth
  t22.dispose()
  t23.dispose()
}

console.log('\n23. The NFC boot link follows a rename into deep sleep and into update mode')
{
  const t24 = new SimTag(new MemStore(), { uid: 0x2e1a24, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
  await until('tag boots', () => t24.getView().phase === 'advertising' && !t24.getView().busy)
  const dflt = t24.name
  const pin = enc('242424')
  const setName = (x: string) => [0x00, 0x78, 0x0d, x.length, ...enc(x)]
  t24.seedPin('242424')
  check('power-on: the chip holds the boot link', [t24.getView().nfcUrl, t24.getView().nfcBootLink], [bootUrl(dflt), true])
  const r = await raw(t24, [[0x00, 0x79, ...pin], setName('Kitchen'), [0x00, 0x83, 0x01, 0x01, 0x00, 0x00], [0x00, 0x53]])
  check("renamed; a record the tag can't build refused, touching nothing; deep sleep acked",
    [r[1].slice(0, 3), hexs(r[2]), hexs(r[3])], [[0x00, 0x78, 0x0d], 'ff 83 ff 03', '00 53'])
  await until('asleep', () => t24.getView().phase === 'asleep' && !t24.getView().busy)
  check('the new link was written before it slept', t24.getView().nfcUrl, bootUrl('Kitchen'))
  t24.wake()
  await until('awake: a reset that paints nothing', () => t24.getView().phase === 'advertising' && !t24.getView().busy)
  check('...so the chip keeps the new link', t24.getView().nfcUrl, bootUrl('Kitchen'))

  t24.powerCycle()
  await until("new batteries, the owner's PIN kept: the boot screen (0.41)", () => t24.getView().phase === 'advertising' && !t24.getView().busy)
  check('...so the chip holds the boot link again, the PIN nothing to change (0.31 to 0.40: a quiet boot, the boot link unknown; section 37)',
    [t24.getView().nfcUrl, t24.getView().nfcBootLink, t24.getView().mustChange], [bootUrl('Kitchen'), true, false])
  await t24.tap(3)
  await until('three presses: the boot screen and its link again', () => t24.getView().nfcBootLink && t24.getView().cur === 0xff && !t24.getView().busy, 6000)
  check('...with the name', [t24.getView().nfcUrl, t24.getView().nfcBootLink], [bootUrl('Kitchen'), true])
  const d = await raw(t24, [[0x00, 0x79, ...pin], setName('Porch'), [0x00, 0x51]])
  check('renamed, then update mode acked', hexs(d[2]), '00 51')
  await until('in the AppLoader', () => t24.getView().phase === 'bootloader')
  check('the new link was written before it reset', t24.getView().nfcUrl, bootUrl('Porch'))
  t24.leaveBootloader()
  await until('back on its app: a reset that paints nothing', () => t24.getView().phase === 'advertising' && !t24.getView().busy)
  check('...so the chip keeps it', t24.getView().nfcUrl, bootUrl('Porch'))
  t24.dispose()
}

console.log('\n24. Rename parity: the app refuses exactly the names the tag refuses')
{
  const t25 = new SimTag(new MemStore(), { uid: 0x2a2a25, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
  await until('tag boots', () => t25.getView().phase === 'advertising' && !t25.getView().busy)
  const dflt = t25.name
  t25.seedPin('252525')
  // [name, the tag takes it], per live-spec 2.16: 1..16 of A-Z a-z 0-9 and
  // '-', not starting with '-', not OTA, BirBTag..., OD + 6 hex or 6 hex
  // (in any case), except the tag's own default, which is the reset.
  const vectors: [string, boolean][] = [
    ['Kitchen', true], ['a', true], ['Z9', true], ['A'.repeat(16), true], ['A'.repeat(17), false], ['Front-door', true],
    ['a-', true], ['-abc', false], ['a_b', false], ['a b', false], ['café', false], ['OTA', false], ['ota', false],
    ['OTA1', true], ['BirBTag', false], ['BirBTag1', false], ['birbtagkitchen', false], ['BirB', true],
    ['OD0B24D7', false], ['od0b24d7', false], ['OD0B24D', true], ['ODX', true], ['0B24D7', false], ['0b24d7', false],
    ['ABCDEG', true], ['BirBTag0B24D7', false], [dflt, true], [dflt.toLowerCase(), true],
  ]
  const frames = vectors.map(([x]) => { const b = enc(x); return [0x00, 0x78, 0x0d, b.length, ...b] })
  const r = await raw(t25, [[0x00, 0x79, ...enc('252525')], ...frames])
  const wrong = (got: boolean[]) => vectors.filter((v, i) => got[i] !== v[1]).map(([x]) => x)
  check('the app (tagNameProblem) agrees with the list', wrong(vectors.map(([x]) => tagNameProblem(x, dflt) === null)), [])
  check('the tag agrees with the list', wrong(r.slice(1).map((x) => x[0] === 0x00)), [])
  t25.dispose()
}

console.log('\n25. The double press wakes, a deep-sleep wake is only a wake, every paint pauses advertising, the PIN outlasts the batteries')
{
  const store27 = new MemStore()
  const opts27 = { uid: 0x031031, settings: { refreshMs: 300, timeScale: 0.05, capMs: 600_000 } }
  const t27 = new SimTag(store27, opts27)
  const tBoot = Date.now()
  await until('tag boots', () => t27.getView().phase === 'advertising' && !t27.getView().busy)
  const up = Date.now()
  {
    const fast = t27.getView().advFastUntil
    check('every boot: fast advertising for 60 s from when advertising starts (after the boot screen)',
      [t27.fastAdvertising, fast !== null && fast >= tBoot + 60_000 && fast <= up + 60_000], [true, true])
    check('...logged', t27.getView().log.includes('[OD] advertising as BirBTag031031 (fast for 60 s, then ~1 s while idle)'), true)
    check('a new tag: a random PIN that must be changed, not in flash', [t27.getView().mustChange, t27.getView().pinKept], [true, false])
  }
  t27.powerCycle()
  await until('new batteries before the owner chose a PIN', () => t27.getView().phase === 'advertising' && !t27.getView().busy)
  check('...a random PIN is never kept: another one, to change',
    [t27.getView().mustChange, t27.getView().log.filter((l) => l.startsWith('[BIRB][AUTH] new PIN')).length], [true, 2])

  const d27 = simBluetoothDevice(t27)
  const l27 = new OdLink()
  await l27.attach(d27)
  await l27.unlock(t27.currentPin!)
  await l27.setPin('313131')
  check('SET_PIN: kept in flash too (NVM3 0x0F4405)',
    [t27.getView().pinKept, t27.getView().log.includes('[BIRB][AUTH] PIN replaced by the user (kept through new batteries)')], [true, true])
  await l27.galleryStore(0, frame(21))
  await l27.galleryStore(2, frame(22))
  await l27.galleryShow(0)
  await until('slot 1 on screen', () => t27.getView().cur === 0 && !t27.getView().busy)
  await l27.disconnect()

  {
    const screen = t27.getView().screen
    let paints = 0
    const off = t27.subscribe(() => { if (t27.getView().paint) paints++ })
    const tw = Date.now()
    await t27.tap(2)
    await until('a double press: the wake', () => t27.getView().log.includes('[BIRB][GAL] 2 taps: wake') && !t27.getView().busy && !t27.getView().inputBlocked, 3000)
    off()
    check('...nothing painted: the slot and the screen stay', [paints, t27.getView().cur, same(t27.getView().screen, screen)], [0, 0, true])
    check('...advertising at the fast interval for 60 s from the wake',
      [t27.advertising, t27.fastAdvertising, (t27.getView().advFastUntil ?? 0) >= tw + 60_000], [true, true, true])
  }

  {
    let painted = 0, advertisingWhilePainting = 0
    const off = t27.subscribe(() => { if (t27.getView().paint) { painted++; if (t27.advertising) advertisingWhilePainting++ } })
    await t27.tap(1)
    await until('one press: painting the next slot', () => t27.getView().paint !== null, 3000)
    check('...connectable advertising paused for a paint by hand (0.31)', [t27.advertising, t27.getView().advPaused], [false, true])
    let refused = ''
    try { t27.connect(() => {}, () => {}) } catch (e) { refused = (e as Error).message }
    check('...a phone gets no connection meanwhile', refused, 'Connection failed: the tag is changing its picture.')
    await until('...and it advertises again once the picture is up', () => t27.getView().cur === 2 && !t27.getView().busy && t27.advertising, 3000)
    await t27.tap(3)
    await until('three presses: the boot screen', () => t27.getView().cur === 0xff && !t27.getView().busy, 4000)
    off()
    check('the triple press too: never advertising while painting', [painted > 0, advertisingWhilePainting], [true, 0])
  }

  const pin27 = enc('313131')
  {
    const r = await raw(t27, [[0x00, 0x79, ...pin27], [0x00, 0x53]])
    check('deep sleep', [hexs(r[1]), t27.getView().phase], ['00 53', 'asleep'])
    const screen = t27.getView().screen
    let paints = 0
    const off = t27.subscribe(() => { if (t27.getView().paint) paints++ })
    const wakes = () => t27.getView().log.filter((l) => l === '[BIRB][GAL] 2 taps: wake').length
    const wakes0 = wakes()
    const tw = Date.now()
    await t27.tap(2)                          // the first press wakes it; the second is part of the wake
    await sleep(1200)
    off()
    const log = t27.getView().log
    check('a double press on a sleeping tag: awake, nothing painted, no slot, not a wake gesture either',
      [t27.getView().phase, paints, same(t27.getView().screen, screen), t27.getView().cur, wakes() - wakes0],
      ['advertising', 0, true, 0xff, 0])
    check('...logged as the wake', log.includes('[OD] woken from deep sleep: that press is the wake'), true)
    check('...fast advertising for 60 s, as after every boot', (t27.getView().advFastUntil ?? 0) >= tw + 59_000, true)
    await t27.tap(1)
    await until('a press after a quiet moment counts as usual: the first slot', () => t27.getView().cur === 0 && !t27.getView().busy, 4000)
  }
  {
    await raw(t27, [[0x00, 0x79, ...pin27], [0x00, 0x53]])
    await until('asleep again', () => t27.getView().phase === 'asleep')
    t27.buttonEdge(true)                      // wakes it
    t27.buttonEdge(false)                     // let go before it was up: never seen
    await sleep(150)
    await t27.tap(1)                          // straight after: still the wake
    await sleep(1000)
    check('woken, then one tap within the window: nothing shown', [t27.getView().phase, t27.getView().cur, t27.getView().busy], ['advertising', 0xff, null])
  }

  {
    await l27.attach(d27)
    for (let i = 0; i < 5; i++) await l27.unlock('000000').catch(() => {})
    check('locked out after five wrong PINs', t27.getView().lockedOut, true)
    await l27.disconnect()
    const screen = t27.getView().screen
    let paints = 0
    const off = t27.subscribe(() => { if (t27.getView().paint) paints++ })
    t27.powerCycle()
    await until('new batteries', () => t27.getView().phase === 'advertising' && !t27.getView().busy)
    off()
    const v = t27.getView()
    check("...the owner's PIN back from flash: nothing to change, the tries and the lockout gone",
      [t27.currentPin, v.mustChange, v.lockedOut, v.fails, v.pinKept], ['313131', false, false, 0, true])
    check('...the boot screen with it (0.41), its link on the NFC chip',
      [paints, same(v.screen, screen), same(v.screen, renderBootScreen(PANEL_26, { name: t27.name, fw: `FW ${v.fw.split(' ')[0]}`, pin: '313131' })),
       v.nfcBootLink, v.log.includes("[BIRB] new batteries: the boot screen, the owner's PIN in force")],
      [1, false, true, true, true])
    await l27.attach(d27)
    await l27.unlock('313131')
    check('...and it unlocks fully with it', [l27.getState().unlocked, l27.getState().mustChangePin], [true, false])
    await l27.disconnect()
  }

  t27.flush()
  t27.dispose()
  const t28 = new SimTag(store27, opts27)
  check('a page reload keeps the PIN in flash', t28.getView().pinKept, true)
  t28.powerCycle()
  await until('...new batteries after it', () => t28.getView().phase === 'advertising' && !t28.getView().busy)
  check('...restore it', [t28.currentPin, t28.getView().mustChange], ['313131', false])
  t28.flush()
  {
    const old = JSON.parse(JSON.stringify(store27.snap)) as SimSnapshot
    delete old.ownerPin
    const t29 = new SimTag({ load: () => old, save: () => {} }, { settings: { refreshMs: 400 } })
    check('a save from before 0.31 has no PIN in flash', t29.getView().pinKept, false)
    t29.powerCycle()
    void t29.tap(1)                           // while it boots and paints its boot screen
    await until('new batteries: a random PIN and its boot screen', () => t29.getView().phase === 'advertising' && !t29.getView().busy, 4000)
    await sleep(700)
    check('...to change; a tap during the boot screen changed nothing', [t29.getView().mustChange, t29.getView().cur, t29.getView().busy], [true, 0xff, null])
    t29.dispose()
  }

  t28.dispose()
}

console.log('\n26. A double press with a phone connected, and the minute it holds timed paints')
{
  const enc6 = (p: string) => Array.from(new TextEncoder().encode(p))
  const wakes = (t: SimTag) => t.getView().log.filter((l) => l === '[BIRB][GAL] 2 taps: wake').length
  const closes = (t: SimTag) => t.getView().log.filter((l) => /^\[OD\] double press: closing handle=\d+ sc=0x0000$/.test(l)).length
  /** A double press, settled and its LED done. */
  const press2 = async (t: SimTag) => {
    const n = wakes(t)
    await t.tap(2)
    await until('...the double press settles', () => wakes(t) === n + 1 && !t.getView().busy && !t.getView().inputBlocked, 3000)
  }

  // The page's limits as on a real tag (section 19 shortened them), so a drop
  // is judged as it would be there.
  const timing = { ...LINK_TIMING }
  Object.assign(LINK_TIMING, { capMs: 300_000, idleMs: 300_000, ceilingMs: 1_800_000, slackMs: 10_000 })
  // The firmware's minute (60 s) and a shorter quiet time for the test.
  const t30 = new SimTag(new MemStore(), { uid: 0x031026, settings: { refreshMs: 150, timeScale: 0.05, capMs: 600_000, wakeQuietMs: 1500 } })
  await until('tag boots', () => t30.getView().phase === 'advertising' && !t30.getView().busy)
  t30.seedPin('262626')
  const d30 = simBluetoothDevice(t30)
  const l30 = new OdLink()
  const st = () => l30.getState()

  await l30.attach(d30)
  await l30.unlock('262626')
  await sleep(1700)                                    // nothing sent for longer than the quiet time
  await press2(t30)
  await until('a quiet link: the tag lets go of it', () => st().phase === 'lost' && t30.getView().phase === 'advertising', 3000)
  const tClose = Date.now()
  {
    const v = t30.getView()
    check('...logged as the firmware logs it', closes(t30), 1)
    check('...the page sees an ordinary drop', [st().drop, st().error], ['lost', 'Tag disconnected.'])
    check("...the minute from the close: fast advertising, and timed paints held",
      [t30.fastAdvertising, Math.abs((v.advFastUntil ?? 0) - (tClose + 60_000)) < 500, Math.abs((v.wakeUntil ?? 0) - (tClose + 60_000)) < 500, v.wakeDue],
      [true, true, true, false])
  }

  await l30.attach(d30)
  await l30.unlock('262626')
  const fastBefore = t30.getView().advFastUntil
  await press2(t30)                                    // an unlock moments ago: the phone the press was for
  {
    const v = t30.getView()
    check('a link busy moments ago is kept: still connected, nothing closed', [st().phase, v.phase, closes(t30)], ['ready', 'connected', 1])
    check('...the minute waits for it: this press stamped none (the last one\'s still runs)', [v.wakeDue, v.advFastUntil], [true, fastBefore])
  }
  await sleep(300)
  await l30.disconnect()
  await until('the phone lets go', () => t30.getView().phase === 'advertising', 2000)
  const tBye = Date.now()
  {
    const v = t30.getView()
    check('...its minute starts then, from the close', [v.wakeDue, Math.abs((v.advFastUntil ?? 0) - (tBye + 60_000)) < 500, Math.abs((v.wakeUntil ?? 0) - (tBye + 60_000)) < 500],
      [false, true, true])
    check('...logged with the close', v.log.some((l) => /^\[OD\] disconnected \(host\): fast advertising for 60 s, the double press's minute$/.test(l)), true)
  }

  {
    // An upload open (WRITE_START, nothing after it) keeps even a quiet link.
    const got: number[][] = []
    const rl = t30.connect((b) => got.push(Array.from(b)), () => {})
    await rl.write(Uint8Array.from([0x00, 0x79, ...enc6('262626')]))
    await until('...unlocked', () => got.length >= 1, 2000)
    await rl.write(Uint8Array.from([0x00, 0x78, 0x02, 5, 0xb0, 0x40, 0, 0, 1, 2, 3, 4]))
    await until('...an upload started', () => got.length >= 2 && !t30.getView().busy, 2000)
    check('...WRITE_START acked', hexs(got[1]), '00 78 02')
    await sleep(1700)
    await press2(t30)
    await sleep(300)
    check('a quiet link with an upload open is kept', [t30.getView().phase, closes(t30), t30.getView().wakeDue], ['connected', 1, true])
    rl.close()
    await until('...until its phone lets go', () => t30.getView().phase === 'advertising', 2000)
  }
  t30.dispose()

  // A short minute here (2.5 s), with a tag minute of 100 ms.
  const t31 = new SimTag(new MemStore(), { uid: 0x031027, settings: { refreshMs: 150, timeScale: 0.05, capMs: 600_000, wakeMs: 2500, liveMinuteMs: 100 } })
  await until('another tag boots', () => t31.getView().phase === 'advertising' && !t31.getView().busy)
  check('...its NFC chip holds the boot link', t31.getView().nfcBootLink, true)
  t31.seedPin('272727')
  t31.seedSlot(0, frame(31)); t31.seedSlot(1, frame(32))
  {
    t31.seedCycle(20)                                  // a step every 2 s
    const cur = t31.getView().cur
    const t0 = Date.now()
    await press2(t31)
    const end = t31.getView().wakeUntil ?? 0
    check('a double press with nobody connected: the minute from the press', Math.abs(end - (Date.now() + 2500)) < 700, true)
    await sleep(Math.max(0, t0 + 2600 - Date.now()))   // the step fell due at 2 s
    check('an auto-cycle step due in the minute waits for it', [t31.getView().cur, t31.getView().cycleDue, t31.getView().cycleRepainting], [cur, null, false])
    await until('...then runs', () => t31.getView().cur !== cur, 3000)
    check('...once the minute is over', Date.now() >= end - 50, true)
    t31.seedCycle(0)
    await until('...its paint done', () => !t31.getView().busy && t31.advertising, 3000)
  }
  {
    const d31 = simBluetoothDevice(t31)
    const l31 = new OdLink()
    await l31.attach(d31)
    await l31.unlock('272727')
    const layout = encodeLayout({ rot: 1, periodMin: 1, boxes: [{ x: 10, y: 10, w: 300, scale: 4, ink: 0, fill: 1, align: 0, tpl: '{tempC}°C' }] })
    await l31.galleryStore(3, frame(33), '', layout)
    await l31.galleryShow(3)
    await until('a live slot on screen', () => t31.getView().cur === 3 && !t31.getView().busy, 3000)
    await l31.disconnect()
    const ran = () => t31.getView().liveStats.repaints + t31.getView().liveStats.skips
    const r0 = ran()
    await until('...its timed refresh runs every tag minute', () => ran() >= r0 + 2, 3000)
    await press2(t31)
    const end = t31.getView().wakeUntil ?? 0
    const r1 = ran()
    await sleep(1500)                                  // ~15 tag minutes
    check('a live refresh due in the minute waits for it: none run, one pending', [ran() - r1, t31.getView().live?.pending], [0, true])
    await until('...then runs', () => ran() > r1, 3000)
    check('...once the minute is over', Date.now() >= end - 50, true)

    // The NFC relink after a rename is not a paint: the minute doesn't hold it.
    await l31.attach(d31)
    await l31.unlock('272727')
    await l31.galleryInfo()
    await l31.galleryName('Porch2')
    await press2(t31)                                  // connected, busy: the minute waits for the close
    check('...renamed, and a double press waiting for the phone', [t31.name, t31.getView().wakeDue], ['Porch2', true])
    await l31.disconnect()
    await until('the phone lets go: the NFC link follows the rename at once', () => t31.getView().nfcUrl === bootUrl('Porch2'), 1500)
    check('...inside the minute', t31.getView().wakeUntil !== null, true)
  }
  t31.dispose()
  Object.assign(LINK_TIMING, timing)
}

console.log('\n27. Chrome on a Mac forgets the tag: Reconnect finds it again through the chooser, from the click')
{
  const timing = { ...LINK_TIMING }
  // Section 19's scale: the tag's 5 minutes are 1.5 s, so a Mac's 180 s are
  // 0.9 s (sim/device.ts macForgetMs) and the page's 170 s 0.85 s.
  Object.assign(LINK_TIMING, {
    capMs: 1500, idleMs: 1500, ceilingMs: 9000, slackMs: 400, connectMs: 1000, retryMs: 100, rebootMs: 1500, pickMs: 2500, forgetMs: 850,
  })
  const t40 = new SimTag(new MemStore(), { uid: 0x0a1c40, settings: { refreshMs: 60, timeScale: 0.05, capMs: 1500, macForget: true } })
  const t41 = new SimTag(new MemStore(), { uid: 0x0a1c41, settings: { refreshMs: 60, timeScale: 0.05, capMs: 1500, macForget: true } })
  await until('two tags boot', () => [t40, t41].every((t) => t.getView().phase === 'advertising' && !t.getView().busy))
  t40.seedPin('404040')

  // The chooser: a scan of the simulated tags (it refreshes what the Mac's
  // Chrome remembers), what it was asked for, and every connect of the devices
  // it hands over.
  const events: string[] = []
  const asked: BluetoothLEScanFilter[][] = []
  let scanOf: () => SimTag[] = () => [t40]
  let refuse: Error | null = null
  /** The user picks this one, whatever the filters (another tag sharing the name). */
  let pickInstead: SimTag | null = null
  const count = (d: BluetoothDevice) => {
    const g = (d as unknown as SimDevice).gatt
    const real = g.connect.bind(g)
    g.connect = () => { events.push('connect'); return real() }
    return d
  }
  Object.defineProperty(navigator, 'bluetooth', {
    value: {
      requestDevice: async (o: RequestDeviceOptions) => {
        events.push('chooser')
        asked.push(JSON.parse(JSON.stringify((o as { filters: BluetoothLEScanFilter[] }).filters)) as BluetoothLEScanFilter[])
        if (refuse) throw refuse
        if (pickInstead) return count(simBluetoothDevice(pickInstead))
        return count(await simChooser(scanOf)(o))
      },
    },
    configurable: true,
  })
  const connects = () => events.filter((e) => e === 'connect').length
  const choosers = () => events.filter((e) => e === 'chooser').length

  const l = new OdLink()
  const st = () => l.getState()
  await l.pick()
  await l.unlock('404040')
  const info = await l.galleryInfo()
  const id40 = st().tag?.id
  const e1 = st().epoch
  check('connected through the chooser, the owner', [st().phase, st().unlocked, !!id40, choosers()], ['ready', true, true, 1])
  const idleClose = async (label: string) => {
    await until(label, () => st().phase === 'lost', 4000)
    check('...the tag let go on idle', st().drop, 'idle')
  }
  await idleClose('quiet: the tag closes the link after its idle time')
  check("the Mac's Chrome forgot it at the close: the chooser was longer ago than it keeps a device",
    simBrowserMemory(t40, false)?.forgotten, true)
  {
    const g = (simBluetoothDevice(t40) as unknown as SimDevice).gatt
    // simBluetoothDevice() counts as the chooser handing it over: forget again.
    await sleep(1000)
    const t0 = Date.now()
    let err: unknown = null
    try { await g.connect() } catch (e) { err = e }
    check('a forgotten device: gatt.connect() fails at once, as in Chrome',
      [(err as DOMException | null)?.name, (err as Error | null)?.message, Date.now() - t0 < 50],
      ['NetworkError', 'Bluetooth Device is no longer in range.', true])
  }

  let n = connects()
  let t0 = Date.now()
  check('reconnect() without a click: failed', await l.reconnect(), 'failed')
  check('...at once, after one connect: the loop stops at the first "no longer in range"', [connects() - n, Date.now() - t0 < 500], [1, true])
  check("...no chooser without a click; it asks for a tap, keeps the browser's words and the work",
    [choosers(), st().pickAgain, st().error, st().phase, st().tag?.id, st().reconnecting], [1, 'tap', 'Bluetooth Device is no longer in range.', 'lost', id40, false])
  n = connects()
  await rejects('ensureOnline() without a click says to tap Reconnect and pick it in the list', l.ensureOnline(),
    new RegExp(`Tap Reconnect, then pick ${t40.name} in the list`))
  check('...after one connect, no chooser', [connects() - n, choosers()], [1, 1])

  await t40.tap(2)
  await until('a double press: the tag wakes, advertising fast', () => t40.getView().log.includes('[BIRB][GAL] 2 taps: wake') && !t40.getView().inputBlocked, 3000)
  check("...which can't help: nothing is listening, so still forgotten", [await l.reconnect(), st().pickAgain], ['failed', 'tap'])

  const fails0 = t40.getView().fails
  events.length = 0
  t0 = Date.now()
  const r1 = await l.reconnect({ gesture: true })
  check('Reconnect (a click): the cheap connect first, then the chooser in the same click, then the tag',
    [r1, events.slice(0, 2)], ['owner', ['connect', 'chooser']])
  {
    const f = asked[asked.length - 1]
    const names = f.map((x) => x.name ?? x.namePrefix)
    check("...the chooser filtered to this tag: its name, as a prefix with the tag's manufacturer data, and its chip id's names",
      [names.includes(t40.name), f.some((x) => x.namePrefix === t40.name && x.manufacturerData?.[0]?.companyIdentifier === 0x2446),
        names.includes(`BirBTag${info.chipId}`), f.every((x) => x.services === undefined)], [true, true, true, true])
  }
  check('...the owner again with no PIN typed: the session, its PIN and its tag kept, the epoch moved on',
    [st().phase, st().unlocked, st().tag?.id, l.sessionPin, st().epoch, t40.getView().fails, st().pickAgain, st().error],
    ['ready', true, id40, '404040', e1 + 1, fails0, null, null])
  check('...quickly', Date.now() - t0 < 1500, true)

  await idleClose('the tag lets go again')
  n = choosers()
  await l.ensureOnline({ gesture: true })
  check('any action (ensureOnline from a click) finds it the same way', [st().phase, st().unlocked, choosers() - n], ['ready', true, 1])

  await idleClose('...and again')
  Object.defineProperty(navigator, 'userActivation', { value: { isActive: false }, configurable: true })
  n = choosers()
  check("a click whose activation is spent: no chooser, it asks for one tap", [await l.reconnect({ gesture: true }), choosers() - n, st().pickAgain], ['failed', 0, 'tap'])
  delete (navigator as { userActivation?: unknown }).userActivation

  refuse = new DOMException('User cancelled the requestDevice() chooser.', 'NotFoundError')
  check('the chooser closed: missed, the work kept', [await l.reconnect({ gesture: true }), st().pickAgain, st().phase, st().tag?.id], ['failed', 'missed', 'lost', id40])
  await rejects('...ensureOnline() says to double-press so it shows up', l.ensureOnline(), /wasn't picked in the list\. Not there\? Double-press its button/)
  refuse = null
  t40.outOfRange(1000)
  check('the tag out of reach: the chooser finds nothing, missed', [await l.reconnect({ gesture: true }), st().pickAgain], ['failed', 'missed'])
  await until('back in range', () => !t40.away, 2000)
  events.length = 0
  check('a click after that: the cheap connect, then the chooser, then the tag',
    [await l.reconnect({ gesture: true }), events, st().unlocked], ['owner', ['connect', 'chooser', 'connect'], true])

  // On a Mac the chooser opens first once it last found the tag longer ago
  // than Chrome keeps a device (LINK_TIMING.forgetMs).
  const ua = Object.getOwnPropertyDescriptor(navigator, 'userAgent')
  Object.defineProperty(navigator, 'userAgent', {
    value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', configurable: true,
  })
  await idleClose('on a Mac: the tag lets go')
  events.length = 0
  check('...Reconnect opens the chooser straight away', [await l.reconnect({ gesture: true }), events[0], connects()], ['owner', 'chooser', 1])
  if (ua) Object.defineProperty(navigator, 'userAgent', ua)
  else delete (navigator as { userAgent?: unknown }).userAgent

  // Another tag picked in that chooser (one its filters let through: two
  // tags can share a name): "Connect a different tag".
  await idleClose('once more')
  pickInstead = t41
  check('another tag picked in the chooser: the session ends, the link goes to that tag', await l.reconnect({ gesture: true }), 'other')
  pickInstead = null
  {
    const s1 = st()
    check('...up and locked, its own PIN wanted, nothing sent to it, no PIN for it',
      [s1.phase, s1.tag, s1.unlocked, s1.deviceName, t41.getView().fails, l.sessionPinFor(simBluetoothDevice(t41))], ['ready', null, false, t41.name, 0, null])
    const g = linkGate(s1, { unlocking: false, updating: false, gatedTag: null })
    check('...the gate: only the PIN card for it, nothing of the old tag', [g.app, g.tagPanes, g.bar, g.pinCard], [false, false, null, 'unlock'])
  }
  await l.disconnect()

  // The dev app's simulated Connect is its chooser pick: { chosen: true }
  // notes the tag as just heard, so on a Mac a Reconnect after the timeout
  // opens the chooser first there too. Without it, the connect goes first.
  {
    const ua2 = Object.getOwnPropertyDescriptor(navigator, 'userAgent')
    Object.defineProperty(navigator, 'userAgent', {
      value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', configurable: true,
    })
    for (const chosen of [true, false]) {
      const l3 = new OdLink()
      await l3.attachPatiently(count(simBluetoothDevice(t40)), { chosen })
      await l3.unlock('404040')
      await l3.galleryInfo()
      await until(`the sim's Connect${chosen ? '' : ' (not as a pick)'}, then quiet: the tag lets go`, () => l3.getState().phase === 'lost', 4000)
      events.length = 0
      check(chosen ? "...on a Mac, Reconnect opens the chooser first, as after a real one"
        : '...handed in without `chosen`: the cheap connect first, then the chooser',
      [l3.getState().drop, await l3.reconnect({ gesture: true }), events.slice(0, 2)],
      ['idle', 'owner', chosen ? ['chooser', 'connect'] : ['connect', 'chooser']])
      await l3.disconnect()
    }
    if (ua2) Object.defineProperty(navigator, 'userAgent', ua2)
    else delete (navigator as { userAgent?: unknown }).userAgent
  }

  // A connect waiting while the Mac's Chrome forgets the device is never
  // answered: the bound gives up on it, and the reconnect doesn't stall.
  await l.pick()
  await l.unlock('404040')
  t40.outOfRange(2500)
  await until('out of range right after the chooser: lost', () => st().phase === 'lost', 2000)
  t0 = Date.now()
  const rh = await l.reconnect()
  const took = Date.now() - t0
  check('a connect the browser never answers is abandoned after connectMs; the next one hears "no longer in range"',
    [rh, st().pickAgain, took >= LINK_TIMING.connectMs - 50, took < LINK_TIMING.connectMs + 1000], ['failed', 'tap', true, true])
  await until('back in range', () => !t40.away, 3000)
  check('...a click then finds it', await l.reconnect({ gesture: true }), 'owner')
  await l.disconnect()

  // Chrome elsewhere (Android, Windows): it keeps the device, so no chooser.
  const t42 = new SimTag(new MemStore(), { uid: 0x0a1c42, settings: { refreshMs: 60, timeScale: 0.05, capMs: 1500 } })
  await until('a tag without the Mac model boots', () => t42.getView().phase === 'advertising' && !t42.getView().busy)
  t42.seedPin('424242')
  scanOf = () => [t42]
  await l.pick()
  await l.unlock('424242')
  await l.galleryInfo()
  await idleClose('it lets go')
  events.length = 0
  check('...Reconnect (a click) reconnects directly: one connect, no chooser',
    [await l.reconnect({ gesture: true }), events], ['owner', ['connect']])
  await l.disconnect()
  delete (navigator as { bluetooth?: unknown }).bluetooth
  Object.assign(LINK_TIMING, timing)
  for (const t of [t40, t41, t42]) t.dispose()
}

console.log('\n27b. A connect that never answers is abandoned after its bound: a reconnect never stalls on it')
{
  const t43 = new SimTag(new MemStore(), { uid: 0x0a1c43, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
  await until('tag boots', () => t43.getView().phase === 'advertising' && !t43.getView().busy)
  t43.seedPin('434343')
  const d43 = simBluetoothDevice(t43)
  const g = (d43 as unknown as SimDevice).gatt
  const real = g.connect.bind(g)
  const l = new OdLink()
  const st = () => l.getState()
  await l.attach(d43)
  await l.unlock('434343')
  let hangs = 1, tries = 0
  g.connect = () => { tries++; return hangs-- > 0 ? new Promise<never>(() => {}) : real() }
  t43.outOfRange(200)
  await until('lost', () => st().phase === 'lost', 2000)
  let t0 = Date.now()
  check('the first connect never answers: given up after connectMs, the next one connects',
    [await l.reconnect(), tries, Date.now() - t0 >= LINK_TIMING.connectMs - 50], ['owner', 2, true])
  hangs = Infinity
  t43.outOfRange(200)
  await until('lost again', () => st().phase === 'lost', 2000)
  t0 = Date.now()
  check('every connect hangs: failed within the budget plus one bound, not stalled',
    [await l.reconnect({ budgetMs: 1500 }), Date.now() - t0 < 1500 + LINK_TIMING.connectMs + 500, st().phase], ['failed', true, 'lost'])
  g.connect = real
  check('...and the next reconnect is a new one, which connects', await l.reconnect(), 'owner')
  await l.disconnect()
  t43.dispose()
}

console.log('\n28. Stealth -- five presses stop all advertising until five more or new batteries; four and six do nothing')
{
  const RED = 'rgb(255, 0, 0)', GREEN = 'rgb(0, 255, 0)', BLUE = 'rgb(0, 0, 255)'
  const sha = (f: Uint8Array) => createHash('sha256').update(f).digest('hex')
  // The firmware's own frames for this name and FW 0.38.0 (the tag below is
  // pinned to it), from a host build of birb_boot.c. The PIN makes no
  // difference to the stealth screen.
  const STEALTH_0B24D7 = '27bf5a8c15a636fc01d97bb739abcc6ff3834d340eb85ca441085e2e53c0e33a'
  const NORMAL_0B24D7_482913 = 'eca2ad7964229d0ee440ea9395d0805fb8289105030e70e499838366072df0a9'
  const has = (t: SimTag, line: string) => t.getView().log.includes(line)
  const count = (t: SimTag, re: RegExp) => t.getView().log.filter((l) => re.test(l)).length
  const idle = (t: SimTag) => !t.getView().busy && !t.getView().inputBlocked
  /** Watch a gesture: the LED colours it lights, and whether anything
   *  painted, advertised or paused advertising meanwhile. */
  const watch = (t: SimTag) => {
    const seq: (string | null)[] = []
    let paints = 0, advertised = 0, paused = 0
    const off = t.subscribe(() => {
      const v = t.getView()
      if (seq[seq.length - 1] !== v.led) seq.push(v.led)
      if (v.paint) paints++
      if (t.advertising) advertised++
      if (v.advPaused) paused++
    })
    return { off, lit: () => seq.filter((c) => c !== null), paints: () => paints, advertised: () => advertised, paused: () => paused }
  }

  // The page's limits as on a real tag (section 19 shortened them), and a
  // patient connect that outlasts the five presses.
  const timing = { ...LINK_TIMING }
  Object.assign(LINK_TIMING, { capMs: 300_000, idleMs: 300_000, ceilingMs: 1_800_000, slackMs: 10_000, pickMs: 10_000 })
  const store50 = new MemStore()
  const opts50 = { uid: 0x0b24d7, settings: { refreshMs: 150, timeScale: 0.05, capMs: 600_000 } }
  let t50 = new SimTag(store50, opts50)
  await until('tag boots (the stock sim build)', () => t50.getView().phase === 'advertising' && idle(t50))
  t50.seedFirmware(0, 38)                    // the version the frames above show (a label: it runs as 0.50)
  const fw = 'FW 0.38.0'
  check('the normal boot screen is still byte for byte the firmware\'s', sha(renderBootScreen(PANEL_26, { name: t50.name, fw, pin: '482913' })), NORMAL_0B24D7_482913)
  t50.seedPin('505050')
  t50.seedSlot(0, frame(51), 'https://example.com/s0')
  t50.seedSlot(1, frame(52))
  check('not in stealth: advertising, the view says so', [t50.getView().stealth, t50.advertising], [false, true])

  for (const n of [4, 6]) {
    const screen = t50.getView().screen, cur = t50.getView().cur
    const w = watch(t50)
    await t50.tap(n)
    await until(`${n} taps: nothing`, () => has(t50, `[BIRB][GAL] ${n} taps: nothing`) && idle(t50), 3000)
    await sleep(200)
    w.off()
    check(`...no LED, no paint, the slot and screen stay, no stealth`,
      [w.lit(), w.paints(), t50.getView().cur, same(t50.getView().screen, screen), t50.getView().stealth], [[], 0, cur, true, false])
  }

  // On, with a phone connected: it is let go.
  let d50 = simBluetoothDevice(t50)
  const l50 = new OdLink()
  await l50.attach(d50)
  await l50.unlock('505050')
  {
    const screen = t50.getView().screen
    const w = watch(t50)
    const t0 = Date.now()
    await t50.tap(5)
    await until('five taps: stealth on', () => has(t50, '[BIRB][GAL] 5 taps: stealth on') && idle(t50), 3000)
    await until('...the phone is let go', () => l50.getState().phase === 'lost' && t50.getView().phase === 'advertising', 2000)
    const ledMs = Date.now() - t0
    w.off()
    const v = t50.getView()
    check('...red, blue, red, blue, nothing repainted', [w.lit(), w.paints(), same(v.screen, screen)], [[RED, BLUE, RED, BLUE], 0, true])
    check('...the close logged as the firmware logs it, then an ordinary disconnect with no advertising after it',
      [count(t50, /^\[OD\] stealth: closing handle=\d+ sc=0x0000$/), v.log[v.log.length - 1]], [1, '[OD] disconnected (tag)'])
    check('...the page sees an ordinary drop', [l50.getState().drop, l50.getState().error], ['lost', 'Tag disconnected.'])
    check('...nothing advertises: no set, no fast interval, no wake minute',
      [v.stealth, t50.advertising, t50.fastAdvertising, v.advFastUntil, v.wakeUntil, v.wakeDue], [true, false, false, null, null, false])
    check('...its LED took about 0.7 s (four ~170 ms colours)', ledMs >= 600, true)
  }
  {
    let refused = ''
    try { t50.connect(() => {}, () => {}) } catch (e) { refused = (e as Error).message }
    check('in stealth a connect is refused, and says why', refused, 'Connection failed: the tag is in stealth mode.')
    await rejects('...a phone connecting through the page is refused', new OdLink().attach(simBluetoothDevice(t50)), /stealth mode/)
    await rejects('...and a scan hears nothing: no chooser lists it', simChooser(() => [t50])({ filters: [{ namePrefix: 'BirBTag' }] }), /cancelled/)
  }
  {
    const w = watch(t50)
    await t50.tap(2)
    await until('a double press in stealth: no wake', () => has(t50, '[BIRB][GAL] 2 taps: stealth, no wake') && idle(t50), 3000)
    w.off()
    const v = t50.getView()
    check('...one red blink, nothing painted, no minute, nothing advertised',
      [w.lit(), w.paints(), v.wakeUntil, v.wakeDue, v.advFastUntil, w.advertised()], [[RED], 0, null, false, null, 0])
    check('...not logged as a wake', has(t50, '[BIRB][GAL] 2 taps: wake'), false)
  }
  {
    const w = watch(t50)
    await t50.tap(1)
    await until('one tap in stealth still shows the next slot', () => t50.getView().cur === 0 && idle(t50), 4000)
    w.off()
    check('...painted without advertising, never paused (nothing to pause), no boost from the button',
      [w.paints() > 0, w.advertised(), w.paused(), t50.getView().advFastUntil], [true, 0, 0, null])
    check("...and the slot's own NFC link is written as usual", [t50.getView().nfcUrl, t50.getView().nfcBootLink], ['https://example.com/s0', false])
  }
  {
    const w = watch(t50)
    await t50.tap(3)
    await until('three taps in stealth: the boot screen recalled', () => has(t50, '[BIRB][GAL] 3 taps: recalling the boot screen') && t50.getView().cur === 0xff && idle(t50), 4000)
    w.off()
    const v = t50.getView()
    check('...the stealth screen: no PIN, no QR code, the warning', same(v.screen, renderBootScreen(PANEL_26, { name: t50.name, fw, pin: v.pin, stealth: true })), true)
    check("...byte for byte the firmware's", sha(v.screen), STEALTH_0B24D7)
    check('...not the normal one', same(v.screen, renderBootScreen(PANEL_26, { name: t50.name, fw, pin: v.pin })), false)
    check('...the usual sweep, no advertising, never paused', [w.lit().slice(0, 3), w.advertised(), w.paused()], [[GREEN, RED, BLUE], 0, 0])
    check('...no NFC boot link: the chip keeps the slot\'s', [v.nfcUrl, v.nfcBootLink], ['https://example.com/s0', false])
  }
  {
    // Everything without the radio carries on: auto-cycle (a tag minute of 100 ms here).
    t50.setSettings({ liveMinuteMs: 100 })
    const w = watch(t50)
    t50.seedCycle(5)
    await until('auto-cycle steps in stealth', () => t50.getView().cur === 0, 4000)
    t50.seedCycle(0)
    await until('...its paint done', () => idle(t50) && !t50.getView().cycleRepainting, 3000)
    w.off()
    check('...without advertising', [w.advertised(), t50.getView().stealth], [0, true])
    t50.setSettings({ liveMinuteMs: 60_000 })
  }

  // BURAM: a page reload is no reset at all, and a warm reset keeps it.
  t50.flush()
  t50.dispose()
  t50 = new SimTag(store50, opts50)
  d50 = simBluetoothDevice(t50)
  check('a page reload keeps stealth', [t50.getView().stealth, t50.advertising, t50.getView().phase], [true, false, 'advertising'])
  {
    const screen = t50.getView().screen
    const ads = count(t50, /^\[OD\] advertising as /)
    const w = watch(t50)
    t50.softReset()
    await until('a warm reset (the reset pin) in stealth', () => t50.getView().phase === 'advertising' && idle(t50) && has(t50, '[BIRB] stealth: not advertising'), 3000)
    await sleep(200)
    w.off()
    const v = t50.getView()
    check('...boots in stealth: never advertising, not even briefly, no fast interval',
      [v.stealth, w.advertised(), count(t50, /^\[OD\] advertising as /) - ads, v.advFastUntil], [true, 0, 0, null])
    check("...the owner's PIN kept: a quiet boot stays quiet", [w.paints(), same(v.screen, screen)], [0, true])
  }
  {
    // A boot that paints anyway -- a random PIN still to change -- paints the stealth screen.
    t50.seedPin('777777', true)
    const nfc = t50.getView().nfcUrl
    const w = watch(t50)
    t50.softReset()
    await until('a warm reset in stealth with a random PIN', () => t50.getView().phase === 'advertising' && idle(t50) && w.paints() > 0, 3000)
    w.off()
    const v = t50.getView()
    // (The reload above took it back to the build's own version.)
    check('...paints the stealth screen, never advertising',
      [same(v.screen, renderBootScreen(PANEL_26, { name: t50.name, fw: 'FW 0.50.0', pin: v.pin, stealth: true })), w.advertised(), v.stealth], [true, 0, true])
    check('...the random PIN counts as shown (enforced), to change; no NFC boot link written',
      [v.enforced, v.mustChange, v.nfcUrl, v.nfcBootLink], [true, true, nfc, false])
    t50.seedPin('505050')
    // A picture over the stealth screen: five presses off over that paint
    // nothing (over the stealth screen they paint the setup screen: section 46).
    const w2 = watch(t50)
    await t50.tap(1)
    await until('...a press: the next picture', () => w2.paints() > 0 && idle(t50) && !t50.getView().paint, 3000)
    w2.off()
  }

  // Off: exactly a double press's wake.
  {
    const screen = t50.getView().screen
    const w = watch(t50)
    await t50.tap(5)
    await until('five taps again: stealth off', () => has(t50, '[BIRB][GAL] 5 taps: stealth off') && idle(t50), 3000)
    w.off()
    const at = Date.now()
    const v = t50.getView()
    check('...three green blinks, nothing repainted (the picture stays)', [w.lit(), w.paints(), same(v.screen, screen)], [[GREEN, GREEN, GREEN], 0, true])
    check('...advertising again at the fast interval for 60 s, with the wake\'s minute',
      [v.stealth, t50.advertising, t50.fastAdvertising, Math.abs((v.advFastUntil ?? 0) - (at + 60_000)) < 1500,
        Math.abs((v.wakeUntil ?? 0) - (at + 60_000)) < 1500], [false, true, true, true, true])
    await l50.attach(d50)
    await l50.unlock('505050')
    check('...and a phone connects', l50.getState().phase, 'ready')
    await l50.disconnect()
  }
  {
    // A patient connect (the page after its chooser) waiting on a tag in stealth gets in once it ends.
    await t50.tap(5)
    await until('stealth on again', () => t50.getView().stealth && idle(t50), 3000)
    const l = new OdLink()
    const p = l.attachPatiently(simBluetoothDevice(t50))
    await sleep(1600)
    check('a connect waiting on the tag in stealth: still trying', l.getState().phase, 'connecting')
    await t50.tap(5)
    await p
    check('...five presses, and it connects', [l.getState().phase, t50.getView().stealth], ['ready', false])
    await l.disconnect()
    // It got in during the green blinks: taps are dropped until they end.
    await until('...the phone gone and the LED done', () => t50.getView().phase === 'advertising' && idle(t50), 3000)
  }
  {
    // A rename's NFC rewrite still due when stealth starts waits for its end.
    const recalls = count(t50, /^\[BIRB\]\[GAL\] 3 taps: recalling the boot screen$/)
    await t50.tap(3)
    await until('the boot screen, and its NFC boot link', () => count(t50, /^\[BIRB\]\[GAL\] 3 taps: recalling the boot screen$/) === recalls + 1
      && t50.getView().nfcBootLink && idle(t50), 4000)
    await l50.attach(d50)
    await l50.unlock('505050')
    await l50.galleryInfo()
    await l50.galleryName('Den32')
    await t50.tap(5)
    await until('renamed, then stealth on: the phone is let go', () => l50.getState().phase === 'lost' && t50.getView().stealth && idle(t50), 3000)
    await sleep(500)
    check('...the NFC chip keeps the old boot link meanwhile', t50.getView().nfcUrl, bootUrl('BirBTag0B24D7'))
    await t50.tap(5)
    await until('...stealth off: the rename\'s rewrite runs', () => t50.getView().nfcUrl === bootUrl('Den32'), 3000)
  }
  {
    // New batteries end it.
    await t50.tap(5)
    await until('stealth on once more', () => t50.getView().stealth && idle(t50), 3000)
    t50.powerCycle()
    await until('new batteries', () => t50.getView().phase === 'advertising' && idle(t50))
    const v = t50.getView()
    check('...stealth off, advertising fast again, as after every boot',
      [v.stealth, t50.advertising, t50.fastAdvertising, v.log.includes('[OD] advertising as Den32 (fast for 60 s, then ~1 s while idle)')], [false, true, true, true])
    t50.flush()
    check('...and the save says so', store50.snap?.stealth, false)
  }
  // A double press's minute is dropped when stealth starts, running or
  // waiting for a phone to let go: the timed paints it held need not wait.
  const wakes50 = () => count(t50, /^\[BIRB\]\[GAL\] 2 taps: wake$/)
  const minutes50 = () => count(t50, /the double press's minute$/)
  {
    const n = wakes50()
    await t50.tap(2)
    await until('a double press: its minute runs', () => wakes50() === n + 1 && t50.getView().wakeUntil !== null && idle(t50), 3000)
    await t50.tap(5)
    await until('...then five taps: stealth on', () => t50.getView().stealth && idle(t50), 3000)
    const v = t50.getView()
    check('...the running minute is dropped, and its fast interval', [v.wakeUntil, v.wakeDue, v.advFastUntil, t50.advertising], [null, false, null, false])
    await t50.tap(5)
    await until('...five more: off', () => !t50.getView().stealth && idle(t50), 3000)
  }
  {
    await l50.attach(d50)
    await l50.unlock('505050')
    const n = wakes50(), m = minutes50()
    await t50.tap(2)                         // an unlock moments ago: the link is kept, the minute waits for it
    await until('a double press with a busy phone connected: its minute waits for the close',
      () => wakes50() === n + 1 && t50.getView().wakeDue && t50.getView().phase === 'connected' && idle(t50), 3000)
    await t50.tap(5)
    await until('...then five taps: stealth on, the phone let go',
      () => l50.getState().phase === 'lost' && t50.getView().phase === 'advertising' && t50.getView().stealth && idle(t50), 3000)
    await sleep(200)
    const v = t50.getView()
    check('...the waiting minute is dropped: none starts at the close, nothing fast',
      [v.wakeDue, v.wakeUntil, v.advFastUntil, minutes50() - m, t50.advertising], [false, null, null, 0, false])
    await t50.tap(5)
    await until('...five more: off', () => !t50.getView().stealth && idle(t50), 3000)
  }
  {
    // A timed paint the minute held runs as soon as stealth drops the minute
    // (a tag minute of 100 ms here: an auto-cycle step every 2 s, the minute 60 s).
    t50.setSettings({ liveMinuteMs: 100 })
    const cur = t50.getView().cur
    const n = wakes50()
    const t0 = Date.now()
    t50.seedCycle(20)
    await t50.tap(2)
    await until('a double press: its minute', () => wakes50() === n + 1 && idle(t50), 3000)
    const end = t50.getView().wakeUntil ?? 0
    await sleep(Math.max(0, t0 + 2600 - Date.now()))   // the step fell due at 2 s
    check('an auto-cycle step due in the minute waits for it', [t50.getView().cur, t50.getView().cycleRepainting], [cur, false])
    const w = watch(t50)
    await t50.tap(5)
    await until('...five taps: stealth on, and the held step runs at once', () => t50.getView().cur !== cur, 4000)
    check('...well before the minute would have ended', end - Date.now() > 50_000, true)
    t50.seedCycle(0)
    await until('...its paint done', () => idle(t50) && !t50.getView().cycleRepainting, 3000)
    w.off()
    check('...without advertising or pausing anything', [w.advertised(), w.paused(), t50.getView().stealth], [0, 0, true])
  }
  {
    // Live text keeps its timed refresh in stealth: the tag clock runs on.
    const layout = encodeLayout({ rot: 1, periodMin: 1, boxes: [{ x: 10, y: 10, w: 300, scale: 4, ink: 0, fill: 1, align: 0, tpl: '{tempC}°C' }] })
    t50.seedSlot(2, frame(53), '', layout)
    for (let i = 0; i < 3 && t50.getView().cur !== 2; i++) {
      const c = t50.getView().cur
      await t50.tap(1)
      await until('a tap in stealth shows the next slot', () => t50.getView().cur !== c && idle(t50), 4000)
    }
    check('a live slot on screen, in stealth', [t50.getView().cur, t50.getView().stealth], [2, true])
    const ran = () => t50.getView().liveStats.repaints + t50.getView().liveStats.skips
    const w = watch(t50)
    const r0 = ran()
    await until('...its timed refresh runs every tag minute', () => ran() >= r0 + 2, 3000)
    // Back to real tag minutes: the next refresh re-arms a minute on, so
    // nothing repaints under the taps below.
    t50.setSettings({ liveMinuteMs: 60_000 })
    await sleep(300)
    await until('...its pass done', () => idle(t50) && !t50.getView().liveRepainting, 3000)
    w.off()
    check('...without advertising or pausing anything', [w.advertised(), w.paused(), t50.advertising], [0, 0, false])
    await t50.tap(5)
    await until('...five taps: off', () => !t50.getView().stealth && idle(t50), 3000)
  }
  {
    // BURAM word 27 outlasts a warm reset (the reset pin), not new batteries.
    await t50.tap(5)
    await until('stealth on', () => t50.getView().stealth && idle(t50), 3000)
    const ads = count(t50, /^\[OD\] advertising as /), quiet = count(t50, /^\[BIRB\] stealth: not advertising$/)
    t50.softReset()
    await until('a warm reset', () => t50.getView().phase === 'advertising' && idle(t50)
      && count(t50, /^\[BIRB\] stealth: not advertising$/) === quiet + 1, 3000)
    check('...in stealth again, never advertising',
      [t50.getView().stealth, t50.advertising, count(t50, /^\[OD\] advertising as /) - ads], [true, false, 0])
    t50.powerCycle()
    await until('...new batteries end it', () => t50.getView().phase === 'advertising' && idle(t50) && !t50.getView().stealth, 3000)
    check('...advertising again', t50.advertising, true)
  }
  t50.dispose()
  Object.assign(LINK_TIMING, timing)
}

console.log('\n29. An easier pace -- taps up to 700 ms apart, then 1100 ms after the third')
{
  const has = (t: SimTag, line: string) => t.getView().log.includes(line)
  const count = (t: SimTag, re: RegExp) => t.getView().log.filter((l) => re.test(l)).length
  const idle = (t: SimTag) => !t.getView().busy && !t.getView().inputBlocked
  const toggles = (t: SimTag) => count(t, /^\[BIRB\]\[GAL\] 5 taps: stealth (on|off)$/)
  const recalls = (t: SimTag) => count(t, /^\[BIRB\]\[GAL\] 3 taps: recalling the boot screen$/)
  const t60 = new SimTag(new MemStore(), { uid: 0x033060, settings: { refreshMs: 150, timeScale: 0.05, capMs: 600_000 } })
  await until('tag boots (the stock sim build)', () => t60.getView().phase === 'advertising' && idle(t60))
  t60.seedPin('606060')
  t60.seedSlot(0, frame(61))
  t60.seedSlot(1, frame(62))
  t60.seedSlot(2, frame(63))
  // Every press's release time, so each check can say the pace it really pressed at.
  const releases: number[] = []
  const edge = t60.buttonEdge.bind(t60)
  t60.buttonEdge = (pressed: boolean) => { if (!pressed) releases.push(performance.now()); edge(pressed) }
  /** tap() at `gaps`, checking it pressed at that pace (within 40 ms). Resolves at the last release. */
  const paced = async (times: number, gaps: number[], label: string) => {
    const from = releases.length
    await t60.tap(times, gaps)
    const got = releases.slice(from).map((r, i, a) => (i ? Math.round(r - a[i - 1]) : 0)).slice(1)
    check(`${label}: pressed at ${gaps.join(', ')} ms release to release (${got.join(', ')})`,
      got.length === gaps.length && got.every((g, i) => Math.abs(g - gaps[i]) <= 40), true)
    return performance.now()
  }
  /** How long after `from` a log line matching `re` first shows (polled). */
  const settledAfter = async (from: number, re: RegExp, label: string, ms = 4000) => {
    const n = count(t60, re)
    await until(label, () => count(t60, re) > n, ms)
    return performance.now() - from
  }

  check('0.33 counts a person\'s pace: the panel\'s x2, x3 and x5',
    [t60.humanPace(2), t60.humanPace(3), t60.humanPace(5)], [[300], [300, 300], [500, 500, 850, 850]])

  {
    // One tap: the next slot, once 700 ms have passed with the button up.
    const cur = t60.getView().cur
    let lit = 0
    const off = t60.subscribe(() => { if (!lit && t60.getView().led) lit = performance.now() })
    await t60.tap(1)
    const up = performance.now()
    await sleep(550)
    check('a single tap at 550 ms: not settled yet (0.32 would have been at 450)', [t60.getView().cur, lit, idle(t60)], [cur, 0, true])
    await until('...then the next slot', () => t60.getView().cur !== cur && t60.getView().cur !== 0xff && idle(t60), 4000)
    off()
    check(`...settled ~700 ms after its release: the blue ack lit at ${Math.round(lit - up)} ms`, lit - up >= 690 && lit - up < 1300, true)
  }
  {
    // Two taps at an unhurried 600 ms: still a double press, not two single ones.
    const cur = t60.getView().cur
    const up = await paced(2, [600], 'a double press at 600 ms')
    const after = await settledAfter(up, /^\[BIRB\]\[GAL\] 2 taps: wake$/, '...the wake')
    await until('...its LED done', () => idle(t60), 3000)
    check('...settled 700 ms after the last release; nothing shown', [after >= 690 && after < 1300, t60.getView().cur], [true, cur])
  }
  {
    // Three taps at 650 ms: still the boot screen, settled 1100 ms after the last.
    const n = recalls(t60)
    const up = await paced(3, [650, 650], 'three taps at 650 ms')
    await sleep(850)
    check('...at 850 ms not settled yet (three taps wait 1100 ms)', [recalls(t60), idle(t60)], [n, true])
    const after = await settledAfter(up, /^\[BIRB\]\[GAL\] 3 taps: recalling the boot screen$/, '...then the boot screen')
    await until('...its paint done', () => t60.getView().cur === 0xff && idle(t60), 4000)
    check('...settled ~1100 ms after the last release', after >= 1090 && after < 1700, true)
  }
  {
    const screen = t60.getView().screen
    const n = toggles(t60)
    const up = await paced(5, [650, 650, 650, 650], 'five taps ~650 ms apart')
    const after = await settledAfter(up, /^\[BIRB\]\[GAL\] 5 taps: stealth on$/, '...stealth on')
    await until('...its LED done', () => idle(t60), 3000)
    check('...one gesture: one toggle, settled ~1100 ms after the last release, nothing repainted',
      [toggles(t60) - n, after >= 1090 && after < 1700, t60.getView().stealth, same(t60.getView().screen, screen)], [1, true, true, true])
  }
  {
    const n = toggles(t60)
    await paced(5, [650, 650, 1000, 1000], 'five taps, ~1 s apart after the third')
    await until('...stealth off', () => has(t60, '[BIRB][GAL] 5 taps: stealth off') && idle(t60), 4000)
    check('...one gesture, one toggle', [toggles(t60) - n, t60.getView().stealth, t60.advertising], [1, false, true])
  }
  {
    // The last presses held longer: 1.25 s release to release, but each press
    // starts 850 ms after the last release, inside the 1.1 s gap, which is
    // measured to the next PRESS, so the hold can't drop the three taps before.
    const n = toggles(t60), w2 = count(t60, /^\[BIRB\]\[GAL\] 2 taps/)
    const from = releases.length
    await t60.tap(5, [650, 650, 1250, 1250], 400)
    const got = releases.slice(from).map((r, i, a) => (i ? Math.round(r - a[i - 1]) : 0)).slice(1)
    check(`five taps held 400 ms, the last two 1.25 s apart release to release (${got.join(', ')})`,
      got.length === 4 && Math.abs(got[3] - 1250) <= 40, true)
    await until('...stealth on: judged at each press, not its release', () => t60.getView().stealth && idle(t60), 4000)
    check('...one gesture, one toggle, no wake from the last two', [toggles(t60) - n, count(t60, /^\[BIRB\]\[GAL\] 2 taps/) - w2], [1, 0])
    await t60.humanTap(5)
    await until('...and the panel\'s x5 turns it off again', () => !t60.getView().stealth && toggles(t60) === n + 2 && idle(t60), 4000)
  }
  {
    const n = toggles(t60), b = recalls(t60)
    await paced(5, [300, 300, 1000, 1000], 'three brisk taps, then two ~1 s apart')
    await until('...stealth on: three taps in, the fourth may come 1.1 s later', () => t60.getView().stealth && idle(t60), 4000)
    check('...one toggle, and no boot screen on the way', [toggles(t60) - n, recalls(t60) - b], [1, 0])
    await t60.humanTap(5)
    await until("the panel's x5, at an easy count: stealth off", () => !t60.getView().stealth && toggles(t60) === n + 2 && idle(t60), 4000)
  }
  {
    // The deep-sleep wake's window follows the short gap: an unhurried double
    // press is all wake. (Section 25 has the quick one.)
    const r = await raw(t60, [[0x00, 0x79, ...Array.from(new TextEncoder().encode('606060'))], [0x00, 0x53]])
    check('deep sleep (0.33)', [hexs(r[1]), t60.getView().phase], ['00 53', 'asleep'])
    const cur = t60.getView().cur, screen = t60.getView().screen
    const gal = count(t60, /^\[BIRB\]\[GAL\] /), woke = count(t60, /^\[OD\] woken from deep sleep: that press is the wake$/)
    await t60.tap(2, 650)
    await sleep(1500)
    check('...woken by an unhurried double press: awake, nothing shown, no gesture at all',
      [t60.getView().phase, t60.getView().cur, same(t60.getView().screen, screen), idle(t60),
        count(t60, /^\[BIRB\]\[GAL\] /) - gal, count(t60, /^\[OD\] woken from deep sleep: that press is the wake$/) - woke],
      ['advertising', cur, true, true, 0, 1])
  }

  t60.dispose()
}

console.log('\n30. The 2.9" screen (168 x 384) -- the same board, its raster in INFO, a 16,128 B frame')
{
  const idle = (t: SimTag) => !t.getView().busy && !t.getView().inputBlocked
  const store70 = new MemStore()
  const t70 = new SimTag(store70, { uid: 0x029384, settings: { refreshMs: 120, timeScale: 0.05, capMs: 600_000 } })
  await until('tag boots on the 2.6" screen', () => t70.getView().phase === 'advertising' && idle(t70))
  t70.seedPin('290290')
  t70.seedSlot(3, frame(70), 'https://example.com/small')
  check('a 2.6" tag to start with', [t70.getView().panel.key, t70.getView().screen.length, t70.getView().used[3]], ['2.6', 16_560, true])
  // Fit the bigger screen: its config as the toolbox writes it, new batteries.
  t70.setScreen('2.9')
  await until('...fitted the 2.9" and booted again', () => t70.getView().phase === 'advertising' && idle(t70), 6000)
  {
    const v = t70.getView()
    check('the glass is the 2.9": 16,128 B', [v.panel.key, v.panel.nativeWidth, v.panel.nativeHeight, v.screen.length], ['2.9', 168, 384, 16_128])
    check("the owner's PIN kept (0.31), and new batteries paint the boot screen on the new glass (0.41)",
      [v.pin, v.mustChange, same(v.screen, renderBootScreen(PANEL_29, { name: t70.name, fw: `FW ${v.fw.split(' ')[0]}`, pin: '290290' }))], ['290290', false, true])
    check('the 2.6" slot reads as empty (its header says 184 x 360), still in flash', v.used, new Array(12).fill(false))
  }
  const l70 = new OdLink()
  await l70.attach(simBluetoothDevice(t70))
  await l70.unlock('290290')
  const i70 = await l70.galleryInfo()
  check('INFO rev 9: 168 x 384, inks as drawn, 16,128 B frames, 20 KiB slots',
        [i70.rev, i70.panelWidth, i70.panelHeight, i70.panelSwapsRedYellow, i70.frameBytes, i70.strideKb, i70.slotCount],
        [9, 168, 384, false, 16_128, 20, 12])
  check('...which the page takes for the 2.9" panel', panelOfInfo(i70)?.key, '2.9')
  {
    const cfg = parseConfig((await l70.readConfig())!)
    check("the config says so too: panel 0x1E, 168 x 384", [cfg.display?.panelId, cfg.display?.widthPx, cfg.display?.heightPx], [0x1e, 168, 384])
    check('...byte for byte the sample one for the 2.9"', same((await l70.readConfig())!, sampleConfigBlob(PANEL_29)), true)
  }
  // A picture for it: the four inks in bands, packed for the 2.9", portrait.
  const W9 = PANEL_29.nativeWidth, H9 = PANEL_29.nativeHeight
  const PAL = [{ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 }, { r: 255, g: 255, b: 0 }, { r: 255, g: 0, b: 0 }]
  const bands = packPanelNative(Uint8Array.from({ length: W9 * H9 }, (_, i) => Math.floor(i / W9 / (H9 / 4))), PAL, 'portrait', PANEL_29)
  await rejects('a 2.6" frame is refused before anything is sent', l70.pushFrame(frame(71)), /for the 2\.6-inch screen, but this tag has the 2\.9-inch one/)
  await rejects('...and for a slot too', l70.galleryStore(0, frame(71)), /for the 2\.6-inch screen, but this tag has the 2\.9-inch one/)
  {
    // A link that hasn't read INFO yet reads it first: never a guess.
    await l70.disconnect()
    await l70.attach(simBluetoothDevice(t70))
    await l70.unlock('290290')
    const before = t70.getView().screen.slice()
    await rejects('a new link, no INFO read: the push asks the tag first, and refuses', l70.pushFrame(frame(71)), /this tag has the 2\.9-inch one/)
    check('...nothing reached the glass', same(t70.getView().screen, before), true)
  }
  await l70.pushFrame(bands)
  check('a 2.9" frame straight to the screen', same(t70.getView().screen, bands), true)
  const live = encodeLayout({ rot: 0, periodMin: 0, boxes: [{ x: 0, y: H9 - 30, w: W9, scale: 3, ink: 3, fill: 1, align: 1, tpl: '{battV}V' }] })
  await l70.galleryStore(5, bands, 'https://example.com/big', live)
  await l70.galleryShow(5)
  await until('slot 5 shown', () => t70.getView().cur === 5 && idle(t70), 6000)
  {
    const s70 = t70.getSettings()
    const want = renderLive(bands, live, readingsNow(s70.tempC, s70.batteryMv), null, PANEL_29)
    check('stored and shown with its live text, drawn on the 2.9" raster', same(t70.getView().screen, want), true)
    check('...the text at the bottom of the 384-row screen, in red',
          unpackPanelNative(t70.getView().screen, 'portrait', PANEL_29).subarray((H9 - 30) * W9, H9 * W9).some((k) => k === 3), true)
  }
  await l70.disconnect()
  // Back to the 2.6" screen and to the 2.9" again: each size's slots come back with it.
  t70.setScreen('2.6')
  await until('...the 2.6" again', () => t70.getView().phase === 'advertising' && idle(t70), 6000)
  check('the 2.6" slot is back, the 2.9" one reads empty', [t70.getView().used[3], t70.getView().used[5], t70.getView().panel.key], [true, false, '2.6'])
  t70.setScreen('2.9')
  await until('...and the 2.9" once more', () => t70.getView().phase === 'advertising' && idle(t70), 6000)
  check('the 2.9" slot is back, the 2.6" one reads empty', [t70.getView().used[3], t70.getView().used[5]], [false, true])
  t70.dispose()
}

console.log('\n31. Home Assistant -- a key it signs in with, its pictures kept in slot 12; off clears both')
{
  const idle = (t: SimTag) => !t.getView().busy && !t.getView().inputBlocked
  const t80 = new SimTag(new MemStore(), { uid: 0x0a0035, settings: { refreshMs: 120, timeScale: 0.05, capMs: 600_000 } })
  await until('tag boots', () => t80.getView().phase === 'advertising' && idle(t80))
  t80.seedPin('353535')
  t80.seedSlot(0, frame(80))
  const l80 = new OdLink()
  await l80.attach(simBluetoothDevice(t80))
  await l80.unlock('353535')
  const i0 = await l80.galleryInfo()
  check('INFO rev 9: can let Home Assistant in, off, its slot 12 (index 11)', [i0.rev, i0.canHomeAssistant, i0.homeAssistant, i0.haSlot], [9, true, false, 11])
  check('read while off: off, no key', await l80.galleryHomeAssistant(), { on: false, slot: 11, key: null, button: null })
  check("Home Assistant can't send while access is off", await t80.haPush(frame(81)), 'Home Assistant access is off')
  const on = await l80.galleryHomeAssistant(true)
  check('on: the tag makes a key, 32 hex digits', [on.on, on.slot, /^[0-9a-f]{32}$/.test(on.key ?? '')], [true, 11, true])
  check('on again keeps it, and reading shows it', [(await l80.galleryHomeAssistant(true)).key, (await l80.galleryHomeAssistant()).key], [on.key, on.key])
  check('INFO says so (flags bit7)', (await l80.galleryInfo()).homeAssistant, true)
  check("while this page is connected Home Assistant can't get in (one connection at a time)",
        await t80.haPush(frame(81)), 'the tag has a connection: Home Assistant waits for it to close')
  await l80.disconnect()
  {
    const r = await raw(t80, [[0x00, 0x40], [0x00, 0x70], [0x00, 0x73, 0x21], [0x00, 0x74], [0x00, 0x78, 0x00], [0x00, 0x0f]])
    check("a link that hasn't unlocked: Home Assistant's commands are asked for its key, the rest for the PIN",
          r.map(hexs), ['00 40 fe', '00 70 fe', '00 73 fe', 'ff 74 a1', 'ff 78 a1', 'ff 0f a1'])
  }
  check('Home Assistant sends a picture', await t80.haPush(frame(81)), null)
  {
    const v = t80.getView()
    check('...on the glass, kept in slot 12, now the slot on screen', [same(v.screen, frame(81)), v.used[11], v.cur], [true, true, 11])
  }
  await t80.tap(1)
  await until('the button goes on from it: slot 1 next', () => t80.getView().cur === 0 && idle(t80), 6000)
  await t80.tap(1)
  await until('...and round to slot 12 again, Home Assistant\'s picture', () => t80.getView().cur === 11 && idle(t80), 6000)
  check('...as it was kept', same(t80.getView().screen, frame(81)), true)
  await rejects('a locked config read on the page still says "locked"', (async () => {
    const l = new OdLink(); await l.attach(simBluetoothDevice(t80)); try { await l.readConfig() } finally { await l.disconnect() }
  })(), /locked — enter the 6-digit PIN/)
  const l81 = new OdLink()
  await l81.attach(simBluetoothDevice(t80))
  await l81.unlock('353535')
  {
    const list = await l81.galleryList(12)
    check('the page sees it: slot 12 used, the picture\'s CRC', [list[11].used, list[11].crc32], [true, crc32(frame(81))])
  }
  const off = await l81.galleryHomeAssistant(false)
  check('off: no key, slot 12 erased, INFO says off, not on screen any more',
        [off, (await l81.galleryList(12))[11].used, (await l81.galleryInfo()).homeAssistant, t80.getView().cur],
        [{ on: false, slot: 11, key: null, button: null }, false, false, 0xff])
  check('slot 1 is untouched', (await l81.galleryList(12))[0].used, true)
  const again = await l81.galleryHomeAssistant(true)
  check('on again: a new key', [again.on, again.key !== on.key], [true, true])
  await l81.disconnect()
  // Factory reset forgets the key too (birb_prefs_forget).
  const l82 = new OdLink()
  await l82.attach(simBluetoothDevice(t80))
  await l82.unlock('353535')
  await l82.factoryReset()
  await until('factory reset: the tag restarts', () => t80.getView().phase === 'advertising' && idle(t80), 8000)
  check('...with Home Assistant access off and every slot empty', [t80.getView().ha, t80.getView().used.some(Boolean)], [false, false])
  t80.dispose()
}

console.log('\n32. The button for Home Assistant -- a single press is its, the picture stays')
{
  const idle = (t: SimTag) => !t.getView().busy && !t.getView().inputBlocked
  const has = (t: SimTag, line: string) => t.getView().log.includes(line)
  const pin = Array.from(new TextEncoder().encode('363636'))
  const s90 = new MemStore()
  const t90 = new SimTag(s90, { uid: 0x0a0036, settings: { refreshMs: 120, timeScale: 0.05, capMs: 600_000 } })
  /** How many single presses the tag has settled as Home Assistant's. */
  const haTaps = () => t90.getView().log.filter((l) => l === "[BIRB][GAL] 1 tap: Home Assistant's").length
  await until('tag boots', () => t90.getView().phase === 'advertising' && idle(t90))
  t90.seedPin('363636')
  t90.seedSlot(0, frame(90))
  t90.seedSlot(1, frame(91))
  const l90 = new OdLink()
  await l90.attach(simBluetoothDevice(t90))
  await l90.unlock('363636')
  check('INFO rev 9', (await l90.galleryInfo()).rev, 9)
  const on = await l90.galleryHomeAssistant(true)
  check('on: the reply carries the options -- the button is not its yet', [on.on, on.button], [true, false])
  const mine = await l90.galleryHomeAssistant(true, true)
  check('give it the button: same key, the option set', [mine.key, mine.button], [on.key, true])
  check('...read back', (await l90.galleryHomeAssistant()).button, true)
  check('...a plain "on" keeps it', (await l90.galleryHomeAssistant(true)).button, true)
  check('the sim shows it', [t90.getView().ha, t90.getView().haButton], [true, true])
  await l90.disconnect()
  {
    const r = await raw(t90, [[0x00, 0x79, ...pin], [0x00, 0x78, 0x0e, 0x01, 0x02], [0x00, 0x78, 0x0e, 0x00, 0x01], [0x00, 0x78, 0x0e, 0x01, 0x01, 0x00]])
    check('unknown option bits, options after "off", or a longer request: refused (E_VALUE), nothing changed',
          r.slice(1).map(hexs), ['ff 78 0b 0e', 'ff 78 0b 0e', 'ff 78 0b 0e'])
    check('...still on, the button still its', [t90.getView().ha, t90.getView().haButton], [true, true])
  }
  await until('the raw link let go', () => t90.getView().phase === 'advertising' && idle(t90), 4000)
  const cur0 = t90.getView().cur
  const heard0 = t90.getView().haHeard
  {
    const seq: (string | null)[] = []
    let paints = 0
    const off = t90.subscribe(() => { const v = t90.getView(); if (seq[seq.length - 1] !== v.led) seq.push(v.led); if (v.paint) paints++ })
    await t90.tap(1)
    await until('a single press settles', () => has(t90, "[BIRB][GAL] 1 tap: Home Assistant's") && idle(t90), 4000)
    off()
    check("a single press is Home Assistant's: the picture stays, nothing painted", [t90.getView().cur, paints], [cur0, 0])
    check('...and no LED (a blink would hold the main loop)', seq.filter((c) => c !== null), [])
    check('...and Home Assistant heard it', t90.getView().haHeard, heard0 + 1)
  }
  await t90.tap(2)
  await until('a double press still wakes', () => has(t90, '[BIRB][GAL] 2 taps: wake') && idle(t90), 4000)
  check('...Home Assistant heard both presses', t90.getView().haHeard, heard0 + 3)
  await t90.tap(1, 900, 1800)
  await until('a hold still goes to the first slot', () => t90.getView().cur === 0 && idle(t90), 6000)
  // Stealth: nothing can hear the press, so it changes the picture as ever.
  await t90.tap(5, 650)
  await until('five presses: stealth on', () => t90.getView().stealth && idle(t90), 6000)
  const heard1 = t90.getView().haHeard
  await t90.tap(1)
  await until('in stealth a single press is the next slot again', () => t90.getView().cur === 1 && idle(t90), 6000)
  check('...and Home Assistant heard nothing', t90.getView().haHeard, heard1)
  await t90.tap(5, 650)
  await until('five more: stealth off', () => !t90.getView().stealth && idle(t90), 6000)
  // While a page is connected the tag doesn't advertise: Home Assistant hears
  // nothing, and the press is still its.
  const l91 = new OdLink()
  await l91.attach(simBluetoothDevice(t90))
  await l91.unlock('363636')
  const heard2 = t90.getView().haHeard
  const cur2 = t90.getView().cur
  const taps2 = haTaps()
  await t90.tap(1)
  await until("connected: the single press settles, still Home Assistant's", () => haTaps() === taps2 + 1 && idle(t90), 4000)
  check('...not a slot change, and Home Assistant heard nothing', [t90.getView().cur, t90.getView().haHeard], [cur2, heard2])
  check('take it back: a single press changes the picture again', (await l91.galleryHomeAssistant(true, false)).button, false)
  await l91.galleryHomeAssistant(true, true)
  const off = await l91.galleryHomeAssistant(false)
  check('off: the key goes, and its options', off, { on: false, slot: 11, key: null, button: null })
  await until('...saved: the key and the options object both deleted', () => s90.snap?.ha === null && (s90.snap?.haOpts ?? null) === null, 2000)
  check('on again: a new key, the button not its', (await l91.galleryHomeAssistant(true)).button, false)
  await l91.galleryHomeAssistant(true, true)
  await l91.disconnect()
  const l93 = new OdLink()
  await l93.attach(simBluetoothDevice(t90))
  await l93.unlock('363636')
  await l93.galleryHomeAssistant(true, true)
  await l93.factoryReset()
  await until('factory reset: the tag restarts', () => t90.getView().phase === 'advertising' && idle(t90), 8000)
  check('...access off, the options gone with it', [t90.getView().ha, t90.getView().haButton], [false, false])
  await until('...saved: the key and the options object both deleted', () => s90.snap?.ha === null && (s90.snap?.haOpts ?? null) === null, 2000)
  t90.dispose()
}

console.log('\n33. A slot shown from Slots: the app learns when the repaint is over (awaitPaint)')
{
  const idle = (t: SimTag) => !t.getView().busy && !t.getView().inputBlocked
  const t33 = new SimTag(new MemStore(), { uid: 0x0a0033, settings: { refreshMs: 2500, timeScale: 0.05, capMs: 600_000 } })
  await until('tag boots', () => t33.getView().phase === 'advertising' && idle(t33))
  t33.seedPin('333333')
  t33.seedSlot(0, frame(33))
  t33.seedSlot(1, frame(34))
  const l33 = new OdLink()
  await l33.attach(simBluetoothDevice(t33))
  await l33.unlock('333333')
  let paintEnded = 0
  const off = t33.subscribe(() => { if (!paintEnded && t33.getView().paint === null && same(t33.getView().screen, frame(34))) paintEnded = Date.now() })
  await l33.galleryShow(1)
  const done = await l33.awaitPaint(20_000)
  const at = Date.now()
  off()
  check('awaitPaint says done', done, true)
  check('...only once the repaint is over, and soon after it', [paintEnded > 0, paintEnded <= at, at - paintEnded < 2_500], [true, true, true])
  check('...the slot on the glass', same(t33.getView().screen, frame(34)), true)
  await l33.disconnect()
  check('no link: not done (the caller keeps its own timeout)', await l33.awaitPaint(2_000), false)
  t33.dispose()
}

console.log('\n34. Met -- tags that meet, their certificates and signatures checked for real')
{
  const idle = (t: SimTag) => !t.getView().busy && !t.getView().inputBlocked
  const logged = (t: SimTag, name: string) => t.metLogEntries().filter((e) => e.name === name).length
  const refused = (t: SimTag, name: string, what: 'signature' | 'certificate') =>
    t.getView().log.filter((l) => l.startsWith(`[BIRB][MET] ${name} (`) && l.includes(`its ${what} doesn't check out -- not logged`)).length
  const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  const addrText = (a: Uint8Array) => Array.from(a).reverse().map((x) => x.toString(16).toUpperCase().padStart(2, '0')).join(':')
  const pinOf = (p: string) => Array.from(new TextEncoder().encode(p))
  // A test issuer, and another that isn't the one built in. Met's minutes and
  // hours run at timeScale: at T an hour is 6 s, 5 minutes 0.5 s, a double
  // press's 30 s listen 50 ms.
  const issuer = await makeSimIssuer()
  const other = await makeSimIssuer()
  const T = 1 / 600
  const settings = { refreshMs: 60, timeScale: T, capMs: 600_000 }
  const s34 = new MemStore()
  const opts34 = { uid: 0x0a0038, issuer: issuer.pub, settings }
  let t34 = new SimTag(s34, opts34)
  await until('tag boots', () => t34.getView().phase === 'advertising' && idle(t34))
  t34.seedPin('383838')
  const d34 = simBluetoothDevice(t34)
  const l34 = new OdLink()
  const il34 = issuerLink(l34)                           // the issuer's MET_KEY requests over it
  const connect = async () => { await l34.attach(d34); await l34.unlock('383838') }
  await connect()
  const i0 = await l34.galleryInfo()
  check('INFO rev 9: Met, an issuer built in, not certified, off, a log, nothing logged yet',
        [i0.rev, i0.canMet, i0.metIssuer, i0.metCertified, i0.metOn, i0.metSending, i0.metLog, i0.metNextSeq], [9, true, true, false, false, false, true, 0])
  const m0 = await l34.metSettings()
  check('MET: the defaults; 33 units hold 1,221 of the largest entries; empty; no key; the clock unset',
        [m0.ver, m0.on, m0.every, m0.rssiMin, m0.remeetH, m0.message, m0.cap, m0.firstSeq, m0.nextSeq, m0.fp, m0.issuer, m0.certified, m0.logAvailable, m0.sending, m0.now],
        [3, false, 10, -75, 8, '', 1221, 0, 0, null, true, false, true, false, null])
  const k0 = await l34.metKey()
  check('MET_KEY: no key; its address as the stack holds it (the chip id first, least significant byte first)',
        [k0.state, k0.addrType, Array.from(k0.addr), k0.pub, k0.pending], ['none', 0, [0x38, 0x00, 0x0a, 0x14, 0x2e, 0x84], null, false])
  check('MSD: no Met bit while off', (await l34.readMsd()).met, false)
  await rejects('every 3 min: refused before it is sent', l34.metSettings({ ...m0, every: 3 }), /every 5 to 240 minutes/)
  await rejects('an emoji in the message: refused, saying which', l34.metSettings({ ...m0, message: 'hi 🐦' }), /“🐦” can't go in a message/)
  await l34.disconnect()
  {
    const r = await raw(t34, [[0x00, 0x79, ...pinOf('383838')],
      [0x00, 0x78, 0x0f, 1, 3, 0, 0xb5, 8, 0],                 // every 3 min
      [0x00, 0x78, 0x0f, 1, 10, 0, 0xe3, 8, 0],                // -29 dBm
      [0x00, 0x78, 0x0f, 1, 10, 0, 0xb5, 169, 0],              // 169 h
      [0x00, 0x78, 0x0f, 2, 10, 0, 0xb5, 8, 0],                // on = 2
      [0x00, 0x78, 0x0f, 1, 10, 0, 0xb5, 8, 2, 0x41, 0x7f],    // DEL in the message
      [0x00, 0x78, 0x0f, 1, 10, 0, 0xb5, 8, 3, 0x41],          // M says 3, 1 came
      [0x00, 0x78, 0x10, 0, 0, 0, 0, 50],                      // MET_READ max 50: raised to 108 (nothing logged yet)
      [0x00, 0x78, 0x10, 0, 0, 0],                             // MET_READ cut short
      [0x00, 0x78, 0x12],                                      // MET_KEY alone
      [0x00, 0x78, 0x12, 3],                                   // MET_KEY op 3
      [0x00, 0x78, 0x12, 2, ...new Array(63).fill(1)],         // a 63-byte certificate
      [0x00, 0x78, 0x12, 2, ...new Array(64).fill(1)],         // no new key waiting
      [0x00, 0x78, 0x11, 0]])                                  // MET_CLEAR with a byte after it
    check('raw: values out of range E_VALUE, wrong lengths E_LEN (MET_KEY: an unknown op E_VALUE), no key waiting E_SESSION', r.slice(1).map(hexs), [
      'ff 78 0b 0f', 'ff 78 0b 0f', 'ff 78 0b 0f', 'ff 78 0b 0f', 'ff 78 0b 0f', 'ff 78 06 0f', '00 78 10 00', 'ff 78 06 10',
      'ff 78 06 12', 'ff 78 0b 12', 'ff 78 06 12', 'ff 78 08 12', 'ff 78 06 11'])
    check('...nothing changed', [t34.getView().met?.on, t34.getView().met?.every, t34.getView().met?.pending], [false, 10, false])
  }
  await until('the raw link let go', () => t34.getView().phase === 'advertising' && idle(t34), 4000)
  await connect()
  await l34.timeSet(1_790_000_000, 60)
  const on = await l34.metSettings({ on: true, every: 0, rssiMin: -75, remeetH: 1, message: 'Hello from the sim' })
  check('on: only after a double press, -75 dBm, 1 h, a message; its clock in the reply',
        [on.on, on.every, on.rssiMin, on.remeetH, on.message, (on.now ?? 0) >= 1_790_000_000], [true, 0, -75, 1, 'Hello from the sim', true])
  check('INFO: on', (await l34.galleryInfo()).metOn, true)

  // Its key: made on the tag, certified by the issuer, checked by the tag.
  const k1 = await il34.metNewKey()
  check('a new key: waiting, compressed; none in force yet', [k1.state, k1.pending, k1.pub?.length, k1.pub?.[0] === 2 || k1.pub?.[0] === 3], ['none', true, 33, true])
  await rejects("a certificate from another issuer: refused, in words", il34.metInstallCertificate(await other.sign(metCertMessage(k1.addrType, k1.addr, k1.pub!))),
                /isn't from the issuer key built into this tag's firmware/)
  await rejects('...one for another address: refused', il34.metInstallCertificate(await issuer.sign(metCertMessage(0, Uint8Array.of(1, 2, 3, 4, 5, 6), k1.pub!))),
                /refused the certificate/)
  const kw = await l34.metKey()
  check('...nothing changed: no key in force, the new one still waiting (its key is the one MET_KEY reports)',
        [kw.state, kw.pending, kw.pub && hex(kw.pub)], ['none', true, hex(k1.pub!)])
  const k2 = await il34.metInstallCertificate(await issuer.sign(metCertMessage(k1.addrType, k1.addr, k1.pub!)))
  check("the issuer's certificate: certified, the new key in force, none waiting", [k2.state, hex(k2.pub!), k2.pending], ['certified', hex(k1.pub!), false])
  const fp34 = hex(await metFingerprint(k1.pub!))
  const m1 = await l34.metSettings()
  check('MET: certified, and its fingerprint is SHA-256 of its key, 8 bytes', [m1.certified, m1.fp], [true, fp34])
  check('INFO and the advert (MSD bit3) say so too', [(await l34.galleryInfo()).metCertified, (await l34.readMsd()).met], [true, true])
  await rejects('a certificate with no new key waiting: refused, in words', il34.metInstallCertificate(await issuer.sign(metCertMessage(0, k1.addr, k1.pub!))),
                /no new key waiting/)
  const k3 = await il34.metNewKey()
  await l34.disconnect()
  t34.softReset()
  await until('a reset...', () => t34.getView().phase === 'advertising' && idle(t34) && t34.getView().met?.key === 'certified', 4000)
  await connect()
  await rejects('...loses a key waiting for its certificate', il34.metInstallCertificate(await issuer.sign(metCertMessage(0, k3.addr, k3.pub!))), /no new key waiting/)
  check('...and the one in force stays: certified, the same fingerprint', [(await l34.metKey()).state, (await l34.metSettings()).fp], ['certified', fp34])
  await l34.disconnect()

  // Meetings. A double press listens for 30 s (15 ms here) and checks what it heard.
  const robin = await simNeighbour(issuer, { name: 'Robin', message: 'Hi', rssi: -60 })
  const wren = await simNeighbour(issuer, { name: 'Wren', rssi: -55 })
  const fakeWren = simForgery(wren)                      // Wren's key, certificate and address; another message
  t34.metNearby(robin, 120_000)
  t34.metNearby(fakeWren, 120_000)
  await t34.tap(2)
  await until('a double press listens: Robin logged', () => logged(t34, 'Robin') === 1 && idle(t34), 4000)
  await until('...the fake refused: its signature', () => refused(t34, 'Wren', 'signature') === 1, 2000)
  check('...one entry; the fake never logged', [t34.getView().met?.entries, logged(t34, 'Wren')], [1, 0])
  check('...and it sends its advert now: a tag it has not met is near', t34.getView().met?.sending, true)
  // Another issuer's tag, and one too far away.
  t34.metNearby(await simNeighbour(other, { name: 'Jay-42', rssi: -50 }), 120_000)
  t34.metNearby(await simNeighbour(issuer, { name: 'Heron', rssi: -92 }), 120_000)
  await t34.tap(2)
  await until("a tag another issuer certified: its certificate refused", () => refused(t34, 'Jay-42', 'certificate') === 1 && idle(t34), 4000)
  check('...and one below -75 dBm is never checked or logged', [logged(t34, 'Heron'), refused(t34, 'Heron', 'certificate'), logged(t34, 'Jay-42')], [0, 0, 0])

  // Reading the log, and a sync that fetches only what's new.
  await connect()
  const st1 = await l34.metSettings()
  const all = await l34.metRead(0, st1.nextSeq)
  check('MET_READ: every entry, in order, each CRC checked', all.map((e) => [e.seq, e.name, e.message]), [[0, 'Robin', 'Hi']])
  check("...its fields: the tag's clock, the signal (at or above -75), the address, the fingerprint",
        [(all[0].time ?? 0) >= 1_790_000_000, all[0].rssi >= -75 && all[0].rssi <= -58, all[0].addr, all[0].fp, all[0].addrType],
        [true, true, addrText(robin.addr), hex(await metFingerprint(robin.pub)), 0])
  check('MET and INFO agree: first 0, next 1', [st1.firstSeq, st1.nextSeq, (await l34.galleryInfo()).metNextSeq], [0, 1, 1])
  let asked: number[] = []
  const reader = (since: number) => { asked.push(since); return l34.metRead(since) }
  const y1 = await syncMetLog(null, st1, reader)
  check("this browser's first copy: everything", [asked, y1.added, y1.log.nextSeq], [[0], 1, 1])
  await l34.disconnect()
  t34.metLeave()
  t34.metNearby(await simNeighbour(issuer, { name: 'Finch-7', message: 'Tweet', rssi: -58 }), 120_000)
  await t34.tap(2)
  await until('Finch-7 logged', () => logged(t34, 'Finch-7') === 1 && idle(t34), 4000)
  await connect()
  asked = []
  const y2 = await syncMetLog(y1.log, await l34.metSettings(), reader)
  check('the next sync asks from seq 0 (the newest it has: the same log?), and gets Finch-7 alone',
        [asked, y2.added, y2.log.gen, y2.log.entries.map((e) => e.name)], [[0], 1, 0, ['Robin', 'Finch-7']])
  asked = []
  const y3 = await syncMetLog(y2.log, await l34.metSettings(), reader)
  check('nothing new: only that one entry read back', [asked, y3.added], [[1], 0])

  // Timed listens (every 5 min: 0.5 s here), never while a link is open.
  await l34.metSettings({ ...(await l34.metSettings()), every: 5 })
  t34.metLeave()
  t34.metNearby(await simNeighbour(issuer, { name: 'Kite', rssi: -50 }), 120_000)
  await sleep(1200)
  check('connected: no listen, however long', [logged(t34, 'Kite'), t34.getView().met?.held], [0, true])
  await l34.disconnect()
  await until('the link closes: the listen that waited runs, Kite logged', () => logged(t34, 'Kite') === 1, 3000)
  await sleep(1600)
  check('...the listens after it (every 0.5 s) log it no more', logged(t34, 'Kite'), 1)
  t34.metLeave()
  await until('nobody near: it stops sending after 2 quiet listens', () => t34.getView().met?.sending === false, 3000)

  // A page reload is not a reset: Met is worked out again from what it kept.
  const before = t34.getView().met!
  t34.flush()
  t34.dispose()
  t34 = new SimTag(s34, opts34)
  await until('after a reload: certified again, the log and settings kept', () => t34.getView().met?.key === 'certified' && idle(t34), 4000)
  check('...the same', [t34.getView().met?.entries, t34.getView().met?.nextSeq, t34.getView().met?.every, t34.getView().met?.message],
        [before.entries, before.nextSeq, 5, 'Hello from the sim'])
  const d34b = simBluetoothDevice(t34)
  const l34b = new OdLink()
  await l34b.attach(d34b)
  await l34b.unlock('383838')
  const n0 = (await l34b.metSettings()).nextSeq
  await l34b.metClear()
  const mc = await l34b.metSettings()
  check('MET_CLEAR: nothing left, seq goes on; settings and key stay', [mc.firstSeq, mc.nextSeq, mc.certified, mc.on, (await l34b.metRead(0)).length], [n0, n0, true, true, 0])
  t34.setSettings({ timeScale: 0.05 })                   // the wipe waits for its ack to go (300 ms, before timeScale)
  await l34b.factoryReset()
  await until('factory reset: the tag restarts', () => t34.getView().phase === 'advertising' && idle(t34), 8000)
  t34.seedPin('383838')
  await l34b.attach(d34b)
  await l34b.unlock('383838')
  const mf = await l34b.metSettings()
  check('factory reset: the settings back to the defaults, the log erased and started over at seq 0 (as the firmware); the key and certificate stay',
        [mf.on, mf.every, mf.remeetH, mf.message, mf.firstSeq, mf.nextSeq, mf.certified, mf.fp], [false, 10, 8, '', 0, 0, true, fp34])
  await l34b.disconnect()
  t34.dispose()

  // Two tags meet each other, and a tag without a certificate.
  const tA = new SimTag(new MemStore(), { uid: 0x0a003a, issuer: issuer.pub, settings })
  const tB = new SimTag(new MemStore(), { uid: 0x0a003b, issuer: issuer.pub, settings })
  await until('two tags boot', () => [tA, tB].every((t) => t.getView().phase === 'advertising' && idle(t)))
  for (const [t, msg] of [[tA, 'I am A'], [tB, '']] as const) {
    t.seedMet({ on: true, every: 0, remeetH: 1, message: msg })
    await t.seedMetCertificate(issuer)
  }
  const aHeard = await tA.metHeardAs(-57)
  check("tag A as tag B's radio hears it: its Met advert and bit", [aHeard?.metBit, aHeard?.advert?.length], [true, 166 + tA.name.length + 6])
  tB.metNearby(aHeard!, 60_000)
  tA.metNearby((await tB.metHeardAs(-57))!, 60_000)
  await Promise.all([tA.tap(2), tB.tap(2)])
  await until('double-pressed together, they log each other', () => logged(tA, tB.name) === 1 && logged(tB, tA.name) === 1, 4000)
  tA.seedPin('424242')
  const lA = new OdLink()
  await lA.attach(simBluetoothDevice(tA))
  await lA.unlock('424242')
  check('A still wants to send (B is near), but connected nothing goes out: INFO and MET say not sending',
        [tA.getView().met?.sending, (await lA.galleryInfo()).metSending, (await lA.metSettings()).sending], [true, false, false])
  tA.metNearby(await simNeighbour(issuer, { name: 'Kite', rssi: -55 }), 60_000)
  check('connected: a tag near is not met', logged(tA, 'Kite'), 0)
  await tA.demoMeetNow()
  check('...the demo meets it at once, still connected (sim/SimPanel)', [logged(tA, 'Kite'), tA.getView().phase], [1, 'connected'])
  await lA.disconnect()
  const tC = new SimTag(new MemStore(), { uid: 0x0a003c, issuer: issuer.pub, settings })
  await until('a third boots, with no key', () => tC.getView().phase === 'advertising' && idle(tC))
  tC.seedMet({ on: true, every: 5, remeetH: 1 })
  check("no key: nothing to send, and nobody logs it", [await tC.metHeardAs(), tC.getView().met?.key], [null, 'none'])
  tC.metNearby((await tA.metHeardAs(-60))!, 60_000)
  await until('...but it logs the certified tags it meets', () => logged(tC, tA.name) === 1, 4000)
  check('...without ever sending', tC.getView().met?.sending, false)
  for (const t of [tA, tB, tC]) t.dispose()

  // A small NOR: its log is 2 units; full, the oldest goes. Reads fit the link.
  const tS = new SimTag(new MemStore(), { uid: 0x0a003d, jedec: [0x85, 0x60, 0x12], issuer: issuer.pub, settings })
  await until('a tag with a 256 KiB NOR boots', () => tS.getView().phase === 'advertising' && idle(tS))
  tS.seedPin('393939')
  for (let i = 0; i < 120; i++) await tS.seedMetEntry({ name: `Tag-${String(i).padStart(3, '0')}`, message: 'x'.repeat(40), pub: robin.pub, addr: robin.addr }, -60, 1_790_000_000 + i)
  const lS = new OdLink()
  await lS.attach(simBluetoothDevice(tS))
  await lS.unlock('393939')
  const ss = await lS.metSettings()
  check('6 slots leave 2 units: 74 of the largest entries; full, the oldest unit went (51 of 79 B each)',
        [tS.slotCount, tS.getView().met?.units, ss.cap, ss.firstSeq, ss.nextSeq], [6, 2, 74, 51, 120])
  check("0.39: no room for the filter as well, so the whole area stays a log and it can't meet (MET bit5, INFO met_flags bit3)",
        [ss.cantMeet, (await lS.galleryInfo()).metCantMeet, tS.getView().met?.cantMeet], [true, true, true])
  const z = await syncMetLog(null, ss, (since) => lS.metRead(since, ss.nextSeq))
  check('a first sync gets the 69 kept, from the oldest', [z.added, z.log.entries[0].seq, z.log.nextSeq, z.missed], [69, 51, 120, 0])
  const late = await syncMetLog({ ...emptyMetLog(), nextSeq: 30, entries: [], syncedAt: 1 }, ss, (since) => lS.metRead(since))
  check('a copy that stopped at 30: 21 were gone before it could keep them', [late.missed, late.added], [21, 69])
  await lS.disconnect()
  {
    const read = (seq: number, max: number) => [0x00, 0x78, 0x10, seq & 0xff, seq >> 8, 0, 0, max]
    const r = await raw(tS, [[0x00, 0x79, ...pinOf('393939')], read(60, 232), read(60, 255), read(60, 108), read(60, 50), read(0, 232), read(120, 232)])
    check('MET_READ: whole entries in max bytes -- 232, 255 capped to 232, 108, 50 raised to 108; from before the oldest; none newer',
          r.slice(1).map((x) => x[3]), [2, 2, 1, 1, 2, 0])
    check('...every reply fits the link (4 + 232 bytes at most)', r.slice(1).every((x) => x.length <= 236), true)
    check('...asked from 0: the oldest kept (51)', parseMetRead(Uint8Array.from(r[5].slice(2))).map((e) => e.seq), [51, 52])
  }
  tS.dispose()
  // A NOR with no room after the slots: no log.
  const tN = new SimTag(new MemStore(), { uid: 0x0a003e, jedec: [0x85, 0x60, 0x11], issuer: issuer.pub, settings })
  await until('a tag with a 128 KiB NOR boots', () => tN.getView().phase === 'advertising' && idle(tN))
  tN.seedPin('404040')
  const lN = new OdLink()
  await lN.attach(simBluetoothDevice(tN))
  await lN.unlock('404040')
  const iN = await lN.galleryInfo()
  const mN = await lN.metSettings()
  check('no room for 2 units: no log (INFO and MET say so)', [iN.metLog, mN.logAvailable, mN.cap], [false, false, 0])
  check("...nor for the filter: it can't meet", [iN.metCantMeet, mN.cantMeet], [true, true])
  await rejects('...reading it: refused in words', lN.metRead(0), /has no Pass log/)
  await rejects('...clearing it too', lN.metClear(), /has no Pass log/)
  await lN.disconnect()
  await tN.seedMetCertificate(issuer)
  tN.seedMet({ on: true, every: 0 })
  tN.metNearby(await simNeighbour(issuer, { name: 'Tern', rssi: -50 }), 60_000)
  await tN.tap(2)
  await sleep(1500)
  check('...and certified, on, a tag near, a double press: no listen and no sending (nowhere to keep what it hears)',
        [tN.getView().met?.key, tN.getView().met?.last, tN.getView().met?.sending], ['certified', null, false])
  tN.dispose()

  // An issuer certifies a tag built with its public key: a new key, signed,
  // installed. Another issuer's certificate is refused.
  const issuerI = await makeSimIssuer()
  const certify = async (l: OdLink, by: { sign(m: Uint8Array): Promise<Uint8Array> }) => {
    const il = issuerLink(l)
    const k = await il.metNewKey()
    if (k.state === 'noIssuer') throw new Error("This tag's firmware has no issuer key built in, so it can't take a certificate.")
    return il.metInstallCertificate(await by.sign(metCertMessage(k.addrType, k.addr, k.pub!)))
  }
  const tI = new SimTag(new MemStore(), { uid: 0x0a003f, issuer: issuerI.pub, settings })
  await until('a tag built with that issuer key boots', () => tI.getView().phase === 'advertising' && idle(tI))
  tI.seedPin('414141')
  const lI = new OdLink()
  await lI.attach(simBluetoothDevice(tI))
  await lI.unlock('414141')
  const done = await certify(lI, issuerI)
  check("a tag built with the issuer's key: a new key, signed, installed, certified", [done.state, done.pending, (await lI.metSettings()).certified], ['certified', false, true])
  await lI.disconnect()
  await tI.seedIssuer(issuer.pub)                        // a firmware built with another issuer key
  await lI.attach(simBluetoothDevice(tI))
  await lI.unlock('414141')
  await rejects("...a tag built with another issuer key refuses it, and keeps what it had", certify(lI, issuerI), /refused the certificate/)
  await tI.seedIssuer(null)
  await rejects('...one with no issuer built in says so', certify(lI, issuerI), /no issuer key built in/)
  check('...and MET_KEY says no issuer', (await lI.metKey()).state, 'noIssuer')
  await lI.disconnect()
  // No issuer: nothing to check with, so it never listens, however often it's told to.
  tI.seedMet({ on: true, every: 5 })
  tI.metNearby(await simNeighbour(issuer, { name: 'Tern', rssi: -50 }), 60_000)
  await sleep(1500)
  check('...on, every 5 min (0.5 s here), a tag near: never a listen', [tI.getView().met?.last, tI.getView().met?.listening], [null, false])
  tI.dispose()
}

console.log('\n35. Each tag once -- a filter of tags met, 8 new tags a listen, alert listening, bounded sending')
{
  const idle = (t: SimTag) => !t.getView().busy && !t.getView().inputBlocked
  const logged = (t: SimTag, name: string) => t.metLogEntries().filter((e) => e.name === name).length
  const lines = (t: SimTag, re: RegExp) => t.getView().log.filter((l) => re.test(l))
  const met = (t: SimTag) => t.getView().met!
  const pinOf = (p: string) => Array.from(new TextEncoder().encode(p))
  // Met's minutes and hours run at timeScale, as in section 34: at T a minute
  // is 100 ms, an hour 6 s, a day 144 s; a listen 1.8 ms, a double press's 50 ms.
  const issuer = await makeSimIssuer()
  const other = await makeSimIssuer()
  const T = 1 / 600
  const settings = { refreshMs: 60, timeScale: T, capMs: 600_000 }
  let uid = 0x0a3900
  /** A tag that boots with the stock build, certified by the issuer, Met on. */
  const boot = async (label: string, met: Partial<MetSettings>, o: { jedec?: number[]; store?: MemStore } = {}) => {
    const t = new SimTag(o.store ?? new MemStore(), { uid: uid++, issuer: issuer.pub, settings, jedec: o.jedec })
    await until(label, () => t.getView().phase === 'advertising' && idle(t))
    await t.seedMetCertificate(issuer)
    t.seedMet({ on: true, ...met })
    return t
  }
  /** A double press, its listen and its checks: what the listen came to. */
  const pressListen = async (t: SimTag) => {
    const n = lines(t, /^\[BIRB\]\[MET\] double press listen: /).length
    await t.tap(2)
    const t0 = Date.now()
    while (lines(t, /^\[BIRB\]\[MET\] double press listen: /).length === n && Date.now() - t0 < 4000) await sleep(5)
    while (!idle(t) && Date.now() - t0 < 6000) await sleep(5)
    return met(t).last ?? ''
  }
  /** A tag near with the Met bit and no advert: it can't be checked, so is
   *  never logged -- a tag asking, as long as it is near. */
  const asker = (label: string, n: number): SimMetTag =>
    ({ label, addrType: 0, addr: Uint8Array.of(n & 0xff, (n >> 8) & 0xff, 0x39, 0x14, 0x2e, 0x84), advert: null, metBit: true, rssi: -50, fake: false })
  const connect = async (t: SimTag, pin: string) => {
    const l = new OdLink()
    await l.attach(simBluetoothDevice(t))
    await l.unlock(pin)
    return l
  }

  // MET ver 3: each tag once; remeet_h only the byte stored; 33 log units.
  const s35 = new MemStore()
  const t35 = await boot('a tag boots', { every: 0, message: 'Once only' }, { store: s35 })
  t35.seedPin('393939')
  let l35 = await connect(t35, '393939')
  const i35 = await l35.galleryInfo()
  check('INFO rev 9: Met on, certified, a log; met_flags bit3 clear (it can meet)', [i35.rev, i35.metOn, i35.metCertified, i35.metLog, i35.metCantMeet], [9, true, true, true, false])
  const m35 = await l35.metSettings()
  check('MET ver 3: each tag once; remeet_h reads back the stored 8; 33 units hold 1,221 of the largest entries; bit5 clear',
        [m35.ver, m35.once, m35.remeetH, m35.cap, m35.cantMeet, m35.on, m35.every], [3, true, 8, 1221, false, true, 0])
  check('...the filter has the last 3 of the 36 units', met(t35).units, 33)
  const r0 = await l35.metSettings({ ...m35, remeetH: 0, rssiMin: -70 })
  check('a set with remeet_h 0 keeps the stored byte', [r0.remeetH, r0.rssiMin], [8, -70])
  const r5 = await l35.metSettings({ ...r0, remeetH: 5 })
  check('...1..168 is kept and read back', r5.remeetH, 5)
  await l35.metSettings({ ...r5, rssiMin: -75 })
  await l35.timeSet(1_790_000_000, 60)
  await l35.disconnect()
  {
    const r = await raw(t35, [[0x00, 0x79, ...pinOf('393939')], [0x00, 0x78, 0x0f, 1, 0, 0, 0xb5, 169, 0], [0x00, 0x78, 0x0f, 1, 0, 0, 0xb5, 0, 0]])
    check('raw: remeet_h 169 E_VALUE; 0 taken, the reply ver 3 with the 5 stored', [hexs(r[1]), r[2][3], r[2][8]], ['ff 78 0b 0f', 3, 5])
  }
  await until('the raw link let go', () => t35.getView().phase === 'advertising' && idle(t35), 4000)

  // Once: a tag it has met is never checked or logged again -- not with a new
  // message, not after a reset -- until MET_CLEAR or a factory reset.
  const robin = await simNeighbour(issuer, { name: 'Robin', message: 'Hi', rssi: -55 })
  t35.metNearby(robin, 600_000)
  check('a double press: Robin checked (2 checks) and logged', await pressListen(t35), '1 Met advert heard, 2 checks, 1 logged')
  check('...one entry, and the filter has it', [logged(t35, 'Robin'), met(t35).metTags], [1, 1])
  check('again at once: met already, never checked', await pressListen(t35), '1 Met advert heard, 1 met already, not checked')
  const newer = metAdvertBytes({ ...parseMetAdvert(robin.advert!)!, message: 'New message!', sig: await p256Sign(robin.priv, metAdvertSigned(0, robin.addr, 'Robin', 'New message!')) })
  t35.metNearby({ ...robin, advert: newer }, 600_000)
  check('Robin with a new message: still met, not checked, not logged', [await pressListen(t35), logged(t35, 'Robin')], ['1 Met advert heard, 1 met already, not checked', 1])
  t35.softReset()
  await until('a reset...', () => t35.getView().phase === 'advertising' && idle(t35) && met(t35).metTags === 1, 4000)
  check('...keeps the filter on the NOR: Robin met still', [await pressListen(t35), logged(t35, 'Robin')], ['1 Met advert heard, 1 met already, not checked', 1])
  t35.flush()
  check('...and a page reload keeps it too (the save holds the filter)', s35.snap?.metFilter?.fps.length, 1)
  l35 = await connect(t35, '393939')
  await l35.metClear()
  const mc = await l35.metSettings()
  check('MET_CLEAR: the log and the filter emptied, seq goes on', [mc.firstSeq, mc.nextSeq, met(t35).metTags], [1, 1, 0])
  await l35.disconnect()
  check('...so Robin is logged again, once', [await pressListen(t35), logged(t35, 'Robin')], ['1 Met advert heard, 2 checks, 1 logged', 1])
  check('...the new message this time, seq 1', t35.metLogEntries().map((e) => [e.seq, e.message]), [[1, 'New message!']])
  check('...and met from then on', await pressListen(t35), '1 Met advert heard, 1 met already, not checked')

  // A flood from one address: two draws at most, and a failure is remembered
  // without taking a draw -- so the real tag gets checked the next time.
  const wren = await simNeighbour(issuer, { name: 'Wren', message: 'Tweet', rssi: -55 })
  t35.metLeave()
  t35.metNearby({ ...simForgery(wren, 'Fake one'), label: 'Wren (fake 1)' }, 600_000)
  t35.metNearby({ ...simForgery(wren, 'Fake two'), label: 'Wren (fake 2)' }, 600_000)
  t35.metNearby(wren, 600_000)
  check('two forgeries from Wren\'s address, then Wren: the two forgeries drawn, the third advert not', await pressListen(t35),
        '3 Met adverts heard, 4 checks, 2 failed their checks')
  check('...nothing logged', logged(t35, 'Wren'), 0)
  check('next time the forgeries take no draw: Wren checked and logged', [await pressListen(t35), logged(t35, 'Wren')], ['3 Met adverts heard, 2 checks, 1 logged', 1])

  // 12 new tags near: a double press checks 10 (20 checks).
  t35.metLeave()
  const flock = await Promise.all(Array.from({ length: 12 }, (_, i) => simNeighbour(issuer, { name: `Finch-${i}`, message: '', rssi: -50 })))
  for (const f of flock) t35.metNearby(f, 600_000)
  check('12 new tags, a double press: 20 checks, 10 logged, 2 not checked', await pressListen(t35), '12 Met adverts heard, 20 checks, 10 logged, 2 not checked this time')
  check('...the other 2 the next time', await pressListen(t35), '12 Met adverts heard, 10 met already, not checked, 4 checks, 2 logged')
  check('...each once', flock.map((f) => logged(t35, f.name)), new Array(12).fill(1))
  // The first 192 addresses a listen hears, at most 96 from Met bits alone
  // (birb_meet.c on_legacy): a flood of bits leaves room for adverts.
  t35.metLeave()
  for (let i = 0; i < 200; i++) t35.metNearby(asker(`Bit-${i}`, 0x100 + i), 600_000)
  check('200 Met bits near: 96 kept, 104 ignored', await pressListen(t35), 'no Met adverts heard, 104 more addresses ignored')
  t35.metNearby(await simNeighbour(issuer, { name: 'Kite', message: '', rssi: -50 }), 600_000)
  check('...a tag heard after the flood still gets in, and is logged', [await pressListen(t35), logged(t35, 'Kite')],
        ['1 Met advert heard, 2 checks, 1 logged, 104 more addresses ignored', 1])
  t35.metLeave()
  // A factory reset empties the filter too.
  l35 = await connect(t35, '393939')
  t35.setSettings({ timeScale: 0.05 })                   // the wipe waits for its ack to go (300 ms, before timeScale)
  await l35.factoryReset()
  await until('factory reset: the tag restarts', () => t35.getView().phase === 'advertising' && idle(t35), 8000)
  t35.setSettings({ timeScale: T })
  check('...the filter emptied with the log', [met(t35).metTags, met(t35).entries, met(t35).on], [0, 0, false])
  t35.seedMet({ on: true, every: 0 })
  t35.metNearby(robin, 600_000)
  check('...so Robin is logged again, seq 0', [await pressListen(t35), t35.metLogEntries().map((e) => [e.seq, e.name])],
        ['1 Met advert heard, 2 checks, 1 logged', [[0, 'Robin']]])
  t35.dispose()

  // A timed listen checks 8 new tags (16 checks); the rest are heard again a
  // minute later (an alert listen), and then nothing is checked any more.
  const tM = await boot('a tag boots, every 5 min (0.5 s here)', { every: 0 })
  const flock2 = await Promise.all(Array.from({ length: 12 }, (_, i) => simNeighbour(issuer, { name: `Dove-${i}`, message: 'Coo', rssi: -50 })))
  for (const f of flock2) tM.metNearby(f, 600_000)
  tM.seedMet({ every: 5 })
  await until('the timed listen: 16 checks, 8 logged, 4 not checked this time',
    () => lines(tM, /^\[BIRB\]\[MET\] timed listen: 12 Met adverts heard, 16 checks, 8 logged, 4 not checked this time$/).length === 1, 3000)
  await until('...the alert listen a minute later logs the other 4',
    () => lines(tM, /^\[BIRB\]\[MET\] alert listen: 12 Met adverts heard, 8 met already, not checked, 8 checks, 4 logged$/).length === 1, 3000)
  await until('...then all 12 are met: nothing checked, and 2 quiet alert listens end the run',
    () => lines(tM, /^\[BIRB\]\[MET\] alert listen: 12 Met adverts heard, 12 met already, not checked$/).length >= 1
      && lines(tM, /^\[BIRB\]\[MET\] alert run over: 2 quiet listens in a row; the next listen in 5 min$/).length === 1, 3000)
  check('...each logged once', flock2.map((f) => logged(tM, f.name)), new Array(12).fill(1))
  tM.dispose()

  // Alert listening: a run of alert listens a minute apart while a tag not met
  // asks -- from the bucket (2 after new batteries), 12 in a row at most, over
  // after 2 quiet ones, 96 a day.
  const tF = await boot('a tag boots, every 5 min, fresh batteries', { every: 5 })
  /** A tag asking comes near: a run starts at the next timed listen. */
  const run = async (label: string, end: RegExp, ms = 4000) => {
    const n = lines(tF, end).length
    await until(label, () => lines(tF, end).length > n, ms)
  }
  tF.powerCycle()
  check('new batteries: 2 alert listens in the bucket, none today', [Math.floor(met(tF).alert!.tokens), met(tF).alert!.today], [2, 0])
  await until('...booted again', () => tF.getView().phase === 'advertising' && idle(tF) && met(tF).bit, 4000)
  tF.seedMetDay({ tokens: 2, alerts: 0 })
  tF.metNearby(asker('Asker-1', 1), 600_000)
  await run('a tag asking, the bucket at 2 (and a token back every 5 minutes): the run ends when it is empty',
    /^\[BIRB\]\[MET\] alert run over: the bucket is empty/)
  check('...after 2 or 3 alert listens, not 12', [met(tF).alert!.today >= 2 && met(tF).alert!.today <= 3, met(tF).alert!.tokens < 1], [true, true])
  tF.metLeave()
  await sleep(700)
  tF.seedMetDay({ tokens: 12, alerts: 0 })
  tF.metNearby(asker('Asker-2', 2), 600_000)
  await run('a full bucket: 12 alert listens in a row, then the run is over', /^\[BIRB\]\[MET\] alert run over: 12 in a row/)
  check('...12 today, and the bucket not empty', [met(tF).alert!.today, met(tF).alert!.tokens >= 1], [12, true])
  tF.metLeave()
  await sleep(700)
  tF.seedMetDay({ tokens: 12, alerts: 0 })
  tF.metNearby(asker('Asker-3', 3), 600_000)
  await tF.tap(2)
  await until('a run starts...', () => met(tF).alert!.today >= 1, 4000)
  tF.metLeave()
  await until('...the tag leaves: 2 quiet alert listens end it', () => lines(tF, /^\[BIRB\]\[MET\] alert run over: 2 quiet listens in a row/).length > 0, 3000)
  check('...3 alert listens in all', met(tF).alert!.today, 3)
  await sleep(700)
  tF.seedMetDay({ tokens: 12, alerts: 95 })
  tF.metNearby(asker('Asker-4', 4), 600_000)
  await run('95 today: one more, then no more today', /^\[BIRB\]\[MET\] alert run over: 96 alert listens today/)
  await until('...not even after the next timed listen', () => lines(tF, /^\[BIRB\]\[MET\] no alert listen: 96 alert listens today/).length > 0, 3000)
  tF.metLeave()
  tF.metNearby(asker('Asker-5', 5), 600_000)             // a tag with its 20 minutes still to use
  tF.seedMetDay({ endsInMin: 1 })
  await until('the day ends: alert listens again', () => lines(tF, /a new day/).length > 0 && met(tF).alert!.today >= 1, 3000)
  // A MET set that changes anything ends a run: the next listen is `every` minutes on.
  await until('...in a run now', () => met(tF).alert!.next, 3000)
  tF.seedPin('404040')
  const lF = await connect(tF, '404040')
  const sF = await lF.metSettings()
  await lF.metSettings({ ...sF, message: 'A new message' })
  check('a MET set that changes something ends the run: the next listen is a timed one', [met(tF).alert!.next, met(tF).alert!.run], [false, 0])
  await lF.disconnect()
  tF.dispose()

  // Sending. A tag not met keeps it sending for 20 minutes a day, then no more.
  const tG = await boot('a tag boots, every 5 min', { every: 5 })
  tG.metNearby(asker('Asker-7', 7), 600_000)
  await until('a tag asking: it sends for it', () => met(tG).sending && met(tG).why.includes('near'), 3000)
  await until('...until that tag has used its 20 minutes today: it stops at once, though the tag is still near',
    () => lines(tG, /^\[BIRB\]\[MET\] sending stopped: every tag asking has used its 20 minutes today$/).length === 1, 8000)
  const today = met(tG).alert!.today
  await sleep(1200)
  check('...and no more sending or alert listens for it', [met(tG).sending, met(tG).alert!.today, met(tG).near.length], [false, today, 1])
  tG.dispose()

  // Every 0 set while it sends for a tag asking: no listen would end that, so
  // it ends at once (birb_meet.c's MET set); a double press then sends for a
  // tag asking only within its minute. Here a minute is 3 s: the double
  // press's light (0.5 s, not scaled) comes before its checks.
  {
    const tZ = new SimTag(new MemStore(), { uid: uid++, issuer: issuer.pub, settings: { ...settings, timeScale: 1 / 20 } })
    await until('a tag boots, every 5 min', () => tZ.getView().phase === 'advertising' && idle(tZ))
    await tZ.seedMetCertificate(issuer)
    tZ.seedMet({ on: true, every: 5 })
    tZ.seedPin('434343')
    tZ.metNearby(asker('Asker-8', 8), 600_000)
    await tZ.tap(2)
    await until('a tag asking, a double press: it sends for it', () => met(tZ).sending && met(tZ).why.includes('near'), 4000)
    const lZ = await connect(tZ, '434343')
    await lZ.metSettings({ ...(await lZ.metSettings()), every: 0 })
    check('a MET set to every 0 (only after a double press): it stops sending for it, no listen armed', [met(tZ).why.includes('near'), met(tZ).listenAt], [false, null])
    await lZ.disconnect()
    await until('...the double press\'s minute over, it sends nothing', () => !met(tZ).sending, 4000)
    const sent = met(tZ).sentToday
    await sleep(1500)
    check('...and stays so with that tag still near: not until the 4 h cap', [met(tZ).sending, met(tZ).near.length, met(tZ).sentToday === sent], [false, 1, true])
    await tZ.tap(2)
    await until('a double press: it sends for that tag within its minute', () => met(tZ).sending && met(tZ).why.includes('near'), 4000)
    await until('...and stops with the minute', () => !met(tZ).sending, 5000)
    tZ.dispose()
  }
  // A listen that ends with every 0 (set while it ran) starts no sending for
  // a tag asking outside a double press's minute: nothing would end it.
  {
    const tE = new SimTag(new MemStore(), { uid: uid++, issuer: issuer.pub, settings: { ...settings, timeScale: 1 / 120 } })
    await until('a tag boots, every 5 min (2.5 s here)', () => tE.getView().phase === 'advertising' && idle(tE))
    await tE.seedMetCertificate(issuer)
    tE.seedMet({ on: true, every: 5 })
    tE.metNearby(asker('Asker-10', 10), 600_000)
    for (const t0 = Date.now(); !met(tE).listening && Date.now() - t0 < 5000;) await sleep(1)
    tE.seedMet({ every: 0 })
    await until('a timed listen with a tag asking near, every 0 set while it ran: checked',
      () => lines(tE, /^\[BIRB\]\[MET\] timed listen: /).length === 1 && idle(tE), 2000)
    check('...and no sending for that tag', [met(tE).sending, met(tE).why], [false, []])
    tE.dispose()
  }

  // A listen sooner than armed (a double press) is paid only up to then, not
  // for the gap planned to the next: quick double presses don't use up a tag's
  // 20 minutes (birb_meet.c decide). Here a minute is a second, 5 minutes 5 s.
  {
    const tO = new SimTag(new MemStore(), { uid: uid++, issuer: issuer.pub, settings: { ...settings, timeScale: 1 / 60 } })
    await until('a tag boots, every 5 min', () => tO.getView().phase === 'advertising' && idle(tO))
    await tO.seedMetCertificate(issuer)
    tO.seedMet({ on: true, every: 5 })
    tO.seedMetDay({ alerts: 96 })                        // no alert listens: every gap planned is 5 minutes
    tO.metNearby(asker('Asker-9', 9), 600_000)
    for (let i = 0; i < 5; i++) await pressListen(tO)
    check('five double presses in a few seconds: still sending for the tag asking, its 20 minutes not used up',
          [met(tO).sending, met(tO).why.includes('near'), lines(tO, /used its 20 minutes/).length], [true, true, 0])
    tO.dispose()
  }

  // Stealth cutting a listen short: what it heard is still checked and
  // logged, but it starts no alert run and no sending (birb_meet.c decide,
  // check_one). Here a minute is 12 s: the double press's listen lasts 6.
  {
    const tW = new SimTag(new MemStore(), { uid: uid++, issuer: issuer.pub, settings: { ...settings, timeScale: 0.2 } })
    await until('a tag boots, every 240 min', () => tW.getView().phase === 'advertising' && idle(tW))
    await tW.seedMetCertificate(issuer)
    tW.seedMet({ on: true, every: 240 })
    const terns = await Promise.all(Array.from({ length: 12 }, (_, i) => simNeighbour(issuer, { name: `Tern-${i}`, message: '', rssi: -50 })))
    for (const f of terns) tW.metNearby(f, 600_000)
    await tW.tap(2)
    await until('12 new tags near, a double press: listening', () => !!met(tW).listening && idle(tW), 3000)
    await tW.tap(5)
    await until('five taps during the listen: stealth on, the listen cut short and checked',
      () => !!tW.getView().stealth && lines(tW, /^\[BIRB\]\[MET\] double press listen: /).length === 1 && idle(tW), 5000)
    check('...10 logged, 2 not checked, and no alert run armed for them in stealth',
          [terns.filter((f) => logged(tW, f.name) === 1).length, met(tW).alert!.next, met(tW).alert!.run], [10, false, 0])
    await tW.tap(5)
    await until('stealth off', () => !tW.getView().stealth && idle(tW), 5000)
    check('...then no sending for the tags it logged in stealth, and the next listen a timed one',
          [met(tW).sending, met(tW).why, met(tW).alert!.next], [false, [], false])
    tW.dispose()
  }

  // Two tags that meet: 12 minutes of sending after logging each other, a
  // courtesy burst once each hears the other sending, and then they stop.
  const tX = await boot('two tags boot, every 5 min', { every: 5 })
  const tY = await boot('...', { every: 5 })
  tX.metNearby((await tY.metHeardAs(-55))!, 600_000)
  tY.metNearby((await tX.metHeardAs(-55))!, 600_000)
  await until('they log each other at their next listens', () => logged(tX, tY.name) === 1 && logged(tY, tX.name) === 1, 3000)
  check('...and send for 12 minutes: the other was sending', [met(tX).sending, met(tX).why.includes('logged')], [true, true])
  await until('...then they stop', () => !met(tX).sending && !met(tY).sending, 5000)
  await sleep(1500)
  check('...and stay stopped: one courtesy burst each (each heard the other sending), no alert listens, each logged once',
        [met(tX).sending, met(tY).sending, lines(tX, /^\[BIRB\]\[MET\] courtesy: 90 s/).length, lines(tY, /^\[BIRB\]\[MET\] courtesy: 90 s/).length,
          met(tX).alert!.today, logged(tX, tY.name)],
        [false, false, 1, 1, 0, 1])
  tX.dispose(); tY.dispose()

  // Courtesy's caps, at an hour a second (a burst 25 ms, a listen every 15
  // minutes, 250 ms: the log's 80 lines hold 6 hours): 20 minutes a day, once
  // per tag per 6 h, twice in any hour. Three tags it has met, sending near it.
  {
    const TC = 1 / 3600
    const tC = new SimTag(new MemStore(), { uid: uid++, issuer: issuer.pub, settings: { ...settings, timeScale: TC } })
    await until('a tag boots, every 15 min', () => tC.getView().phase === 'advertising' && idle(tC))
    await tC.seedMetCertificate(issuer)
    const birds = await Promise.all(['Crane', 'Heron', 'Stork'].map((name) => simNeighbour(issuer, { name, message: '', rssi: -50 })))
    for (const b of birds) await tC.seedMetEntry(b, -50, 1_790_000_000)
    tC.seedMet({ on: true, every: 15 })
    const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
    const bursts = (b?: SimMetTag) => lines(tC, /^\[BIRB\]\[MET\] courtesy: 90 s/).filter((l) => !b || l.endsWith(`(${hex(b.addr)})`)).length
    tC.seedMetDay({ courtMin: 19 })
    tC.metNearby(birds[0], 600_000)
    await sleep(500)
    check('19 of its 20 courtesy minutes used today: no burst for Crane, a tag it met heard sending', bursts(), 0)
    tC.seedMetDay({ courtMin: 0 })
    await until('...a new day\'s minutes: a burst for Crane', () => bursts(birds[0]) === 1, 1500)
    tC.metNearby(birds[1], 600_000)
    await until('...then one for Heron: two in the hour', () => bursts(birds[1]) === 1, 1500)
    tC.metNearby(birds[2], 600_000)
    await sleep(350)
    check('...none for Stork within that hour, and no second for Crane', [bursts(birds[2]), bursts(birds[0])], [0, 1])
    await until('...Stork\'s an hour after the first', () => bursts(birds[2]) === 1, 2500)
    check('...Crane and Heron once each so far: once per tag per 6 h', [bursts(birds[0]), bursts(birds[1])], [1, 1])
    await until('6 h after its first, a second burst for Crane', () => bursts(birds[0]) === 2, 8000)
    await until('...then Heron\'s second, 6 h after its first', () => bursts(birds[1]) === 2, 1500)
    check('...Stork still once (its 6 h not up), Crane twice', [bursts(birds[2]), bursts(birds[0])], [1, 2])
    tC.dispose()
  }

  // A tag another issuer certified: its certificate fails once, and for 8 h
  // neither its advert nor its Met bit is a reason for anything.
  const tQ = await boot('a tag boots, every 5 min', { every: 5 })
  tQ.metNearby(await simNeighbour(other, { name: 'Jay-42', rssi: -50 }), 600_000)
  await until("another issuer's tag: its certificate refused", () => lines(tQ, /Jay-42 .*its certificate doesn't check out/).length === 1, 3000)
  await sleep(1300)
  check('...once; no alert listens, no sending for it', [lines(tQ, /Jay-42 .*its certificate/).length, met(tQ).alert!.today, met(tQ).sending], [1, 0, false])
  tQ.dispose()

  // 4 h of sending a day: the Met bit goes off until the day ends; the day
  // outlasts a reset, not new batteries.
  const tH = await boot('a tag boots, every 5 min', { every: 5 })
  check('the Met bit up: on, certified, the filter in order, sending left', met(tH).bit, true)
  tH.seedMet({ every: 240 })
  tH.softReset()
  await until('every 240 min (24 s here), and yet a listen soon after a reset (15 s: 25 ms here)',
    () => tH.getView().phase === 'advertising' && lines(tH, /^\[BIRB\]\[MET\] timed listen: /).length === 1, 1500)
  tH.seedMet({ every: 5 })
  tH.seedMetDay({ sentMin: 239 })
  tH.metNearby(asker('Asker-6', 6), 600_000)
  await until('a minute of sending left: it sends, and then the day is used up', () => met(tH).sentToday === 1 && !met(tH).sending, 3000)
  check('...the Met bit off', met(tH).bit, false)
  tH.softReset()
  await until('a reset keeps the day', () => tH.getView().phase === 'advertising' && idle(tH) && met(tH).key === 'certified', 4000)
  check('...still off', [met(tH).bit, met(tH).sentToday], [false, 1])
  tH.powerCycle()
  await until('new batteries: a new day, the bit back', () => tH.getView().phase === 'advertising' && idle(tH) && met(tH).bit, 4000)
  check('...nothing sent today', met(tH).sentToday, 0)
  tH.seedMetDay({ sentMin: 240, endsInMin: 2 })
  check('used up again...', met(tH).bit, false)
  await until('...the day ends: the bit back', () => met(tH).bit && lines(tH, /a new day/).length > 0, 3000)
  tH.dispose()

  // The filter's self-test failing: it can't meet -- no listening, no sending,
  // no Met bit -- but its log still reads and clears.
  const tK = await boot('a tag boots, every 5 min', { every: 5 })
  tK.seedPin('414141')
  await tK.seedMetEntry(robin, -60, 1_790_000_000)
  tK.setSettings({ metFilterFails: true })
  await until('the memory fails the filter\'s self-test: it can\'t meet', () => met(tK).cantMeet, 2000)
  check('...no Met bit, no filter in order', [met(tK).bit, met(tK).metTags], [false, null])
  let lK = await connect(tK, '414141')
  const iK = await lK.galleryInfo(), mK = await lK.metSettings()
  check('INFO met_flags bit3 and MET flags bit5 say so; the log still there', [iK.metCantMeet, mK.cantMeet, mK.logAvailable, mK.on, iK.metLog], [true, true, true, true, true])
  check('...and it reads', (await lK.metRead(0)).map((e) => e.name), ['Robin'])
  await lK.disconnect()
  tK.metNearby(wren, 600_000)
  await sleep(1200)
  await tK.tap(2)
  await sleep(1300)
  check('...but it never listens: not timed, not after a double press', [met(tK).last, logged(tK, 'Wren')], [null, 0])
  tK.softReset()
  await until('a reset finds it again at boot', () => tK.getView().phase === 'advertising' && idle(tK) && met(tK).cantMeet
    && lines(tK, /filter FAILED its self-test/).length > 0, 4000)
  lK = await connect(tK, '414141')
  await lK.metClear()
  check('...and it clears', [(await lK.metRead(0)).length, (await lK.metSettings()).cantMeet], [0, true])
  await lK.disconnect()
  tK.setSettings({ metFilterFails: false })
  await until('the self-test passes again: it meets', () => !met(tK).cantMeet && met(tK).bit && met(tK).metTags === 0, 2000)
  await until('...and logs Wren at its next listen', () => logged(tK, 'Wren') === 1, 3000)
  tK.dispose()
}

console.log('\n36. Smart Power -- the tag sleeps when nobody uses it, a press or a tag not met wakes it; Pass Auto; the auto-cycle time limit')
{
  const idle = (t: SimTag) => !t.getView().busy && !t.getView().inputBlocked
  const lines = (t: SimTag, re: RegExp) => t.getView().log.filter((l) => re.test(l)).length
  const pw = (t: SimTag) => t.getView().power!
  const met = (t: SimTag) => t.getView().met!
  const pinOf = (p: string) => Array.from(new TextEncoder().encode(p))
  // Met's minutes and hours run at timeScale, as in section 35, and so do
  // Smart Power's: at T a minute is 100 ms, an hour 6 s, a day 144 s. A tag
  // minute (live text, auto-cycle and its time limit) is 40 ms: an hour 2.4 s.
  // A press's minute of fast advertising is 1.5 s here.
  const issuer = await makeSimIssuer()
  const T = 1 / 600
  const settings = { refreshMs: 60, timeScale: T, capMs: 600_000, liveMinuteMs: 40, wakeMs: 1500 }
  let uid = 0x0a4100
  /** The stock build, booted; certified with Pass on when `met` is given. */
  const boot = async (label: string, o: { met?: Partial<MetSettings>; store?: MemStore } = {}) => {
    const t = new SimTag(o.store ?? new MemStore(), { uid: uid++, issuer: issuer.pub, settings })
    await until(label, () => t.getView().phase === 'advertising' && idle(t))
    if (o.met) {
      await t.seedMetCertificate(issuer)
      t.seedMet({ on: true, ...o.met })
    }
    return t
  }
  const connect = async (t: SimTag, pin: string) => {
    const l = new OdLink()
    await l.attach(simBluetoothDevice(t))
    await l.unlock(pin)
    return l
  }
  const refusal = (t: SimTag) => { try { t.connect(() => {}, () => {}).close(); return 'connected' } catch (e) { return (e as Error).message } }

  // POWER, and INFO's features bit3 and tail.
  const s1 = new MemStore()
  const t1 = await boot('a tag boots (0.47, the stock sim build: 0.41 and the 4.2")', { store: s1 })
  t1.seedPin('414141')
  let l1 = await connect(t1, '414141')
  check('FIRMWARE_VERSION 0.50.0', (await l1.firmwareVersion()).text, '0.50.0 (bg22-sim)')
  const i1 = await l1.galleryInfo()
  check('INFO rev 9 with features bit3: Smart Power on by default, five days; no Auto, no cycle limit',
        [i1.rev, i1.canSmartPower, i1.power, i1.metAuto, i1.cycleStopH, i1.cycleLeftMin], [9, true, { on: true, haHold: false, sleepNow: false, sleepMin: 7200 }, false, 0, 0])
  check('POWER read says the same', await l1.galleryPower(), { on: true, haHold: false, sleepNow: false, sleepMin: 7200 })
  check('POWER set: on, 5 minutes', await l1.galleryPower({ on: true, sleepMin: 5 }), { on: true, haHold: false, sleepNow: false, sleepMin: 5 })
  await rejects('4 minutes: refused before it is sent', l1.galleryPower({ on: true, sleepMin: 4 }), /5 minutes to 7 days/)
  await l1.disconnect()
  {
    const r = await raw(t1, [[0x00, 0x79, ...pinOf('414141')], [0x00, 0x78, 0x13, 0x03, 5, 0], [0x00, 0x78, 0x13, 0x09, 5, 0], [0x00, 0x78, 0x13, 0x01, 4, 0],
      [0x00, 0x78, 0x13, 0x01, 0x61, 0x27], [0x00, 0x78, 0x13, 0x04, 5, 0], [0x00, 0x78, 0x13, 0x01, 5], [0x00, 0x78, 0x13]])
    check('raw POWER: bit1, bit3, 4 min, 10,081 min, Sleep now with it off -> E_VALUE; 3 bytes -> E_LEN; a read -> [13][01][05 00]',
          [hexs(r[1]), hexs(r[2]), hexs(r[3]), hexs(r[4]), hexs(r[5]), hexs(r[6]), hexs(r[7])],
          ['ff 78 0b 13', 'ff 78 0b 13', 'ff 78 0b 13', 'ff 78 0b 13', 'ff 78 0b 13', 'ff 78 06 13', '00 78 13 01 05 00'])
  }
  t1.flush()
  check('the snapshot keeps NVM3\'s power settings', s1.snap?.power, { flags: 1, sleepMin: 5, autoEvery: 0, cycleMin: 0, cycleH: 0, cycleUntil: 0 })

  // Rest: 5 minutes after the owner's link (0.5 s here).
  await until('5 minutes without use (0.5 s here): it rests', () => t1.getView().resting, 3000)
  check('...the radio stopped: not advertising, no fast interval; awake (not the EM4 phase); logged',
        [t1.advertising, t1.getView().advFastUntil, t1.getView().phase, lines(t1, /^\[BIRB\]\[PWR\] resting$/)], [false, null, 'advertising', 1])
  check('...a connect is refused', refusal(t1), 'Connection failed: the tag is asleep (Smart Power).')
  await rejects('...and a chooser hears nothing', simChooser(() => [t1])({ filters: [{ namePrefix: 'BirBTag' }] }), /cancelled/)
  t1.seedSlot(0, frame(41)); t1.seedSlot(1, frame(42))
  t1.seedScreen(frame(42), 1)
  await t1.tap(1)
  await until('a press wakes it: "woke from rest"', () => !t1.getView().resting && lines(t1, /woke from rest$/) === 1 && idle(t1), 3000)
  check('...only a wake: the picture stays, advertising again, fast for its minute',
        [t1.getView().cur, t1.getView().paint, t1.advertising, (t1.getView().advFastUntil ?? 0) > Date.now()], [1, null, true, true])
  await until('...and it rests again once the minute is over and 5 more minutes have passed', () => t1.getView().resting, 5000)
  await t1.tap(3)
  await until('three presses on a resting tag: a wake, no boot screen', () => !t1.getView().resting && lines(t1, /woke from rest$/) === 2 && idle(t1), 3000)
  check('...nothing recalled', [lines(t1, /3 taps: recalling the boot screen/), t1.getView().cur], [0, 1])
  await until('rests again', () => t1.getView().resting, 5000)
  await t1.longPress()
  await until('a hold on a resting tag: a wake, not the first picture', () => !t1.getView().resting && lines(t1, /woke from rest$/) === 3 && idle(t1), 3000)
  check('...the picture stays', t1.getView().cur, 1)
  await until('rests again', () => t1.getView().resting, 5000)
  await t1.tap(5)
  await until('five presses on a resting tag: awake, then stealth on (nothing advertised)', () => !t1.getView().resting && t1.getView().stealth && idle(t1), 4000)
  await sleep(2200)
  check('...stealth: it never rests (its own state, nothing to stop)', [t1.getView().resting, pw(t1).held], [false, 'stealth'])
  await t1.tap(5)
  await until('five more: stealth off', () => !t1.getView().stealth && idle(t1), 4000)
  t1.seedPower({ sleepMin: 1440 })                       // awake for the page below (a day: 144 s here)

  // Sleep now, from the page: it rests as the link closes, and the page says it is probably asleep.
  l1 = await connect(t1, '414141')
  const sn = await l1.galleryPower({ on: true, sleepMin: 1440, sleepNow: true })
  check('Sleep now (bit2): pending in the reply, a day stored', [sn.sleepNow, sn.sleepMin], [true, 1440])
  check('...INFO read on that link after it: still pending (the owner\'s traffic no longer counts)', (await l1.galleryInfo()).power?.sleepNow, true)
  check('...live text and cycling wait: nobody is using it now', pw(t1).attended, false)
  await l1.disconnect()
  await until('...the link closed: it rests at once', () => t1.getView().resting, 1500)
  check('...without the owner\'s 30 s of fast advertising', t1.getView().log.filter((l) => /^\[OD\] disconnected/.test(l)).pop(), '[OD] disconnected (host)')
  check('the page takes it to be asleep', l1.probablyAsleep(simDeviceId(t1)), true)
  {
    const timing = { ...LINK_TIMING }
    Object.assign(LINK_TIMING, { pickMs: 900, connectMs: 300, retryMs: 100 })
    await rejects('a connect gives up saying so: probably asleep, a double press wakes it', l1.attachPatiently(simBluetoothDevice(t1)),
                  /^Couldn't reach the tag\. It's probably asleep \(Smart Power\)\. Double-press its button \(two blue blinks\) to wake it, then try again\.$/)
    Object.assign(LINK_TIMING, timing)
  }
  await t1.tap(2)
  await until('a double press wakes it', () => !t1.getView().resting && idle(t1), 3000)
  await l1.attach(simBluetoothDevice(t1))
  await l1.unlock('414141')
  check('...back on the owner\'s link: awake as far as the page knows', l1.probablyAsleep(simDeviceId(t1)), false)
  // Sleep now, then Home Assistant access turned on on the same link: HA keeps the tag awake, so Sleep now
  // is cancelled (live text and cycling run).
  await l1.galleryPower({ on: true, sleepMin: 1440, sleepNow: true })
  await l1.galleryHomeAssistant(true)
  await until('Sleep now, then Home Assistant access on: cancelled, in use again', () => !pw(t1).sleepNow && pw(t1).attended, 1500)
  await l1.galleryHomeAssistant(false)

  // What keeps it awake: Home Assistant access, Smart Power off.
  await l1.galleryHomeAssistant(true)
  check('Home Assistant access on: INFO says it holds the tag awake', (await l1.galleryInfo()).power?.haHold, true)
  await rejects('...so Sleep now is refused', l1.galleryPower({ on: true, sleepMin: 5, sleepNow: true }), /Sleep now needs Smart Power on, Home Assistant access off/)
  await l1.galleryPower({ on: true, sleepMin: 5 })
  await l1.disconnect()
  await sleep(1200)
  check('...it never rests', [t1.getView().resting, pw(t1).held], [false, 'Home Assistant access'])
  l1 = await connect(t1, '414141')
  await l1.galleryHomeAssistant(false)
  await l1.galleryPower({ on: false, sleepMin: 5 })
  await l1.disconnect()
  await sleep(1200)
  check('Smart Power off: it stays awake', [t1.getView().resting, pw(t1).on, pw(t1).until], [false, false, null])
  l1 = await connect(t1, '414141')
  await l1.galleryPower({ on: true, sleepMin: 5 })
  t1.setSettings({ timeScale: 0.05 })                    // the wipe waits for its ack to go (300 ms, before timeScale)
  await l1.factoryReset()
  t1.setSettings({ timeScale: T })
  await until('a factory reset: Smart Power back to its defaults, on, five days', () => t1.getView().phase === 'advertising' && idle(t1)
    && pw(t1).on && pw(t1).sleepMin === 7200, 6000)
  t1.dispose()
  {
    const bad = new MemStore()
    bad.snap = { ...s1.snap!, uid: 0x0a41ff, power: { flags: 1, sleepMin: 5, autoEvery: 0, cycleMin: 0, cycleH: 0, cycleUntil: 'soon' as unknown as number } }
    const tb = new SimTag(bad, { issuer: issuer.pub, settings })
    check('a saved power setting that doesn\'t read: the defaults (on, five days)', [pw(tb).on, pw(tb).sleepMin], [true, 7200])
    tb.dispose()
    const good = new MemStore()
    good.snap = { ...s1.snap!, uid: 0x0a41fe, power: { flags: 0, sleepMin: 4320, autoEvery: 0, cycleMin: 0, cycleH: 0, cycleUntil: 0 } }
    const tg = new SimTag(good, { issuer: issuer.pub, settings })
    check('...one that does: as it was (off, 3 days)', [pw(tg).on, pw(tg).sleepMin], [false, 4320])
    tg.dispose()
    // birb_power_init's boot rules: a timeout outside 5..10080 is five days; a
    // limit of more than a week is dropped, not the cycle.
    const odd = new MemStore()
    odd.snap = { ...s1.snap!, uid: 0x0a41fd, cycle: 30,
      power: { flags: 1, sleepMin: 4, autoEvery: 0, cycleMin: 30, cycleH: 169, cycleUntil: Date.now() + 3_600_000 } }
    const to = new SimTag(odd, { issuer: issuer.pub, settings })
    await until('a saved timeout of 4 min and a 169 h limit: running again (Smart Power\'s RAM set up)',
      () => to.getView().phase === 'advertising' && idle(to) && (pw(to).until ?? 0) > 0, 6000)
    check('...it sleeps after five days; the limit gone, the cycle kept', [pw(to).sleepMin, pw(to).cycleH, pw(to).cycleUntil, to.getView().cycleMin], [7200, 0, null, 30])
    to.dispose()
    const timeoutOf = (sleepMin: number, uid: number) => {
      const st = new MemStore()
      st.snap = { ...s1.snap!, uid, power: { flags: 1, sleepMin, autoEvery: 0, cycleMin: 0, cycleH: 0, cycleUntil: 0 } }
      const tt = new SimTag(st, { issuer: issuer.pub, settings })
      const m = pw(tt).sleepMin
      tt.dispose()
      return m
    }
    check('...10,081 min: five days too; 5 and 10,080 (a week) are kept', [timeoutOf(10081, 0x0a41fc), timeoutOf(5, 0x0a41fb), timeoutOf(10080, 0x0a41fa)], [7200, 5, 10080])
  }

  // The auto-cycle time limit.
  const t3 = await boot('a tag boots')
  t3.seedPin('434343')
  t3.seedSlot(0, frame(51)); t3.seedSlot(1, frame(52)); t3.seedSlot(2, frame(53))
  {
    const r = await raw(t3, [[0x00, 0x79, ...pinOf('434343')], [0x00, 0x78, 0x0c, 5, 0, 169, 0], [0x00, 0x78, 0x0c, 5, 0, 0xfe, 0xff], [0x00, 0x78, 0x0c, 5, 0, 1],
      [0x00, 0x78, 0x0c, 5, 0, 1, 0, 0], [0x00, 0x78, 0x0c, 5, 0, 0xff, 0xff], [0x00, 0x78, 0x0c, 5, 0, 2, 0], [0x00, 0x78, 0x0c, 5, 0]])
    check('raw CYCLE: 169 h and FFFE -> E_VALUE; 4 and 6 bytes -> E_LEN', [hexs(r[1]), hexs(r[2]), hexs(r[3]), hexs(r[4])],
          ['ff 78 0b 0c', 'ff 78 0b 0c', 'ff 78 06 0c', 'ff 78 06 0c'])
    check('...FFFF with no limit: none stays none', hexs(r[5]), '00 78 0c 05 00 00 00 00 00')
    check('...2 h: the reply [0C][minutes][stop_h][minutes left]', hexs(r[6]), '00 78 0c 05 00 02 00 78 00')
    check('...the 3-byte form (an older app) clears it', hexs(r[7]), '00 78 0c 05 00 00 00 00 00')
  }
  t3.seedCycle(0)
  const l3 = await connect(t3, '434343')
  const c1 = await l3.galleryCycle(5, 1)
  check('galleryCycle(5, 1): every 5 tag minutes, off in an hour (2.4 s here)', [c1.minutes, c1.stopH, c1.leftMin], [5, 1, 60])
  const i3 = await l3.galleryInfo()
  check('INFO: the limit, and its minutes left', [i3.cycleMin, i3.cycleStopH, i3.cycleLeftMin >= 58 && i3.cycleLeftMin <= 60], [5, 1, true])
  await rejects('Sleep now while the limit runs: refused (E_VALUE) -- the limit keeps it awake until it stops',
                l3.galleryPower({ on: true, sleepMin: 1440, sleepNow: true }), /no auto-cycle time limit running/)
  check('...nothing pending; the panel\'s Sleep now says why', [pw(t3).sleepNow, t3.sleepNow()], [false, 'an auto-cycle with a time limit keeps it awake'])
  await sleep(400)
  const c2 = await l3.galleryCycle(10)
  check('the period alone (FFFF): the limit and its deadline stay', [c2.minutes, c2.stopH, c2.leftMin! < 60 && c2.leftMin! >= 45], [10, 1, true])
  await l3.galleryPower({ on: true, sleepMin: 5 })
  await l3.disconnect()
  await sleep(1000)
  await until('while the limit runs it doesn\'t rest, past its 5 minutes too: the cycle holds it', () => pw(t3).held === 'an auto-cycle with a time limit', 1500)
  check('...awake, and stepping', [t3.getView().resting, lines(t3, /auto-cycle: slot/) > 0], [false, true])
  await until('the hour is up: auto-cycle off ("auto-cycle: time limit")', () => t3.getView().cycleMin === 0 && lines(t3, /^\[BIRB\]\[GAL\] auto-cycle: time limit$/) === 1, 4000)
  await until('...then it rests', () => t3.getView().resting, 3000)
  const steps = lines(t3, /auto-cycle: slot/)
  t3.seedCycle(5)
  await sleep(700)
  check('a cycle without a limit waits while it rests', [lines(t3, /auto-cycle: slot/), t3.getView().resting], [steps, true])
  await t3.tap(1)
  await until('a press wakes it', () => !t3.getView().resting && idle(t3), 3000)
  const l3b = await connect(t3, '434343')
  await l3b.galleryCycle(5, 2)
  await l3b.disconnect()
  {
    // INFO unanswered: what the tag can do is unknown, so nothing goes in an
    // older form (the 3-byte CYCLE ends a running limit on 0.41) nor a newer one.
    const connect0 = t3.connect.bind(t3)
    let drop = 0
    t3.connect = (notify, closed) => {
      const c = connect0(notify, closed)
      const info = (b: Uint8Array) => b.length === 3 && b[0] === 0x00 && b[1] === 0x78 && b[2] === 0x00
      return { write: (b) => (drop > 0 && info(b) ? (drop--, Promise.resolve()) : c.write(b)), close: () => c.close() }
    }
    const lr = await connect(t3, '434343')
    const mu = await lr.metSettings()
    await lr.disconnect()
    const lu = await connect(t3, '434343')               // a new link: nothing on it has said what the tag can do
    const ordinary = TIMEOUT.ordinary
    Object.assign(TIMEOUT, { ordinary: 300 })
    drop = 3
    await rejects('INFO unanswered: the period alone is not sent (no 3-byte CYCLE), try again', lu.galleryCycle(5), /^Couldn't read what this tag's firmware can do\. Try again\.$/)
    await rejects('...nor a fixed interval (no MET in either form)', lu.metSettings({ ...mu, every: 15 }, { mode: true }), /Couldn't read what this tag's firmware can do/)
    await rejects('...nor POWER', lu.galleryPower(), /Couldn't read what this tag's firmware can do/)
    Object.assign(TIMEOUT, { ordinary })
    check('...the limit still runs; Pass every as it was', [t3.getView().cycleMin, pw(t3).cycleH, (await lu.metSettings()).every], [5, 2, mu.every])
    const again = await lu.galleryCycle(5)
    check('...again, INFO answers: the period goes in the 5-byte form (FFFF), the limit kept', [again.minutes, again.stopH, pw(t3).cycleH], [5, 2, 2])
    await lu.disconnect()
    t3.connect = connect0
  }
  t3.powerCycle()
  await until('new batteries with a limit running: the cycle off and the limit gone (the deadline went with the BURTC)',
    () => t3.getView().phase === 'advertising' && idle(t3) && t3.getView().cycleMin === 0 && pw(t3).cycleH === 0 && lines(t3, /its time limit went with the power/) === 1, 6000)

  // The reconnect boost follows only the owner's link.
  const closes = () => [lines(t3, /^\[OD\] disconnected \(host\): fast advertising for 30 s$/), lines(t3, /^\[OD\] disconnected \(host\)$/)]
  const [b0, n0] = closes()
  await raw(t3, [[0x00, 0x43]])
  await sleep(50)
  check('a link that never unlocked closes with no 30 s boost', [closes()[0] - b0, closes()[1] - n0], [0, 1])
  await raw(t3, [[0x00, 0x79, ...pinOf('434343')]])
  await sleep(50)
  check('...the owner\'s does', [closes()[0] - b0, closes()[1] - n0], [1, 1])
  t3.dispose()

  // Pass Auto (MET ver 3) and its cadence.
  const tA = await boot('a tag boots, certified, Pass on every 10 min', { met: { every: 10 } })
  tA.seedPin('424242')
  const lA = await connect(tA, '424242')
  const mA0 = await lA.metSettings()
  check('MET ver 3: Auto off; the interval now, 10', [mA0.ver, mA0.auto, mA0.gapNow, mA0.every], [3, false, 10, 10])
  const mA = await lA.metSettings({ ...mA0, auto: true }, { mode: true })
  check('Auto on: flags bit6, quiet so hourly now; 10 kept for older firmware', [mA.auto, mA.gapNow, mA.every], [true, 60, 10])
  check('...INFO met_flags bit4', (await lA.galleryInfo()).metAuto, true)
  check('...a set from that reply keeps it (the old form: no mode byte, every unchanged)', (await lA.metSettings({ ...mA, message: 'Auto!' })).auto, true)
  // Pass off and on again, each from the last reply as the page does: off,
  // Auto isn't in effect (flags bit6 clear), so a mode byte from that reply
  // would turn it off for good.
  const mOff = await lA.metSettings({ ...mA, on: false })
  check('Auto on, then Pass off: off, Auto not in effect', [mOff.on, mOff.auto, pw(tA).auto], [false, false, false])
  const mOn = await lA.metSettings({ ...mOff, on: true })
  check('...Pass on again: Auto in effect again, hourly now, every 10 kept', [mOn.on, mOn.auto, mOn.gapNow, mOn.every, pw(tA).auto], [true, true, 60, 10, true])
  check('...and the fixed chip turns it off (mode 0, the same every)', [(await lA.metSettings({ ...mOn, auto: false }, { mode: true })).auto, pw(tA).auto], [false, false])
  await lA.metSettings({ ...mOn, auto: true }, { mode: true })
  await lA.disconnect()
  // The close is a main-loop job: until it runs, a raw connect is refused.
  await until('...the link closed: advertising again', () => tA.advertising, 3000)
  {
    const r = await raw(tA, [[0x00, 0x79, ...pinOf('424242')], [0x00, 0x78, 0x0f, 1, 10, 0, 0xb5, 8, 0, 2], [0x00, 0x78, 0x0f, 1, 0, 0, 0xb5, 8, 0, 1],
      [0x00, 0x78, 0x0f, 1, 10, 0, 0xb5, 8, 0, 1, 0], [0x00, 0x78, 0x0f, 1, 10, 0, 0xb5, 8, 0], [0x00, 0x78, 0x0f, 1, 15, 0, 0xb5, 8, 0]])
    check('raw MET: mode 2, Auto with every 0 -> E_VALUE; 7 + M + 2 -> E_LEN', [hexs(r[1]), hexs(r[2]), hexs(r[3])], ['ff 78 0b 0f', 'ff 78 0b 0f', 'ff 78 06 0f'])
    check('...the old form with every unchanged keeps Auto (ver 3, bit6, 33 + M bytes)', [r[4][3], (r[4][4] & 0x40) !== 0, r[4].length], [3, true, 33])
    check('...with every changed it drops out of it', [(r[5][4] & 0x40) !== 0, r[5][r[5].length - 1]], [false, 15])
  }
  const wren = await simNeighbour(issuer, { name: 'Wren', message: 'Hi', rssi: -55 })
  {
    const lA2 = await connect(tA, '424242')
    await lA2.metSettings({ ...(await lA2.metSettings()), every: 10, auto: true }, { mode: true })
    check('Auto, nothing heard: hourly', [pw(tA).auto, pw(tA).listenMin], [true, 60])
    tA.metNearby(wren, 600_000)                         // heard once the link closes: Met never listens with one open
    await lA2.disconnect()
  }
  await until('Auto\'s first listen (15 s on) logs a tag it hadn\'t met: every 5 minutes now', () => tA.metLogEntries().some((e) => e.name === 'Wren') && pw(tA).listenMin === 5, 4000)
  tA.metLeave()
  const crowd = await Promise.all(['Kite', 'Lark', 'Rook', 'Teal'].map((name) => simNeighbour(issuer, { name, message: '', rssi: -50 })))
  const tC = await boot('a tag boots, certified, Pass on Auto', { met: { every: 10 } })
  for (const n of crowd) await tC.seedMetEntry(n, -50, 1_790_000_000)
  tC.seedPin('454545')
  {
    const lC = await connect(tC, '454545')
    await lC.metSettings({ ...(await lC.metSettings()), auto: true }, { mode: true })
    for (const n of crowd) tC.metNearby(n, 600_000)
    await lC.disconnect()
  }
  await until('four tags it has met heard in one listen: a crowd, every 15 minutes', () => pw(tC).listenMin === 15, 4000)
  check('...none of them logged again', tC.metLogEntries().length, 4)
  tC.dispose()

  // Rest and Pass: one listen an hour, the Met bit off; a tag not met wakes it.
  tA.seedPower({ sleepMin: 5 })
  tA.seedMet({ every: 10 })
  await until('a tag with Pass on rests', () => tA.getView().resting, 6000)
  const at = met(tA).listenAt ?? 0
  check('...its next listen an hour on (6 s here); its Met bit off; nobody hears it', [Math.abs(at - Date.now() - 6000) < 400, met(tA).bit, await tA.metHeardAs()],
        [true, false, null])
  check('...Auto stays: its interval is still the 10 it was turned on with', pw(tA).auto, true)
  const finch = await simNeighbour(issuer, { name: 'Finch', message: 'Yo', rssi: -50 })
  tA.metNearby(finch, 600_000)
  await until('a tag it hasn\'t met, heard at that listen, wakes it (a new meeting)', () => !tA.getView().resting && tA.metLogEntries().some((e) => e.name === 'Finch'), 9000)
  check('...woken by Pass: not "in use" (live text and cycling wait), advertising at ~1 s (no boost), its Met bit back',
        [pw(tA).attended, tA.getView().advFastUntil, tA.advertising, met(tA).bit, pw(tA).passWakes, lines(tA, /^\[BIRB\]\[PWR\] woke \(a new meeting\)$/)],
        [false, null, true, true, 1, 1])
  await sleep(1500)
  check('...and the Pass hold keeps it awake 2 hours (12 s here), past its 5 minutes', [tA.getView().resting, (pw(tA).until ?? 0) - Date.now() > 8000], [false, true])
  tA.metLeave()
  tA.dispose()
}

console.log("\n37. New batteries paint the boot screen (QR code and PIN) with the owner's PIN too; a warm reset stays quiet")
{
  const idle = (t: SimTag) => !t.getView().busy && !t.getView().inputBlocked
  const t80 = new SimTag(new MemStore(), { uid: 0x041b07, settings: { refreshMs: 300, timeScale: 0.05, capMs: 600_000 } })
  await until('a 0.41 tag boots', () => t80.getView().phase === 'advertising' && idle(t80), 4000)
  t80.seedPin('418041')
  t80.seedSlot(2, frame(80), 'https://example.com/slot')
  /** Paints started, and when the last one ended. */
  const watch = (t: SimTag) => {
    let paints = 0, endedAt = 0, was = false
    const off = t.subscribe(() => {
      const now = !!t.getView().paint
      if (now && !was) paints++
      if (!now && was) endedAt = Date.now()
      was = now
    })
    return { off, paints: () => paints, endedAt: () => endedAt }
  }
  const showSlot = async (label: string) => {
    await t80.tap(1)
    await until(label, () => t80.getView().cur === 2 && idle(t80), 4000)
  }
  const bootScreen = (pin: string) => renderBootScreen(PANEL_26, { name: t80.name, fw: `FW ${t80.getView().fw.split(' ')[0]}`, pin })
  const skipped = () => t80.getView().log.filter((l) => l === "[BIRB] owner's PIN kept: boot screen skipped").length
  const painted = () => t80.getView().log.filter((l) => l === "[BIRB] new batteries: the boot screen, the owner's PIN in force").length

  await showSlot('a picture on screen (slot 2)')
  {
    const picture = t80.getView().screen.slice()
    const w = watch(t80)
    t80.powerCycle()
    void t80.tap(1)                           // while it paints its boot screen
    await until("new batteries: back, the owner's PIN restored from flash", () => t80.getView().phase === 'advertising' && idle(t80), 4000)
    await sleep(800)                          // the tap would have settled by now
    w.off()
    const v = t80.getView()
    check('...the boot screen painted once, as three presses paint it: the QR code, that PIN, the firmware line',
      [w.paints(), same(v.screen, picture), same(v.screen, bootScreen('418041'))], [1, false, true])
    check('...the slot gone from the screen (cur 0xFF), its link on the NFC chip, a tap during the paint changed nothing',
      [v.cur, v.nfcUrl, v.nfcBootLink, v.busy], [0xff, bootUrl(t80.name), true, null])
    check("...the owner's PIN in force: nothing to change, the tries gone, still kept in flash",
      [t80.currentPin, v.mustChange, v.fails, v.lockedOut, v.pinKept], ['418041', false, 0, false, true])
    check('...logged, and not as a skipped boot screen', [painted(), skipped()], [1, 0])
    check('...then fast advertising for the minute, from when the paint ended',
      [v.advFastUntil !== null && Math.abs(v.advFastUntil - w.endedAt() - t80.getSettings().wakeMs) < 250, t80.fastAdvertising], [true, true])
  }
  {
    // The PIN is enforced as before: a wrong one is refused, the owner's unlocks.
    const l80 = new OdLink()
    await l80.attach(simBluetoothDevice(t80))
    await rejects('a wrong PIN is refused', l80.unlock('000000'), /didn't work/)
    await l80.unlock('418041')
    check("...the owner's unlocks it fully: no new PIN to choose", [l80.getState().unlocked, l80.getState().mustChangePin], [true, false])
    await l80.disconnect()
  }
  await showSlot('the picture again')
  {
    const picture = t80.getView().screen.slice()
    const w = watch(t80)
    t80.softReset()
    await until('a warm reset (the reset pin): back', () => t80.getView().phase === 'advertising' && idle(t80), 4000)
    w.off()
    check('...quiet: no paint, the picture stays, the PIN kept',
      [w.paints(), same(t80.getView().screen, picture), skipped(), t80.currentPin, t80.getView().mustChange], [0, true, 1, '418041', false])
  }
  t80.dispose()
}

console.log("\n38. The Pass flash -- the LED in the owner's colour when a listen logs a tag it hasn't met (PASS_LED)")
{
  const idle = (t: SimTag) => !t.getView().busy && !t.getView().inputBlocked
  const lines = (t: SimTag, re: RegExp) => t.getView().log.filter((l) => re.test(l)).length
  const led = (t: SimTag) => t.getView().met!.passLed
  const pinOf = (p: string) => Array.from(new TextEncoder().encode(p))
  // As in section 36: at T a Met minute is 100 ms, an hour 6 s.
  const issuer = await makeSimIssuer()
  const T = 1 / 600
  const settings = { refreshMs: 60, timeScale: T, capMs: 600_000, liveMinuteMs: 40, wakeMs: 1500 }
  const s8 = new MemStore()
  const t8 = new SimTag(s8, { uid: 0x0a4180, issuer: issuer.pub, settings })
  await until('a 0.41 tag boots', () => t8.getView().phase === 'advertising' && idle(t8), 4000)
  await t8.seedMetCertificate(issuer)
  t8.seedMet({ on: true, every: 10 })
  t8.seedPin('418418')
  /** The colour of each blink, as the panel sees the LED light up. */
  const lit: string[] = []
  let was: string | null = null
  const unsub = t8.subscribe(() => {
    const c = t8.getView().led
    if (c && !was) lit.push(c)
    was = c
  })
  const blinks = (from: number) => lit.slice(from)
  const GREEN = rgb332(0x1c), RED = rgb332(0xe0)

  const l8 = new OdLink()
  await l8.attach(simBluetoothDevice(t8))
  await l8.unlock('418418')
  check('off by default: green, read before anything was stored', await l8.galleryPassLed(), { on: false, colour: 0x1c })
  check('...the panel says the same; nothing flashed', led(t8), { on: false, colour: 0x1c, flashes: 0 })
  let n = lit.length
  check('on, green: the reply says so', await l8.galleryPassLed({ on: true, colour: 0x1c }), { on: true, colour: 0x1c })
  await until('...and the tag shows the colour once: six quick green flashes', () => blinks(n).length === 6, 3000)
  check('...all green; logged as a preview, not a pass', [blinks(n).every((c) => c === GREEN), lines(t8, /^\[BIRB\]\[MET\] pass flash preview 1C$/), led(t8)!.flashes], [true, 1, 0])
  n = lit.length
  check('a custom colour (0x49, a dim lavender): kept as sent', await l8.galleryPassLed({ on: true, colour: 0x49 }), { on: true, colour: 0x49 })
  await until('...shown once in it', () => blinks(n).length === 6 && blinks(n).every((c) => c === rgb332(0x49)), 3000)
  await rejects('colour 0 (no light): refused before it is sent', l8.galleryPassLed({ on: true, colour: 0 }), /too dark/)
  n = lit.length
  check('off, red: no preview', await l8.galleryPassLed({ on: false, colour: 0xe0 }), { on: false, colour: 0xe0 })
  await sleep(1200)
  check('...nothing lit', blinks(n).length, 0)
  // A phone's LED pattern running (0x73, forever with gaps): the preview never cuts in.
  await l8.ledActivate(Uint8Array.from([0x21, 0x03, 0x12, 0x00, 0, 0, 0, 0, 0, 0, 0xfe, 0x00]))
  check('on, red, with a phone\'s pattern running: saved', await l8.galleryPassLed({ on: true, colour: 0xe0 }), { on: true, colour: 0xe0 })
  check('...its preview skipped', [lines(t8, /^\[BIRB\]\[MET\] pass flash skipped: an LED pattern is running$/), lines(t8, /pass flash preview E0/)], [1, 0])
  await l8.ledStop()
  const writes = lines(t8, /^\[BIRB\]\[MET\] pass flash (on|off)/)
  await sleep(1200)                                     // the red preview of the same setting, below
  n = lit.length
  check('the same setting again: answered, not written again (a preview all the same)', await l8.galleryPassLed({ on: true, colour: 0xe0 }), { on: true, colour: 0xe0 })
  await until('...shown once in red', () => blinks(n).length === 6 && blinks(n).every((c) => c === RED), 3000)
  check('...NVM3 untouched', lines(t8, /^\[BIRB\]\[MET\] pass flash (on|off)/), writes)
  await l8.disconnect()
  await until('...the link closed', () => t8.getView().phase === 'advertising' && idle(t8), 3000)
  {
    const r = await raw(t8, [[0x00, 0x79, ...pinOf('418418')], [0x00, 0x78, 0x14, 0x02, 0x1c], [0x00, 0x78, 0x14, 0x81, 0x1c], [0x00, 0x78, 0x14, 0x01, 0x00],
      [0x00, 0x78, 0x14, 0x01], [0x00, 0x78, 0x14, 0x01, 0xe0, 0x00], [0x00, 0x78, 0x14]])
    check('raw PASS_LED: flags bit1, bit7, colour 0 -> E_VALUE; 2 and 4 bytes -> E_LEN; a read -> [14][01][E0]',
          r.slice(1).map(hexs), ['ff 78 0b 14', 'ff 78 0b 14', 'ff 78 0b 14', 'ff 78 06 14', 'ff 78 06 14', '00 78 14 01 e0'])
    const locked = await raw(t8, [[0x00, 0x78, 0x14]])
    check('...PIN-gated like every sub', hexs(locked[0]), 'ff 78 a1')
  }
  t8.flush()
  check('the snapshot keeps NVM3\'s 0x0F440C', s8.snap?.passLed, { flags: 1, colour: 0xe0 })

  // A new meeting flashes, in red; a tag it has met doesn't.
  const wren = await simNeighbour(issuer, { name: 'Wren', message: 'Hi', rssi: -55 })
  n = lit.length
  t8.metNearby(wren, 600_000)
  await until('a listen logs a tag it hadn\'t met: one pass flash', () => t8.metLogEntries().some((e) => e.name === 'Wren') && led(t8)!.flashes === 1, 6000)
  await until('...six quick red flashes', () => blinks(n).length === 6, 3000)
  check('...all red; logged as "pass flash E0"', [blinks(n).every((c) => c === RED), lines(t8, /^\[BIRB\]\[MET\] pass flash E0$/)], [true, 1])
  const listens = () => lines(t8, /^\[BIRB\]\[MET\] (timed|alert|double press) listen:/)
  const l0 = listens()
  n = lit.length
  await until('two more listens with Wren still near', () => listens() >= l0 + 2, 8000)
  check('...met already: no flash', [led(t8)!.flashes, blinks(n).length, t8.metLogEntries().length], [1, 0, 1])
  t8.metLeave()

  // Off: a new tag is logged quietly.
  {
    const l = new OdLink()
    await l.attach(simBluetoothDevice(t8))
    await l.unlock('418418')
    await l.galleryPassLed({ on: false, colour: 0xe0 })
    await l.disconnect()
  }
  const kite = await simNeighbour(issuer, { name: 'Kite', message: '', rssi: -50 })
  n = lit.length
  t8.metNearby(kite, 600_000)
  await until('the flash off: a tag it hadn\'t met is logged', () => t8.metLogEntries().some((e) => e.name === 'Kite'), 6000)
  await sleep(300)
  check('...without a flash', [led(t8)!.flashes, blinks(n).length], [1, 0])
  t8.metLeave()

  // Resting (Smart Power): the hourly listen that meets a tag wakes it, and it flashes.
  {
    const l = new OdLink()
    await l.attach(simBluetoothDevice(t8))
    await l.unlock('418418')
    await l.galleryPassLed({ on: true, colour: 0x03 })
    await l.galleryPower({ on: true, sleepMin: 5 })
    await l.disconnect()
  }
  await until('Smart Power: it rests', () => t8.getView().resting, 6000)
  const finch = await simNeighbour(issuer, { name: 'Finch', message: 'Yo', rssi: -50 })
  n = lit.length
  t8.metNearby(finch, 600_000)
  await until('a resting tag\'s hourly listen meets a tag: woken by Pass, and a blue pass flash',
    () => !t8.getView().resting && t8.metLogEntries().some((e) => e.name === 'Finch') && led(t8)!.flashes === 2, 9000)
  await until('...six quick blue flashes', () => blinks(n).length === 6 && blinks(n).every((c) => c === rgb332(0x03)), 3000)
  t8.metLeave()

  // Saves: anything a set would refuse reads as nothing stored -- off, green.
  const loaded = (passLed: unknown, uid: number) => {
    const st = new MemStore()
    st.snap = { ...s8.snap!, uid, passLed: passLed as SimSnapshot['passLed'] }
    const t = new SimTag(st, { issuer: issuer.pub, settings })
    const v = led(t)
    t.dispose()
    return v && [v.on, v.colour]
  }
  check('a saved setting: kept; flags bit1, colour 0, a string, none -> off, green',
        [loaded({ flags: 1, colour: 0x03 }, 0x0a4181), loaded({ flags: 3, colour: 0x03 }, 0x0a4182), loaded({ flags: 1, colour: 0 }, 0x0a4183),
          loaded({ flags: 1, colour: '1C' }, 0x0a4184), loaded(undefined, 0x0a4185)],
        [[true, 0x03], [false, 0x1c], [false, 0x1c], [false, 0x1c], [false, 0x1c]])

  // A factory reset deletes it.
  {
    const l = new OdLink()
    await t8.tap(1)
    await until('a press wakes it', () => !t8.getView().resting && idle(t8), 3000)
    await l.attach(simBluetoothDevice(t8))
    await l.unlock('418418')
    check('before the reset: on, blue', await l.galleryPassLed(), { on: true, colour: 0x03 })
    t8.setSettings({ timeScale: 0.05 })                 // the wipe waits for its ack to go (300 ms, before timeScale)
    await l.factoryReset()
    t8.setSettings({ timeScale: T })
  }
  await until('a factory reset: the Pass flash off, green again', () => t8.getView().phase === 'advertising' && idle(t8)
    && led(t8)!.on === false && led(t8)!.colour === 0x1c, 6000)
  t8.flush()
  check('...nothing stored', s8.snap?.passLed, null)

  unsub()
  t8.dispose()
}

console.log('\n39. The 4.2" screen (400 x 300, landscape its own way up) -- 32 KiB slots, 8 of them, the Met log after them; the 2.6" layout as it was')
{
  const idle = (t: SimTag) => !t.getView().busy && !t.getView().inputBlocked
  const has = (t: SimTag, re: RegExp) => t.getView().log.some((l) => re.test(l))
  const PAL = [{ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 }, { r: 255, g: 255, b: 0 }, { r: 255, g: 0, b: 0 }]
  const robin = { name: 'Robin', message: 'hi', pub: Uint8Array.from({ length: 33 }, (_, i) => i + 2), addr: Uint8Array.of(1, 2, 3, 4, 5, 6) }
  const store9 = new MemStore()
  const t9 = new SimTag(store9, { uid: 0x042042, settings: { refreshMs: 120, timeScale: 0.05, capMs: 600_000 } })
  await until('a 2.6" tag boots', () => t9.getView().phase === 'advertising' && idle(t9))
  t9.seedPin('424242')
  t9.seedSlot(3, frame(90), 'https://example.com/small')    // 0x2F000..0x34000
  t9.seedSlot(10, frame(91))                                // 0x52000..0x57000
  await t9.seedMetEntry(robin, -60, 1_790_000_000)          // its log's first unit: 0x5C000
  const connect = async () => { const l = new OdLink(); await l.attach(simBluetoothDevice(t9)); await l.unlock('424242'); return l }
  {
    const l = await connect()
    const i = await l.galleryInfo()
    check('the 2.6": 12 slots of 20 KiB, its Home Assistant slot 12', [i.slotCount, i.strideKb, i.frameBytes, i.haSlot, i.ready], [12, 20, 16_560, 11, true])
    const m = await l.metSettings()
    check('...its Met log from 0x5C000: 33 units, 1,221 entries, one in it', [t9.getView().met?.units, m.cap, m.nextSeq - m.firstSeq], [33, 1221, 1])
    await l.disconnect()
  }
  // Fit the 4.2": its config (panel 0x3A, 400 x 300), new batteries.
  t9.setScreen('4.2')
  await until('...fitted the 4.2" and booted again', () => t9.getView().phase === 'advertising' && idle(t9), 6000)
  {
    const v = t9.getView()
    check('the glass is the 4.2": 400 x 300, 30,000 B', [v.panel.key, v.panel.nativeWidth, v.panel.nativeHeight, v.screen.length], ['4.2', 400, 300, 30_000])
    check('new batteries paint the boot screen, laid out landscape on its raster, the PIN kept',
          [v.pin, same(v.screen, renderBootScreen(PANEL_42, { name: t9.name, fw: `FW ${v.fw.split(' ')[0]}`, pin: '424242' }))], ['424242', true])
    check('8 slots, all empty (the 2.6" ones are elsewhere on the chip, at another stride)', v.used, new Array(8).fill(false))
    check('...way up: nothing stored, which is its landscape', [v.orient, orientationLabel('portrait', v.panel)], [null, 'Landscape'])
    check('the RTT log: the Met log\'s area moved', has(t9, /log area now at 0x60000: 0 of 1 units/), true)
  }
  let l9 = await connect()
  const i9 = await l9.galleryInfo()
  check('INFO rev 9: 400 x 300, inks as drawn, 30,000 B frames, 32 KiB slots, 8 of them, Home Assistant\'s slot 8',
        [i9.rev, i9.panelWidth, i9.panelHeight, i9.panelSwapsRedYellow, i9.frameBytes, i9.strideKb, i9.slotCount, i9.haSlot, i9.ready, i9.metLog],
        [9, 400, 300, false, 30_000, 32, 8, 7, true, true])
  check('...which the page takes for the 4.2" panel', panelOfInfo(i9)?.key, '4.2')
  {
    const cfg = parseConfig((await l9.readConfig())!)
    check('the config says so: panel 0x3A, 400 x 300, byte for byte the sample one', [cfg.display?.panelId, cfg.display?.widthPx, cfg.display?.heightPx,
      same((await l9.readConfig())!, sampleConfigBlob(PANEL_42))], [0x3a, 400, 300, true])
    const m = await l9.metSettings()
    check('Met after the slots, from 0x60000: 29 units, 1,073 of the largest entries; the 2.6"\'s unit was under the slots now', [t9.getView().met?.units, m.cap, m.nextSeq - m.firstSeq], [29, 1073, 0])
  }
  await rejects('a 2.6" frame is refused before anything is sent', l9.pushFrame(frame(92)), /for the 2\.6-inch screen, but this tag has the 4\.2-inch one/)
  // A picture at rot 0: 400 x 300, four bands top to bottom.
  const N = displaySize('portrait', PANEL_42)
  const bands = packPanelNative(Uint8Array.from({ length: N.width * N.height }, (_, i) => Math.floor(i / N.width / (N.height / 4))), PAL, 'portrait', PANEL_42)
  await l9.pushFrame(bands)
  check('a 4.2" frame straight to the screen', same(t9.getView().screen, bands), true)
  // Live text in a box as wide as the screen: 400 px, which only 0.42 takes.
  const wide = encodeLayout({ rot: 0, periodMin: 0, boxes: [{ x: 0, y: 270, w: 400, scale: 3, ink: 3, fill: 1, align: 2, tpl: 'BATT {battV}V' }] }, liveMaxWidth(PANEL_42))
  check('slot 7 stored with a 400 px live box and a link', await l9.galleryStore(6, bands, 'https://example.com/big', wide), crc32(bands))
  await rejects('a 9th slot does not exist', l9.galleryStore(8, bands), /no slot with that number/)
  check('LIST gives 8', (await l9.galleryList(i9.slotCount)).map((x) => [x.slot, x.used]),
        [[0, false], [1, false], [2, false], [3, false], [4, false], [5, false], [6, true], [7, false]])
  check('...and the layout back as stored', decodeLayout((await l9.readLive(6))!).boxes[0].w, 400)
  await l9.galleryShow(6)
  await until('slot 7 shown', () => t9.getView().cur === 6 && idle(t9), 6000)
  {
    const s9 = t9.getSettings()
    const want = renderLive(bands, wide, readingsNow(s9.tempC, s9.batteryMv), null, PANEL_42)
    check('shown with its live text, drawn on the 400 x 300 raster', same(t9.getView().screen, want), true)
    const inks = unpackPanelNative(t9.getView().screen, 'portrait', PANEL_42)
    check('...right-aligned in red up to x 399, past the 360 px the small panels take',
          Array.from({ length: 21 }, (_, dy) => inks[(270 + dy) * 400 + 399]).includes(3), true)
  }
  // Portrait on the 4.2" is rot 1: 300 x 400.
  check('turned to portrait: ORIENT rot 1 (landscape by key, portrait to see)', [await l9.galleryOrientation(1), (await l9.galleryInfo()).rot, orientationLabel('landscape', PANEL_42)], [1, 1, 'Portrait'])
  const T = displaySize('landscape', PANEL_42)
  const tall = Uint8Array.from({ length: T.width * T.height }, (_, i) => (i % T.width < 10 ? 3 : 1))   // a red stripe down the left
  const tallFrame = packPanelNative(tall, PAL, 'landscape', PANEL_42)
  check('a portrait picture: 300 x 400, packed into the same 30,000 B', [T, tallFrame.length], [{ width: 300, height: 400 }, 30_000])
  await l9.galleryStore(0, tallFrame)
  await l9.galleryStore(7, bands)
  check('...stored and read back the same way up', unpackPanelNative(tallFrame, 'landscape', PANEL_42).every((k, i) => k === (tall[i] === 3 ? 3 : 1)), true)
  // Live text on 0.42 takes 400 on any panel; the page sends more than 360 only to a 4.2".
  await l9.disconnect()
  // Back to the 2.6": its slot 4 survives (the 4.2"'s slots 1 and 8 didn't reach it), its slot 11 doesn't (under the 4.2"'s slot 7).
  t9.setScreen('2.6')
  await until('...the 2.6" again', () => t9.getView().phase === 'advertising' && idle(t9), 6000)
  {
    const v = t9.getView()
    check('12 slots again; slot 4 is back as it was, slot 11 was written over by the 4.2"', [v.used.length, v.used[3], v.used[10], v.urls[3]],
          [12, true, false, 'https://example.com/small'])
    l9 = await connect()
    const i = await l9.galleryInfo()
    check('INFO: 12 slots of 20 KiB, 16,560 B, Met from 0x5C000 (33 units) -- 0.41\'s layout exactly', [i.slotCount, i.strideKb, i.frameBytes, t9.getView().met?.units], [12, 20, 16_560, 33])
    check('...the slot reads back as stored', (await l9.galleryList(12))[3].crc32, crc32(frame(90)))
    await l9.disconnect()
  }
  // The 2.6"'s log starts again at 0x5C000: over the 4.2"'s slot 8 (0x58000..0x5FFFF).
  await t9.seedMetEntry(robin, -61, 1_790_000_100)
  t9.setScreen('4.2')
  await until('...and the 4.2" once more', () => t9.getView().phase === 'advertising' && idle(t9), 6000)
  check('the 4.2"\'s slots 1 and 7 are back; slot 8 went under the 2.6"\'s Met log', [t9.getView().used[0], t9.getView().used[6], t9.getView().used[7]], [true, true, false])
  t9.flush()
  t9.dispose()
  // A page reload keeps what's in flash, at both strides.
  const re9 = new SimTag(store9)
  await until('a page reload', () => re9.getView().phase === 'advertising' && idle(re9), 6000)
  check('...the 4.2"\'s slots 1 and 7 read', [re9.slotCount, re9.getView().used[0], re9.getView().used[6]], [8, true, true])
  re9.setScreen('2.6')
  await until('...and the 2.6"', () => re9.getView().phase === 'advertising' && idle(re9), 6000)
  check('...whose slot 4 was kept through it all', [re9.slotCount, re9.getView().used[3], re9.getView().used[10]], [12, true, false])
  re9.dispose()
  // A 4.2" on a 256 KiB chip (or one whose size byte means nothing): one slot's room kept for Met, so Pass still works.
  for (const size of [0x12, 0x40]) {
    const t = new SimTag(new MemStore(), { uid: 0x042256 + size, jedec: [0x85, 0x60, size], settings: { refreshMs: 120, timeScale: 0.05, capMs: 600_000 } })
    await until(`a tag with size byte 0x${size.toString(16)} boots`, () => t.getView().phase === 'advertising' && idle(t))
    t.setScreen('4.2')
    await until('...fitted the 4.2"', () => t.getView().phase === 'advertising' && idle(t), 6000)
    check(`size byte 0x${size.toString(16)}: 3 slots of 32 KiB (end 0x38000), a Met log of 5 units after them`,
          [t.slotCount, t.getView().met?.units, has(t, /log area now at 0x38000/)], [3, 5, true])
    t.dispose()
  }
}

console.log('\n40. The setup lock and slot options -- a home picture, or a few in auto-cycle (the wire and come-back: section 41)')
{
  const idle = (t: SimTag) => !t.getView().busy && !t.getView().inputBlocked
  const lines = (t: SimTag, re: RegExp) => t.getView().log.filter((l) => re.test(l)).length
  const pinOf = (p: string) => Array.from(new TextEncoder().encode(p))
  // Met's and Smart Power's minutes run at T (a minute 100 ms, five 0.5 s);
  // a tag minute (auto-cycle, a slot's time) is `minute` ms, 100 unless said.
  const T = 1 / 600
  const PIN = '434343'
  const D = SLOT_OPTS_DEFAULT
  let uid = 0x0a4300
  const boot = async (label: string, o: { store?: MemStore; minute?: number; jedec?: number[] } = {}) => {
    const t = new SimTag(o.store ?? new MemStore(), { uid: uid++, jedec: o.jedec,
      settings: { refreshMs: 60, timeScale: T, capMs: 600_000, liveMinuteMs: o.minute ?? 100, wakeMs: 1500 } })
    await until(label, () => t.getView().phase === 'advertising' && idle(t), 6000)
    t.seedPin(PIN)
    return t
  }
  const connect = async (t: SimTag) => { const l = new OdLink(); await l.attach(simBluetoothDevice(t)); await l.unlock(PIN); return l }
  /** Close a link and wait for the tag to advertise again (the close is a main-loop job). */
  const bye = async (t: SimTag, l: OdLink) => { await l.disconnect(); await until('...the link closed', () => t.advertising && idle(t), 4000) }
  const unlock = [0x00, 0x79, ...pinOf(PIN)]
  const op = (...b: number[]) => [0x00, 0x78, 0x15, ...b]
  /** Paints started on the tag from now. */
  const watch = (t: SimTag) => {
    let n = 0, was = false
    const off = t.subscribe(() => { const p = !!t.getView().paint; if (p && !was) n++; was = p })
    return { off, paints: () => n }
  }
  const at = (t: SimTag, cur: number) => () => t.getView().cur === cur && idle(t) && !t.getView().paint
  const set = async (t: SimTag, slot: number, o: Partial<typeof D>) => {
    const l = await connect(t)
    await l.galleryOpts({ slot, opts: { ...D, ...o } }, t.slotCount)
    await bye(t, l)
  }

  // The lock, through the app's link.
  const s2 = new MemStore()
  const t2 = await boot('a tag boots', { store: s2 })
  for (const k of [0, 1, 2, 3]) t2.seedSlot(k, frame(60 + k))
  t2.seedScreen(frame(60), 0)
  {
    const l = await connect(t2)
    const i = await l.galleryInfo()
    check('INFO: features bit4 -- slot options, the lock off, no return counting, no NFC taps',
          [i.canSlotOptions, i.setupHidden, i.backSlot, i.backLeftMin, i.nfcTaps], [true, false, null, 0, false])
    check('galleryOpts(): every default', await l.galleryOpts(), { setupHidden: false, quick: false, slots: new Array(12).fill(D) })
    check('the lock on, the byte read first (galleryOptsFlags): quick paint left as it was', [(await l.galleryOptsFlags({ setupHidden: true }))].map((r) => [r.setupHidden, r.quick])[0], [true, false])
    check('...INFO says so', (await l.galleryInfo()).setupHidden, true)
    await rejects('a slot setting the tag would refuse: refused before it is sent', l.galleryOpts({ slot: 1, opts: { ...D, timeMin: 4 } }, 12), /5 minutes or more/)
    await bye(t2, l)
  }
  const lit: string[] = []
  let was: string | null = null
  const unsub = t2.subscribe(() => { const c = t2.getView().led; if (c && !was) lit.push(c); was = c })
  const RED = rgb332(0xe0)
  {
    const w = watch(t2), n = lit.length
    await t2.tap(3)
    await until('three presses: "the setup screen is hidden"', () => lines(t2, /^\[BIRB\]\[GAL\] 3 taps: the setup screen is hidden$/) === 1 && idle(t2), 4000)
    w.off()
    check('...one red blink, nothing painted, the picture stays', [lit.slice(n), w.paints(), t2.getView().cur, lines(t2, /recalling the boot screen/)], [[RED], 0, 0, 0])
  }
  await t2.tap(5)
  await until('five presses: stealth on', () => t2.getView().stealth && idle(t2), 5000)
  {
    const w = watch(t2), n = lit.length
    await t2.tap(3)
    await until('...three in stealth: hidden too', () => lines(t2, /3 taps: the setup screen is hidden$/) === 2 && idle(t2), 4000)
    w.off()
    check('...one red blink, no stealth screen', [lit.slice(n), w.paints()], [[RED], 0])
  }
  await t2.tap(5)
  await until('...stealth off', () => !t2.getView().stealth && idle(t2), 5000)
  t2.seedPin('121212', true)
  await t2.tap(3)
  await until('a random PIN in force: three presses show the setup screen, lock or not', () => lines(t2, /3 taps: recalling the boot screen/) === 1 && idle(t2), 5000)
  t2.seedPin(PIN)
  {
    const w = watch(t2)
    t2.powerCycle()
    await until('new batteries: back', () => t2.getView().phase === 'advertising' && idle(t2), 5000)
    w.off()
    check('...the boot screen painted (the owner\'s PIN in force), the lock kept',
          [w.paints(), same(t2.getView().screen, renderBootScreen(PANEL_26, { name: t2.name, fw: 'FW 0.50.0', pin: PIN })), t2.getView().opts?.setupHidden],
          [1, true, true])
  }
  unsub()
  {
    // Saves: 62 bytes of ver 1 read as they were; another size or version as every default.
    t2.flush()
    const loaded = (opts: string, u: number) => {
      const st = new MemStore()
      st.snap = { ...s2.snap!, uid: u, opts }
      const t = new SimTag(st, { settings: { refreshMs: 60, timeScale: T, capMs: 600_000 } })
      const o = t.getView().opts!
      t.dispose()
      return [o.setupHidden, o.slots[4].out]
    }
    const good = '0101' + '00ffff0000'.repeat(4) + '01ffff0a00' + '00ffff0000'.repeat(7)
    check('a saved ver 1 object: kept; of 61 bytes, or ver 2 of 62: every default',
          [loaded(good, 0x0a43f0), loaded(good.slice(0, -2), 0x0a43f1), loaded('02' + good.slice(2), 0x0a43f2)], [[true, true], [false, false], [false, false]])
  }

  // A press's target.
  await set(t2, 1, { press: 3 })
  t2.seedScreen(frame(61), 1)
  await t2.tap(1)
  await until('slot 2 (index 1) sends a press to slot 4 (index 3)', at(t2, 3), 5000)
  {
    const l = await connect(t2)
    await l.galleryErase(3)
    await bye(t2, l)
  }
  t2.seedScreen(frame(61), 1)
  await t2.tap(1)
  await until('...that slot erased: the next stored slot instead (index 2)', at(t2, 2), 5000)
  t2.seedScreen(frame(60), 0xff)
  await t2.tap(1)
  await until('from no slot on screen (0xFF): the first stored slot', at(t2, 0), 5000)
  await set(t2, 0, { out: true })
  t2.seedScreen(frame(62), 2)
  await t2.longPress()
  await until('a hold: the first stored slot, though it is left out of auto-cycle', at(t2, 0), 5000)
  {
    const l = await connect(t2)
    await l.galleryHomeAssistant(true, true)
    await l.galleryOpts({ slot: 11, opts: { ...D, out: true } }, 12)    // Home Assistant's slot, empty: options all the same
    await bye(t2, l)
  }
  await t2.tap(1)
  await until("Home Assistant has the single press: it wins, nothing painted", () => lines(t2, /1 tap: Home Assistant's/) === 1 && idle(t2), 4000)
  check('...the picture stays', t2.getView().cur, 0)
  {
    const l = await connect(t2)
    await l.galleryHomeAssistant(false)
    check('Home Assistant off: its slot\'s options back to the default', (await l.galleryOpts()).slots[11], D)
    await l.galleryOpts({ slot: 2, opts: { ...D, timeMin: 10 } }, 12)
    await l.galleryStore(2, frame(72))
    check('a picture stored again in a slot keeps its options', (await l.galleryOpts()).slots[2], { ...D, timeMin: 10 })
    const was = lines(t2, /options back to the default/)
    await l.galleryErase(2)
    await l.galleryErase(3)
    check('ERASE: its options back to the default -- written once (slot 4\'s were already)', [(await l.galleryOpts()).slots[2], lines(t2, /options back to the default/) - was], [D, 1])
    await bye(t2, l)
  }

  // Auto-cycle skips the slots left out of it; a slot's own time.
  const t3 = await boot('a tag boots')
  for (const k of [0, 1, 2, 3]) t3.seedSlot(k, frame(70 + k))
  await set(t3, 1, { out: true })
  await set(t3, 2, { timeMin: 15 })
  t3.seedScreen(frame(70), 0)
  {
    const seq: number[] = []
    const off = t3.subscribe(() => { const c = t3.getView().cur; if (seq[seq.length - 1] !== c) seq.push(c) })
    t3.seedCycle(5)
    await until('auto-cycle every 5 min (0.5 s here): four steps', () => seq.length >= 5, 8000)
    off()
    check('...it skips the slot left out of it: indexes 2, 3, 0, 2', seq.slice(0, 5), [0, 2, 3, 0, 2])
  }
  await until('index 2 on screen again', () => t3.getView().cur === 2 && idle(t3) && t3.getView().cycleDue !== null, 6000)
  {
    const left = t3.getView().cycleDue! - Date.now()
    check('...its own 15 min (1.5 s here) before the next step', left > 1200 && left <= 1500, true)
  }
  await until('...then index 3', () => t3.getView().cur === 3 && idle(t3) && t3.getView().cycleDue !== null, 4000)
  {
    const left = t3.getView().cycleDue! - Date.now()
    check('...the shared 5 min (0.5 s) after it', left > 300 && left <= 500, true)
  }
  for (const k of [0, 2, 3]) await set(t3, k, { out: true })
  {
    const w = watch(t3), steps = lines(t3, /auto-cycle: slot/)
    await sleep(1500)
    w.off()
    check('every stored slot left out: auto-cycle paints nothing, and keeps counting', [w.paints(), lines(t3, /auto-cycle: slot/) - steps, t3.getView().cycleMin], [0, 0, 5])
  }
  t3.seedCycle(0)
  check('auto-cycle off: nothing armed', t3.getView().cycleDue, null)
  t3.dispose()

  // At rest (Smart Power): three presses only wake it.
  const t6 = await boot('a tag boots', { minute: 700 })
  t6.seedSlot(0, frame(100)); t6.seedSlot(1, frame(101))
  await raw(t6, [unlock, op(0xff, 0x01)])
  t6.seedPower({ sleepMin: 5 })
  t6.seedScreen(frame(100), 0)
  await until('it rests', () => t6.getView().resting, 4000)
  await t6.tap(3)
  await until('three presses at rest, the lock on: only a wake', () => !t6.getView().resting && lines(t6, /woke from rest$/) === 1 && idle(t6), 4000)
  check('...not "hidden", nothing recalled', [lines(t6, /setup screen is hidden/), lines(t6, /recalling the boot screen/)], [0, 0])
  t6.dispose()
}

console.log('\n41. Come back to the slot pressed from -- on time, with the owner\'s link open too')
{
  const idle = (t: SimTag) => !t.getView().busy && !t.getView().inputBlocked
  const lines = (t: SimTag, re: RegExp) => t.getView().log.filter((l) => re.test(l)).length
  const pinOf = (p: string) => Array.from(new TextEncoder().encode(p))
  // Smart Power's minutes run at T (five 0.5 s); a tag minute (a come-back
  // time, auto-cycle) is `minute` ms, 200 unless said. The owner's link must be
  // quiet for 0.3 s (LINK_QUIET_MS, 3 s on the tag) before a return paints over it.
  const T = 1 / 600
  const QUIET = 300
  const PIN = '454545'
  const D = SLOT_OPTS_DEFAULT
  let uid = 0x0a4500
  const boot = async (label: string, o: { store?: MemStore; minute?: number; jedec?: number[] } = {}) => {
    const t = new SimTag(o.store ?? new MemStore(), { uid: uid++, jedec: o.jedec,
      settings: { refreshMs: 60, timeScale: T, capMs: 600_000, liveMinuteMs: o.minute ?? 200, wakeMs: 1500, quietMs: QUIET } })
    await until(label, () => t.getView().phase === 'advertising' && idle(t), 6000)
    t.seedPin(PIN)
    return t
  }
  const connect = async (t: SimTag) => { const l = new OdLink(); await l.attach(simBluetoothDevice(t)); await l.unlock(PIN); return l }
  const bye = async (t: SimTag, l: OdLink) => { await l.disconnect(); await until('...the link closed', () => t.advertising && idle(t), 4000) }
  const unlock = [0x00, 0x79, ...pinOf(PIN)]
  const op = (...b: number[]) => [0x00, 0x78, 0x15, ...b]
  const INFO = [0x00, 0x78, 0x00]
  const u32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24]
  const D5 = [0x00, 0xff, 0xff, 0x00, 0x00]
  const dflt = (n: number) => Array.from({ length: n }, () => D5)
  const zeros = (n: number) => new Array<number>(n).fill(0)
  /** The whole OPTS reply as hex: the entries, then every slot's come-back time. */
  const table = (flags: number, entries: number[][], backs: number[] = zeros(entries.length)) =>
    hexs([0x00, 0x78, 0x15, flags, entries.length, ...entries.flat(), ...backs.flatMap((b) => [b & 0xff, b >> 8])])
  /** INFO's opt_flags, back_slot, back_left_min: at 51 + the name's length. */
  const tail = (info: number[]) => hexs(info.slice(51 + info[31], 55 + info[31]))
  /** From now: paints started, when each started and ended (Date.now()), and the slots on screen in turn. */
  const watch = (t: SimTag) => {
    let n = 0, was = false
    const starts: number[] = [], ends: number[] = [], seq: number[] = []
    const off = t.subscribe(() => {
      const v = t.getView(), p = !!v.paint
      if (p && !was) { n++; starts.push(Date.now()) }
      if (!p && was) ends.push(Date.now())
      was = p
      if (seq[seq.length - 1] !== v.cur) seq.push(v.cur)
    })
    return { off, paints: () => n, starts, ends, seq }
  }
  const at = (t: SimTag, cur: number) => () => t.getView().cur === cur && idle(t) && !t.getView().paint
  const back = (t: SimTag) => t.getView().opts?.back ?? null
  const set = async (t: SimTag, slot: number, o: Partial<typeof D>) => {
    const l = await connect(t)
    await l.galleryOpts({ slot, opts: { ...D, ...o } }, t.slotCount)
    await bye(t, l)
  }

  // a. The wire: OPTS's vectors (live-spec 2.22), byte for byte, and the object in NVM3.
  const s1 = new MemStore()
  const t1 = await boot('a 2.6" tag boots (0.47, the stock sim build, which has all of 0.45)', { store: s1 })
  {
    const r = await raw(t1, [unlock, op(), op(0xff, 0x01)])
    check('V1: [15] -> 00 78 15 00 0C, 12 entries at the default, then 12 come-back times of 0 (89 B)', [hexs(r[1]), r[1].length], [table(0, dflt(12)), 89])
    check('V3: 15 FF 01 -> the lock on', hexs(r[2]), table(1, dflt(12)))
    t1.flush()
    check('...NVM3 0x0F440D: ver 2, the flags, 12 entries, 12 come-back times (86 bytes)', [s1.snap?.opts, (s1.snap?.opts?.length ?? 0) / 2],
          ['0201' + '00ffff0000'.repeat(12) + '0000'.repeat(12), 86])
  }
  {
    const r = await raw(t1, [unlock, op(0x00, 0x00, 0x02, 0xff, 0x00, 0x00, 0x01, 0x00), op(0x01, 0x01, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00),
      op(0x03, 0x00, 0xff, 0xff, 0x1e, 0x00, 0x00, 0x00)])
    check('V4, the owner\'s case: 15 00 00 02 FF 00 00 01 00 -> index 0 in auto-cycle, a press to index 2, come back after 1 min', hexs(r[1]),
          table(1, [[0x00, 0x02, 0xff, 0x00, 0x00], ...dflt(11)], [1, ...zeros(11)]))
    check('V5: index 1 left out with no time; index 3 30 min of its own in auto-cycle', [r[2].slice(10, 15), r[2].slice(67, 69), r[3].slice(20, 25)],
          [[0x01, 0xff, 0xff, 0x00, 0x00], [0x00, 0x00], [0x00, 0xff, 0xff, 0x1e, 0x00]])
    t1.flush()
    check('...stored: 86 bytes, index 0\'s come-back at 62', s1.snap?.opts?.slice(124, 128), '0100')
  }
  {
    const bad = [op(0xff, 0x04), op(0x01, 0x02, 0xff, 0xff, 0, 0, 0, 0), op(0x01, 0x00, 0x01, 0xff, 0, 0, 0, 0), op(0x01, 0x00, 0x0c, 0xff, 0, 0, 0, 0),
      op(0x01, 0x00, 0xff, 0x01, 0, 0, 0, 0), op(0x01, 0x00, 0xff, 0xfd, 0, 0, 0, 0), op(0x01, 0x00, 0xff, 0xff, 0xa1, 0x05, 0, 0),
      op(0x01, 0x00, 0xff, 0xff, 0x04, 0x00, 0, 0), op(0x01, 0x01, 0xff, 0xff, 0x01, 0x00, 0, 0), op(0x01, 0x00, 0xff, 0xff, 0, 0, 0x01, 0x00),
      op(0x01, 0x00, 0x00, 0xff, 0, 0, 0xa1, 0x05)]
    const len = [op(0xff), op(0x00, 0x01), op(0x01, 0x01, 0x00, 0xff, 0x0a, 0x00), op(0x01, 0x00, 0x00, 0xff, 0, 0, 0x01), op(0x01, 0x00, 0x00, 0xff, 0, 0, 0x01, 0, 0)]
    const slotErr = [op(0x0c, 0x00, 0xff, 0xff, 0, 0, 0, 0), op(0xff, 0x00, 0xff, 0xff, 0, 0, 0, 0)]
    const ok = [op(0x01, 0x00, 0xff, 0xfe, 0x05, 0, 0, 0), op(0x01, 0x01, 0x00, 0xff, 0, 0, 0xa0, 0x05), op(0x01, 0x00, 0x00, 0xff, 0x05, 0, 0x01, 0)]
    const r = await raw(t1, [unlock, ...bad, ...len, ...slotErr, ...ok, op()])
    check('V6: flags bit2, sflags bit1, a press to itself or index 12, a tap to itself or FD, 1,441 min, 4 min in auto-cycle, left out with 1 min, '
          + 'a come-back with a press to the next, a come-back of 1,441 min -> E_VALUE', r.slice(1, 12).map(hexs), new Array(11).fill('ff 78 0b 15'))
    check('...15 FF, 15 00 01, 0.43\'s 7 bytes, 8 and 10 bytes -> E_LEN', r.slice(12, 17).map(hexs), new Array(5).fill('ff 78 06 15'))
    check('...index 12 of 12, and FF -> E_SLOT', r.slice(17, 19).map(hexs), ['ff 78 01 15', 'ff 78 01 15'])
    check('...taken: a tap to the next with 5 min; left out, a press to index 0, back after a day; 5 min, a press to index 0, back after 1',
          [r[19].slice(10, 15), r[19][67], r[20].slice(10, 15), r[20].slice(67, 69), r[21].slice(10, 15), r[21].slice(67, 69)],
          [[0x00, 0xff, 0xfe, 0x05, 0x00], 0, [0x01, 0x00, 0xff, 0x00, 0x00], [0xa0, 0x05], [0x00, 0x00, 0xff, 0x05, 0x00], [0x01, 0x00]])
    check('...the refusals changed nothing else', hexs(r[22]),
          table(1, [[0x00, 0x02, 0xff, 0x00, 0x00], [0x00, 0x00, 0xff, 0x05, 0x00], D5, [0x00, 0xff, 0xff, 0x1e, 0x00], ...dflt(8)], [1, 1, ...zeros(10)]))
    check('...PIN-gated like every sub', hexs((await raw(t1, [op()]))[0]), 'ff 78 a1')
  }
  {
    const r = await raw(t1, [unlock, op(0x00, 0x00, 0xff, 0xff, 0, 0, 0, 0), op(0x01, 0x00, 0xff, 0xff, 0, 0, 0, 0), op(0x03, 0x00, 0xff, 0xff, 0, 0, 0, 0), op(0xff, 0x00)])
    check('V7: every entry, every come-back and the lock back to the default', hexs(r[4]), table(0, dflt(12)))
    t1.flush()
    check('...the object deleted', s1.snap?.opts, null)
    const w0 = lines(t1, /^\[BIRB\]\[PREFS\] three presses/)
    await raw(t1, [unlock, op(0xff, 0x01), op(0xff, 0x01), op(0xff, 0x00)])
    t1.flush()
    check('...from the defaults the lock on, on again, off: written twice (the same is not written again), deleted',
          [lines(t1, /^\[BIRB\]\[PREFS\] three presses/) - w0, s1.snap?.opts], [2, null])
  }
  {
    // Saves: 86 bytes of version 2; another size or version reads as every default.
    const loaded = (opts: string, u: number) => {
      const st = new MemStore()
      st.snap = { ...s1.snap!, uid: u, opts }
      const t = new SimTag(st, { settings: { refreshMs: 60, timeScale: T, capMs: 600_000 } })
      const o = t.getView().opts!
      t.dispose()
      return [o.setupHidden, o.slots[0].press, o.slots[0].backMin]
    }
    const v2 = '0201' + '0002ff0000' + '00ffff0000'.repeat(11) + '0100' + '0000'.repeat(11)
    check('a saved object of version 2 (86 bytes): as stored; ver 1 at 86 bytes, ver 2 at 62, or 60 bytes: every default',
          [loaded(v2, 0x0a45f0), loaded('01' + v2.slice(2), 0x0a45f1), loaded(v2.slice(0, 124), 0x0a45f2), loaded(v2.slice(0, 120), 0x0a45f3)],
          [[true, 2, 1], [false, null, 0], [false, null, 0], [false, null, 0]])
  }
  t1.setScreen('4.2')
  await until('...fitted the 4.2" (new batteries)', () => t1.getView().phase === 'advertising' && idle(t1), 6000)
  {
    const r = await raw(t1, [unlock, op(), op(0x08, 0x00, 0xff, 0xff, 0, 0, 0, 0), op(0x07, 0x01, 0x08, 0xff, 0, 0, 0, 0)])
    check('V2 on the 4.2": [15] -> 8 entries, 8 come-back times (61 B)', [hexs(r[1]), r[1].length], [table(0, dflt(8)), 61])
    check('...index 8 -> E_SLOT; a press to index 8 -> E_VALUE', [hexs(r[2]), hexs(r[3])], ['ff 78 01 15', 'ff 78 0b 15'])
  }
  t1.dispose()
  {
    const t0 = await boot('a tag whose memory chip has no room for slots', { jedec: [0x85, 0x60, 0x10] })
    const r = await raw(t0, [unlock, op(), op(0x00, 0x00, 0xff, 0xff, 0, 0, 0, 0)])
    check('...a read: count 0 (5 B); a slot -> E_SLOT', r.slice(1).map(hexs), ['00 78 15 00 00', 'ff 78 01 15'])
    t0.dispose()
  }

  // b. V8: slot 1 sends a press to slot 3 and comes back after 1 min -- set from the app,
  //    whose link stays open and idle (no keep-alives), as on a phone. A tag minute 1 s.
  {
    const t = await boot('a tag boots (a tag minute 1 s)', { minute: 1000 })
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(120 + k))
    t.seedScreen(frame(120), 0)
    const l = await connect(t)
    await l.galleryOpts({ setupHidden: true })
    await l.galleryOpts({ slot: 0, opts: { ...D, press: 2, backMin: 1 } }, 12)
    check('set from the app: slot 1 (index 0) in auto-cycle, a press to slot 3 (index 2), come back after 1 min',
          (await l.galleryOpts()).slots[0], { ...D, press: 2, backMin: 1 })
    const w = watch(t)
    await t.tap(1)
    await until('a single press, the app connected: slot 3 (index 2)', at(t, 2), 5000)
    const shown = w.ends[0]
    await sleep(Math.max(0, shown + 400 - Date.now()))
    const i1 = await l.galleryInfo()
    check('...INFO: cur 2; index 0 (the slot pressed from) comes back in 1 min; the lock on',
          [i1.currentSlot, i1.backSlot, i1.backLeftMin, i1.setupHidden, i1.canComeBack], [2, 0, 1, true, true])
    await until('...back to index 0 by itself, the app still connected', at(t, 0), 4000)
    const took = w.starts[1] - shown
    check(`...1 min after slot 3's paint ended (${took} ms; not at the link's idle close)`, took >= 990 && took < 1250, true)
    check('...the link still open, the owner\'s', [t.getView().phase, t.getView().ownerLink, l.getState().phase], ['connected', true, 'ready'])
    const i2 = await l.galleryInfo()
    check('...INFO: cur 0, nothing pending', [i2.currentSlot, i2.backSlot, i2.backLeftMin, i2.setupHidden], [0, null, 0, true])
    w.off()
    check('...two paints, never slot 2 (index 1)', [w.paints(), w.seq.includes(1)], [2, false])
    check('...logged', [lines(t, /^\[BIRB\]\[GAL\] back to slot 0 in 1 min$/), lines(t, /^\[BIRB\]\[GAL\] back to slot 0$/)], [1, 1])
    await bye(t, l)
    const r = await raw(t, [unlock, INFO])
    check('...INFO on the wire: cur 0, tail 01 FF 00 00', [r[1][11], tail(r[1])], [0, '01 ff 00 00'])
    t.dispose()
  }
  {
    // The same with auto-cycle every 15 min (1.5 s; a tag minute 0.1 s) and index 0 in it.
    const t = await boot('a tag boots (a tag minute 0.1 s)', { minute: 100 })
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(130 + k))
    t.seedScreen(frame(130), 0)
    const l = await connect(t)
    await l.galleryOpts({ slot: 0, opts: { ...D, press: 2, backMin: 1 } }, 12)
    await l.galleryCycle(15)
    const w = watch(t)
    await t.tap(1)
    await until('auto-cycle every 15 min, the app connected: a press shows index 2', at(t, 2), 5000)
    check('...the rotation waits: its timer is the return\'s', t.getView().cycleDue, back(t)?.at)
    await until('...1 min later: index 0, the app still connected', () => at(t, 0)() && t.getView().phase === 'connected', 3000)
    const ret = w.ends[1]
    const next = t.getView().cycleDue
    check('...then auto-cycle counts a whole 15 min from the return', next !== null && Math.abs(next - ret - 1500) < 100, true)
    await bye(t, l)
    await until('...the app gone: the next step, index 1', at(t, 1), 3000)
    w.off()
    check('...a whole period after the return; index 0, 2, 0, 1', [w.starts[2] - ret >= 1450, w.seq], [true, [0, 2, 0, 1]])
    t.dispose()
  }
  {
    // The rotation with no link: a 30 min jump (3 s), auto-cycle every 15 min, the slot pressed from 20 min of its own.
    const t = await boot('a tag boots (a tag minute 0.1 s)', { minute: 100 })
    for (const k of [0, 1, 2, 3]) t.seedSlot(k, frame(140 + k))
    await set(t, 0, { press: 2, backMin: 30, timeMin: 20 })
    await set(t, 2, { out: true })
    t.seedScreen(frame(140), 0)
    t.seedCycle(15)
    const w = watch(t)
    await t.tap(1)
    await until('a press: index 2 (left out of auto-cycle)', at(t, 2), 5000)
    const r = await raw(t, [unlock, INFO])
    check('...INFO: cur 2, tail 00 00 1E 00 -- index 0 comes back in 30 min', [r[1][11], tail(r[1])], [2, '00 00 1e 00'])
    await until('...30 min later: index 0', at(t, 0), 5000)
    const ret = w.ends[1]
    check('...no auto-cycle step during the jump', w.seq, [0, 2, 0])
    await until('...then index 0\'s own 20 min: index 1', at(t, 1), 4000)
    check('...counted from the return', w.starts[2] - ret >= 1950 && w.starts[2] - ret < 2400, true)
    w.off()
    t.dispose()
  }

  // c. The app's requests are never painted over: the return waits for 0.3 s of quiet on the owner's link, and no longer.
  {
    const t = await boot('a tag boots (a tag minute 1 s)', { minute: 1000 })
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(150 + k))
    t.seedScreen(frame(150), 0)
    const l = await connect(t)
    await l.galleryOpts({ slot: 0, opts: { ...D, press: 2, backMin: 1 } }, 12)
    const w = watch(t)
    await t.tap(1)
    await until('index 2, the app connected', at(t, 2), 5000)
    const due = back(t)!.at!
    await sleep(Math.max(0, due - 100 - Date.now()))
    await l.galleryInfo()
    const asked = Date.now()
    await until('an INFO 0.1 s before it was due: back to index 0', at(t, 0), 3000)
    const after = w.starts[1] - asked
    check(`...once the link had been quiet 0.3 s (${after} ms after the reply), with nothing else to wake the tag`, after >= 250 && after < 420, true)
    await t.tap(1)
    await until('index 2 again', at(t, 2), 5000)
    const due2 = back(t)!.at!
    await l.galleryCycle(15)
    await l.galleryOpts({ slot: 2, opts: { ...D, timeMin: 30 } }, 12)
    await l.galleryOpts({ slot: 0, opts: { ...D, press: 2, backMin: 5 } }, 12)
    check('...a CYCLE change and OPTS sets (the slot on screen, and the slot that comes back) meanwhile: the same due time',
          [back(t)?.at, t.getView().cycleDue], [due2, due2])
    let last = 0
    while (Date.now() < due2 + 800) { await l.galleryInfo(); last = Date.now(); await sleep(150) }
    check('...the app asking every 0.15 s past the due time: still index 2', t.getView().cur, 2)
    await until('...it stops: back to index 0', at(t, 0), 3000)
    const gap = w.starts[3] - last
    check(`...0.3 s after its last request (${gap} ms)`, gap >= 250 && gap < 420, true)
    await bye(t, l)
    t.dispose()
  }

  // d, e. A link not unlocked on the owner's PIN holds it until it closes; an upload until it ends; S emptied: nothing comes back.
  {
    const t = await boot('a tag boots')
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(160 + k))
    await set(t, 0, { press: 2, backMin: 1 })
    t.seedScreen(frame(160), 0)
    await t.tap(1)
    await until('index 0 -> index 2', at(t, 2), 5000)
    const lk = t.connect(() => {}, () => {})
    await sleep(Math.max(0, back(t)!.at! + 600 - Date.now()))
    check('a link that never unlocks, past the due time: still index 2', t.getView().cur, 2)
    lk.close()
    await until('...it closes: back to index 0', at(t, 0), 3000)
    await t.tap(1)
    await until('index 2 again', at(t, 2), 5000)
    const got: number[][] = []
    const up = t.connect((b) => got.push(Array.from(b)), () => {})
    await up.write(Uint8Array.from(unlock))
    await up.write(Uint8Array.from([0x00, 0x78, 0x02, 5, ...u32(16560), ...u32(0)]))
    await sleep(Math.max(0, back(t)!.at! + 600 - Date.now()))
    check('an upload open on the owner\'s quiet link, past the due time: still index 2', [t.getView().cur, hexs(got[1] ?? [])], [2, '00 78 02'])
    await up.write(Uint8Array.from([0x00, 0x78, 0x04]))
    await until('...WRITE_END (cut short): back to index 0, over the open link', () => at(t, 0)() && t.getView().phase === 'connected', 3000)
    up.close()
    await until('...closed', () => t.advertising && idle(t), 3000)
    await t.tap(1)
    await until('index 2 again', at(t, 2), 5000)
    const r = await raw(t, [unlock, [0x00, 0x78, 0x02, 0, ...u32(16560), ...u32(0)], [0x00, 0x78, 0x04]])
    check('...an upload into index 0 cut short: E_PROGRAM, index 0 empty', [hexs(r[2]), t.getView().used[0]], ['ff 78 05 04', false])
    const w = watch(t)
    await sleep(Math.max(0, back(t)!.at! + 500 - Date.now()))
    w.off()
    check('...its due time: nothing painted, the return over, index 2 stays', [w.paints(), back(t), t.getView().cur], [0, null, 2])
    t.dispose()
  }

  // f. A press during the jump follows the slot on screen.
  {
    const t = await boot('a tag boots (a tag minute 0.1 s)', { minute: 100 })
    for (const k of [0, 1, 2, 3]) t.seedSlot(k, frame(180 + k))
    await set(t, 0, { press: 2, backMin: 20 })
    t.seedScreen(frame(180), 0)
    await t.tap(1)
    await until('index 0 -> index 2 (back after 20 min, 2 s)', at(t, 2), 5000)
    await t.tap(1)
    await until('a press during the jump: index 2\'s own, the next slot (index 3)', at(t, 3), 5000)
    check('...the return over, auto-cycle counting from index 3 as ever', back(t), null)
    {
      const w = watch(t)
      await sleep(2200)
      w.off()
      check('...nothing comes back', [w.paints(), t.getView().cur], [0, 3])
    }
    await set(t, 2, { press: 1, backMin: 10 })
    t.seedScreen(frame(180), 0)
    await t.tap(1)
    await until('index 0 -> index 2 again', at(t, 2), 5000)
    await t.tap(1)
    await until('...a press during the jump, index 2 with a come-back of its own: index 1', at(t, 1), 5000)
    check('...now index 2 comes back', back(t)?.to, 2)
    await until('...after its 10 min: index 2, not index 0', at(t, 2), 3000)
    check('...nothing pending after it', back(t), null)
    await set(t, 2, { press: 0 })
    t.seedScreen(frame(180), 0)
    await t.tap(1)
    await until('index 0 -> index 2 again', at(t, 2), 5000)
    await t.tap(1)
    await until('...a press during the jump to index 0 itself: index 0, the return over', () => at(t, 0)() && back(t) === null, 5000)
    t.dispose()
  }

  // g. The hold, three presses and a phone's picture end it; three hidden presses and stealth keep it.
  {
    const t = await boot('a tag boots (a tag minute 0.1 s)', { minute: 100 })
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(190 + k))
    await set(t, 1, { press: 2, backMin: 20 })
    const jump = async (label: string) => {
      t.seedScreen(frame(191), 1)
      await t.tap(1)
      await until(label, () => at(t, 2)() && back(t)?.to === 1, 5000)
    }
    await jump('index 1 -> index 2 (back after 20 min, 2 s)')
    await t.longPress()
    await until('a hold during the jump: the first slot (index 0), the return over', () => at(t, 0)() && back(t) === null, 5000)
    await jump('again')
    await t.tap(3)
    await until('three presses: the boot screen, the return over',
      () => lines(t, /3 taps: recalling the boot screen/) === 1 && idle(t) && !t.getView().paint && back(t) === null, 5000)
    check('...cur 0xFF', t.getView().cur, 0xff)
    await jump('again')
    {
      const l = await connect(t)
      await l.pushFrame(frame(199))
      check('a phone\'s own picture: the return over', [t.getView().cur, back(t)], [0xff, null])
      await bye(t, l)
    }
    {
      const l = await connect(t)
      await l.galleryOpts({ setupHidden: true })
      await l.galleryOpts({ slot: 1, opts: { ...D, press: 2, backMin: 60 } }, 12)
      await bye(t, l)
    }
    await jump('the lock on, back after 60 min (6 s): again')
    const due = back(t)!.at
    await t.tap(3)
    await until('three presses, hidden: one red blink', () => lines(t, /3 taps: the setup screen is hidden$/) === 1 && idle(t), 4000)
    await t.tap(5)
    await until('five presses: stealth on', () => t.getView().stealth && idle(t), 5000)
    check('...the return kept, its time as it was', [back(t)?.to, back(t)?.at], [1, due])
    await until('...in stealth: back to index 1', at(t, 1), 6000)
    await t.tap(5)
    await until('...stealth off', () => !t.getView().stealth && idle(t), 5000)
    t.dispose()
  }

  // h. The double press's minute holds it only while no phone is connected.
  {
    const t = await boot('a tag boots')                      // 10 min is 2 s; the minute 1.5 s
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(200 + k))
    await set(t, 0, { press: 2, backMin: 10 })
    t.seedScreen(frame(200), 0)
    const w = watch(t)
    await t.tap(1)
    await until('index 0 -> index 2', at(t, 2), 5000)
    await t.tap(2)
    await until('a double press: its minute', () => t.getView().wakeUntil !== null && idle(t), 4000)
    const until1 = t.getView().wakeUntil!
    await until('...back to index 0 once the minute is over', at(t, 0), 4000)
    check(`...not before (${w.starts[1] - until1} ms after it)`, w.starts[1] >= until1 - 30 && w.starts[1] < until1 + 400, true)
    w.off()
    const l = await connect(t)
    const w2 = watch(t)
    await t.tap(1)
    await until('the app connected: index 2', at(t, 2), 5000)
    const due = back(t)!.at!
    await t.tap(2)
    await until('a double press with the app connected: its minute waits for the link', () => t.getView().wakeDue && idle(t), 4000)
    await until('...back to index 0 on time all the same, the link open', () => at(t, 0)() && t.getView().phase === 'connected', 4000)
    check(`...on time (${w2.starts[1] - due} ms)`, w2.starts[1] - due < 250, true)
    w2.off()
    await bye(t, l)
    t.dispose()
  }

  // i. ERASE of the slot that comes back ends it; ERASE of the slot on screen doesn't.
  {
    const t = await boot('a tag boots (a tag minute 0.1 s)', { minute: 100 })
    for (const k of [0, 1, 2, 3]) t.seedSlot(k, frame(210 + k))
    await set(t, 0, { press: 2, backMin: 20 })
    t.seedScreen(frame(210), 0)
    t.seedCycle(15)
    await t.tap(1)
    await until('index 0 -> index 2 (2 s)', at(t, 2), 5000)
    {
      const l = await connect(t)
      await l.galleryErase(0)
      check('ERASE of index 0, the slot that would come back: the return over, auto-cycle counting from index 2, index 0\'s options gone',
            [back(t), t.getView().cycleDue !== null, (await l.galleryOpts()).slots[0]], [null, true, D])
      await bye(t, l)
    }
    t.seedCycle(0)
    t.seedSlot(0, frame(210))
    await set(t, 0, { press: 2, backMin: 20 })
    t.seedScreen(frame(210), 0)
    await t.tap(1)
    await until('again', at(t, 2), 5000)
    {
      const l = await connect(t)
      await l.galleryErase(2)
      check('ERASE of index 2, on screen: the return kept', back(t)?.to, 0)
      await bye(t, l)
    }
    await until('...back to index 0', at(t, 0), 4000)
    t.dispose()
  }

  // j. A page reload keeps it; a reset forgets it.
  {
    const s = new MemStore()
    const t = await boot('a tag boots', { store: s })
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(220 + k))
    await set(t, 0, { press: 2, backMin: 10 })
    t.seedScreen(frame(220), 0)
    await t.tap(1)
    await until('index 0 -> index 2 (2 s)', at(t, 2), 5000)
    const due = back(t)!.at
    t.flush()
    t.dispose()
    const re = new SimTag(s)
    check('a page reload: the return kept', back(re), { to: 0, at: due })
    await until('...and it comes back on time', at(re, 0), 4000)
    await re.tap(1)
    await until('again', at(re, 2), 5000)
    const w = watch(re)
    re.softReset()
    await until('a reset during the jump: back', () => re.getView().phase === 'advertising' && idle(re), 4000)
    await sleep(2300)
    w.off()
    check('...forgotten: cur 0xFF, nothing pending, nothing painted', [re.getView().cur, back(re), w.paints()], [0xff, null, 0])
    re.dispose()
  }

  // k. A version 1 table (an old save): its targets, left-out flags and times in auto-cycle kept, every
  // come-back 0; written as version 2 only when it changes.
  {
    const s = new MemStore()
    const v1 = '0101' + '0102ff0100' + '00ffff0000' + '00ffff1e00' + '00ffff0000'.repeat(9)
    let t = await boot('a tag boots', { store: s })
    t.flush()
    t.dispose()
    s.snap = { ...s.snap!, opts: v1 }
    t = new SimTag(s, { settings: { refreshMs: 60, timeScale: T, capMs: 600_000, liveMinuteMs: 200, wakeMs: 1500, quietMs: QUIET } })
    t.softReset()
    await until('reloaded with a 0.43 table saved, then a reset', () => t.getView().phase === 'advertising' && idle(t), 4000)
    check('...logged', lines(t, /^\[BIRB\]\[GAL\] slot options from 0\.43: no come-back times yet$/), 1)
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(230 + k))
    const migrated = table(1, [[0x01, 0x02, 0xff, 0x00, 0x00], D5, [0x00, 0xff, 0xff, 0x1e, 0x00], ...dflt(9)])
    const r = await raw(t, [unlock, op(), op(0x00, 0x01, 0x02, 0xff, 0x00, 0x00, 0x00, 0x00)])
    check('V9: [15] -> 0.43\'s targets, left-out flags and times in auto-cycle; index 0\'s left-out time and every come-back 0', hexs(r[1]), migrated)
    check('...a set that changes nothing: the same', hexs(r[2]), migrated)
    t.flush()
    check('...the object still 0.43\'s 62 bytes: nothing written', s.snap?.opts, v1)
    await raw(t, [unlock, op(0x00, 0x01, 0x02, 0xff, 0x00, 0x00, 0x01, 0x00)])
    t.flush()
    const v2 = '0201' + '0102ff0000' + '00ffff0000' + '00ffff1e00' + '00ffff0000'.repeat(9) + '0100' + '0000'.repeat(11)
    check('V9: come back after 1 min set on index 0: 86 bytes of version 2', s.snap?.opts, v2)
    {
      // V9's run: auto-cycle every 15 min (3 s), index 0 on screen, the owner's link open and idle.
      t.seedScreen(frame(230), 0)
      t.seedCycle(15)
      const l = await connect(t)
      const w = watch(t)
      await t.tap(1)
      await until('V9, CYCLE 15, the app connected: a press on index 0 shows index 2', at(t, 2), 5000)
      await until('...1 min after its paint: index 0 again, the link open', () => at(t, 0)() && t.getView().phase === 'connected', 3000)
      check('...index 0 left out: no countdown', t.getView().cycleDue, null)
      await bye(t, l)
      await sleep(3600)
      w.off()
      check('...nothing more: no step to index 1 when the link closed, nor 15 min after', [w.seq, w.paints(), t.getView().cur], [[0, 2, 0], 2, 0])
      t.seedCycle(0)
    }
    t.dispose()
  }

  // n. At rest (Smart Power): one paint, and it stays resting.
  {
    const t = await boot('a tag boots', { minute: 300 })    // 10 min is 3 s
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(250 + k))
    await set(t, 0, { press: 2, backMin: 10 })
    t.seedPower({ sleepMin: 5 })
    t.seedScreen(frame(250), 0)
    await until('it rests', () => t.getView().resting, 4000)
    await t.tap(1)
    await until('a press at rest only wakes it', () => !t.getView().resting && lines(t, /woke from rest$/) === 1 && idle(t), 4000)
    await t.tap(1)
    await until('...awake: a press shows index 2 (back after 10 min, 3 s)', at(t, 2), 5000)
    await until('it rests again, the return pending', () => t.getView().resting && back(t) !== null, 5000)
    const w = watch(t)
    await until('its time up at rest: back to index 0', at(t, 0), 6000)
    w.off()
    check('...one paint, resting still: not woken, not use', [w.paints(), t.getView().resting, lines(t, /woke from rest$/), lines(t, /^\[BIRB\]\[GAL\] back to slot 0$/)],
          [1, true, 1, 1])
    t.dispose()
  }

  // o. A slot left out of auto-cycle has no time of its own: on screen, by hand or by a return (k), it stays,
  //    the countdown stopped, until the next press or show; an OPTS set for it stops or starts it.
  {
    const t = await boot('a tag boots (a tag minute 0.1 s)', { minute: 100 })
    for (const k of [0, 1, 2, 3]) t.seedSlot(k, frame(280 + k))
    await set(t, 1, { out: true })
    await set(t, 2, { out: true })
    t.seedScreen(frame(280), 0)
    t.seedCycle(15)                                  // 1.5 s
    const l = await connect(t)
    await l.galleryShow(1)
    await bye(t, l)
    await until('auto-cycle every 15 min: index 1, left out, shown from the app', at(t, 1), 5000)
    check('...no countdown', t.getView().cycleDue, null)
    const w = watch(t)
    await sleep(2500)
    check('...a period and more: it stays', [t.getView().cur, w.paints()], [1, 0])
    await t.tap(1)
    await until('a press: index 2, left out too', at(t, 2), 5000)
    check('...no countdown', t.getView().cycleDue, null)
    await t.tap(1)
    await until('a press: index 3, in auto-cycle', at(t, 3), 5000)
    check('...the period', t.getView().cycleDue !== null, true)
    const l2 = await connect(t)
    await l2.galleryOpts({ slot: 3, opts: { ...D, out: true } }, 12)
    check('an OPTS set leaving the slot on screen out: the countdown stops', t.getView().cycleDue, null)
    await l2.galleryOpts({ slot: 3, opts: D }, 12)
    const due = t.getView().cycleDue
    check('...back in: a whole period from then', due !== null && Math.abs(due - Date.now() - 1500) < 150, true)
    await bye(t, l2)
    await until('...the next in auto-cycle: index 0', at(t, 0), 4000)
    w.off()
    check('...index 1, 2, 3, 0', w.seq, [1, 2, 3, 0])
    t.dispose()
  }

  // p. The app asks during the return's paint, longer (8 s) than an ordinary reply's 5 s. INFO, on the owner's
  //    link to a tag that can come back, waits it out; a read of something else times out, and its late reply
  //    is not taken for the next ones' on the same link (live-spec 2.13).
  {
    const t = new SimTag(new MemStore(), { uid: uid++,
      settings: { refreshMs: 8000, timeScale: T, capMs: 600_000, liveMinuteMs: 1000, wakeMs: 1500, quietMs: QUIET } })
    await until('a tag boots (8 s paints, a tag minute 1 s)', () => t.getView().phase === 'advertising' && idle(t), 20000)
    t.seedPin(PIN)
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(270 + k))
    t.seedScreen(frame(270), 0)
    const l = await connect(t)
    await l.galleryOpts({ slot: 0, opts: { ...D, press: 2, backMin: 1 } }, 12)
    await t.tap(1)
    await until('a press: index 2', at(t, 2), 15000)
    await until('...1 min later the return paints, the app connected and idle', () => !!t.getView().paint, 5000)
    await sleep(500)
    const asked = Date.now()
    const i1 = await l.galleryInfo().then((i) => [i.currentSlot, i.backSlot], (e: Error) => e.message)
    check(`...an INFO then: its reply once the paint is over (${Date.now() - asked} ms, not a time-out at 5 s; cur 0, nothing pending)`,
          [i1, Date.now() - asked > 5000, l.getState().phase], [[0, null], true, 'ready'])
    const o = await l.galleryOpts()
    check('...then OPTS: the table', o.slots[0], { ...D, press: 2, backMin: 1 })
    const i2 = await l.galleryInfo()
    check('...and INFO: cur 0', [i2.currentSlot, i2.canComeBack], [0, true])
    await t.tap(1)
    await until('a press again: index 2', at(t, 2), 15000)
    await until('...the return paints', () => !!t.getView().paint, 5000)
    await sleep(500)
    await rejects('...OPTS then: no reply in 5 s', l.galleryOpts(), /timed out/)
    await until('...the paint over: index 0', at(t, 0), 10000)
    const i3 = await l.galleryInfo()
    check('...the next INFO: INFO\'s reply, not the late OPTS', [i3.currentSlot, i3.backSlot], [0, null])
    check('...and OPTS: the table', (await l.galleryOpts()).slots[0], { ...D, press: 2, backMin: 1 })
    await bye(t, l)
    t.dispose()
  }
}

console.log('\n42. INFO says why the tag last restarted, its restarts since a power-on and how long it has run; a failed paint holds the timed ones; '
  + 'Pass\'s first listen 15 s on; a swap kept for the link\'s close; the app waits out a return')
{
  const idle = (t: SimTag) => !t.getView().busy && !t.getView().inputBlocked
  const lines = (t: SimTag, re: RegExp) => t.getView().log.filter((l) => re.test(l)).length
  const pinOf = (p: string) => Array.from(new TextEncoder().encode(p))
  // Met's and Smart Power's minutes run at T (a minute 100 ms); a tag minute
  // (auto-cycle, the clock, the seconds up) is `minute` ms, real time unless said.
  const T = 1 / 600
  const PIN = '464646'
  const D = SLOT_OPTS_DEFAULT
  const issuer = await makeSimIssuer()
  let uid = 0x0a4600
  const boot = async (label: string, o: { store?: MemStore; minute?: number; refreshMs?: number; T?: number } = {}) => {
    const t = new SimTag(o.store ?? new MemStore(), { uid: uid++, issuer: issuer.pub,
      settings: { refreshMs: o.refreshMs ?? 60, timeScale: o.T ?? T, capMs: 600_000, liveMinuteMs: o.minute ?? 60_000, wakeMs: 1500, quietMs: 300 } })
    await until(label, () => t.getView().phase === 'advertising' && idle(t), 20000)
    t.seedPin(PIN)
    return t
  }
  const connect = async (t: SimTag) => { const l = new OdLink(); await l.attach(simBluetoothDevice(t)); await l.unlock(PIN); return l }
  const bye = async (t: SimTag, l: OdLink) => { await l.disconnect(); await until('...the link closed', () => t.advertising && idle(t), 4000) }
  const unlock = [0x00, 0x79, ...pinOf(PIN)]
  const INFO = [0x00, 0x78, 0x00]
  /** INFO over a link of its own: the raw reply, and the app's reading of it. */
  const info = async (t: SimTag) => {
    const r = (await raw(t, [unlock, INFO]))[1]
    return { r, i: parseGalleryInfo(Uint8Array.from(r).subarray(2)) }
  }
  const diag = (i: ReturnType<typeof parseGalleryInfo>) => [i.hasDiag, i.resetCause, i.boots, i.paintFailed]
  const up = async (t: SimTag) => (await info(t)).i.upS ?? -1
  const back = async (t: SimTag, label: string) => { await until(label, () => t.getView().phase === 'advertising' && idle(t), 6000) }

  // a. Each kind of restart, as INFO tells it.
  {
    const s = new MemStore()
    const t = await boot('a tag boots (0.47, the stock sim build)', { store: s })
    const { r, i } = await info(t)
    check('INFO: 70 + the name bytes, features bit7 with 3, 4 and 6 (0xDB: an issuer, not certified)', [r.length, r[31], r[38 + r[31]]], [70 + 13, 13, 0xdb])
    check('...batteries in: cause 0x1 (a power-on), the first boot since, no paint failed', diag(i), [true, 0x1, 1, false])
    check('...in words: New batteries; up 2 s at most', [resetReason(i.resetCause!), (i.upS ?? 99) <= 2], ['power', true])
    check('...logged as the firmware does', lines(t, /^\[BIRB\] boot 1 since power-on, reset cause 0x1$/), 1)
    await sleep(2100)
    const u2 = await up(t) - (i.upS ?? 0)
    check(`2 s later: up 2 s more (${u2})`, u2 >= 2 && u2 <= 3, true)
    await raw(t, [unlock, [0x00, 0x0f]])
    await back(t, 'a reboot (CMD_REBOOT)')
    const rb = (await info(t)).i
    check('...cause 0x40 (a software reset: Restart or update), boot 2, up from 0 again', [...diag(rb), resetReason(rb.resetCause!), (rb.upS ?? 99) <= 3],
          [true, 0x40, 2, false, 'restart', true])
    t.softReset()
    await back(t, 'the reset pin (softReset)')
    check('...cause 0x2, boot 3', diag((await info(t)).i), [true, 0x2, 3, false])
    await raw(t, [unlock, [0x00, 0x53]])
    await until('deep sleep (EM4)', () => t.getView().phase === 'asleep', 3000)
    t.wake()
    await back(t, '...a press wakes it: a reset')
    check('...cause 0x4 (woke from deep sleep), boot 4', diag((await info(t)).i), [true, 0x4, 4, false])
    t.seedClock(1_800_000_000, 60)
    t.brownOut(true)
    await back(t, 'a brown-out that BURAM held through')
    const bo = (await info(t)).i
    check('...cause 0x80 (Low battery), boot 5: the count went on -- the restart it is there to show', [...diag(bo), resetReason(bo.resetCause!)],
          [true, 0x80, 5, false, 'brownout'])
    check('...the clock kept (the BURTC ran on); a power-loss boot all the same: the boot screen, the owner\'s PIN from NVM3',
          [bo.clockSet, lines(t, /^\[BIRB\] new batteries: the boot screen, the owner's PIN in force$/), t.currentPin], [true, 1, PIN])
    t.flush()
    t.dispose()
    const re = new SimTag(s)
    const ri = (await info(re)).i
    check('a page reload: the same boot (cause 0x80, boot 5), still counting up', [...diag(ri), (ri.upS ?? -1) >= (bo.upS ?? 0)], [true, 0x80, 5, false, true])
    re.brownOut(false)
    await back(re, 'a brown-out that took BURAM')
    const bl = (await info(re)).i
    check('...cause 0x80 and boot 1 (no power-on in the cause: BURAM was lost), the clock gone', [...diag(bl), bl.clockSet], [true, 0x80, 1, false, false])
    re.softReset()
    await back(re, 'the reset pin')
    check('...boot 2', (await info(re)).i.boots, 2)
    re.powerCycle()
    await back(re, 'batteries out and in')
    check('...cause 0x1, boot 1', diag((await info(re)).i), [true, 0x1, 1, false])
    re.setSettings({ liveMinuteMs: 1000 })
    const u0 = await up(re)
    await sleep(1000)
    const u1 = await up(re)
    check(`the clock 60x fast: the seconds up too (${u0} -> ${u1} in 1 s), no jump at the change`, u0 <= 5 && u1 - u0 >= 50 && u1 - u0 <= 75, true)
    re.dispose()
  }

  // b. A failed paint: INFO's diag bit0, and the timed paints wait for a paint by hand (auto-cycle every 5 min, 0.5 s).
  {
    const t = await boot('a tag boots (a tag minute 0.1 s)', { minute: 100 })
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(460 + k))
    t.seedScreen(frame(460), 0)
    const l = await connect(t)
    await l.galleryHomeAssistant(true)
    t.setSettings({ failNextRefresh: true })
    await rejects('a phone\'s picture whose refresh times out', l.pushFrame(frame(469)), /didn't finish painting/)
    const i = await l.galleryInfo()
    check('...INFO: the last paint failed', [i.hasDiag, i.paintFailed], [true, true])
    await l.galleryCycle(5)
    await bye(t, l)
    const w0 = t.getView().screen.slice()
    let paints = 0, was = false
    const off = t.subscribe(() => { const p = !!t.getView().paint; if (p && !was) paints++; was = p })
    await sleep(1800)
    check('auto-cycle every 5 min: three periods and more, no step -- due, waiting', [paints, t.getView().cycleDue, same(t.getView().screen, w0)], [0, null, true])
    check("Home Assistant's picture: refused, its slot as it was", [await t.haPush(frame(470)), t.getView().used[11]],
          ['the last paint failed: refused until a paint by hand works', false])
    await t.tap(1)
    await until('a press paints: the latch gone', () => paints === 1 && idle(t) && !t.getView().paint, 5000)
    check('...INFO: no paint failed', (await info(t)).i.paintFailed, false)
    await until('...and auto-cycle steps again', () => paints >= 2, 3000)
    off()
    check("...Home Assistant's pictures go again", await t.haPush(frame(470)), null)
    t.dispose()
  }

  // c. Pass on from off, awake, with a fixed `every`: the first listen 15 s on, as at boot (here T = 1/60: 15 s is 250 ms, 10 min 10 s).
  {
    const t = await boot('a tag boots, certified, Pass off', { T: 1 / 60 })
    await t.seedMetCertificate(issuer)
    t.seedMet({ on: false, every: 10 })
    const met = () => t.getView().met!
    const l = await connect(t)
    const m = await l.metSettings()
    const t0 = Date.now()
    await l.metSettings({ ...m, on: true, every: 10 })
    const at0 = met().listenAt ?? 0
    check(`Pass on, every 10: the first listen 15 s on (${at0 - t0} ms here), not 10 min`, at0 > 0 && at0 - t0 <= 400, true)
    await l.metSettings({ ...m, on: true, every: 20 })
    const at1 = met().listenAt ?? 0
    check('...already on, every 20: 20 min from now', Math.abs(at1 - Date.now() - 20_000) < 500, true)
    await l.metSettings({ ...m, on: false, every: 20 })
    check('...off: nothing armed', met().listenAt, null)
    await l.metSettings({ ...m, on: true, every: 0 })
    check('...on with every 0 (a double press only): nothing armed', met().listenAt, null)
    await l.metSettings({ ...m, on: false, every: 0 })
    const t1 = Date.now()
    await l.metSettings({ ...m, on: true, every: 10 })
    await bye(t, l)
    await until('...on again, every 10: its listen 15 s on, as the link closes', () => lines(t, /^\[BIRB\]\[MET\] timed listen: /) === 1, 3000)
    const next = (met().listenAt ?? 0) - Date.now()
    check(`...then every 10 min (${next} ms here)`, next > 8500 && next < 10_600 && Date.now() - t1 < 5000, true)
    const l2 = await connect(t)
    await l2.metSettings({ ...m, on: true, every: 0 })
    const t2 = Date.now()
    await l2.metSettings({ ...m, on: true, every: 10 })
    const at2 = met().listenAt ?? 0
    check(`...on at every 0, then every 10: the first listen 15 s on too (${at2 - t2} ms here)`, at2 > 0 && at2 - t2 <= 400, true)
    await bye(t, l2)
    t.dispose()
  }

  // d. A double press blinks first, then starts its radio.
  {
    const t = await boot('a tag boots, certified, Pass on (a double press only)')
    await t.seedMetCertificate(issuer)
    t.seedMet({ on: true, every: 0 })
    const listens = () => lines(t, /^\[BIRB\]\[MET\] listening for 30 s \(double press\)$/)
    await t.tap(2)
    await until('...a double press: its blue blinks', () => t.getView().led !== null, 3000)
    check('...while they blink, no listen and no minute yet', [listens(), t.getView().wakeUntil !== null], [0, false])
    await until('...then the swap\'s listen and the minute', () => listens() === 1 && t.getView().wakeUntil !== null && idle(t), 3000)
    t.dispose()
  }

  // e. A double press with a link open: its swap waits for the close -- one within 60 s of the press (here T =
  //    1/20: 3 s).
  {
    const t = await boot('a tag boots, certified, Pass on (a double press only)', { T: 1 / 20 })
    await t.seedMetCertificate(issuer)
    t.seedMet({ on: true, every: 0, rssiMin: -65 })
    t.metNearby(await simNeighbour(issuer, { name: 'Egret', rssi: -50 }), 60_000)
    const q = t.connect(() => {}, () => {})
    await t.tap(2)
    await until('...a double press with a link open: two blue blinks, its minute waiting for the close', () => t.getView().wakeDue && idle(t), 4000)
    await sleep(300)
    check('...no listen while it is open', [t.getView().met?.listening, t.metLogEntries().length], [false, 0])
    q.close()
    await until('...closed: the swap runs, and Egret is logged', () => t.metLogEntries().some((e) => e.name === 'Egret'), 3000)
    check('...said so at the press, as the firmware logs it', lines(t, /^\[BIRB\]\[MET\] double press: swap at the link's close$/), 1)
    t.dispose()
  }
  {
    const t = await boot('a tag boots, certified, Pass on (a double press only; 60 s is 3 s)', { T: 1 / 20 })
    await t.seedMetCertificate(issuer)
    t.seedMet({ on: true, every: 0 })
    t.metNearby(await simNeighbour(issuer, { name: 'Egret-late', rssi: -50 }), 60_000)
    const q = t.connect(() => {}, () => {})
    await t.tap(2)
    await until('...a double press with a link open: its swap waiting for the close', () => t.getView().wakeDue && idle(t), 4000)
    await sleep(3300)
    q.close()
    await until('...closed more than 60 s after the press: no swap, said so', () => lines(t, /^\[BIRB\]\[MET\] double press: link closed too late, swap dropped$/) === 1, 3000)
    await sleep(800)
    check('...no listen, nothing logged', [t.getView().met?.listening, t.metLogEntries().length], [false, 0])
    t.dispose()
  }

  // f. The app's requests inside a slot's return (its 6 s paint, longer than an ordinary reply's 5 s), with INFO
  //    having said the return was due: a WRITE_START and a SHOW wait for it, and then run -- not time out and run late.
  {
    const t = await boot('a tag boots (6 s paints, a tag minute 1 s)', { minute: 1000, refreshMs: 6000 })
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(480 + k))
    t.seedScreen(frame(480), 0)
    const l = await connect(t)
    await l.galleryOpts({ slot: 0, opts: { ...D, press: 2, backMin: 1 } }, 12)
    const seq: number[] = []
    const off = t.subscribe(() => { const c = t.getView().cur; if (seq[seq.length - 1] !== c) seq.push(c) })
    const at = (cur: number) => () => t.getView().cur === cur && idle(t) && !t.getView().paint
    await t.tap(1)
    await until('a press: index 2', at(2), 15000)
    const i = await l.galleryInfo()
    check('...INFO: index 0 comes back in 1 min', [i.backSlot, i.backLeftMin], [0, 1])
    await until('...the return paints over the app\'s idle link', () => !!t.getView().paint, 5000)
    await sleep(500)
    const sent = Date.now()
    const got = await l.galleryStore(1, frame(489)).catch((e: Error) => e.message)
    check(`...Save to slot 2 then: it waits out the paint (${Date.now() - sent} ms) and is stored`, [got, Date.now() - sent > 5000, t.getView().used[1]],
          [crc32(frame(489)), true, true])
    check('...the return painted first: index 0', t.getView().cur, 0)
    await t.tap(1)
    await until('a press again: index 2', at(2), 15000)
    await l.galleryInfo()
    await until('...the return paints', () => !!t.getView().paint, 5000)
    await sleep(500)
    const sent2 = Date.now()
    const shown = await l.galleryShow(1).then(() => 'ok', (e: Error) => e.message)
    check(`...Show slot 2 then: acked once the return is over (${Date.now() - sent2} ms)`, [shown, Date.now() - sent2 > 5000], ['ok', true])
    await until('...then it paints slot 2', at(1), 10000)
    off()
    check('...in order: index 2, the return to 0, slot 2 (index 1)', seq.slice(-3), [2, 0, 1])
    await bye(t, l)
    t.dispose()
  }
  {
    // F3's own case (V8): a press on the tag, and no INFO after it -- the app can't know a return is
    // coming. Save, Show and a picture sent to the screen during the return go behind an INFO that waits the paint
    // out, and then run; nothing runs late.
    const t = await boot('a tag boots (6 s paints, a tag minute 1 s)', { minute: 1000, refreshMs: 6000 })
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(560 + k))
    t.seedScreen(frame(560), 0)
    const l = await connect(t)
    await l.galleryOpts({ slot: 0, opts: { ...D, press: 2, backMin: 1 } }, 12)
    const i0 = await l.galleryInfo()
    check('set from the app; INFO: nothing pending yet', [i0.backSlot, i0.backLeftMin, i0.canComeBack], [null, 0, true])
    const seq: number[] = []
    const off = t.subscribe(() => { const c = t.getView().cur; if (seq[seq.length - 1] !== c) seq.push(c) })
    const at = (cur: number) => () => t.getView().cur === cur && idle(t) && !t.getView().paint
    const pressAndWait = async (label: string) => {
      await t.tap(1)
      await until(`${label}: index 2, the app reading nothing after it`, at(2), 15000)
      await until('...the return paints over the app\'s idle link', () => !!t.getView().paint, 5000)
      await sleep(500)
    }
    await pressAndWait('a press')
    const sent = Date.now()
    const got = await l.galleryStore(1, frame(569)).catch((e: Error) => e.message)
    check(`...Save to slot 2 then: it waits out the paint (${Date.now() - sent} ms) and is stored`, [got, Date.now() - sent > 5000, t.getView().used[1]],
          [crc32(frame(569)), true, true])
    check('...the return painted first: index 0', t.getView().cur, 0)
    await pressAndWait('a press again')
    const sent2 = Date.now()
    const shown = await l.galleryShow(1).then(() => 'ok', (e: Error) => e.message)
    check(`...Show slot 2 then: acked once the return is over (${Date.now() - sent2} ms)`, [shown, Date.now() - sent2 > 5000], ['ok', true])
    await until('...then it paints slot 2', at(1), 10000)
    await l.galleryShow(0)
    await until('Show slot 1 (index 0)', at(0), 10000)
    await pressAndWait('a press again')
    const sent3 = Date.now()
    const pushed = await l.pushFrame(frame(568)).then(() => 'ok', (e: Error) => e.message)
    check(`...a picture sent to the screen then: it waits out the paint and paints (${Date.now() - sent3} ms)`,
          [pushed, Date.now() - sent3 > 5000, same(t.getView().screen, frame(568)), t.getView().cur], ['ok', true, true, 0xff])
    off()
    check('...in order: 2, the return to 0, 2, the return, slot 2 (index 1), 0, 2, the return, the picture',
          seq.slice(-9), [2, 0, 2, 0, 1, 0, 2, 0, 0xff])
    const list = await l.galleryList(3)
    check('...nothing ran late: slot 2 (index 1) holds what was saved, the others as they were',
          list.map((x) => [x.used, x.crc32]), [[true, crc32(frame(560))], [true, crc32(frame(569))], [true, crc32(frame(562))]])
    await bye(t, l)
    t.dispose()
  }

  // g. ERASE of a slot left out of auto-cycle while it is on screen: its countdown starts again.
  {
    const t = await boot('a tag boots (a tag minute 0.1 s)', { minute: 100 })
    for (const k of [0, 1, 2, 3]) t.seedSlot(k, frame(490 + k))
    t.seedScreen(frame(490), 0)
    t.seedCycle(15)                                  // 1.5 s
    const l = await connect(t)
    await l.galleryOpts({ slot: 2, opts: { ...D, out: true } }, 12)
    await l.galleryShow(2)
    await until('auto-cycle every 15 min: index 2, left out, shown from the app', () => t.getView().cur === 2 && idle(t) && !t.getView().paint, 5000)
    check('...no countdown', t.getView().cycleDue, null)
    await l.galleryErase(2)
    const due = t.getView().cycleDue
    check('...ERASE of it: back in auto-cycle, a whole period from now', due !== null && Math.abs(due - Date.now() - 1500) < 200, true)
    await bye(t, l)
    await until('...then the next step: index 3', () => t.getView().cur === 3 && idle(t), 4000)
    t.dispose()
  }

  // h. The window (transport.ts inBackWindow): a return INFO said is due gives a read sent alone a paint's time to
  //    answer, from LINK_TIMING.backEarlyMs before its due time to backLateMs after it, or after the last request in
  //    it; an INFO with none, or disconnect(), ends it; only on the owner's link, to the tag that said; never for a
  //    request whose late reply isn't awaited (late false). The bounds are probed with the clock held, the timeouts
  //    against real paints.
  type Win = { back: { deviceId: string; due: number; last: number } | null; inBackWindow(): boolean }
  const win = (l: OdLink) => l as unknown as Win
  /** inBackWindow() as at `ms`: Date.now() held there, nothing else running meanwhile. */
  const probe = (l: OdLink, ms: number) => {
    const real = Date.now
    Date.now = () => ms
    try { return win(l).inBackWindow() } finally { Date.now = real }
  }
  {
    const { backEarlyMs, backLateMs } = LINK_TIMING
    LINK_TIMING.backEarlyMs = 2_000
    LINK_TIMING.backLateMs = 3_000
    try {
      const t = await boot('a tag boots (a tag minute a real one)')
      const t2 = await boot('...and another')
      for (const k of [0, 1, 2]) t.seedSlot(k, frame(580 + k))
      t.seedScreen(frame(580), 0)
      let l = await connect(t)
      await l.galleryOpts({ slot: 0, opts: { ...D, press: 2, backMin: 5 } }, 12)
      await l.galleryInfo()
      check('INFO with no return pending: no window', win(l).back, null)
      /** INFO: the return it says, and the window's due time. */
      const said = async () => {
        const asked = Date.now()
        const i = await l.galleryInfo()
        const b = win(l).back
        check('...INFO: index 0 back in 5 min -- the window keyed to this tag, due 5 min on', [i.backSlot, i.backLeftMin,
          b?.deviceId === l.getState().tag?.id, !!b && Math.abs(b.due - asked - 300_000) < 1000], [0, 5, true, true])
        return b?.due ?? 0
      }
      const jump = async (label: string) => {
        await t.tap(1)
        await until(label, () => t.getView().cur === 2 && idle(t) && !t.getView().paint, 6000)
        return said()
      }
      const due = await jump('a press: index 2')
      check('...a request before due - backEarlyMs (2 s here), or after due + backLateMs (3 s): an ordinary reply\'s time',
            [probe(l, due - 2_001), probe(l, due + 3_001)], [false, false])
      check('...from due - backEarlyMs, and up to due + backLateMs: a paint\'s', [probe(l, due - 2_000), probe(l, due + 3_000)], [true, true])
      check('...each request in it holds the end off: backLateMs after the last', [probe(l, due + 6_000), probe(l, due + 9_001)], [true, false])
      await l.galleryShow(0)
      await until('SHOW index 0: the return ends', () => t.getView().cur === 0 && idle(t) && !t.getView().paint, 6000)
      await l.galleryInfo()
      check('...INFO with none pending: the window gone', [win(l).back, probe(l, due)], [null, false])
      const due2 = await jump('a press again: index 2')
      await l.disconnect()
      check('disconnect(): the window gone', win(l).back, null)
      l = await connect(t)
      check('...connected again, unlocked, no INFO read yet: none', probe(l, due2), false)
      const due3 = await said()
      t.softReset()
      await until('the tag restarts: its link drops (not disconnect())', () => l.getState().phase === 'lost', 4000)
      await until('...it boots', () => t.getView().phase === 'advertising' && idle(t), 6000)
      await l.attach(simBluetoothDevice(t))
      check('...the link back, not unlocked: none, though the page still keeps it', [!!win(l).back, probe(l, due3)], [true, false])
      await l.unlock(PIN)
      check('...unlocked: the owner\'s link to that tag again', probe(l, due3), true)
      t.softReset()
      await until('it restarts again', () => l.getState().phase === 'lost', 4000)
      await l.attach(simBluetoothDevice(t2))
      await l.unlock(PIN)
      check('...the page on another tag, its owner\'s link: none (the window is the first tag\'s)', probe(l, due3), false)
      await bye(t2, l)
      t.dispose()
      t2.dispose()
    } finally {
      LINK_TIMING.backEarlyMs = backEarlyMs
      LINK_TIMING.backLateMs = backLateMs
    }
  }
  {
    // Which links settle() and INFO's paint time are for: the owner's, to a tag whose INFO on it said it can come back.
    const paints = (l: OdLink) => (l as unknown as { paintsOver(): boolean }).paintsOver()
    const t = await boot('a tag boots')
    const l = await connect(t)
    check('...its owner\'s link, no INFO read on it yet: not', paints(l), false)
    await l.galleryInfo()
    check('...its INFO read (it can come back): they are', paints(l), true)
    await bye(t, l)
    t.dispose()
  }
  {
    // ...and against real paints: the return's (a tag minute 1 s), its paint longer than the reply waited for. (T 1/10:
    // a reboot takes 10 ms, so its write is answered before the link goes, as on the tag.)
    const t = await boot('a tag boots (a tag minute 1 s)', { minute: 1000, T: 1 / 10 })
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(590 + k))
    t.seedScreen(frame(590), 0)
    const l = await connect(t)
    await l.galleryOpts({ slot: 0, opts: { ...D, press: 2, backMin: 1 } }, 12)
    const at = (cur: number) => () => t.getView().cur === cur && idle(t) && !t.getView().paint
    /** A press, INFO after it, then the return painting for `ms`. */
    const returning = async (ms: number) => {
      t.setSettings({ refreshMs: 60 })
      await t.tap(1)
      await until('a press: index 2', at(2), 6000)
      const i = await l.galleryInfo()
      t.setSettings({ refreshMs: ms })
      await until(`...INFO: index 0 back in ${i.backLeftMin} min; the return paints (${ms / 1000} s)`, () => !!t.getView().paint, 5000)
      await sleep(500)
    }
    await returning(12_000)
    const c0 = Date.now()
    check('the config read (no late reply awaited) then: its own 10 s, not a paint\'s, in words for a toast',
          await l.readConfig().then(() => null, (e: TagTimeout) => [e.name, e.what, e.message]), ['TagTimeout', 'config chunk 0', 'The tag timed out. Try again.'])
    check(`...(${Date.now() - c0} ms)`, Date.now() - c0 < 11_000, true)
    await until('...the return over: index 0', at(0), 6000)
    await returning(7_000)
    const o0 = Date.now()
    const o = await l.galleryOpts().then((x) => x.slots[0], (e: Error) => e.message)
    check(`a read of the slot options then: a paint's time -- its reply after the paint (${Date.now() - o0} ms)`,
          [o, Date.now() - o0 > 5000], [{ ...D, press: 2, backMin: 1 }, true])
    await until('...index 0', at(0), 6000)
    const early = LINK_TIMING.backEarlyMs
    LINK_TIMING.backEarlyMs = 30_000
    try {
      await returning(7_000)
      await rejects('backEarlyMs 30 s: the return before the window -- a read of the options then, its 5 s', l.galleryOpts(), /timed out/)
    } finally {
      LINK_TIMING.backEarlyMs = early
    }
    await until('...index 0', at(0), 6000)
    check('...its late reply not taken for the next request', (await l.galleryInfo()).currentSlot, 0)
    t.setSettings({ refreshMs: 60 })
    await t.tap(1)
    await until('a press: index 2', at(2), 6000)
    await l.galleryInfo()
    check('...INFO: a return due, the window open', !!win(l).back && probe(l, Date.now()), true)
    const r0 = Date.now()
    await l.reboot()
    check(`reboot() inside the window: its 400 ms (${Date.now() - r0} ms)`, Date.now() - r0 < 1500, true)
    await until('...the tag restarts', () => l.getState().phase === 'lost' || l.getState().phase === 'idle', 4000)
    await l.disconnect()
    t.dispose()
  }

  // i. An LED pattern that would never end -- repeats FE, no delay it would wait on (a loop's delay only with a
  //    count) -- is refused, NACK 03, and one running goes on.
  {
    const t = await boot('a tag boots')
    const led = (...b: number[]) => [0x00, 0x73, 0x00, ...b]
    const STOP = [0x00, 0x75, 0x00]
    const never = [
      [0xf1, 0x03, 0x10, 0x00, 0, 0, 0, 0, 0x00, 0x00, 0xfe, 0x00],     // a loop's delay, no count
      [0xf1, 0x03, 0x01, 0x00, 0, 0, 0, 0, 0x30, 0x00, 0xfe, 0x00],     // one flash; group 3's delay, no count
      [0xf1, 0x03, 0x01, 0x00, 0, 0, 0, 0, 0x00, 0x00, 0xfe, 0x00],     // no delay at all
    ]
    const r = await raw(t, [unlock, ...never.flatMap((p) => [led(...p), STOP])])
    const replies = never.map((_, k) => hexs(r[1 + 2 * k]))
    check('each refused, NACK 03', replies, ['ff 73 03 00', 'ff 73 03 00', 'ff 73 03 00'])
    const ok = await raw(t, [unlock,
      led(0xf1, 0x03, 0x01, 0x05, 0, 0, 0, 0, 0, 0, 0xfe, 0x00), STOP,     // a gap: waited on
      led(0xf1, 0x03, 0x01, 0x00, 0, 0, 0, 0, 0, 0, 0x02, 0x00), STOP])    // no delay, 3 times: it ends
    check('...a gap after a group, or an end: taken', [hexs(ok[1]), hexs(ok[3])], ['00 73 00 00', '00 73 00 00'])
    const seen: number[][] = []
    const k = t.connect((b) => seen.push(Array.from(b)), () => {})
    await k.write(Uint8Array.from(unlock))
    await k.write(Uint8Array.from(led(0x21, 0x03, 0x12, 0x00, 0, 0, 0, 0, 0, 0, 0xfe, 0x00)))   // two flashes 100 ms apart, for ever
    await sleep(150)
    let lit = 0
    const off = t.subscribe(() => { if (t.getView().led) lit++ })
    await k.write(Uint8Array.from(led(...never[0])))
    await sleep(600)
    off()
    check('...one running, then one that would never end: refused, and the first goes on flashing', [hexs(seen[seen.length - 1] ?? []), lit > 2],
          ['ff 73 03 00', true])
    await k.write(Uint8Array.from(STOP))
    k.close()
    await sleep(30)
    t.dispose()
  }
}

console.log('\n43. Battery low -- the cells read through each paint and at rest; while low every slot paint carries an icon, '
  + 'and low at rest paints the slot on screen once more, once a boot')
{
  const idle = (t: SimTag) => !t.getView().busy && !t.getView().inputBlocked
  const settled = (t: SimTag) => !t.getView().paint && idle(t)
  const lines = (t: SimTag, re: RegExp) => t.getView().log.filter((l) => re.test(l)).length
  const PIN = '464646'
  const issuer = await makeSimIssuer()
  let uid = 0x0b4600
  // A tag minute is 250 ms: BURTC at 240x, so the 60 s after a paint, a
  // listen or a link is 0.25 s, and 5 min between rest readings 1.25 s. Met's
  // waits and Smart Power's at 1/600.
  const boot = async (label: string, o: { store?: MemStore; T?: number } = {}) => {
    const t = new SimTag(o.store ?? new MemStore(), { uid: uid++, issuer: issuer.pub,
      settings: { refreshMs: 60, timeScale: o.T ?? 1 / 600, capMs: 600_000, liveMinuteMs: 250, wakeMs: 1500, quietMs: 300 } })
    await until(label, () => t.getView().phase === 'advertising' && idle(t), 20000)
    t.seedPin(PIN)
    return t
  }
  const connect = async (t: SimTag) => { const l = new OdLink(); await l.attach(simBluetoothDevice(t)); await l.unlock(PIN); return l }
  const bye = async (t: SimTag, l: OdLink) => { await l.disconnect(); await until('...the link closed', () => t.advertising && idle(t), 4000) }
  const unlock = [0x00, 0x79, ...Array.from(new TextEncoder().encode(PIN))]
  /** INFO over a link of its own (a load: no rest reading counts for 60 s). */
  const info = async (t: SimTag) => {
    const r = (await raw(t, [unlock, [0x00, 0x78, 0x00]]))[1]
    return { r, i: parseGalleryInfo(Uint8Array.from(r).subarray(2)) }
  }
  const bv = (t: SimTag) => t.getView().batt!
  /** The tag reads its cells at rest (the sim's slider), from its main loop. */
  const read = async (t: SimTag, mv: number) => { t.setSettings({ batteryMv: mv }); await sleep(5) }
  /** Two rest readings of mv 5 min (1.3 s) apart, the first 90 s (0.4 s) after the last load. */
  const lowAtRest = async (t: SimTag, mv = 2790) => { await sleep(400); await read(t, mv); await sleep(1300); await read(t, mv) }
  /** Paints started on the tag from now. */
  const watch = (t: SimTag) => {
    let n = 0, was = false
    t.subscribe(() => { const p = !!t.getView().paint; if (p && !was) n++; was = p })
    return { paints: () => n }
  }
  // live-spec 4.1's drawing, x -2..18 by y -2..10: '#' black, '.' white, 'r' red.
  const ART = [
    '.....................',
    '.....................',
    '..###############....',
    '..#.............#....',
    '..#.rrr.........#....',
    '..#.rrr.........###..',
    '..#.rrr.........###..',
    '..#.rrr.........###..',
    '..#.rrr.........#....',
    '..#.............#....',
    '..###############....',
    '.....................',
    '.....................',
  ]
  check('the drawing: 21 x 13', [ART.length, ART.every((r) => r.length === 21)], [13, true])
  const ROTS = ['portrait', 'landscape', 'portrait-flipped', 'landscape-flipped'] as const
  /** What the glass should show, worked out apart from the tag's code: the
   *  drawing's patch from x DW - 22 s, y s, each pixel s x s. */
  const withIcon = (f: Uint8Array, rot: number, panel: Panel) => {
    const o = ROTS[rot], inks = unpackPanelNative(f, o, panel), W = displaySize(o, panel).width
    const s = Math.min(panel.nativeWidth, panel.nativeHeight) >= 240 ? 2 : 1
    ART.forEach((row, y) => [...row].forEach((ch, x) => {
      for (let j = 0; j < s; j++) for (let i = 0; i < s; i++) inks[(s + y * s + j) * W + W - 22 * s + x * s + i] = ch === '#' ? 0 : ch === 'r' ? 3 : 1
    }))
    return inks
  }
  /** The glass, turned `rot`. */
  const seen = (t: SimTag, rot: number) => unpackPanelNative(t.getView().screen, ROTS[rot], t.getView().panel)
  check('...which changes a picture where it goes', same(withIcon(frame(1), 0, PANEL_26), unpackPanelNative(frame(1), 'portrait', PANEL_26)), false)

  // a. Each paint reads the cells -- settings.batteryMv less the sag -- and its lowest is INFO's paint_mv, a failed paint's too.
  {
    const t = await boot('a tag boots (0.46): its boot screen painted')
    const { r, i } = await info(t)
    check('the boot screen\'s paint read 2810 mV (2960 at rest, sagging 150): INFO\'s last three bytes 00 FA 0A, not low',
          [r.length, hexs(r.slice(-3)), i.batteryLow, i.paintMv, bv(t)], [70 + 13, '00 fa 0a', false, 2810, { low: false, paintMv: 2810, restMv: 0, repaintDue: false }])
    check('...logged as the firmware does', lines(t, /^\[BIRB\]\[BATT\] paint: lowest 2810 mV$/), 1)
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(430 + k))
    t.setSettings({ refreshMs: 600 })
    const l = await connect(t)
    const w = watch(t)
    await l.galleryShow(0)
    await until('SHOW index 0: painting (0.6 s)', () => !!t.getView().paint, 3000)
    t.setSettings({ batteryMv: 2700 })               // the cells dip mid-paint...
    await sleep(150)
    t.setSettings({ batteryMv: 2960 })               // ...and come back before it ends
    await until('...painted', () => settled(t) && t.getView().cur === 0, 4000)
    check('its lowest reading kept: 2550 mV (2700 less 150), under 2650 -- low by a paint; its own picture as stored (drawn before)',
          [bv(t).paintMv, bv(t).low, same(t.getView().screen, frame(430))], [2550, true, true])
    check('...logged', lines(t, /^\[BIRB\]\[BATT\] low \(a paint\): paint 2550 mV, rest 0 mV$/), 1)
    const li = await l.galleryInfo()
    check('INFO: diag bit1, paint_mv 2550', [li.batteryLow, li.paintFailed, li.paintMv], [true, false, 2550])
    await sleep(1200)
    check('...low by a paint: no paint more (the next one shows it), none due', [w.paints(), bv(t).repaintDue], [1, false])
    t.setSettings({ refreshMs: 60, failNextRefresh: true, batteryMv: 2780 })
    await rejects('a phone\'s picture whose refresh times out', l.pushFrame(frame(439)), /didn't finish painting/)
    const fi = await l.galleryInfo()
    check('...a failed paint read too, 2630 mV: INFO diag 0x03 (failed, and low)', [fi.paintFailed, fi.batteryLow, fi.paintMv], [true, true, 2630])
    check('...a phone\'s picture never carries the icon', same(t.getView().screen, frame(439)), true)
    t.setSettings({ batteryMv: 2960 })
    await l.pushFrame(frame(438))
    check('a phone\'s picture that paints, 2810 mV: still low (no rest reading of 2900 or more counted yet); no icon on it',
          [bv(t).paintMv, bv(t).low, same(t.getView().screen, frame(438))], [2810, true, true])
    await bye(t, l)
    await t.tap(3)
    await until('three presses: the setup screen', () => t.getView().cur === 0xff && settled(t) && w.paints() === 4, 4000)
    check('...as ever, no icon on it', same(t.getView().screen, renderBootScreen(PANEL_26, { name: t.name, fw: `FW ${t.getView().fw.split(' ')[0]}`, pin: PIN })), true)
    await sleep(400)
    await read(t, 2960)
    check('a rest reading of 2960, 90 s on: no longer low', [bv(t).low, bv(t).restMv, (await info(t)).i.batteryLow], [false, 2960, false])
    t.dispose()
  }

  // b. At rest: 2800 or less twice, 5 min apart, none above 2800 between -- then the slot on screen once more, with the icon.
  {
    const s = new MemStore()
    const t = await boot('a tag boots (0.46)', { store: s })
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(440 + k))
    t.seedScreen(frame(440), 0)                      // slot index 0 on the glass
    const w = watch(t)
    await sleep(400)
    await read(t, 2790)
    check('a rest reading of 2790, 90 s after the boot screen\'s paint: counted, the first of a run', [bv(t).restMv, bv(t).low], [2790, false])
    await sleep(500)
    await read(t, 2800)
    check('...2800, 2 min later: counted; not 5 min apart', [bv(t).restMv, bv(t).low], [2800, false])
    await read(t, 2810)
    check('...2810: above 2800, the run ends', [bv(t).restMv, bv(t).low], [2810, false])
    await read(t, 2790)
    await sleep(800)
    await read(t, 2790)
    check('...2790 again, then 3 min later: not yet', bv(t).low, false)
    await sleep(600)
    await read(t, 2790)
    check('...and 5 min and more after its first: low (at rest)', [bv(t).low, lines(t, /^\[BIRB\]\[BATT\] low \(at rest\): paint 2810 mV, rest 2790 mV$/)], [true, 1])
    await until('...the slot on screen painted once more', () => w.paints() === 1 && settled(t) && !bv(t).repaintDue, 4000)
    check('...index 0 with the icon (no ORIENT, no layout: rot 0); logged', [same(seen(t, 0), withIcon(frame(440), 0, PANEL_26)),
      lines(t, /^\[BIRB\]\[GAL\] battery low: slot 0 again$/)], [true, 1])
    const { r, i } = await info(t)
    check('INFO: low, its paint 2640 mV (2790 less 150): 02 50 0A', [i.batteryLow, i.paintMv, hexs(r.slice(-3))], [true, 2640, '02 50 0a'])
    t.flush()
    t.dispose()
    const re = new SimTag(s)
    check('a page reload: as it stood (RAM, kept only across a reload)', [bv(re), (await info(re)).i.batteryLow],
          [{ low: true, paintMv: 2640, restMv: 2790, repaintDue: false }, true])
    re.dispose()
  }

  // c. What a rest reading waits for: 60 s after a paint, a link (none counts during one) and a Pass listen.
  {
    const t = await boot('a tag boots (0.46), certified, Pass on (a double press only; Met\'s minute 1 s)', { T: 1 / 60 })
    await t.seedMetCertificate(issuer)
    t.seedMet({ on: true, every: 0 })
    t.seedSlot(0, frame(450))
    await sleep(400)
    await read(t, 2950)
    check('a rest reading 90 s after the boot screen\'s paint: counted', bv(t).restMv, 2950)
    const l = await connect(t)
    await read(t, 2900)
    await sleep(400)
    await read(t, 2900)
    check('...with a link open, at once and 90 s on: none counted', bv(t).restMv, 2950)
    await bye(t, l)
    await read(t, 2910)
    check('...just after it closed: not counted', bv(t).restMv, 2950)
    await sleep(400)
    await read(t, 2910)
    check('...90 s after: counted', bv(t).restMv, 2910)
    await t.tap(1)
    await until('a press: index 0 painted', () => t.getView().cur === 0 && settled(t), 4000)
    await read(t, 2920)
    check('...just after its paint: not counted', bv(t).restMv, 2910)
    await sleep(400)
    await read(t, 2920)
    check('...90 s after: counted', bv(t).restMv, 2920)
    await sleep(400)
    await t.tap(2)
    await until('a double press: Pass listens (30 s)', () => !!t.getView().met?.listening, 3000)
    await read(t, 2930)
    await until('...the listen over', () => !t.getView().met?.listening && idle(t), 3000)
    await read(t, 2930)
    check('...in it, and just after: none counted', bv(t).restMv, 2920)
    await sleep(400)
    await read(t, 2930)
    check('...90 s after: counted', bv(t).restMv, 2930)
    t.dispose()
  }

  // d. Not low once the last paint reads 2750 or more and the latest rest reading 2900 or more; the repaint is once a boot.
  {
    const t = await boot('a tag boots (0.46)')
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(460 + k))
    t.seedScreen(frame(460), 0)
    const w = watch(t)
    await lowAtRest(t)
    await until('low at rest: index 0 once more, with the icon (its paint 2640 mV)', () => bv(t).low && w.paints() === 1 && settled(t), 4000)
    await sleep(400)
    await read(t, 2960)
    check('a rest reading of 2960: still low -- the last paint 2640, under 2750', [bv(t).restMv, bv(t).paintMv, bv(t).low], [2960, 2640, true])
    await t.tap(1)
    await until('a press: index 1, its paint 2810 mV -- no longer low', () => w.paints() === 2 && settled(t) && t.getView().cur === 1 && !bv(t).low, 4000)
    check('...that paint still carries the icon (drawn before its readings)', same(seen(t, 0), withIcon(frame(461), 0, PANEL_26)), true)
    check('...logged as the firmware does', lines(t, /^\[BIRB\]\[BATT\] no longer low \(a paint\): paint 2810 mV, rest 2960 mV$/), 1)
    await t.tap(1)
    await until('...the next, index 2: none', () => w.paints() === 3 && settled(t) && t.getView().cur === 2, 4000)
    check('...as stored', same(t.getView().screen, frame(462)), true)
    await lowAtRest(t)
    check('low at rest again', bv(t).low, true)
    await sleep(1200)
    check('...no repaint this time: once a boot', [w.paints(), bv(t).repaintDue, lines(t, /^\[BIRB\]\[GAL\] battery low: slot \d+ again$/)], [3, false, 1])
    t.softReset()
    await until('the reset pin: a warm reset', () => t.getView().phase === 'advertising' && idle(t), 6000)
    check('...battery low is RAM: gone, no paint since this boot', bv(t), { low: false, paintMv: 0, restMv: 0, repaintDue: false })
    await read(t, 2950)
    check('...a rest reading counts at once (BURTC ran on)', bv(t).restMv, 2950)
    check('...INFO: paint_mv 0', (await info(t)).i.paintMv, 0)
    t.dispose()
  }

  // e. What the repaint waits for: a stored slot on the glass, stealth, the last paint failed, rest, any link and a double
  //    press's minute (not as a return waits: over a link it would hold the app's requests 20-60 s).
  {
    const t = await boot('a tag boots (0.46): its boot screen, no slot on the glass')
    for (const k of [0, 1]) t.seedSlot(k, frame(470 + k))
    const w = watch(t)
    await lowAtRest(t)
    await sleep(1200)
    check('low at rest: due, waiting -- no slot on the glass', [bv(t).low, bv(t).repaintDue, w.paints()], [true, true, 0])
    await t.tap(5)
    await until('five presses: stealth', () => t.getView().stealth && idle(t), 4000)
    t.seedScreen(frame(471), 1)
    await sleep(1200)
    check('...slot index 1 on the glass, in stealth: waiting', [w.paints(), bv(t).repaintDue], [0, true])
    await t.tap(5)
    await until('...five more: stealth off, then index 1 once more', () => !t.getView().stealth && w.paints() === 1 && settled(t) && !bv(t).repaintDue, 6000)
    check('...with the icon', same(seen(t, 0), withIcon(frame(471), 0, PANEL_26)), true)
    t.dispose()
  }
  {
    const t = await boot('a tag boots (0.46)')
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(475 + k))
    const l = await connect(t)
    t.setSettings({ failNextRefresh: true })
    await rejects('a phone\'s picture whose refresh times out: the last paint failed', l.pushFrame(frame(479)), /didn't finish painting/)
    await bye(t, l)
    t.seedScreen(frame(475), 0)
    const w = watch(t)
    await lowAtRest(t)
    await sleep(1200)
    check('low at rest, index 0 on the glass, the last paint failed: due, waiting', [bv(t).low, bv(t).repaintDue, t.getView().paintFailed, w.paints()],
          [true, true, true, 0])
    await t.tap(1)
    await until('a press: index 1', () => w.paints() === 1 && settled(t) && t.getView().cur === 1, 4000)
    check('...with the icon: the failed paint cleared, the repaint spent', [same(seen(t, 0), withIcon(frame(476), 0, PANEL_26)), t.getView().paintFailed,
      bv(t).repaintDue], [true, false, false])
    await sleep(1200)
    check('...and no paint more', w.paints(), 1)
    t.dispose()
  }
  {
    const t = await boot('a tag boots (0.46), Smart Power on')
    for (const k of [0, 1]) t.seedSlot(k, frame(480 + k))
    const w = watch(t)
    await lowAtRest(t)
    check('low at rest, no slot on the glass: due', [bv(t).low, bv(t).repaintDue], [true, true])
    check('Sleep now', t.sleepNow(), null)
    await until('...it rests', () => t.getView().resting, 4000)
    t.seedScreen(frame(481), 1)
    await sleep(1200)
    check('...index 1 on the glass, resting: waiting', [w.paints(), bv(t).repaintDue], [0, true])
    await t.tap(1)
    await until('a press only wakes it; then index 1 once more', () => !t.getView().resting && w.paints() === 1 && settled(t) && !bv(t).repaintDue, 6000)
    check('...with the icon', [t.getView().cur, same(seen(t, 0), withIcon(frame(481), 0, PANEL_26))], [1, true])
    t.dispose()
  }
  {
    const t = await boot('a tag boots (0.46)')
    for (const k of [0, 1]) t.seedSlot(k, frame(485 + k))
    const w = watch(t)
    await lowAtRest(t)
    const q = t.connect(() => {}, () => {})          // a link never unlocked
    t.seedScreen(frame(485), 0)
    await sleep(1200)
    check('low at rest, index 0 on the glass, a link not the owner\'s open: waiting', [bv(t).repaintDue, w.paints()], [true, 0])
    q.close()
    await until('...it closes: index 0 once more, with the icon', () => w.paints() === 1 && settled(t) && !bv(t).repaintDue, 4000)
    check('...', same(seen(t, 0), withIcon(frame(485), 0, PANEL_26)), true)
    t.dispose()
  }
  {
    const t = await boot('a tag boots (0.46)')
    for (const k of [0, 1]) t.seedSlot(k, frame(490 + k))
    const w = watch(t)
    await lowAtRest(t)
    const l = await connect(t)
    t.seedScreen(frame(491), 1)
    const end = Date.now() + 1000
    while (Date.now() < end) { await l.galleryInfo(); await sleep(100) }
    check('low at rest, index 1 on the glass, the owner\'s link busy (a request every 0.1 s): waiting', [bv(t).repaintDue, w.paints()], [true, 0])
    await sleep(1500)
    check('...then quiet 1.5 s (a return would paint after 0.3 s): still waiting, nothing over the link', [bv(t).repaintDue, w.paints(),
      t.getView().phase], [true, 0, 'connected'])
    await bye(t, l)
    await until('...it closes: index 1 once more, with the icon', () => w.paints() === 1 && settled(t) && !bv(t).repaintDue, 4000)
    check('...', same(seen(t, 0), withIcon(frame(491), 0, PANEL_26)), true)
    t.dispose()
  }
  {
    const t = await boot('a tag boots (0.46), a double press\'s minute 5 s')
    t.setSettings({ wakeMs: 5000 })
    for (const k of [0, 1]) t.seedSlot(k, frame(492 + k))
    t.seedScreen(frame(492), 0)
    const w = watch(t)
    await sleep(400)
    await read(t, 2790)
    await sleep(1300)
    await t.tap(2)
    await until('a double press: its minute', () => t.getView().wakeUntil !== null && idle(t), 3000)
    await read(t, 2790)
    check('...low at rest in it: due, waiting', [bv(t).low, bv(t).repaintDue, w.paints()], [true, true, 0])
    const l = await connect(t)
    await sleep(500)
    check('...the app in during the minute: nothing over its link', [bv(t).repaintDue, w.paints()], [true, 0])
    await bye(t, l)
    await sleep(200)
    check('...closed, the minute still running: nothing', [bv(t).repaintDue, w.paints(), t.getView().wakeUntil !== null], [true, 0, true])
    await until('...the minute over: index 0 once more, with the icon', () => w.paints() === 1 && settled(t) && !bv(t).repaintDue, 8000)
    check('...', same(seen(t, 0), withIcon(frame(492), 0, PANEL_26)), true)
    t.dispose()
  }

  // e, continued. Low by a paint first (that paint has no icon): the rest rule agreeing paints the slot on screen once --
  //    unless the icon went on the glass since; a slot on screen that carries it already spends it unpainted.
  {
    const t = await boot('a tag boots (0.46)')
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(600 + k))
    t.seedScreen(frame(600), 0)
    const l = await connect(t)
    t.setSettings({ batteryMv: 2700 })
    await l.galleryShow(1)
    await until('SHOW index 1 at 2.70 V: its paint 2550 mV, low by it; no icon on it (drawn before)', () => t.getView().cur === 1 && settled(t) && bv(t).low, 4000)
    check('...', [same(t.getView().screen, frame(601)), bv(t).repaintDue], [true, false])
    await bye(t, l)
    const w = watch(t)
    await sleep(1200)
    check('...nothing more painted meanwhile', w.paints(), 0)
    await lowAtRest(t)
    await until('the rest rule agreeing: index 1 once more, now with the icon', () => w.paints() === 1 && settled(t) && !bv(t).repaintDue, 4000)
    check('...', [same(seen(t, 0), withIcon(frame(601), 0, PANEL_26)), lines(t, /^\[BIRB\]\[GAL\] battery low: slot 1 again$/)], [true, 1])
    await sleep(1200)
    check('...once', w.paints(), 1)
    t.dispose()
  }
  {
    const t = await boot('a tag boots (0.46)')
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(605 + k))
    t.seedScreen(frame(605), 0)
    const l = await connect(t)
    t.setSettings({ batteryMv: 2700 })
    await l.galleryShow(1)
    await until('SHOW index 1 at 2.70 V: low by its paint', () => t.getView().cur === 1 && settled(t) && bv(t).low, 4000)
    await bye(t, l)
    await t.tap(1)
    await until('a press: index 2, with the icon', () => t.getView().cur === 2 && settled(t), 4000)
    check('...', same(seen(t, 0), withIcon(frame(607), 0, PANEL_26)), true)
    const w = watch(t)
    await lowAtRest(t)
    await sleep(1200)
    check('...the rest rule agreeing: nothing painted, nothing due', [w.paints(), bv(t).repaintDue, bv(t).low], [0, false, true])
    t.dispose()
  }
  {
    const t = await boot('a tag boots (0.46)')
    for (const k of [0, 1, 2]) t.seedSlot(k, frame(610 + k))
    t.seedScreen(frame(610), 0)
    const l = await connect(t)
    t.setSettings({ batteryMv: 2700 })
    await l.galleryShow(1)
    await until('SHOW index 1 at 2.70 V: low by its paint', () => t.getView().cur === 1 && settled(t) && bv(t).low, 4000)
    await bye(t, l)
    t.setSettings({ batteryMv: 2950 })
    await t.tap(1)
    await until('a press at 2.95 V: index 2 with the icon, its paint 2800 mV', () => t.getView().cur === 2 && settled(t), 4000)
    await sleep(400)
    await read(t, 2950)
    check('...a rest reading of 2950: no longer low -- the icon stays on the glass (no live text)',
          [bv(t).low, same(seen(t, 0), withIcon(frame(612), 0, PANEL_26))], [false, true])
    const w = watch(t)
    await lowAtRest(t)
    await until('low by the rest rule: index 2 shows the icon already -- nothing painted, spent', () => bv(t).low && !bv(t).repaintDue
      && lines(t, /^\[BIRB\]\[GAL\] battery low: slot 2 shows it already$/) === 1, 4000)
    await sleep(1200)
    check('...', [w.paints(), t.getView().cur, lines(t, /^\[BIRB\]\[GAL\] battery low: slot \d+ again$/)], [0, 2, 0])
    t.dispose()
  }

  // f. The icon pixel for pixel, each way up, on the 2.6" (17 x 9) and the 4.2" (doubled), against live-spec 4.1's drawing.
  for (const key of ['2.6', '4.2'] as const) {
    const t = await boot(`a tag boots (0.46)${key === '4.2' ? ', then the 4.2" fitted' : ''}`)
    if (key === '4.2') {
      t.setScreen('4.2')
      await until('...booted with it', () => t.getView().panel.key === '4.2' && t.getView().phase === 'advertising' && idle(t), 20000)
    }
    const panel = t.getView().panel
    const f = (k: number) => Uint8Array.from({ length: panel.frameBytes }, (_, i) => (i * 7 + k * 31) & 0xff)
    for (const k of [0, 1, 2]) t.seedSlot(k, f(k))
    // A live slot at rot 3, a red-on-black box under the icon's corner.
    const DW = displaySize('landscape-flipped', panel).width
    const live = encodeLayout({ rot: 3, periodMin: 0, boxes: [{ x: DW - 60, y: 0, w: 60, scale: 3, ink: 3, fill: 0, align: 2, tpl: 'HI' }] })
    t.seedSlot(3, f(3), '', live)
    const l = await connect(t)
    const w = watch(t)
    const show = async (n: number, label: string) => {
      const k = w.paints()
      await l.galleryShow(n)
      await until(label, () => w.paints() > k && settled(t) && t.getView().cur === n, 6000)
    }
    t.setSettings({ paintSagMv: 400 })              // the cells sag 0.4 V in a paint
    await show(0, `${panel.name}: SHOW index 0 -- its paint 2560 mV`)
    check('...low by it', bv(t).low, true)
    for (const rot of [0, 1, 2, 3]) {
      t.seedOrientation(rot)
      const n = rot % 2 === 0 ? 1 : 2
      await show(n, `ORIENT ${ROTS[rot]}: SHOW index ${n}`)
      check(`...the icon${key === '4.2' ? ', every pixel doubled,' : ''} at the top right the owner sees, the picture as stored around it`,
            same(seen(t, rot), withIcon(f(n), rot, panel)), true)
    }
    t.seedOrientation(null)
    await show(3, 'no ORIENT stored: SHOW index 3, a layout at rot 3')
    check('...the icon the layout\'s way up, over its text', same(seen(t, 3), withIcon(renderLive(f(3), live, readingsNow(23.5, 2960), null, panel), 3, panel)), true)
    await show(0, 'no ORIENT, no layout: SHOW index 0')
    check('...rot 0', same(seen(t, 0), withIcon(f(0), 0, panel)), true)
    await bye(t, l)
    t.dispose()
  }
  {
    // A panel that takes red as 2 (INFO inks 1): lib/live.ts as the firmware's s_ink_swap.
    const sw = panelFor(184, 360, true)!
    const out = paintLowBattery(frame(499), 1, sw)
    // The bar's first pixel, icon (2, 2): display (360 - 20 + 2, 3 + 2) at rot 1 is native (183 - 5, 342).
    const nx = 178, ny = 342
    check('a panel that swaps red and yellow: the icon the same, its red bar sent as 2', [same(unpackPanelNative(out, 'landscape', sw), withIcon(frame(499), 1, sw)),
      (out[ny * 46 + (nx >> 2)] >> (6 - 2 * (nx & 3))) & 3], [true, 2])
  }

  // g. A live slot's timed refresh repaints when the icon comes or goes, its strings unchanged.
  {
    const t = await boot('a tag boots (0.46)')
    const live = encodeLayout({ rot: 0, periodMin: 1, boxes: [{ x: 10, y: 10, w: 100, scale: 2, ink: 0, fill: 1, align: 0, tpl: 'BIRB' }] })
    t.seedSlot(0, frame(500), '', live)
    t.seedSlot(1, frame(501))
    const plain = renderLive(frame(500), live, readingsNow(23.5, 2960), null, PANEL_26)
    const l = await connect(t)
    await l.galleryShow(0)
    await until('SHOW index 0: live text, a refresh every minute (0.25 s)', () => t.getView().cur === 0 && settled(t) && t.getView().live !== null, 4000)
    await bye(t, l)
    const w = watch(t)
    await sleep(800)
    check('...its timed refreshes: unchanged, skipped', [w.paints(), t.getView().liveStats.skips > 0], [0, true])
    await lowAtRest(t)
    await until('low at rest: index 0 once more, with the icon', () => bv(t).low && w.paints() === 1 && settled(t) && !bv(t).repaintDue, 4000)
    const r0 = t.getView().liveStats.repaints, g0 = lines(t, /^\[BIRB\]\[GAL\] battery low: slot 0 again$/)
    check('...its text and the icon on top', [same(seen(t, 0), withIcon(plain, 0, PANEL_26)), r0 + g0], [true, 1])
    t.setSettings({ batteryMv: 2960 })
    await t.tap(1)
    await until('a press: index 1', () => w.paints() === 2 && settled(t) && t.getView().cur === 1, 4000)
    await t.tap(1)
    await until('a press: index 0 again (its paint 2810 mV), the icon on it', () => w.paints() === 3 && settled(t) && t.getView().cur === 0, 4000)
    await sleep(400)
    await read(t, 2960)
    await until('a rest reading of 2960, no longer low: the timed refresh paints it again, no icon', () => !bv(t).low && w.paints() === 4 && settled(t), 4000)
    check('...its text as ever', [same(t.getView().screen, plain), t.getView().liveStats.repaints], [true, r0 + 1])
    await lowAtRest(t)
    await until('low at rest again: the timed refresh brings the icon back', () => bv(t).low && w.paints() === 5 && settled(t), 4000)
    check('...the once-a-boot repaint not again', [same(seen(t, 0), withIcon(plain, 0, PANEL_26)), t.getView().liveStats.repaints,
      lines(t, /^\[BIRB\]\[GAL\] battery low: slot 0 again$/), bv(t).repaintDue], [true, r0 + 2, g0, false])
    t.dispose()
  }
}

console.log('\n44. The boot screen\'s QR code and the NFC boot link open https://birbtag.com/#<name>')
{
  const t = new SimTag(new MemStore(), { uid: 0x04a047, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
  const settled = () => t.getView().phase === 'advertising' && !t.getView().busy && !t.getView().inputBlocked
  await until('a new tag boots: its boot screen', settled)
  const v = t.getView()
  check('the NFC chip: the birbtag.com link', [v.nfcUrl, v.nfcBootLink], [`https://birbtag.com/#${t.name}`, true])
  check('the screen: its QR code to that link', same(v.screen, renderBootScreen(PANEL_26, { name: t.name, fw: 'FW 0.50.0', pin: v.pin })), true)
  check('...a link the app reads back as this tag', tagLinkFrom(v.nfcUrl ?? '')?.name, t.name)
  t.dispose()
}

console.log('\n45. Home Assistant\'s window -- a plain "on" makes the adverts say OD + the name, for 10 minutes from the close')
{
  const pin = '494949'
  const t = new SimTag(new MemStore(), { uid: 0x04a049, settings: { refreshMs: 60, timeScale: 0.05, capMs: 600_000 } })
  const settled = () => t.getView().phase === 'advertising' && !t.getView().busy && !t.getView().inputBlocked
  await until('a new tag boots', settled)
  t.seedPin(pin)
  const real = t.name, od = `OD${real}`
  /** What a phone's scan hears the tag called. */
  const heard = () => simBluetoothDevice(t).name
  const link49 = async () => {
    const l = new OdLink()
    await l.attach(simBluetoothDevice(t))
    await l.unlock(pin)
    return l
  }
  const close = async (l: OdLink) => {
    await l.disconnect()
    await until('the link closed', settled, 4000)
  }
  /** A link that does this, and its close. */
  const over = async (f: (l: OdLink) => Promise<unknown>) => { const l = await link49(); await f(l); await close(l) }
  const finds = async (name: string) => simChooser(() => [t])({ filters: [{ name }] }).then(() => true, () => false)

  check('the real one is 10 minutes', DEFAULT_SETTINGS.haWindowMs, 600_000)
  const l1 = await link49()
  await l1.galleryHomeAssistant(true)
  check('turned on: the name as it was while the link is up', heard(), real)
  await close(l1)
  check('...from the close, OD + the name', heard(), od)
  check('...the chooser finds that, and no longer the name alone', [await finds(od), await finds(real)], [true, false])
  {
    const v = t.getView()
    check('...nothing else changes: its name, the boot link', [t.name, v.name, v.nfcUrl], [real, real, `https://birbtag.com/#${real}`])
  }
  const l2 = await link49()
  check('...INFO says the name', (await l2.galleryInfo()).name, real)
  check('...the page shows the name once INFO is in', l2.getState().deviceName, real)
  await close(l2)
  check('a link that asks for nothing leaves it running', heard(), od)

  await over((l) => l.galleryHomeAssistant(false))
  check('off: over at once', heard(), real)
  await over((l) => l.galleryHomeAssistant(true))
  check('on again: open again', heard(), od)
  await over(async (l) => { await l.galleryHomeAssistant(false); await l.galleryHomeAssistant(true); await l.galleryHomeAssistant(false) })
  check('...on then off on one link: nothing opens at its close', heard(), real)

  await over((l) => l.galleryHomeAssistant(true))
  t.softReset()
  await until('a reset boots', settled)
  check('a reset ends it: it is RAM', heard(), real)

  await over(() => Promise.resolve())
  check('a link that sends nothing opens nothing', heard(), real)
  await over((l) => l.galleryHomeAssistant())
  check('...nor does reading access', heard(), real)
  await over((l) => l.galleryHomeAssistant(true))
  check('with access on already, a plain "on" opens it (Show in Home Assistant)', heard(), od)
  await over((l) => l.galleryHomeAssistant(false))
  await over((l) => l.galleryHomeAssistant(true, false))
  check('the 3-byte form, the button\'s, turns access on and opens nothing', [t.getView().ha, heard()], [true, real])
  await over((l) => l.galleryHomeAssistant(true, true))
  check('...nor when it changes the option', [t.getView().haButton, heard()], [true, real])
  await over((l) => l.galleryHomeAssistant(true, false))

  const l3 = await link49()
  await l3.galleryHomeAssistant(true)
  t.outOfRange(50)
  await until('the link lost', () => l3.getState().phase !== 'ready' && t.getView().phase === 'advertising', 4000)
  check('however the link closed', heard(), od)
  await l3.disconnect()
  await sleep(60)

  t.setSettings({ haWindowMs: 200 })
  await over((l) => l.galleryHomeAssistant(true))
  check('its time up: the name again', [heard(), await (sleep(260).then(heard))], [od, real])
  t.setSettings({ haWindowMs: DEFAULT_SETTINGS.haWindowMs })

  // Open, and armed again on a link open as the five presses land: both have to go.
  await over((l) => l.galleryHomeAssistant(true))
  const l4 = await link49()
  await l4.galleryHomeAssistant(true)
  await t.tap(5, 650)
  await until('five presses: stealth on, the link let go', () => t.getView().stealth && settled(), 6000)
  await l4.disconnect()
  await t.tap(5, 650)
  await until('five more: stealth off', () => !t.getView().stealth && settled(), 6000)
  check('stealth ends it, armed or running: the name when it comes back', heard(), real)

  t.dispose()
}

console.log('\n46. Five presses that end stealth over the stealth screen paint the setup screen, its PIN and QR code; '
  + 'over a picture nothing; a reset keeps what the glass shows, a brown-out BURAM held through too, BURAM lost forgets it')
{
  const RED = 'rgb(255, 0, 0)', GREEN = 'rgb(0, 255, 0)', BLUE = 'rgb(0, 0, 255)'
  const ON = [RED, BLUE, RED, BLUE], OFF = [GREEN, GREEN, GREEN], SWEEP = [GREEN, RED, BLUE, GREEN, RED, BLUE]
  const PIN = '505050', RANDOM = '717171'
  const settings = { refreshMs: 150, timeScale: 0.05, capMs: 600_000 }
  const settled = (t: SimTag) => t.getView().phase === 'advertising' && !t.getView().busy && !t.getView().inputBlocked
  const hidden = (t: SimTag) => t.getView().log.filter((l) => l === '[BIRB][GAL] 3 taps: the setup screen is hidden').length
  /** The boot screen as the running build draws it: its stealth form, or the PIN in force and the QR code. */
  const bootScreen = (t: SimTag, stealth: boolean) =>
    renderBootScreen(PANEL_26, { name: t.name, fw: `FW ${t.getView().fw.split(' ')[0]}`, pin: t.getView().pin, stealth })
  const showsStealth = (t: SimTag) => same(t.getView().screen, bootScreen(t, true))
  const showsSetup = (t: SimTag) => same(t.getView().screen, bootScreen(t, false))
  let uid = 0x050500
  const newTag = async (store: MemStore) => {
    const t = new SimTag(store, { uid: ++uid, settings })
    await until('a new tag boots', () => settled(t), 6000)
    t.seedPin(PIN)
    t.seedSlot(0, frame(500))
    t.seedSlot(1, frame(501))
    return t
  }
  /** Five presses, watched: the LED's colours, the paints, and when stealth
   *  ended, advertising came back, the LED went dark and the last paint ended. */
  const five = async (t: SimTag, label: string) => {
    const on = !t.getView().stealth
    const seq: (string | null)[] = []
    let paints = 0, painting = false, offAt = 0, adAt = 0, darkAt = 0, paintEnd = 0
    const off = t.subscribe(() => {
      const v = t.getView()
      if (seq[seq.length - 1] !== v.led) { if (v.led === null && seq.length) darkAt = Date.now(); seq.push(v.led) }
      if (v.paint && !painting) { paints++; painting = true } else if (!v.paint && painting) { painting = false; paintEnd = Date.now() }
      if (!on && !v.stealth && !offAt) offAt = Date.now()
      if (offAt && !adAt && t.advertising) adAt = Date.now()
    })
    await t.tap(5)
    await until(label, () => t.getView().stealth === on && settled(t), 8000)
    off()
    return { lit: seq.filter((c) => c !== null), paints, offAt, adAt, darkAt, paintEnd, wakeUntil: t.getView().wakeUntil ?? 0 }
  }
  /** Three presses, and their paint. */
  const three = async (t: SimTag, label: string) => {
    let painted = false
    const off = t.subscribe(() => { if (t.getView().paint) painted = true })
    await t.tap(3)
    await until(label, () => painted && settled(t), 6000)
    off()
  }
  const press = async (t: SimTag, label: string) => {
    const c = t.getView().cur
    await t.tap(1)
    await until(label, () => t.getView().cur !== c && t.getView().cur !== 0xff && settled(t), 6000)
  }
  const connect = async (t: SimTag) => { const l = new OdLink(); await l.attach(simBluetoothDevice(t)); await l.unlock(PIN); return l }
  const bye = async (t: SimTag, l: OdLink) => { await l.disconnect(); await until('...the link closed', () => t.advertising && settled(t), 4000) }
  const hide = async (t: SimTag, on: boolean) => {
    const l = await connect(t)
    await l.galleryInfo()
    check(`the setup screen ${on ? 'hidden' : 'shown again'} (OPTS)`, (await l.galleryOpts({ setupHidden: on })).setupHidden, on)
    await bye(t, l)
  }
  /** The stealth screen from a boot that paints it whatever the setup lock
   *  says (a warm reset with a random PIN to change), then the owner's PIN again. */
  const bootStealth = async (t: SimTag, label: string) => {
    t.seedPin(RANDOM, true)
    t.softReset()
    await until(label, () => settled(t), 6000)
    t.seedPin(PIN)
  }

  // The presses.
  {
    const store = new MemStore()
    let t = await newTag(store)
    const word = () => t.getView().stealthScreen

    // The stealth screen by three presses, then five.
    await press(t, 'a press: a picture')
    let r = await five(t, 'five presses: stealth on')
    check('...red, blue, red, blue, nothing painted', [r.lit, r.paints, word()], [ON, 0, false])
    await three(t, 'three presses: the stealth screen')
    check('...its warning, no PIN, no QR code; the tag knows it is up', [showsStealth(t), word()], [true, true])
    r = await five(t, 'five presses: stealth off')
    check('...three green blinks, the sweep, the setup screen: its PIN and QR code, as three presses paint it',
      [r.lit, r.paints, showsSetup(t), t.getView().cur, t.getView().log.includes('[BIRB][GAL] 5 taps: recalling the boot screen')],
      [[...OFF, ...SWEEP], 1, true, 0xff, true])
    check('...its NFC boot link; the stealth screen gone',
      [t.getView().nfcUrl, t.getView().nfcBootLink, word()], [bootUrl(t.name), true, false])
    check('...nothing advertised until the PIN was on the glass, then the minute from there',
      [r.paintEnd > r.offAt, r.adAt >= r.paintEnd, Math.abs(r.wakeUntil - r.paintEnd - 60_000) < 400], [true, true, true])

    // The setup screen up, its PIN on it: on and off paint nothing.
    await three(t, 'three presses: the setup screen')
    {
      const screen = t.getView().screen
      r = await five(t, 'five presses: stealth on')
      check('...nothing painted: the PIN stays', [r.lit, r.paints, same(t.getView().screen, screen), word()], [ON, 0, true, false])
      r = await five(t, 'five more: off')
      check('...three green blinks, nothing painted', [r.lit, r.paints, same(t.getView().screen, screen), showsSetup(t)], [OFF, 0, true, true])
    }

    // A picture over the stealth screen -- a press, an auto-cycle step: nothing painted.
    for (const by of ['a press', 'an auto-cycle step']) {
      await five(t, 'stealth on')
      await three(t, 'the stealth screen')
      if (by === 'a press') await press(t, '...a press: a picture over it')
      else {
        t.setSettings({ liveMinuteMs: 100 })
        t.seedCycle(5)
        await until('...an auto-cycle step: a picture over it', () => t.getView().cur !== 0xff && settled(t) && !t.getView().cycleRepainting, 6000)
        t.seedCycle(0)
        t.setSettings({ liveMinuteMs: 60_000 })
      }
      const screen = t.getView().screen
      check('...the picture up, and the tag knows it', [showsStealth(t), word()], [false, false])
      r = await five(t, 'five presses: stealth off')
      check('...three green blinks, nothing painted: the picture stays', [r.lit, r.paints, same(t.getView().screen, screen)], [OFF, 0, true])
    }

    // A warm reset in stealth: the owner's PIN, a quiet boot. A page reload too.
    await five(t, 'stealth on')
    await three(t, 'the stealth screen')
    {
      let paints = 0
      const off = t.subscribe(() => { if (t.getView().paint) paints++ })
      t.softReset()
      await until('a warm reset (the reset pin)', () => settled(t), 6000)
      off()
      check('...a quiet boot, still in stealth, the stealth screen up: the tag still knows it',
        [paints, t.getView().stealth, showsStealth(t), word()], [0, true, true, true])
    }
    t.flush()
    t.dispose()
    t = new SimTag(store, { uid, settings })
    check('a page reload keeps it',
      [t.getView().stealth, showsStealth(t), word(), store.snap?.stealthScreen], [true, true, true, true])
    r = await five(t, 'five presses: stealth off')
    check('...the sweep, the setup screen',
      [r.lit, r.paints, showsSetup(t), showsStealth(t)], [[...OFF, ...SWEEP], 1, true, false])

    // New batteries: BURAM lost, so stealth ends and the word goes; the boot paints the setup screen.
    await five(t, 'stealth on')
    await three(t, 'the stealth screen')
    t.powerCycle()
    check('new batteries: BURAM lost, the word gone at once', word(), false)
    await until('...the boot', () => settled(t), 6000)
    t.flush()
    check('...stealth over, the setup screen painted, the word gone (from the save too)',
      [t.getView().stealth, showsSetup(t), word(), store.snap?.stealthScreen], [false, true, false, false])
    {
      const screen = t.getView().screen
      await five(t, 'five presses: stealth on')
      r = await five(t, 'five more: off')
      check('...nothing painted: the PIN is up', [r.lit, r.paints, same(t.getView().screen, screen)], [OFF, 0, true])
    }

    // The setup screen hidden: one red blink, unless a random PIN is in force.
    await hide(t, true)
    await five(t, 'stealth on')
    await bootStealth(t, 'a warm reset with a random PIN to change')
    check('...paints the stealth screen, hidden or not; the tag knows it', [showsStealth(t), word()], [true, true])
    {
      const n = hidden(t)
      r = await five(t, `the owner's PIN in force: five presses, stealth off`)
      check('...three green blinks, then one red: hidden; nothing painted, the stealth screen stays, and the word',
        [r.lit, r.paints, hidden(t) - n, showsStealth(t), word()], [[...OFF, RED], 0, 1, true, true])
      check('...advertising once the red blink is over, the minute from the presses',
        [r.adAt >= r.darkAt, Math.abs(r.wakeUntil - r.offAt - 60_000) < 400], [true, true])
    }
    await five(t, 'stealth on')
    t.seedPin(RANDOM, true)
    r = await five(t, 'a random PIN in force, hidden: five presses, stealth off')
    check('...the sweep, the setup screen: a random PIN is always shown',
      [r.lit, r.paints, showsSetup(t), t.getView().pin], [[...OFF, ...SWEEP], 1, true, RANDOM])
    t.dispose()
  }

  // A phone's picture and Home Assistant's over the stealth screen, resets
  // part way through a paint, brown-outs.
  {
    const store = new MemStore()
    const t = await newTag(store)
    const word = () => t.getView().stealthScreen
    /** The stealth screen up with stealth off: the setup screen hidden. */
    const stealthScreenUp = async (label: string) => {
      await hide(t, true)
      await five(t, `${label}: stealth on`)
      await bootStealth(t, '...a warm reset with a random PIN: the stealth screen')
      await five(t, "...the owner's PIN: five presses, stealth off, the setup screen hidden")
      check('...the stealth screen stays up, with stealth off', [t.getView().stealth, showsStealth(t), word()], [false, true, true])
    }
    await stealthScreenUp("a phone's picture that fails")
    {
      const l = await connect(t)
      t.setSettings({ failNextRefresh: true })
      await rejects("a phone's picture whose refresh times out", l.pushFrame(frame(502)), /didn't finish painting/)
      check('...the glass unknown: the tag still takes the stealth screen to be up', word(), true)
      check('...the setup screen shown again (OPTS)', (await l.galleryOpts({ setupHidden: false })).setupHidden, false)
      await bye(t, l)
    }
    let r = await five(t, 'stealth on')
    check('...five presses on: nothing painted, the word kept', [r.lit, r.paints, word()], [ON, 0, true])
    r = await five(t, '...five presses: stealth off')
    check('...the sweep, the setup screen over whatever the glass shows', [r.lit, r.paints, showsSetup(t), word()], [[...OFF, ...SWEEP], 1, true, false])

    await stealthScreenUp("a phone's picture that paints")
    {
      const l = await connect(t)
      await l.pushFrame(frame(503))
      check("a phone's picture that paints: the stealth screen gone", [same(t.getView().screen, frame(503)), word()], [true, false])
      await l.galleryInfo()
      check('...the setup screen shown again (OPTS)', (await l.galleryOpts({ setupHidden: false })).setupHidden, false)
      await bye(t, l)
    }
    await five(t, 'stealth on')
    r = await five(t, '...five presses: stealth off')
    check('...nothing painted: the picture stays', [r.lit, r.paints, same(t.getView().screen, frame(503))], [OFF, 0, true])

    // Home Assistant's picture paints over it as a phone's does.
    await stealthScreenUp("Home Assistant's picture")
    {
      const l = await connect(t)
      await l.galleryInfo()
      check('...Home Assistant let in', (await l.galleryHomeAssistant(true)).on, true)
      check('...the setup screen shown again (OPTS)', (await l.galleryOpts({ setupHidden: false })).setupHidden, false)
      await bye(t, l)
    }
    check("Home Assistant's picture over it: the stealth screen gone", [await t.haPush(frame(504)), same(t.getView().screen, frame(504)), word()],
      [null, true, false])
    r = await five(t, 'stealth on')
    check('...five presses on: nothing painted', [r.lit, r.paints], [ON, 0])
    r = await five(t, '...five presses: stealth off')
    check('...nothing painted: the picture stays', [r.lit, r.paints, same(t.getView().screen, frame(504))], [OFF, 0, true])

    // Cut short by a reset: the stealth screen counts from the start of its
    // refresh, a picture only once it has painted.
    t.setSettings({ refreshMs: 1500 })
    await five(t, 'stealth on')
    await t.tap(3)
    await until('three presses: the stealth screen part way', () => !!t.getView().paint, 4000)
    t.flush()
    check('...a save meanwhile takes it as up', [word(), store.snap?.stealthScreen], [true, true])
    t.softReset()
    await until('...cut short by a reset (the reset pin): a quiet boot', () => settled(t), 6000)
    check('...the tag takes the stealth screen to be up', [t.getView().stealth, word()], [true, true])
    await t.tap(1)
    await until('a press: a picture part way', () => !!t.getView().paint, 4000)
    t.flush()
    check('...a save meanwhile takes the picture as painted, as it takes the glass', [word(), store.snap?.stealthScreen], [true, false])
    t.softReset()
    await until('...cut short too', () => settled(t), 6000)
    check('...the stealth screen may be up still: kept', word(), true)
    t.setSettings({ refreshMs: 150 })
    r = await five(t, '...five presses: stealth off')
    check('...the sweep, the setup screen', [r.lit, r.paints, showsSetup(t), word()], [[...OFF, ...SWEEP], 1, true, false])

    // A brown-out that BURAM held through ends stealth, but the glass keeps the
    // stealth screen, so the word stays until the boot's setup screen has
    // painted, through a second brown-out part way.
    await five(t, 'stealth on')
    await three(t, 'the stealth screen')
    t.setSettings({ refreshMs: 1500 })
    t.brownOut(true)
    check('a brown-out, BURAM held: the stealth screen up, the word kept', [showsStealth(t), word()], [true, true])
    await until('...the boot: its setup screen part way', () => !!t.getView().paint, 4000)
    t.brownOut(true)
    check('...another brown-out part way: still kept', [showsStealth(t), word()], [true, true])
    t.setSettings({ refreshMs: 150 })
    await until('...the boot', () => settled(t), 6000)
    check('...stealth over, the setup screen painted, the word gone', [t.getView().stealth, showsSetup(t), word()], [false, true, false])
    t.dispose()
  }
}

tag.dispose()
console.log(fail ? `\n${fail} FAILED` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
