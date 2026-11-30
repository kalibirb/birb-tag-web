/**
 * Setting up a tag, a step at a time: opened by App right after the owner
 * chooses their own PIN on a tag that was on its random one, and from Tag
 * Settings -> Run setup again. A step the tag's firmware can't do is left out.
 * App remembers per tag that setup was finished or left, and the steps moved
 * on from, so a reconnect doesn't bring it back and a run brought back picks
 * up where it was (lib/setup.ts).
 */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  faArrowLeft, faCircleCheck, faCheck, faHandshake, faListCheck, faMoon, faHouseSignal, faSwatchbook, faWandMagicSparkles,
} from '@fortawesome/free-solid-svg-icons'
import { faBluetoothB } from '@fortawesome/free-brands-svg-icons'
import { link } from '../lib/transport.ts'
import {
  NEEDS_PASS_LED, PASS_LED_PRESETS, TAG_NAME_MAX, metMessageProblem, tagNameProblem,
  type GalleryInfo, type MetState, type PassLed,
} from '../lib/protocol.ts'
import { tagNameFor } from '../lib/bootscreen.ts'
import {
  MET_AUTO, MET_EVERY, MET_INTRO, MET_PRESS_DEAD, MET_SWITCH, metEveryText, metKeyStateOf, metOnHint, withCurrent,
} from '../lib/met.ts'
import { POWER_SWITCH, powerIntro, powerSummary, powerSwitchHint, sleepChoices } from '../lib/power.ts'
import {
  passDraftFrom, passDraftSaved, passLedSave, passSave, passSummary, powerDraftFrom, powerSave, setupStart, setupStealth, setupSteps,
  type PassDraft, type PowerDraft, type SetupStep,
} from '../lib/setup.ts'
import type { Panel } from '../lib/panel.ts'
import type { Run } from '../types.ts'
import { Button, Card, Eyebrow, Field, Hint, Input, Kv, Select, Switch, cx } from './ui.tsx'
import { Icon, type IconDefinition } from './icons.tsx'
import { ButtonRows } from './ButtonRows.tsx'
import { WikiTextLink } from './HelpLink.tsx'
import { NamePreview, RenamedNote } from '../panes/TagCards.tsx'
import {
  Choices, KeyStateLine, LedPresetChip, PassMeetWarning, PassMessageField, PassMessageHint, PassRangeField,
} from '../panes/Met.tsx'

/** The progress strip's words: short, as five share a phone's width. */
const LABEL: Record<SetupStep, string> = { pin: 'PIN', name: 'Name', pass: 'Pass', power: 'Power', done: 'Done' }
const TITLE: Record<SetupStep, string> = {
  pin: 'Your own PIN', name: 'Name your tag', pass: 'BirB Pass', power: 'Smart Power', done: 'Your tag is set up',
}
const ICON: Record<SetupStep, IconDefinition> = {
  pin: faCheck, name: faBluetoothB, pass: faHandshake, power: faMoon, done: faCircleCheck,
}
/** The link is down, and this session hasn't read what the tag can do. */
const NOT_READ = "Not connected: Try again reconnects and reads what this tag can do."

/** What the Pass step read from the tag: its settings, and its LED flash,
 *  or why the flash couldn't be read. */
interface PassRead { s: MetState; led: PassLed | null; ledWhy: string | null }

export function SetupWizard({
  run, busy, painting, online, epoch, tagInfo, deviceName, panel, fresh, passed, onPassed, refreshInfo, onRenamed, onClose, onCreate,
}: {
  run: Run
  busy: boolean
  /** The tag is repainting and can't answer. */
  painting: boolean
  /** The owner's link is up: the Pass step reads the tag only then by itself. */
  online: boolean
  /** Changes with each new link. */
  epoch: number
  tagInfo: GalleryInfo | null
  /** The work tag's name as the transport keeps it. */
  deviceName: string | null
  /** The tag's screen, for the preview of its name line. */
  panel: Panel
  /** The run right after the owner chose their PIN: a step not moved on from
   *  yet starts from setup's own choices, not the tag's. */
  fresh: boolean
  /** The steps already moved on from, when the run was brought back: it
   *  starts at the next one, and those start from what the tag has. */
  passed: SetupStep[]
  /** Moved on from another step (Next or Skip): App keeps the list. */
  onPassed: (passed: SetupStep[]) => void
  refreshInfo: () => Promise<void>
  /** A rename went through: App updates what it shows of the tag at once. */
  onRenamed: (r: { name: string; custom: boolean }) => void
  /** Done (`finished`), or Finish later. */
  onClose: (finished: boolean) => void
  /** Done's "Design a picture": the Create tab. */
  onCreate: () => void
}) {
  const steps = tagInfo ? setupSteps(tagInfo, fresh) : null
  /* As the run opened: which steps start from setup's own choices, and where. */
  const [passedAtOpen] = useState(passed)
  const freshFor = (step: SetupStep) => fresh && !passedAtOpen.includes(step)
  const [at, setAt] = useState<SetupStep | null>(null)
  const cur = steps ? (at && steps.includes(at) ? at : setupStart(steps, passedAtOpen)) : null
  const idx = steps && cur ? steps.indexOf(cur) : -1
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const off = busy || painting || saving
  const [passedNow, setPassedNow] = useState(passed)

  /* Each step's heading takes the focus, for a screen reader, and scrolls to
   * the top clear of the sticky header (scroll-mt): a plain focus() scrolls
   * only as far as needed, which left it under the header. */
  const head = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    const h = head.current
    if (!h) return
    h.focus({ preventScroll: true })
    h.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }, [cur])

  const go = (to: SetupStep | undefined) => {
    if (!to || to === 'pin') return
    setErr(null); setAt(to)
  }
  /** On to the next step (Next went through, or Skip): this one is passed. */
  const forward = () => {
    if (!steps || !cur) return
    if (!passedNow.includes(cur)) {
      const now = [...passedNow, cur]
      setPassedNow(now)
      onPassed(now)
    }
    go(steps[idx + 1])
  }
  /** A step's work through run(); what goes wrong, the reconnect too, shows in
   *  the step, not as a toast. Resolves to whether it went through. */
  const act = async (fn: () => Promise<void>): Promise<boolean> => {
    setErr(null); setSaving(true)
    let ok = false
    try {
      await run('', async () => { await fn(); ok = true; return '' }, { onError: setErr })
    } finally { setSaving(false) }
    return ok
  }

  /* ---------------------------------------------------------------- name */
  const currentName = deviceName ?? tagInfo?.name ?? ''
  const ownDefault = tagInfo?.chipId ? tagNameFor(tagInfo.chipId) : null
  /* What's typed; null follows the tag's own name. */
  const [nameDraft, setNameDraft] = useState<string | null>(null)
  const nameValue = nameDraft ?? currentName
  const nameProblem = nameDraft === null ? null : tagNameProblem(nameValue, ownDefault)
  const [renamed, setRenamed] = useState<string | null>(null)
  const saveName = async () => {
    if (nameValue !== currentName && !(await act(async () => {
      const r = await link.galleryName(nameValue)
      onRenamed(r)
      setNameDraft(null)
      if (r.name !== currentName) setRenamed(r.name)
      await refreshInfo()
    }))) return
    forward()
  }

  /* ----------------------------------------------------------- BirB Pass */
  const v041 = !!tagInfo?.canSmartPower
  const passFresh = freshFor('pass')
  const [passRead, setPassRead] = useState<PassRead | null>(null)
  const [passDraft, setPassDraft] = useState<PassDraft | null>(null)
  /** The link an automatic read failed on: no more on it until Try again. */
  const [passFailedOn, setPassFailedOn] = useState<number | null>(null)
  const reading = useRef(false)
  const readPass = useCallback(async (): Promise<void> => {
    const s = await link.metSettings()
    let led: PassLed | null = null
    let ledWhy: string | null = null
    // MET ver 3 is 0.41, which has the flash -- unless it's an early build.
    if (v041 && s.ver >= 3) {
      try { led = await link.galleryPassLed() } catch (e) { ledWhy = (e as Error).message }
    }
    setPassRead({ s, led, ledWhy })
    // The choices start once, from the first read: a later one keeps them.
    setPassDraft((d) => d ?? passDraftFrom(s, led, passFresh, v041))
  }, [v041, passFresh])
  useEffect(() => {
    if (cur !== 'pass' || passRead || !online || busy || painting || passFailedOn === epoch || reading.current) return
    reading.current = true
    void readPass().then(() => setErr(null), (e: Error) => {
      setPassFailedOn(epoch)
      setErr(`Couldn't read the Pass settings from the tag (${e.message}).`)
    }).finally(() => { reading.current = false })
  }, [cur, passRead, online, busy, painting, passFailedOn, epoch, readPass])
  const savePass = async () => {
    const r = passRead, d = passDraft
    if (!r || !d) return
    const ok = await act(async () => {
      const want = passSave(d, r.s)
      const s = want ? await link.metSettings(want.set, { mode: want.mode }) : r.s
      const ledWant = passLedSave(d, r.led)
      const led = ledWant ? await link.galleryPassLed(ledWant) : r.led
      setPassRead({ ...r, s, led })
      setPassDraft((cd) => cd && passDraftSaved(cd, s))
      if (want || ledWant) await refreshInfo()
    })
    if (ok) forward()
  }

  /* ---------------------------------------------------------- Smart Power */
  const [powerDraft, setPowerDraft] = useState<PowerDraft | null>(null)
  const power = powerDraft ?? powerDraftFrom(tagInfo?.power ?? null, freshFor('power'))
  const savePower = async () => {
    const want = powerSave(power, tagInfo?.power ?? null)
    if (want && !(await act(async () => {
      await link.galleryPower(want)
      await refreshInfo()
    }))) return
    forward()
  }

  /* ----------------------------------------------------------------- done */
  /* The firmware version, read once the tag can answer: the Name step's QR
   * link and Done's stealth (setupStealth) depend on it. */
  const [fw, setFw] = useState<{ major: number; minor: number; patch: number } | null>(null)
  const fwAsked = useRef(false)
  useEffect(() => {
    if (fwAsked.current || !online || busy || painting) return
    fwAsked.current = true
    void link.firmwareVersion().then(setFw, () => { fwAsked.current = false })
  }, [online, busy, painting])
  const stealth = setupStealth(fw, tagInfo?.rev ?? 0)

  /* ------------------------------------------------------------- the step */
  const next = cur === 'name' ? saveName : cur === 'pass' ? savePass : cur === 'power' ? savePower : null
  const canNext = !off && (cur === 'name' ? nameProblem === null && !!nameValue
    : cur === 'pass' ? !!passDraft && !!passRead && (!passDraft.on || metMessageProblem(passDraft.message) === null)
      : true)
  const canBack = idx > 0 && steps![idx - 1] !== 'pin'

  let body: ReactNode
  if (!steps || !cur) {
    body = (
      <div className="space-y-3">
        <Hint>{online ? 'Reading what this tag can do…' : NOT_READ}</Hint>
        <Button size="sm" disabled={busy || painting} onClick={() => void run('', refreshInfo)}>Try again</Button>
      </div>
    )
  } else if (cur === 'name') {
    body = (
      <NameStep value={nameValue} problem={nameProblem} ownDefault={ownDefault} panel={panel} disabled={off} v041={v041} fw={fw}
                onChange={setNameDraft} onEnter={() => { if (canNext) void saveName() }} />
    )
  } else if (cur === 'pass') {
    body = (
      <PassStep read={passRead} draft={passDraft} setDraft={setPassDraft} v041={v041} fresh={passFresh} disabled={off} online={online}
                failed={passFailedOn === epoch} deviceName={deviceName} onRead={() => void act(readPass)} />
    )
  } else if (cur === 'power') {
    body = <PowerStep draft={power} setDraft={setPowerDraft} tagInfo={tagInfo!} disabled={off} />
  } else {
    body = (
      <DoneStep tagInfo={tagInfo!} name={currentName} pass={passRead?.s ?? null} renamed={renamed} stealth={stealth} onCreate={onCreate} />
    )
  }

  return (
    <Card tone="strong" className="mx-auto max-w-xl animate-[birb-in_0.25s_ease-out]">
      <header className="mb-5 flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-block bg-ink text-paper shadow-red">
            <Icon icon={cur ? ICON[cur] : faListCheck} className="text-[15px]" />
          </span>
          <div className="min-w-0">
            <Eyebrow>{steps && cur ? (cur === 'done' ? 'All set' : `Setup · step ${idx + 1} of ${steps.length}`) : 'Setup'}</Eyebrow>
            <h2 ref={head} tabIndex={-1} className="scroll-mt-32 font-display text-[22px] font-extrabold leading-tight tracking-tight outline-none">
              {cur ? TITLE[cur] : 'Setting up your tag'}
            </h2>
          </div>
        </div>
        {cur !== 'done' && (
          <Button size="sm" variant="ghost" onClick={() => onClose(false)} title="Leave setup: Tag Settings → Run setup again brings it back">
            Finish later
          </Button>
        )}
      </header>

      {steps && cur && <Progress steps={steps} idx={idx} />}

      {fresh && steps && idx >= 0 && idx === steps.indexOf('pin') + 1 && cur !== 'done' && (
        <p className="mb-4 flex items-start gap-2 text-[13px] font-medium text-ok">
          <Icon icon={faCircleCheck} className="mt-0.5 text-[12px]" />
          <span>Your PIN is set. A few settings next: skip any of them, and change them later under Tag Settings and Pass.</span>
        </p>
      )}

      {body}

      {painting && cur !== 'done' && <p className="mt-4 text-[12px] text-muted">The tag is repainting: wait for it to finish.</p>}
      {err && <p role="alert" className="mt-4 text-[13px] font-medium text-accent">{err}</p>}

      <footer className="mt-6 flex flex-wrap items-center gap-2 border-t border-line pt-5">
        {canBack && <Button variant="ghost" icon={faArrowLeft} disabled={saving} onClick={() => go(steps![idx - 1])}>Back</Button>}
        <div className="ml-auto flex flex-wrap gap-2">
          {cur === 'done' ? (
            <Button variant="primary" icon={faCheck} onClick={() => onClose(true)}>Done</Button>
          ) : next && (
            <>
              <Button variant="ghost" disabled={saving} onClick={forward}
                      title="Go on without saving this step">Skip</Button>
              <Button variant="primary" disabled={!canNext} onClick={() => void next()}>
                {saving ? 'Saving…' : 'Next'}
              </Button>
            </>
          )}
        </div>
      </footer>
    </Card>
  )
}

/** Where the owner is: a bar per step, done, now or still to come. */
function Progress({ steps, idx }: { steps: SetupStep[]; idx: number }) {
  return (
    <ol aria-label="Setup steps" className="mb-6 grid auto-cols-fr grid-flow-col gap-1.5">
      {steps.map((s, i) => {
        const state = i < idx ? 'done' : i === idx ? 'now' : 'next'
        return (
          <li key={s} aria-current={state === 'now' ? 'step' : undefined} className="min-w-0">
            <span className={cx('block h-1.5', state === 'done' ? 'bg-ink' : state === 'now' ? 'bg-accent' : 'bg-ink/15')} />
            {/* The words in a span of their own: a flex box clips, it can't add the "…". */}
            <span className={cx('mt-1.5 flex items-center gap-1 font-display text-[11px] font-bold',
              state === 'next' ? 'text-muted' : 'text-ink')}>
              {state === 'done' && <Icon icon={faCheck} className="shrink-0 text-[9px]" />}
              <span className="truncate">{LABEL[s]}</span>
              {state === 'done' && <span className="sr-only"> (done)</span>}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

/* -------------------------------------------------------------------- name */
/** The tag's Bluetooth name, by the Tag Settings tab's rules (tagNameProblem). */
function NameStep({ value, problem, ownDefault, panel, disabled, v041, fw, onChange, onEnter }: {
  value: string; problem: string | null; ownDefault: string | null; panel: Panel; disabled: boolean
  /** Firmware 0.41: new batteries redraw its screen with the QR code too. */
  v041: boolean
  /** The tag's firmware, once read: the link its QR code holds. */
  fw: { major: number; minor: number; patch: number } | null
  onChange: (v: string) => void; onEnter: () => void
}) {
  const labelId = useId()
  const errId = useId()
  return (
    <div className="space-y-4">
      <Hint className="-mt-1">
        What phones and computers list it as, and the name on its screen, its QR code and its NFC link.
        Keep {ownDefault ? <span className="font-mono text-ink">{ownDefault}</span> : 'the name it came with'}, or type one of your own.
      </Hint>
      <Field label="Name" labelId={labelId} value={`${value.length}/${TAG_NAME_MAX}`}>
        <Input value={value} maxLength={TAG_NAME_MAX} disabled={disabled} aria-labelledby={labelId} aria-label="Name"
               autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false}
               aria-invalid={problem !== null} aria-describedby={problem ? errId : undefined}
               onChange={(e) => onChange(e.target.value)}
               onKeyDown={(e) => { if (e.key === 'Enter') onEnter() }} />
      </Field>
      {problem && <p id={errId} role="alert" className="-mt-2 text-[12px] font-medium text-accent">{problem}</p>}
      {ownDefault && value.toUpperCase() !== ownDefault.toUpperCase() && (
        <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onChange(ownDefault)}>Use {ownDefault}</Button>
      )}
      <NamePreview panel={panel} name={value} fwLen={fw ? `FW ${fw.major}.${fw.minor}.${fw.patch}`.length : 9} fw={fw} />
      <Hint>
        Letters, digits and hyphens, up to {TAG_NAME_MAX}. A new name shows in Bluetooth lists once this phone
        disconnects; the QR code on its screen follows after three presses of its button{v041 ? ', or new batteries' : ''}.
      </Hint>
    </div>
  )
}

/* --------------------------------------------------------------- BirB Pass */
/** Swapping passes with BirB tags nearby, and how: the Pass tab's choices,
 *  saved together on Next. */
function PassStep({ read, draft, setDraft, v041, fresh, disabled, online, failed, deviceName, onRead }: {
  read: PassRead | null; draft: PassDraft | null; setDraft: (d: PassDraft) => void
  v041: boolean
  /** Its choices are setup's own, not what the tag had. */
  fresh: boolean
  disabled: boolean; online: boolean
  /** The read on this link failed: it waits for Try again. */
  failed: boolean
  deviceName: string | null
  /** Read the tag's Pass settings, reconnecting first if the link is down. */
  onRead: () => void
}) {
  const everyId = useId()
  const colourId = useId()
  if (!read || !draft) {
    return (
      <div className="space-y-3">
        <Hint>
          {!online ? 'Not connected: Read reconnects to the tag and reads its Pass settings.'
            : failed ? 'Its Pass settings are read before they can be set here.' : 'Reading the Pass settings from the tag…'}
        </Hint>
        {(!online || failed) && <Button size="sm" disabled={disabled} onClick={onRead}>{online ? 'Try again' : 'Read'}</Button>}
      </div>
    )
  }
  const s = read.s
  const set = (patch: Partial<PassDraft>) => setDraft({ ...draft, ...patch })
  const keyState = metKeyStateOf(s)
  const pressDead = keyState === 'uncertified' || keyState === 'none'
  const auto = draft.every === MET_AUTO
  const every = [...(v041 ? [{ v: MET_AUTO, label: 'Auto' }] : []), ...(auto ? MET_EVERY : withCurrent(MET_EVERY, draft.every, metEveryText))]
  const problem = metMessageProblem(draft.message)
  /* Pass off on a 0.41 tag: MET doesn't say whether Auto is stored, so an
   * interval left alone keeps what it had (passSave). */
  const autoUnknown = v041 && !fresh && !s.on && draft.on && draft.every === draft.everyFrom
  return (
    <div className="space-y-5">
      <div className="-mt-1 space-y-2">
        {MET_INTRO.map((t) => <Hint key={t}>{t}</Hint>)}
      </div>
      <div className={cx('rounded-block border-2 px-3 py-1.5', draft.on ? 'border-ink' : 'border-line')}>
        <Switch checked={draft.on} disabled={disabled} onChange={(v) => set({ on: v })}
                label={MET_SWITCH}
                hint={draft.on ? metOnHint(s, s.cantMeet, draft.every) ?? undefined : undefined} />
      </div>

      <KeyStateLine state={keyState} />
      <PassMeetWarning noLog={s.issuer && !s.logAvailable} cantMeet={s.cantMeet} />

      {draft.on && (
        <>
          <Field group labelId={everyId} label="How often it listens">
            <Choices value={draft.every} disabled={disabled} options={every} onChange={(v) => set({ every: v })} />
          </Field>
          {autoUnknown && (
            <Hint className="-mt-3">
              While Pass is off the tag doesn't say whether it was on Auto: turned on, it listens as it did before, unless
              you pick how often here.
            </Hint>
          )}
          {draft.every === 0 && pressDead && <Hint tone="warn" className="-mt-3">{MET_PRESS_DEAD}</Hint>}

          <PassRangeField value={draft.rssiMin} disabled={disabled} onChange={(v) => set({ rssiMin: v })} />

          <div className="space-y-2">
            <PassMessageField value={draft.message} problem={problem} disabled={disabled} onChange={(v) => set({ message: v })} />
            <PassMessageHint deviceName={deviceName} />
          </div>

          {v041 && (read.ledWhy === NEEDS_PASS_LED ? <Hint>{NEEDS_PASS_LED}</Hint> : read.led ? (
            <div className="space-y-3">
              <div className={cx('rounded-block border-2 px-3 py-1.5', draft.led.on ? 'border-ink' : 'border-line')}>
                <Switch checked={draft.led.on} disabled={disabled} onChange={(v) => set({ led: { ...draft.led, on: v } })}
                        label="Flash the LED for each new pass"
                        hint={draft.led.on ? 'Quick blinks, about a second, when it logs a tag it hasn\'t met.' : 'Off: a new pass is logged quietly.'} />
              </div>
              <Field group labelId={colourId} label="Colour">
                <div className={cx('flex flex-wrap gap-2', disabled && 'opacity-50')}>
                  {PASS_LED_PRESETS.map((p) => (
                    <LedPresetChip key={p.colour} name={p.name} colour={p.colour} on={p.colour === draft.led.colour} disabled={disabled}
                                   onPick={() => set({ led: { ...draft.led, colour: p.colour } })} />
                  ))}
                </div>
              </Field>
            </div>
          ) : read.ledWhy ? <Hint tone="warn">{read.ledWhy}</Hint> : null)}
        </>
      )}
    </div>
  )
}

/* ------------------------------------------------------------- Smart Power */
/** Sleeping when nobody uses it, and after how long: the Tag Settings tab's choices. */
function PowerStep({ draft, setDraft, tagInfo, disabled }: {
  draft: PowerDraft; setDraft: (d: PowerDraft) => void; tagInfo: GalleryInfo; disabled: boolean
}) {
  return (
    <div className="space-y-4">
      <div className="-mt-1 space-y-2">
        {powerIntro().map((t) => <Hint key={t}>{t}</Hint>)}
      </div>
      <Switch checked={draft.on} disabled={disabled} onChange={(v) => setDraft({ ...draft, on: v })}
              label={POWER_SWITCH} hint={powerSwitchHint(draft.on, draft.sleepMin)} />
      <Field label="Sleep after">
        <Select value={draft.sleepMin} disabled={disabled || !draft.on}
                onChange={(e) => setDraft({ ...draft, sleepMin: Number(e.target.value) })}>
          {sleepChoices(draft.sleepMin).map((o) => <option key={o.v} value={o.v}>{o.label}</option>)}
        </Select>
      </Field>
      {tagInfo.homeAssistant && draft.on && (
        <p className="flex items-start gap-2 text-[12px] leading-snug text-warn">
          <Icon icon={faHouseSignal} className="mt-0.5 text-[11px]" />
          <span>Home Assistant access is on, so this tag stays awake for it.</span>
        </p>
      )}
    </div>
  )
}

/* -------------------------------------------------------------------- done */
/** What's set, what to do next, and what the button does. */
function DoneStep({ tagInfo, name, pass, renamed, stealth, onCreate }: {
  tagInfo: GalleryInfo; name: string
  /** Pass as the Pass step last read or saved it; INFO's word until then. */
  pass: MetState | null
  renamed: string | null
  /** Five presses switch stealth. */
  stealth: boolean
  onCreate: () => void
}) {
  const passLine = passSummary(pass ? { on: pass.on, auto: pass.auto, every: pass.every }
    : { on: tagInfo.metOn, auto: tagInfo.metAuto, every: null })
  return (
    <div className="space-y-6">
      <div>
        {tagInfo.canRename && <Kv icon={faBluetoothB} k="Name" v={name || '—'} />}
        {tagInfo.canMet && <Kv icon={faHandshake} k="BirB Pass" v={passLine} />}
        {tagInfo.canSmartPower && <Kv icon={faMoon} k="Smart Power" v={powerSummary(tagInfo.power)} />}
      </div>
      {renamed && <RenamedNote name={renamed} />}

      <section className="space-y-3">
        <Eyebrow>What's next</Eyebrow>
        <ol className="list-decimal space-y-1.5 pl-5 text-[14px] leading-relaxed">
          <li>Design a picture in <strong>Create</strong>: images, text, drawing, live values and QR codes.</li>
          <li>Show it on the tag now, or save it to a slot in <strong>Slots</strong>: a press of the button steps through them.</li>
          <li>Under <strong>Pass</strong>, see the BirB tags it meets.</li>
        </ol>
        <Button variant="primary" icon={faWandMagicSparkles} onClick={onCreate}>Design a picture</Button>
      </section>

      <section className="space-y-3">
        <Eyebrow>The tag's button</Eyebrow>
        <ButtonRows stealth={stealth} sleeps={tagInfo.canSmartPower} setupHidden={tagInfo.setupHidden} />
        <p className="text-[12px] text-muted">
          The coloured blocks are what its light flashes. Presses while it changes its picture are ignored.
        </p>
        <WikiTextLink label="Everything else: Tag Wiki" />
      </section>
    </div>
  )
}

/* --------------------------------------------------------------- templates */
/** After the first setup (setupTemplatesTip): start in Templates. A native
 *  <dialog>, as Bluefy.tsx's: Escape and the backdrop close it too. */
export function TemplatesTip({ onOpen, onClose }: { onOpen: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  /** Open Templates was the way it closed. */
  const open = useRef(false)
  useEffect(() => {
    const d = ref.current
    // The page behind stays put while it's open.
    const html = document.documentElement
    const overflow = html.style.overflow
    html.style.overflow = 'hidden'
    if (d && !d.open) d.showModal()
    // Its own button, not the first one (Not now), takes the focus.
    d?.querySelector<HTMLElement>('[data-go]')?.focus()
    return () => { html.style.overflow = overflow }
  }, [])
  const shut = (go: boolean) => { open.current = go; ref.current?.close() }
  return (
    <dialog ref={ref} aria-labelledby="tip-title" aria-describedby="tip-why"
            onClose={() => (open.current ? onOpen() : onClose())}
            onClick={(e) => { if (e.target === e.currentTarget) shut(false) }}
            className={cx(
              'm-auto w-[min(400px,calc(100vw-1.5rem))] rounded-block border-2 border-ink bg-card p-0 text-ink shadow-float backdrop:bg-black/50',
              // A phone: a sheet from the bottom, in reach of a thumb.
              'max-sm:mb-0 max-sm:w-full max-sm:max-w-none max-sm:border-x-0 max-sm:border-b-0 max-sm:shadow-none',
            )}>
      <div className="px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-4">
        <header className="flex items-center gap-3">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-block bg-ink text-paper shadow-red">
            <Icon icon={faSwatchbook} className="text-[15px]" />
          </span>
          <h2 id="tip-title" className="font-display text-[22px] font-extrabold leading-tight tracking-tight">Start with Templates</h2>
        </header>
        <p id="tip-why" className="mt-3 text-[14px] leading-relaxed text-muted">Pick a ready-made design and make it yours.</p>
        <div className="mt-5 flex gap-2 sm:justify-end">
          <Button variant="ghost" onClick={() => shut(false)}>Not now</Button>
          <Button variant="primary" icon={faSwatchbook} className="max-sm:flex-1" data-go onClick={() => shut(true)}>Open Templates</Button>
        </div>
      </div>
    </dialog>
  )
}
