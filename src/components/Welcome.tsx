/**
 * The front page, before any tag is connected: what BirB Tag is and does, with
 * connecting one tap away. A page opened from a tag's QR code or NFC link
 * (#name) puts that tag's card first. No prices or stores.
 */
import { useState, type ReactNode } from 'react'
import {
  faBatteryFull, faCircleNotch, faHandPointer, faHandshake, faImage, faLayerGroup, faLock,
  faMicrochip, faPalette, faPaw, faPenRuler, faShieldDog, faWandMagicSparkles,
} from '@fortawesome/free-solid-svg-icons'
import { faBluetoothB, faNfcSymbol } from '@fortawesome/free-brands-svg-icons'
import { useLink } from '../hooks/useLink.ts'
import type { Connect } from '../hooks/useConnect.ts'
import { UNREACHABLE_SHORT } from '../lib/transport.ts'
import { DEFAULT_PANEL, PANELS, PANEL_26, PANEL_29, PANEL_42, displaySize, type PanelKey } from '../lib/panel.ts'
import { OPT_OUT_EMAIL } from '../lib/optout.ts'
import { scrollToId } from '../lib/scroll.ts'
import type { TagLink } from '../lib/taglink.ts'
import { Button, Card, Disclosure, Hint, Segmented, cx } from './ui.tsx'
import { Icon, type IconDefinition } from './icons.tsx'
import { WAKE_TIP } from './Reconnect.tsx'
import { Showcase } from './Showcase.tsx'
import { BluefyPopup } from './Bluefy.tsx'
import { CODE_URL, WIKI_URL } from './HelpLink.tsx'
import { needsBluefy, noBluetooth, openBluefy } from '../hooks/useBluefy.ts'

/** The strip under the header: what's on now. Empty: no strip. */
const ANNOUNCEMENT = 'Come see us and grab a Tag at Booth 1505-06 at MFF 2026!'

/** The screens a BirB Tag comes with, as each is made (the 4.2" wider than tall). */
const SCREEN = displaySize('portrait', PANEL_26), BIG = displaySize('portrait', PANEL_29), LARGE = displaySize('portrait', PANEL_42)

/** The four inks as the page draws them elsewhere (TagFrame's placeholder). */
const INKS: { name: string; hex: string }[] = [
  { name: 'Black', hex: '#141311' },
  { name: 'White', hex: '#ffffff' },
  { name: 'Red', hex: '#d2392b' },
  { name: 'Yellow', hex: '#f0bd2b' },
]

/** Nine cards. `wide`: two columns of four from lg (so the nine fill three rows), and one of two from sm where that
 *  leaves none on its own. */
const FEATURES: { icon: IconDefinition; title: string; body: string; wide?: string; tone?: 'ink' | 'sun' }[] = [
  { icon: faBatteryFull, title: 'Multi-year battery life', body: 'Two coin cells can last for years, thanks to optimized software and a screen that needs no power to hold a picture.' },
  { icon: faHandshake, title: 'BirB Pass', body: 'A low-power way to share with tags nearby. Turn it on, add a short message if you like, and start collecting passes from other BirB Tag owners.' },
  { icon: faLock, title: 'Secure', body: 'A six-digit PIN with brute-force protection keeps your tag your own. BirB Pass uses digital signatures (ECDSA\u00a0P\u2011256): every pass is signed, so no one can change your name or message.', wide: 'sm:col-span-2', tone: 'ink' },
  { icon: faShieldDog, title: 'Fursuit-proof', body: "Built tough and IP68 rated: a drop or some water won't slow it down!", wide: 'lg:col-span-2', tone: 'sun' },
  { icon: faNfcSymbol, title: 'NFC', body: 'Set a link for each slot on the built-in NFC chip. People just tap your tag to open your favorite page.' },
  { icon: faPenRuler, title: 'Advanced designer', body: 'Customize your BirB Tag right in your browser with images, text, icons and QR codes!' },
  { icon: faLayerGroup, title: 'Multiple slots', body: "Keep several designs in the tag's memory and switch between them with a press of its button." },
  { icon: faPalette, title: 'Four ink colors', body: 'Black, white, red and yellow. Fine dots of all four blend together to show most images.' },
  { icon: faPaw, title: 'Fur Grown', body: "BirB Tag is based on OpenDisplay and set up entirely in your browser. Unlike some small displays, there's no suspicious app or code, just maybe a few birds bouncing around inside.", wide: 'lg:col-span-2', tone: 'ink' },
]
const TONE = { ink: 'border-ink bg-ink text-paper', sun: 'border-ink bg-sun text-[#141311]' }
const TILE = { ink: 'bg-paper text-ink', sun: 'bg-[#141311] text-sun' }

const STEPS: { icon: IconDefinition; title: string; body: string }[] = [
  { icon: faWandMagicSparkles, title: 'Design it here', body: "Photos, text, drawing and QR codes on a canvas the screen's exact size. What you see is what the four inks will show." },
  { icon: faBluetoothB, title: 'Send it over Bluetooth', body: "Connect with the tag's PIN, then show the picture now or save it to a slot. Keep this page open while it sends." },
  { icon: faImage, title: 'The tag keeps it', body: 'The screen changes in 20–60 seconds, then holds the picture with no power needed.' },
]

/** Short answers: more is in the Tag Wiki's FAQ (wiki/articles/faq.md). */
const FAQ: { q: string; a: ReactNode }[] = [
  { q: 'Which browsers work?', a: 'Chrome on Android, Chrome or Edge on a computer. On an iPhone or iPad, Bluefy: Safari has no Bluetooth.' },
  { q: 'Does it need power to keep a picture?', a: 'No. E-paper keeps its picture with no power; the tag only uses power to change it.' },
  { q: 'How many pictures can it hold?', a: 'Up to 12 (8 on the 4.2"). A press of its button flips to the next one.' },
  { q: 'Where is my PIN?', a: 'Press the tag\'s button three times: its screen shows its name, PIN and a QR code to this page. A new tag starts in Stealth mode: press five times.' },
  { q: 'What is BirB Pass?', a: 'Tags at events swap passes, a name and a message, and keep the ones they meet. Turn it on in the app\'s Pass tab.' },
  {
    q: 'How do I get on the leaderboard?',
    a: <>Rename your tag and have Pass on at BirB events. To opt out, email <a className="font-semibold text-ink underline" href={`mailto:${OPT_OUT_EMAIL}`}>{OPT_OUT_EMAIL}</a> your tag&apos;s ID (the Pass tab).</>,
  },
]



/** The page's parts, for the header's links. */
const SECTIONS = [
  { id: 'features', label: 'What it does' },
  { id: 'how', label: 'How it works' },
  { id: 'faq', label: 'FAQ' },
]

export function Announcement() {
  return ANNOUNCEMENT && (
    <aside aria-label="Announcement" className="border-b-2 border-ink bg-sun px-2 py-1.5 text-center font-display text-[14px] font-bold leading-snug text-balance text-[#141311] sm:text-[16px]">
      {ANNOUNCEMENT}
    </aside>
  )
}

export function Welcome({ linked, connect, onConnectSim, onTryDemo }: {
  linked: TagLink | null
  connect: Connect
  /** Dev builds with the simulator on: connect the simulated tag. */
  onConnectSim?: () => void
  /** The demo tag at this screen size (sim/demo.ts). */
  onTryDemo?: (screen: PanelKey) => void
}) {
  return (
    <div>
      {/* On phones: the intro and connecting, then the tag. On wide screens the
          tag sits beside them. The tag's width follows the screen's height, so
          the column never grows past it. */}
      <section className="grid grid-cols-[minmax(0,1fr)] gap-6 py-4 sm:py-6 lg:grid-cols-[1.08fr_0.92fr] lg:gap-x-10 lg:py-12">
        <div className="min-w-0 lg:self-center">
          {linked && <LinkCard linked={linked} connect={connect} />}
          <h1 className="font-display text-[46px] font-black leading-[0.95] tracking-[-0.03em] sm:text-7xl">
            BirB <span className="relative isolate whitespace-nowrap px-1 text-[#141311]"><span className="absolute inset-x-0 bottom-[0.06em] top-[0.2em] -z-10 bg-sun" />Tag</span><br />Make it your own.
          </h1>
          <p className="mt-5 max-w-md text-[15px] leading-relaxed text-muted">
            BirB Tag is a low-powered, rugged e-paper tag. Design, Send, and Wear, with no power needed to keep your picture.
          </p>
          <ConnectArea linked={linked} connect={connect} onConnectSim={onConnectSim} onTryDemo={onTryDemo} />
        </div>
        <Showcase className="lg:self-center" />
      </section>

      <section id="features" className="scroll-mt-20 border-t-2 border-ink py-12 sm:py-16">
        <SectionHead title="About BirB Tag" />
        <ul className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {FEATURES.map((f) => (
            <li key={f.title} className={cx('relative flex gap-3.5 overflow-hidden rounded-block border p-4 shadow-block lg:flex-col lg:gap-3',
              f.tone ? TONE[f.tone] : 'border-line bg-card', f.wide)}>
              {f.wide && <Icon icon={f.icon} className="pointer-events-none absolute -bottom-5 right-2 hidden text-[120px] opacity-10 lg:block" />}
              <span className={cx('grid h-9 w-9 shrink-0 place-items-center rounded-block shadow-red', f.tone ? TILE[f.tone] : 'bg-ink text-paper')}>
                <Icon icon={f.icon} className="text-[14px]" />
              </span>
              <div className={cx('relative min-w-0', f.wide && 'text-pretty lg:pr-40')}>
                <h3 className="font-display text-[17px] font-extrabold leading-tight">{f.title}</h3>
                <p className={cx('mt-1 text-[13px] leading-relaxed', f.tone ? 'opacity-85' : 'text-muted')}>{f.body}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section id="about" className="scroll-mt-20 border-t border-dashed border-line py-12 sm:py-16">
        <div className="grid items-center gap-8 lg:grid-cols-2 lg:gap-12">
          <div>
            <SectionHead title="A little screen that keeps its picture." />
            <div className="mt-4 max-w-xl space-y-3 text-[15px] leading-relaxed text-muted">
              <p>
                E-paper works like print: it needs no power to hold a picture, so what you send stays on the screen.
                BirB Tag's is {PANEL_26.diagonalIn} inches corner to corner, <span className="whitespace-nowrap">{SCREEN.width} × {SCREEN.height}</span> pixels,
                {' '}{PANEL_29.diagonalIn} inches, <span className="whitespace-nowrap">{BIG.width} × {BIG.height}</span>,
                or {PANEL_42.diagonalIn} inches, <span className="whitespace-nowrap">{LARGE.width} × {LARGE.height}</span>: in four inks.
              </p>
              <p>
                Photos are turned into fine dots of those four. Text, drawing and QR codes go on in exact inks, so they
                stay sharp.
              </p>
            </div>
          </div>
          <ul className="grid grid-cols-4 gap-2 sm:gap-3" aria-label="The four inks">
            {INKS.map((k) => (
              <li key={k.name} className="rounded-block border-2 border-ink bg-card p-1.5 shadow-hard sm:p-2">
                <span className="block aspect-square border border-ink/25" style={{ background: k.hex }} />
                <span className="mt-1.5 block font-display text-[13px] font-bold sm:mt-2 sm:text-[15px]">{k.name}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section id="how" className="scroll-mt-20 border-t border-dashed border-line py-12 sm:py-16">
        <SectionHead title="Ease of Use" />
        <ol className="mt-8 grid gap-3 md:grid-cols-3">
          {STEPS.map((s, i) => (
            <li key={s.title} className="relative rounded-block border-2 border-ink bg-card p-5 shadow-hard">
              <span className="flex items-center gap-3">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-block bg-sun font-display text-[20px] font-black text-[#141311]">{i + 1}</span>
                <Icon icon={s.icon} className="text-[16px] text-muted" />
              </span>
              <h3 className="mt-4 font-display text-[20px] font-extrabold leading-tight">{s.title}</h3>
              <p className="mt-1.5 text-[14px] leading-relaxed text-muted">{s.body}</p>
            </li>
          ))}
        </ol>
        <p className="mt-5 max-w-2xl text-[13px] leading-relaxed text-muted">
          <strong className="font-display font-bold text-ink">What you need:</strong> a browser with Bluetooth. Chrome on
          Android, Chrome or Edge on a computer. On an iPhone or iPad use Bluefy: Safari has no Web Bluetooth.
        </p>
      </section>

      <section id="faq" className="scroll-mt-20 border-t border-dashed border-line py-12 sm:py-16">
        <SectionHead title="FAQ" />
        <div className="mt-8 grid max-w-3xl gap-2">
          {FAQ.map((f) => (
            <Disclosure key={f.q} title={f.q}>
              <p className="text-[14px] leading-relaxed text-muted">{f.a}</p>
            </Disclosure>
          ))}
        </div>
      </section>

      {/* Plain links to pages of their own: a '#' here names a tag. Font
          Awesome Free's CC BY 4.0 asks for the credit. */}
      <footer className="border-t border-dashed border-line py-6 text-center text-[11px] text-muted">
        <a className={FOOT_LINK} href="leaderboard/">Event leaderboard</a>
        {' · '}<a className={FOOT_LINK} href={WIKI_URL}>Tag Wiki</a>
        {' · '}<a className={FOOT_LINK} href={CODE_URL} target="_blank" rel="noreferrer">GitHub</a>
        {' · '}Icons by <a className={FOOT_LINK} href="https://fontawesome.com" target="_blank" rel="noreferrer">Font Awesome</a>
        {' '}(<a className={FOOT_LINK} href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>)
        {' · '}<a className={FOOT_LINK} href="THIRD-PARTY-NOTICES.txt" target="_blank" rel="noreferrer">Licences</a>
      </footer>
      {/* An iPhone or iPad: connecting means Bluefy (Bluefy.tsx). */}
      {needsBluefy() && <BluefyPopup linked={linked} />}
    </div>
  )
}

const FOOT_LINK = 'underline underline-offset-2 hover:text-ink'

/** What the last connect said, where it's shown: a chooser closed on purpose
 *  isn't an error to show in red; the tag not answering is. */
function connectOutcome(error: string | null) {
  const cancelled = !!error && /cancel/i.test(error)
  const unreachable = !!error && error.startsWith(UNREACHABLE_SHORT)
  return { cancelled, unreachable }
}

/** `short`: a wake hint sits beside it (highlighted then), so "not reached"
 *  doesn't repeat what it says to do. */
function ConnectResult({ short }: { short: boolean }) {
  const st = useLink()
  const { cancelled, unreachable } = connectOutcome(st.error)
  return (
    <>
      {st.error && !cancelled && <Hint tone="err">{short && unreachable ? UNREACHABLE_SHORT : st.error}</Hint>}
      {st.phase === 'lost' && <Hint tone="err">The tag dropped the connection. Connect again.</Hint>}
    </>
  )
}

/** The page opened from a tag's QR code or NFC link: that tag, and only it,
 *  in the chooser. What its connect says shows here, by its button. */
function LinkCard({ linked, connect }: { linked: TagLink; connect: Connect }) {
  const st = useLink()
  const unsupported = noBluetooth()
  const bluefy = needsBluefy()
  const mine = connect.via === 'linked'
  const { unreachable } = connectOutcome(st.error)
  return (
    <div id="tag-link" className="mb-6 scroll-mt-24 space-y-3 rounded-block border-2 border-ink bg-card p-4 shadow-hard">
      <p className="font-mono text-[11px] font-medium uppercase tracking-[0.14em] text-muted">From the tag's QR code or NFC</p>
      <p className="break-all font-display text-[22px] font-black leading-none">{linked.name}</p>
      {bluefy ? (
        <Button variant="primary" size="lg" block onClick={openBluefy}>
          <Icon icon={faBluetoothB} className="text-[18px]" />
          <span className="min-w-0 truncate">Connect to {linked.name}</span>
        </Button>
      ) : unsupported ? (
        <Hint>This browser can't use Bluetooth, so it can't connect to the tag. Which one can is just below.</Hint>
      ) : (
        <>
          <Button variant="primary" size="lg" block disabled={st.phase === 'connecting'}
                  onClick={() => connect.connectLinked(linked)}>
            <Icon icon={st.phase === 'connecting' ? faCircleNotch : faBluetoothB} className={cx('text-[18px]', st.phase === 'connecting' && 'animate-spin')} />
            {st.phase === 'connecting' ? 'Connecting…' : <span className="min-w-0 truncate">Connect to {linked.name}</span>}
          </Button>
          {mine && <ConnectResult short />}
          <WakeHint strong={connect.missed || (mine && unreachable)} />
        </>
      )}
      {connect.missed && (
        <Hint>
          Renamed it? The QR code on its screen keeps the old name until three presses of its button redraw it.
          Use <strong className="text-ink">Connect a different tag</strong> below.
        </Hint>
      )}
    </div>
  )
}

/** The hero's connect buttons, what went wrong (unless the link's card, for
 *  its own connect, says it), and the wake hint. */
function ConnectArea({ linked, connect, onConnectSim, onTryDemo }: {
  linked: TagLink | null; connect: Connect; onConnectSim?: () => void; onTryDemo?: (screen: PanelKey) => void
}) {
  const st = useLink()
  const unsupported = noBluetooth()
  const bluefy = needsBluefy()
  const sim = !!onConnectSim
  /* Both most often mean a tag asleep. */
  const { cancelled, unreachable } = connectOutcome(st.error)
  return (
    <div id="connect" className="mt-7 max-w-md scroll-mt-24 space-y-3">
      {/* Dev builds: a simulated tag that speaks the real protocol, in any
          browser (it needs no Bluetooth). */}
      {onConnectSim && (
        <Button variant="primary" size="lg" block disabled={st.phase === 'connecting'} onClick={onConnectSim}>
          <Icon icon={faMicrochip} className="text-[17px]" />
          {st.phase === 'connecting' ? 'Connecting…' : 'Connect simulated tag'}
        </Button>
      )}
      {bluefy ? (
        /* An iPhone or iPad (the camera opens Safari): the button opens the
           way to Bluefy. With a link, its card has it. */
        !linked && (
          <Button variant={sim ? 'soft' : 'primary'} size="lg" block onClick={openBluefy}>
            <Icon icon={faBluetoothB} className="text-[18px]" />
            {sim ? 'Connect a real tag' : 'Connect your tag'}
          </Button>
        )
      ) : unsupported ? (
        /* Not an error: a visitor on Firefox, or Safari on a Mac, reads
           about the tag all the same. */
        <Card icon={faBluetoothB} title="To connect, open this page in Chrome or Edge">
          <Hint className="-mt-2">
            This browser can't use Bluetooth, which the tag needs. Use Chrome on Android, or Chrome or Edge on a computer.
          </Hint>
        </Card>
      ) : (
        <Button variant={sim || linked ? 'soft' : 'primary'} size="lg" block disabled={st.phase === 'connecting'}
                onClick={connect.connectAny}>
          <Icon icon={faBluetoothB} className="text-[18px]" />
          {st.phase === 'connecting' ? 'Connecting…' : linked ? 'Connect a different tag' : sim ? 'Connect a real tag' : 'Connect your tag'}
        </Button>
      )}
      {onTryDemo && !linked && <DemoRow onTry={onTryDemo} disabled={st.phase === 'connecting'} />}
      {(!linked || connect.via !== 'linked') && <ConnectResult short={!linked && !unsupported} />}
      {/* The link's card says this for its own tag. */}
      {!unsupported && !linked && <WakeHint strong={cancelled || unreachable} />}
    </div>
  )
}

/** The screen sizes as people say them. */
const sizeLabel = (k: PanelKey) => `${k === '2.6' ? '2.66' : k}″`

/** A demo tag to play with, in this browser: no Bluetooth needed. */
function DemoRow({ onTry, disabled }: { onTry: (screen: PanelKey) => void; disabled: boolean }) {
  const [size, setSize] = useState<PanelKey>(DEFAULT_PANEL.key)
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="soft" size="lg" className="min-w-[12rem] flex-1" disabled={disabled} onClick={() => onTry(size)}>
        <Icon icon={faMicrochip} className="text-[17px]" /> Try a demo tag
      </Button>
      <Segmented label="Demo tag size" value={size} onChange={(x) => setSize(x as PanelKey)} className="h-12 min-w-[12rem] flex-1 sm:flex-none"
                 options={PANELS.map((p) => ({ value: p.key, label: sizeLabel(p.key), title: `${p.name} screen` }))} />
    </div>
  )
}

/** Connect from the header (the linked tag when there is one), and bring
 *  the place that says how it went into view: the link's card or the connect
 *  area, which without Bluetooth says what to use instead. */
function startConnect(linked: TagLink | null, connect: Connect, block: ScrollLogicalPosition) {
  if (needsBluefy()) { openBluefy(); return }
  const unsupported = noBluetooth()
  if (!unsupported) connect.connect()
  scrollToId(linked && !unsupported ? 'tag-link' : 'connect', block)
}

/** The header's links to the page's parts, on wide screens. They scroll
 *  rather than link: a '#' in the address names a tag (lib/taglink.ts). */
export function WelcomeNav() {
  return (
    <nav aria-label="On this page" className="mx-auto hidden items-center gap-1 lg:flex">
      {SECTIONS.map((s) => (
        <button key={s.id} type="button" onClick={() => scrollToId(s.id, 'start', { focus: true })}
                className="h-9 rounded-[2px] px-3 font-display text-[14px] font-bold text-muted transition hover:bg-ink/[0.06] hover:text-ink">
          {s.label}
        </button>
      ))}
    </nav>
  )
}

/** The header's connect button. Connecting, a phone's keeps its width (the
 *  spinner and "Connect"): its header has no room for "Connecting…". */
export function HeaderConnect({ linked, connect }: { linked: TagLink | null; connect: Connect }) {
  const st = useLink()
  const connecting = st.phase === 'connecting'
  return (
    <Button variant="primary" size="sm" disabled={connecting} onClick={() => startConnect(linked, connect, 'nearest')}
            title={linked ? `Connect to ${linked.name}` : 'Connect to your tag over Bluetooth'}>
      <Icon icon={connecting ? faCircleNotch : faBluetoothB} className={cx('text-[13px]', connecting && 'animate-spin')} />
      {connecting
        ? <><span aria-hidden="true" className="sm:hidden">Connect</span><span className="sr-only sm:not-sr-only">Connecting…</span></>
        : <><span className="sm:hidden">Connect</span><span className="hidden sm:inline">Connect your tag</span></>}
    </Button>
  )
}

/** A sleeping tag doesn't show in the chooser, nor one another phone or tab
 *  holds: two presses wake it without changing its picture, and let go of a
 *  link that isn't being used; one press would change it. A tag in stealth
 *  mode takes five. */
export function WakeHint({ strong, className }: { strong?: boolean; className?: string }) {
  return (
    <p className={cx('flex gap-2.5 text-[13px] leading-relaxed', strong ? 'border-l-4 border-sun pl-2.5 text-ink' : 'text-muted', className)}>
      <Icon icon={faHandPointer} className={cx('mt-[3px] shrink-0 text-[12px]', strong ? 'text-ink' : 'text-muted')} />
      <span>
        <strong className="font-display font-bold text-ink">Tag asleep or not in the list?</strong>{' '}
        {WAKE_TIP} Three presses show its name and PIN, five end Stealth mode.
      </span>
    </p>
  )
}

/** A section's heading: focusable from script (tabIndex -1), so the links
 *  that scroll to its section move keyboard focus to it (lib/scroll.ts). */
function SectionHead({ title }: { title: ReactNode }) {
  return (
    <div>
      <h2 tabIndex={-1} className="font-display text-[32px] font-black leading-[1.02] tracking-[-0.02em] sm:text-[42px]">{title}</h2>
    </div>
  )
}

