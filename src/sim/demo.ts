/**
 * The demo tag: the simulated tag, pre-filled and connected. "Try a demo tag"
 * on the front page, or the URL:
 *   ?demo          unlocked with its own PIN (123456), designs in slots 1-5
 *                  (public/demo) and a live clock card in 6
 *   ?demo&locked   connected, waiting for that PIN
 *   ?demo&newpin   a new tag: on its random PIN, so the app asks for a new one
 *   &screen=2.9    any of those on the 2.9" screen (or &screen=4.2)
 * Pass is on and certified, with a few tags met. The demo tag lives in memory
 * only (sim/store.ts), apart from the dev sim's; endDemo() clears what the app
 * kept about it.
 */
import { link } from '../lib/transport.ts'
import { forgetFrames, putFrame, putPreview } from '../lib/cache.ts'
import { crc32 } from '../lib/protocol.ts'
import { DEFAULT_ORIENTATION, DEFAULT_PANEL, PANELS, panelByKey, type Panel, type PanelKey } from '../lib/panel.ts'
import { encodeLayout, liveMaxWidth, readingsNow, renderLive, rotOf } from '../lib/live.ts'
import { forgetTagData } from '../lib/tagkeys.ts'
import { designTag, forgetDesigns, keepDesign } from '../lib/slotdesign.ts'
import { parseDesign } from '../lib/designfile.ts'
import { designFrame } from '../lib/render.ts'
import { forgetMetLog } from '../lib/met.ts'
import { simLink, simMode } from './flag.ts'
import { dropSimTag, getSimTag } from './store.ts'
import { connectSim } from './connect.ts'
import { simDeviceId } from './device.ts'
import { frameToDataUrl } from './render.ts'
import { bands, checker, sunset, ticket } from './samples.ts'
import { simIssuer, simNeighbour } from './met.ts'
import type { SimTag } from './tag.ts'
import type { SlotDesign } from '../panes/Create.tsx'

/** A clock card, redrawn every minute by the tag itself. */
const demoLive = (p: Panel) => { const w = Math.min(p.nativeWidth, liveMaxWidth(p)), h = p.nativeHeight; return encodeLayout({
  rot: rotOf(DEFAULT_ORIENTATION),
  periodMin: 1,
  boxes: [
    { x: 0, y: 48, w, scale: 6, ink: 0, fill: null, align: 1, tpl: '{time24}' },
    { x: 0, y: 106, w, scale: 3, ink: 3, fill: null, align: 1, tpl: '{weekday} {day} {monthName}' },
    { x: 0, y: 186, w, scale: 4, ink: 0, fill: null, align: 1, tpl: '{tempC}°C' },
    { x: 0, y: h - 37, w, scale: 2, ink: 0, fill: null, align: 1, tpl: 'BATT {battV}V' },
  ],
}, liveMaxWidth(p)) }

/** public/demo/<screen>-<n>.json. As .json: the deploy checks and servers keep .birb files off a site. */
const DESIGNS = 5
/** For a design that can't be had (offline, or no file). */
const STANDIN = [sunset, bands, checker, bands, sunset]

/** Design n (1..DESIGNS) for this screen; null if it can't be had. */
async function demoDesign(panel: Panel, n: number): Promise<{ text: string; frame: Uint8Array } | null> {
  try {
    const r = await fetch(`demo/${panel.key}-${n}.json`)
    if (!r.ok) return null
    const text = await r.text()
    const frame = await designFrame(parseDesign(text).doc)
    return frame.length === panel.frameBytes ? { text, frame } : null
  } catch { return null }
}

export interface DemoOptions { screen?: PanelKey | null; locked?: boolean; newpin?: boolean }

export const demoOptionsFromUrl = (): DemoOptions => {
  const p = new URLSearchParams(location.search)
  return { screen: panelByKey(p.get('screen'))?.key ?? null, locked: p.has('locked'), newpin: p.has('newpin') }
}

/** The pictures the demo put in the app's caches. */
const seededCrcs = new Set<number>()
/** The screen the tag was filled for, or null before. */
let seededFor: PanelKey | null = null
/** Slot 1's design, opened in the editor once the tag is unlocked (App.tsx
 *  'birb:demo-design'); once per fill. */
let toOpen: SlotDesign | null = null
let running: Promise<void> | null = null

/** Also reconnects after Disconnect; another screen size refills the tag. A
 *  second call while one runs (StrictMode, a double click) joins it. */
export function startDemo(o: DemoOptions = {}): Promise<void> {
  simMode.demo = true
  running ??= run(o).finally(() => { running = null })
  return running
}

async function run(o: DemoOptions) {
  const tag = getSimTag()
  const want = panelByKey(o.screen ?? null) ?? (seededFor ? panelByKey(seededFor)! : DEFAULT_PANEL)
  const held = () => { const p = link.getState().phase; return p === 'ready' || p === 'busy' || p === 'connecting' }
  if (seededFor !== want.key) {
    if (simLink.attached) await link.disconnect().catch(() => {})
    await fill(tag, want, !!o.newpin)
  }
  // Connected already: to the demo, or to a real tag (never touched).
  if (held()) return
  await connectSim()
  if (o.locked || !simLink.attached) return
  await link.unlock(tag.currentPin ?? '123456')
  const d = toOpen
  toOpen = null
  if (d) window.dispatchEvent(new CustomEvent<SlotDesign>('birb:demo-design', { detail: d }))
}

async function fill(tag: SimTag, want: Panel, fresh: boolean) {
  // A page left without End demo kept its passes, designs and pictures: the
  // demo tag comes back with the same name, so they'd be doubled.
  if (seededFor === null) await forgetKept(tag)
  tag.setSettings({ refreshMs: 2500 })
  if (tag.getView().panel.key !== want.key) tag.setScreen(want.key)
  // Let the power-on boot finish first: it makes the random PIN.
  while (tag.getView().phase === 'booting') await new Promise((r) => setTimeout(r, 100))
  const { panel, uid } = tag.getView()
  // Each design kept as Slots keeps one, so Edit design opens it.
  const keptAs = designTag(uid.toString(16).toUpperCase().padStart(6, '0'), simDeviceId(tag))
  const designs = await Promise.all(Array.from({ length: DESIGNS }, (_, i) => demoDesign(panel, i + 1)))
  const frames = designs.map((d, slot) => d?.frame ?? STANDIN[slot](panel))
  for (const [slot, frame] of frames.entries()) {
    const d = designs[slot]
    tag.seedSlot(slot, frame, slot === 0 ? 'https://birbtag.com' : '')
    seededCrcs.add(crc32(frame))
    await putPreview(crc32(frame), frameToDataUrl(frame, DEFAULT_ORIENTATION, panel)).catch(() => {})
    await putFrame(frame)               // as a store from Slots keeps it: Save link works on these
    if (d && keptAs) await keepDesign(keptAs, slot, crc32(frame), d.text, false)
  }
  toOpen = designs[0] && keptAs ? { text: designs[0].text, from: { tag: keptAs, slot: 0 } } : null
  tag.seedClock(Math.floor(Date.now() / 1000), -new Date().getTimezoneOffset())
  tag.seedOrientation(rotOf(DEFAULT_ORIENTATION))     // NVM3: new batteries keep it too
  const card = ticket(panel), live = demoLive(panel)
  tag.seedSlot(DESIGNS, card, '', live)
  seededCrcs.add(crc32(card))
  const s = tag.getSettings()
  const shown = renderLive(card, live, readingsNow(s.tempC, s.batteryMv), tag.clockNow(), panel)
  await putPreview(crc32(card), frameToDataUrl(shown, DEFAULT_ORIENTATION, panel)).catch(() => {})
  await putFrame(card)                  // its preview has the live text in, so it can't be made back into it
  // The tags it met, oldest first as logged.
  const issuer = await simIssuer()
  tag.seedMet({ on: true, message: 'Say hi at the BirB stand' })
  await tag.seedMetCertificate(issuer)
  const now = Math.floor(Date.now() / 1000)
  const met: [string, string, number, number][] = [
    ['Robin', 'Ask me about e-paper!', -58, 3 * 86400 + 5400],
    ['Wren-7', '', -71, 2 * 86400 + 600],
    ['Kestrel', 'Coffee at 3?', -66, 26 * 3600],
    ['Heron', 'Here all week', -62, 7 * 3600],
    ['Magpie', 'Find me by the posters', -83, 5400],
  ]
  if (seededFor === null) {
    for (const [name, message, rssi, ago] of met) {
      await tag.seedMetEntry(await simNeighbour(issuer, { name, message }), rssi + Math.round(Math.random() * 6 - 3), now - ago)
    }
  }
  if (!fresh) {
    tag.seedPin('123456')
    tag.seedScreen(frames[0], 0)          // an owner's tag shows a picture, not the boot screen
  }
  seededFor = panel.key
}

/** Disconnects, and clears what the app kept about the demo tag. */
export async function endDemo(): Promise<void> {
  await running?.catch(() => {})
  const tag = getSimTag()
  if (simLink.attached) await link.disconnect().catch(() => {})
  await forgetKept(tag)
  seededFor = null
  toOpen = null
  dropSimTag()
}

/** What the app kept about the demo tag, in this browser. */
async function forgetKept(tag: SimTag) {
  const v = tag.getView()
  const device = simDeviceId(tag)
  const chip = v.uid.toString(16).toUpperCase().padStart(6, '0')
  const slots = (tag as unknown as { slots?: ({ crc: number } | null)[] }).slots ?? []
  /* The demo's pictures at every size: an earlier page load may have kept them too. */
  const samples = PANELS.flatMap((p) => [sunset(p), bands(p), checker(p), ticket(p)].map((f) => crc32(f)))
  const crcs = [...new Set([...samples, ...seededCrcs, ...slots.flatMap((s) => (s ? [s.crc] : []))])]
  const names = [...new Set([v.name, v.defaultName])]
  for (const n of names) forgetTagData(n, chip)
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i)
      if (k?.startsWith('birb.') && (k.includes(chip) || k.includes(device) || names.some((n) => k.endsWith(`.${n}`) || k.includes(`.${n}.`)))) {
        localStorage.removeItem(k)
      }
    }
  } catch { /* storage blocked: nothing was kept */ }
  await forgetDesigns(chip, device)
  for (const n of names) await forgetMetLog(n, chip)
  await forgetFrames(crcs, device)
  seededCrcs.clear()
}
