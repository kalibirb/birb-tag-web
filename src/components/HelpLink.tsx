/**
 * The header's help links. With a tag connected, leaving the app would drop
 * its Bluetooth link, so one "?" (HeaderHelp) opens the wiki, Telegram and
 * GitHub in new tabs instead.
 */
import { useEffect, useId, useRef, useState } from 'react'
import { faGithub, faTelegram } from '@fortawesome/free-brands-svg-icons'
import { faBookOpen, faCircleQuestion, faTrophy } from '@fortawesome/free-solid-svg-icons'
import { Icon } from './icons.tsx'
import { cx } from './ui.tsx'

/** The BirB Tag group on Telegram (wiki/index.html links it too). */
export const HELP_URL = 'https://t.me/+0iwbv1wk0hgyMzIx'
export const WIKI_URL = 'wiki/'
export const CODE_URL = 'https://github.com/kalibirb/birb-tag-web'
export const ISSUES_URL = `${CODE_URL}/issues`

/** Icons only below sm, so a 320 px header holds the brand's mark, them and Connect. */
const HEADER_LINK = 'inline-flex h-9 items-center gap-1.5 rounded-block px-2 font-display text-[14px] font-bold text-muted transition hover:bg-ink/[0.06] hover:text-ink sm:px-2.5'

export function HelpLink({ className }: { className?: string }) {
  return (
    <a href={HELP_URL} target="_blank" rel="noopener noreferrer" title="Help: the BirB Tag group on Telegram"
       aria-label="Help: the BirB Tag group on Telegram (opens in a new tab)" className={cx(HEADER_LINK, className)}>
      <Icon icon={faTelegram} className="text-[16px]" />
      <span className="hidden sm:inline">Help</span>
    </a>
  )
}

export function GitHubLink({ className }: { className?: string }) {
  return (
    <a href={CODE_URL} target="_blank" rel="noopener noreferrer" title="Source and issues on GitHub"
       aria-label="GitHub: source and issues (opens in a new tab)" className={cx(HEADER_LINK, className)}>
      <Icon icon={faGithub} className="text-[16px]" />
      <span className="hidden sm:inline">GitHub</span>
    </a>
  )
}

export function WikiLink({ className }: { className?: string }) {
  return (
    <a href={WIKI_URL} title="Tag Wiki: how BirB Tag works" aria-label="Tag Wiki" className={cx(HEADER_LINK, className)}>
      <Icon icon={faBookOpen} className="text-[14px]" />
      <span className="hidden sm:inline">Wiki</span>
    </a>
  )
}

export function LeaderboardLink({ className }: { className?: string }) {
  return (
    <a href="leaderboard/" title="Event leaderboard" aria-label="Event leaderboard" className={cx(HEADER_LINK, className)}>
      <Icon icon={faTrophy} className="text-[14px]" />
      <span className="hidden sm:inline">Leaderboard</span>
    </a>
  )
}

/** In a new tab: with a tag connected, following it here would drop the tag's link. */
export function WikiTextLink({ label = 'Tag Wiki', className }: { label?: string; className?: string }) {
  return (
    <a href={WIKI_URL} target="_blank" rel="noopener noreferrer"
       className={cx('inline-flex items-center gap-1.5 font-display text-[13px] font-bold text-muted underline-offset-4 hover:text-ink hover:underline', className)}>
      <Icon icon={faBookOpen} className="text-[12px]" /> {label}<span className="sr-only"> (opens in a new tab)</span>
    </a>
  )
}

const ITEM = 'flex h-10 w-full items-center gap-2.5 rounded-[2px] px-3 text-left font-display text-[14px] font-bold text-ink transition hover:bg-ink/[0.06]'

/**
 * Help while a tag is connected: one button, as two links don't fit on a
 * 320 px phone. A disclosure, not a menu. The list is placed by the header's
 * row (App: `relative`), so it stays on screen wherever the button sits.
 */
export function HeaderHelp() {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const listId = useId()
  useEffect(() => {
    if (!open) return
    const down = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); button.current?.focus() } }
    document.addEventListener('pointerdown', down)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', down); document.removeEventListener('keydown', key) }
  }, [open])
  return (
    /* Closes only when focus moves to something else: in Safari a click
       doesn't focus a button, so clicking a line blurs a focused ? with no
       new target, and closing then would lose the click. */
    <div ref={root} onBlur={(e) => { if (open && e.relatedTarget && !root.current?.contains(e.relatedTarget as Node)) setOpen(false) }}>
      <button ref={button} type="button" aria-expanded={open} aria-controls={listId} aria-label="Help"
              title="Help: the Tag Wiki, Telegram and GitHub"
              onClick={() => setOpen(!open)}
              className={cx('inline-flex h-9 items-center rounded-block px-2 text-[16px] transition hover:bg-ink/[0.06] hover:text-ink sm:px-2.5',
                open ? 'bg-ink/[0.06] text-ink' : 'text-muted')}>
        <Icon icon={faCircleQuestion} />
      </button>
      <ul id={listId} hidden={!open}
          className="absolute right-4 top-full z-40 mt-1 w-60 rounded-block border-2 border-ink bg-card p-1 shadow-hard">
        <li>
          <a href={WIKI_URL} target="_blank" rel="noopener noreferrer" className={ITEM} onClick={() => setOpen(false)}>
            <Icon icon={faBookOpen} className="text-[14px] text-muted" />
            Tag Wiki<span className="sr-only"> (opens in a new tab)</span>
          </a>
        </li>
        <li>
          <a href={HELP_URL} target="_blank" rel="noopener noreferrer" className={ITEM} onClick={() => setOpen(false)}>
            <Icon icon={faTelegram} className="text-[15px] text-muted" />
            Help on Telegram<span className="sr-only"> (opens in a new tab)</span>
          </a>
        </li>
        <li>
          <a href={ISSUES_URL} target="_blank" rel="noopener noreferrer" className={ITEM} onClick={() => setOpen(false)}>
            <Icon icon={faGithub} className="text-[15px] text-muted" />
            Issues on GitHub<span className="sr-only"> (opens in a new tab)</span>
          </a>
        </li>
      </ul>
    </div>
  )
}
