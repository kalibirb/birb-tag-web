import { useRef, useState } from 'react'
import { faBatteryFull, faKey, faLock, faQrcode, faShieldHalved } from '@fortawesome/free-solid-svg-icons'
import { link } from '../lib/transport.ts'
import { PIN_DIGITS } from '../lib/protocol.ts'
import type { Run } from '../types.ts'
import { Button, Card, Hint, cx } from './ui.tsx'
import { Icon } from './icons.tsx'

/** Six boxes over one real, invisible input: the numeric keypad, paste and
 *  autofill all work, and the boxes are just a rendering of its value. */
export function PinBoxes({ value, onChange, onSubmit, autoFocus, label = 'PIN' }: {
  value: string; onChange: (v: string) => void; onSubmit?: () => void; autoFocus?: boolean; label?: string
}) {
  const ref = useRef<HTMLInputElement>(null)
  const [focused, setFocused] = useState(false)
  const digits = value.replace(/\D/g, '').slice(0, PIN_DIGITS)
  return (
    <div className="relative" onClick={() => ref.current?.focus()}>
      <input
        ref={ref} value={digits} aria-label={label}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, PIN_DIGITS))}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.repeat) onSubmit?.() }}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        inputMode="numeric" autoComplete="off" maxLength={PIN_DIGITS} autoFocus={autoFocus}
        className="absolute inset-0 h-full w-full cursor-text opacity-0"
      />
      {/* Two groups of three: easier to read off the tag and hold in your head. */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4" aria-hidden>
        {[0, 3].map((start) => (
          <div key={start} className="grid grid-cols-3 gap-1.5 sm:gap-2">
            {[start, start + 1, start + 2].map((i) => {
              const caret = focused && i === Math.min(digits.length, PIN_DIGITS - 1)
              return (
                <div key={i} className={cx(
                  'relative grid aspect-[4/5] place-items-center rounded-block border-2 bg-paper font-display text-4xl font-black tabular-nums transition sm:text-5xl',
                  caret ? '-translate-x-0.5 -translate-y-0.5 border-ink shadow-red'
                    : digits[i] ? 'border-ink/60' : 'border-line',
                )}>
                  {digits[i] ?? ''}
                  {caret && !digits[i] && <span className="absolute bottom-3 h-1 w-5 animate-[birb-blink_1s_steps(1)_infinite] bg-accent" />}
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}

export function UnlockCard({ run }: { run: Run }) {
  const [pin, setPin] = useState('')
  /* One attempt in flight at a time: wrong tries survive reboots, so a
   * double tap must not spend two of the five. */
  const [trying, setTrying] = useState(false)
  const ready = pin.length === PIN_DIGITS && !trying
  const submit = () => {
    if (!ready) return
    setTrying(true)
    void run('Unlocked', async () => { await link.unlock(pin) }).finally(() => setTrying(false))
  }
  return (
    <Card tone="strong" className="mx-auto max-w-md animate-[birb-in_0.25s_ease-out]"
          icon={faLock} title="Enter the tag's PIN">
      <PinBoxes value={pin} onChange={setPin} onSubmit={submit} autoFocus />
      <Button variant="primary" size="lg" block className="mt-6" icon={faKey} disabled={!ready} onClick={submit}>
        {trying ? 'Checking…' : 'Unlock'}
      </Button>
      <div className="mt-5 flex gap-3 rounded-block border border-dashed border-line p-3">
        <Icon icon={faQrcode} className="mt-0.5 text-[18px] text-muted" />
        {/* Two taps and a pause are a double press, which lets go of a link
            quiet for 10 s -- this one, waiting here. */}
        <Hint>
          Not sure? <strong className="text-ink">Tap the tag's button three
          times</strong>, without a pause — it flashes green, red, blue and shows the current PIN (if you hid it there,
          new batteries do).
        </Hint>
      </div>
    </Card>
  )
}

/** Shown straight after unlocking with the random PIN on the tag's screen (a
 *  new or factory-reset tag). Not dismissable: the tag refuses everything
 *  else until this is done. */
export function NewPinCard({ run }: { run: Run }) {
  return (
    <Card tone="strong" icon={faShieldHalved} title="Choose your own PIN"
          className="mx-auto max-w-md animate-[birb-in_0.25s_ease-out]">
      <Hint className="-mt-2 mb-5">
        Choose six digits of your own.
      </Hint>
      <SetPinForm run={run} different />
      <div className="mt-5 flex gap-3 rounded-block border border-dashed border-line p-3">
        <Icon icon={faBatteryFull} className="mt-0.5 text-[16px] text-muted" />
        <Hint>
          The tag keeps it through reboots, updates and new batteries.
        </Hint>
      </div>
    </Card>
  )
}

/** `different`: first-PIN mode, replacing the random one on the screen. The
 *  transport (and the tag) refuse that same PIN; this only changes the wording. */
export function SetPinForm({ run, onDone, different }: { run: Run; onDone?: () => void; different?: boolean }) {
  const [a, setA] = useState('')
  const [b, setB] = useState('')
  const mismatch = b.length === PIN_DIGITS && a !== b
  const ok = a.length === PIN_DIGITS && a === b
  const submit = () => {
    if (!ok) return
    void run('Set PIN', async () => {
      await link.setPin(a)
      setA(''); setB(''); onDone?.()
      // Never the PIN itself: a toast is there for anyone looking at the phone.
      return 'PIN changed. The screen shows the old one until you put a picture up.'
    })
  }
  return (
    <div className="space-y-4">
      <div>
        <p className="mb-2 font-display text-[13px] font-semibold text-muted">New PIN</p>
        <PinBoxes value={a} onChange={setA} label="New PIN" />
      </div>
      <div>
        <p className="mb-2 font-display text-[13px] font-semibold text-muted">Once more</p>
        <PinBoxes value={b} onChange={setB} onSubmit={submit} label="Confirm PIN" />
      </div>
      {mismatch && <Hint tone="err">Those two don't match.</Hint>}
      <Button variant="primary" block icon={faKey} disabled={!ok} onClick={submit}>
        {different ? 'Use this PIN' : 'Set PIN'}
      </Button>
    </div>
  )
}
