import { useEffect, useId, useState, type ButtonHTMLAttributes, type CSSProperties, type InputHTMLAttributes, type KeyboardEvent, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes, type Ref } from 'react'
import { faChevronDown } from '@fortawesome/free-solid-svg-icons'
import { Icon, type IconDefinition } from './icons.tsx'

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')

/* Blocks with a hard offset shadow that "press" into the page. Words on a red
 * fill are text-card: near-white on the light theme's red (4.6:1), dark on
 * the dark theme's lighter red (5.3:1), where white is only 3.35:1. */
type Variant = 'primary' | 'accent' | 'soft' | 'ghost' | 'danger'
const PRESS = 'active:translate-x-[2px] active:translate-y-[2px] active:shadow-none'
const VARIANT: Record<Variant, string> = {
  primary: `bg-ink text-paper shadow-red hover:-translate-x-px hover:-translate-y-px hover:shadow-red-lg ${PRESS}`,
  accent: `bg-accent text-card shadow-hard hover:-translate-x-px hover:-translate-y-px ${PRESS}`,
  soft: `border border-line bg-card text-ink hover:border-ink ${PRESS}`,
  ghost: 'text-muted hover:bg-ink/[0.06] hover:text-ink',
  danger: `border border-accent/50 text-accent hover:bg-accent hover:text-card ${PRESS}`,
}
export function Button({ variant = 'soft', size = 'md', block, icon, className, children, ...p }:
  ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: Variant; size?: 'sm' | 'md' | 'lg'; block?: boolean; icon?: IconDefinition
  }) {
  return (
    <button
      type="button"
      {...p}
      className={cx(
        'inline-flex select-none items-center justify-center gap-2 rounded-block text-center font-display font-bold leading-tight tracking-[0.01em]',
        'transition-[transform,box-shadow,background-color,border-color,color] duration-100',
        'disabled:pointer-events-none disabled:opacity-40 disabled:shadow-none',
        size === 'sm' ? 'h-8 px-3 text-[13px]' : size === 'lg' ? 'h-12 px-6 text-[16px]' : 'h-10 px-4 text-[14px]',
        block && 'w-full', VARIANT[variant], className,
      )}
    >
      {icon && <Icon icon={icon} className={size === 'lg' ? 'text-[17px]' : 'text-[14px]'} />}
      {children}
    </button>
  )
}

/** A button that needs a second press within 3 s: for erase, reboot, ... */
export function ConfirmButton({ onConfirm, confirmLabel = 'Tap again to confirm', children, ...p }:
  Omit<Parameters<typeof Button>[0], 'onClick'> & { onConfirm: () => void; confirmLabel?: ReactNode }) {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 3000)
    return () => clearTimeout(t)
  }, [armed])
  return (
    <Button {...p} variant={armed ? 'accent' : p.variant}
            onClick={() => { if (armed) { setArmed(false); onConfirm() } else setArmed(true) }}>
      {armed ? confirmLabel : children}
    </Button>
  )
}

/* Border and shadow come from `tone`, never from className: two utilities for
 * the same property resolve by stylesheet order, not by the order written. */
const CARD_TONE = {
  plain: 'border-line shadow-block',
  strong: 'border-ink shadow-hard-lg',
  alert: 'border-accent shadow-block',
} as const
export function Card({ title, eyebrow, icon, action, tone = 'plain', children, className, dense, ...rest }: {
  title?: ReactNode; eyebrow?: ReactNode; icon?: IconDefinition; action?: ReactNode
  tone?: keyof typeof CARD_TONE; children: ReactNode; className?: string
  /** Tighter all round, for the editor's panels: less padding, a smaller heading. */
  dense?: boolean
  id?: string; style?: CSSProperties
}) {
  return (
    <section {...rest} className={cx('rounded-block border bg-card', dense ? 'p-4' : 'p-5 sm:p-6', CARD_TONE[tone], className)}>
      {(title || action || eyebrow) && (
        <header className={cx('flex flex-wrap items-start justify-between gap-3', dense ? 'mb-3' : 'mb-5')}>
          <div className="flex min-w-0 items-center gap-3">
            {icon && (
              <span className={cx('grid shrink-0 place-items-center rounded-block bg-ink text-paper shadow-red', dense ? 'h-8 w-8' : 'h-10 w-10')}>
                <Icon icon={icon} className={dense ? 'text-[13px]' : 'text-[15px]'} />
              </span>
            )}
            <div className="min-w-0">
              {eyebrow && <Eyebrow>{eyebrow}</Eyebrow>}
              {title && <h2 className={cx('font-display font-extrabold leading-tight tracking-tight', dense ? 'text-[18px]' : 'text-[22px]')}>{title}</h2>}
            </div>
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  )
}

export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cx('mb-0.5 flex items-center gap-1.5 font-mono text-[10.5px] font-medium uppercase tracking-[0.16em] text-muted', className)}>
      <span className="h-1.5 w-1.5 bg-accent" />{children}
    </p>
  )
}

export function Field({ label, value, children, className, labelId, group }: {
  label: ReactNode; value?: ReactNode; children: ReactNode; className?: string
  /** An id for the label's own text, for a control to name itself by
   *  (aria-labelledby) without the value beside it or its own contents. */
  labelId?: string
  /** For a set of buttons (Segmented, Swatches): a group named by the label
   *  rather than a <label>, which would pass a tap on its text to the first
   *  button and so pick that. */
  group?: boolean
}) {
  const ownId = useId()
  const id = labelId ?? (group ? ownId : undefined)
  const head = (
    <span className="mb-1.5 flex items-baseline justify-between gap-2 font-display text-[13px] font-semibold text-muted">
      <span id={id}>{label}</span>
      {value !== undefined && <span className="font-mono text-[12px] font-medium tabular-nums text-ink">{value}</span>}
    </span>
  )
  return group
    ? <div role="group" aria-labelledby={id} className={cx('block', className)}>{head}{children}</div>
    : <label className={cx('block', className)}>{head}{children}</label>
}

/** A text field's look, for a control drawn some other way (ListSelect). */
export const control =
  'w-full rounded-block border border-line bg-paper text-sm text-ink outline-none transition ' +
  'placeholder:text-muted hover:border-ink/40 focus:border-ink focus:shadow-red ' +
  'aria-invalid:!border-accent aria-invalid:text-accent'

export function Select({ className, ...p }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className="relative">
      <select {...p} className={cx(control, 'h-10 appearance-none pl-3 pr-9', className)} />
      <Icon icon={faChevronDown} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-muted" />
    </div>
  )
}

export function Input({ className, ...p }: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) {
  return <input {...p} className={cx(control, 'h-10 px-3', className)} />
}

export function Textarea({ className, ...p }: TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: Ref<HTMLTextAreaElement> }) {
  return <textarea {...p} className={cx(control, 'resize-y px-3 py-2.5 leading-relaxed', className)} />
}

export function Slider({ className, style, ...p }: InputHTMLAttributes<HTMLInputElement>) {
  const min = Number(p.min ?? 0), max = Number(p.max ?? 100), v = Number(p.value ?? min)
  const fill = `${((v - min) / Math.max(1e-9, max - min)) * 100}%`
  return <input type="range" {...p} className={cx('birb-range', className)}
                style={{ ...style, '--fill': fill } as CSSProperties} />
}

/** One choice of a few, as radios: one Tab stop (the chosen one), and the
 *  arrow keys, Home and End move along it and pick as they go. */
export function Segmented<T extends string>({ value, onChange, options, className, itemClassName, size = 'md', label, labelledBy, disabled, manual }: {
  value: T; onChange: (v: T) => void
  options: { value: T; label: ReactNode; icon?: IconDefinition; title?: string }[]
  className?: string; size?: 'sm' | 'md'
  /** Extra classes for each option, e.g. to size a tool bar's buttons. */
  itemClassName?: string
  /** The group's name for screen readers: text, or the id of a visible label. */
  label?: string; labelledBy?: string
  /** Every option greyed out and untappable, as a disabled Select. */
  disabled?: boolean
  /** The arrow keys only move; Space or Enter picks. For a choice that goes
   *  to the tag at once. */
  manual?: boolean
}) {
  const at = Math.max(0, options.findIndex((o) => o.value === value))
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const n = options.length
    const to = ({ ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: n - 1 } as Record<string, number>)[e.key]
    if (to === undefined || e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    const j = (to + n) % n
    // Not instanceof HTMLElement: in another window (the sim panel's) that's another HTMLElement.
    const next = e.currentTarget.parentElement?.children[j] as HTMLElement | undefined
    next?.focus?.()
    if (!manual) onChange(options[j].value)
  }
  return (
    <div role="radiogroup" aria-label={label} aria-labelledby={labelledBy} aria-disabled={disabled || undefined}
         className={cx('grid auto-cols-fr grid-flow-col gap-1 rounded-block border border-line bg-paper p-1', disabled && 'opacity-50', className)}>
      {options.map((o, i) => (
        <button
          key={o.value} type="button" role="radio" aria-checked={value === o.value} title={o.title} disabled={disabled}
          tabIndex={i === at ? 0 : -1} onClick={() => onChange(o.value)} onKeyDown={(e) => onKey(e, i)}
          className={cx(
            'flex min-w-0 items-center justify-center gap-1.5 rounded-[2px] font-display font-bold transition disabled:cursor-not-allowed',
            size === 'sm' ? 'h-8 px-2 text-[13px]' : 'h-10 px-3 text-[14px]',
            value === o.value ? 'bg-ink text-paper' : 'text-muted enabled:hover:bg-ink/[0.06] enabled:hover:text-ink', itemClassName,
          )}
        >
          {o.icon && <Icon icon={o.icon} className="text-[13px]" />}
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Swatches<T extends string | number>({ value, onChange, options }: {
  value: T; onChange: (v: T) => void; options: { value: T; color: string; label: string }[]
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((o) => {
        const on = value === o.value
        return (
          <button
            key={String(o.value)} type="button" title={o.label} aria-label={o.label}
            aria-pressed={on} onClick={() => onChange(o.value)}
            className={cx(
              'h-9 w-9 rounded-[2px] border border-ink/25 transition',
              on ? '-translate-x-0.5 -translate-y-0.5 shadow-hard outline-2 outline-offset-2 outline-ink' : 'hover:-translate-y-0.5',
            )}
            style={{ background: o.color }}
          />
        )
      })}
    </div>
  )
}

export function Switch({ checked, onChange, label, hint, disabled }: {
  checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode; disabled?: boolean
}) {
  return (
    <button
      type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} disabled={disabled}
      className="flex w-full items-center justify-between gap-4 py-1 text-left disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span>
        <span className="block font-display text-[15px] font-bold">{label}</span>
        {hint && <span className="mt-0.5 block text-[13px] text-muted">{hint}</span>}
      </span>
      <span className={cx('relative h-7 w-12 shrink-0 rounded-block border-2 transition',
        checked ? 'border-ink bg-accent' : 'border-ink/30 bg-paper')}>
        <span className={cx('absolute top-[3px] h-[18px] w-[18px] rounded-[2px] transition-all',
          checked ? 'left-[23px] bg-white shadow-[2px_2px_0_var(--hard)]' : 'left-[3px] bg-ink/35')} />
      </span>
    </button>
  )
}

export function Disclosure({ title, children, defaultOpen = false }: {
  title: ReactNode; children: ReactNode; defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    // Only its own toggles: React passes a nested one's up too, which would close this one with it.
    <details open={open} onToggle={(e) => { if (e.target === e.currentTarget) setOpen(e.currentTarget.open) }}
             className="group rounded-block border border-line bg-paper/70">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 font-display text-[15px] font-bold">
        {title}
        <Icon icon={faChevronDown} className="text-[11px] text-muted transition group-open:rotate-180" />
      </summary>
      <div className="space-y-4 border-t border-line px-4 pb-4 pt-4">{children}</div>
    </details>
  )
}

export function Hint({ tone, children, className }: {
  tone?: 'warn' | 'err'; children: ReactNode; className?: string
}) {
  return (
    <p className={cx(
      'text-[13px] leading-relaxed',
      tone === 'err' ? 'text-accent' : tone === 'warn' ? 'text-warn' : 'text-muted', className,
    )}>{children}</p>
  )
}

export function Badge({ tone = 'neutral', children, className }: {
  tone?: 'neutral' | 'sun' | 'accent' | 'ok' | 'ink'; children: ReactNode; className?: string
}) {
  return (
    <span className={cx(
      'inline-flex items-center gap-1 rounded-[2px] px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider',
      tone === 'sun' ? 'bg-sun text-[#141311]' : tone === 'accent' ? 'bg-accent text-card'
        : tone === 'ink' ? 'bg-ink text-paper'
        : tone === 'ok' ? 'bg-ok/15 text-ok' : 'bg-ink/[0.07] text-muted', className,
    )}>{children}</span>
  )
}

export function Kv({ k, v, icon }: { k: ReactNode; v: ReactNode; icon?: IconDefinition }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-dashed border-line py-2.5 text-sm last:border-0">
      <span className="flex items-center gap-2 text-muted">
        {icon && <Icon icon={icon} className="text-[12px]" />}{k}
      </span>
      <span className="font-mono text-[13px]">{v}</span>
    </div>
  )
}

/** A number the size of a headline, with its unit tucked in beside it. */
export function Stat({ icon, label, value, unit, children }: {
  icon: IconDefinition; label: ReactNode; value: ReactNode; unit?: ReactNode; children?: ReactNode
}) {
  return (
    <div className="min-w-0 rounded-block border border-line bg-paper p-3 sm:p-4">
      <p className="flex items-center gap-2 truncate font-display text-[13px] font-semibold text-muted">
        <Icon icon={icon} className="text-[13px]" /> {label}
      </p>
      <p className="mt-1.5 whitespace-nowrap font-display text-[30px] font-extrabold leading-none tracking-tight tabular-nums sm:text-[40px]">
        {value}{unit && <span className="ml-0.5 text-[16px] font-bold text-muted sm:text-[20px]">{unit}</span>}
      </p>
      {children}
    </div>
  )
}
