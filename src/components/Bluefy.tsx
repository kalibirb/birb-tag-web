/**
 * Connecting on an iPhone or iPad: Safari has no Web Bluetooth, and every
 * other browser there is Safari underneath, so the Connect buttons open this
 * pop-up instead: get Bluefy, then open this page in it from the copied link
 * (its #tag too). A visitor from a tag's QR code or NFC gets it opened by
 * itself, until it is closed once this session.
 *
 * No "Open in Bluefy": its maker doesn't say what its URL scheme is.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { faCheck, faCopy, faXmark } from '@fortawesome/free-solid-svg-icons'
import { faAppStoreIos, faBluetoothB } from '@fortawesome/free-brands-svg-icons'
import { BLUEFY_APP_STORE, bluefyLink, iosDevice } from '../lib/platform.ts'
import type { TagLink } from '../lib/taglink.ts'
import {
  DEV_FLAGS, bluefyClosedBefore, closeBluefy, openBluefy, rememberBluefyClosed, useBluefyOpen,
} from '../hooks/useBluefy.ts'
import { Button, Hint, control, cx } from './ui.tsx'
import { Icon } from './icons.tsx'

/** The App Store link, styled as a primary Button. */
const STORE_LINK = 'inline-flex h-12 select-none items-center justify-center gap-2 rounded-block bg-ink px-6 font-display text-[16px] font-bold '
  + 'leading-tight text-paper shadow-red transition-[transform,box-shadow] duration-100 hover:-translate-x-px hover:-translate-y-px hover:shadow-red-lg '
  + 'active:translate-x-[2px] active:translate-y-[2px] active:shadow-none'

/** On the front page where needsBluefy(). */
export function BluefyPopup({ linked }: { linked: TagLink | null }) {
  const open = useBluefyOpen()
  const tag = linked?.name ?? null
  useEffect(() => { if (tag && !bluefyClosedBefore()) openBluefy() }, [tag])
  // Leaving the front page (the simulated tag connecting, in dev) closes it.
  useEffect(() => closeBluefy, [])
  return open ? <BluefyDialog onClose={() => { rememberBluefyClosed(); closeBluefy() }} /> : null
}

function BluefyDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLInputElement>(null)
  /* Focus goes back here on close: not every browser does it itself. Read
   * before showModal moves it. */
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null))
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null)
  const href = bluefyLink(location.href, DEV_FLAGS)
  const device = iosDevice() ?? 'iPhone'

  useEffect(() => {
    const d = ref.current
    const html = document.documentElement
    const overflow = html.style.overflow
    html.style.overflow = 'hidden'
    if (d && !d.open) d.showModal()
    return () => {
      html.style.overflow = overflow
      if (opener && opener !== document.body && opener.isConnected) opener.focus()
    }
  }, [opener])

  useEffect(() => {
    if (copied !== 'yes') return
    const t = setTimeout(() => setCopied(null), 2500)
    return () => clearTimeout(t)
  }, [copied])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(href)
      setCopied('yes')
    } catch {
      // No clipboard, or refused: select the link to copy by hand.
      setCopied('failed')
      field.current?.focus()
      if (field.current) selectAll(field.current)
    }
  }

  return (
    <dialog ref={ref} aria-labelledby="bluefy-title" aria-describedby="bluefy-why" onClose={onClose}
            onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close() }}
            className={cx(
              'm-auto max-h-[min(92dvh,600px)] w-[min(440px,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain rounded-block border-2 border-ink',
              'bg-card p-0 text-ink shadow-float backdrop:bg-black/50',
              // A phone: a sheet from the bottom.
              'max-sm:mb-0 max-sm:w-full max-sm:max-w-none max-sm:border-x-0 max-sm:border-b-0 max-sm:shadow-none',
            )}>
      <div className="px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-4">
        <header className="flex items-center gap-3">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-block bg-ink text-paper shadow-red">
            <Icon icon={faBluetoothB} className="text-[15px]" />
          </span>
          <h2 id="bluefy-title" className="font-display text-[22px] font-extrabold leading-tight tracking-tight">Use Bluefy on {device}</h2>
          <button type="button" aria-label="Close" onClick={() => ref.current?.close()}
                  className="-mr-2 ml-auto grid h-10 w-10 shrink-0 place-items-center text-muted hover:text-ink">
            <Icon icon={faXmark} className="text-[17px]" />
          </button>
        </header>
        <p id="bluefy-why" className="mt-3 text-[14px] leading-relaxed text-muted">
          This browser can't use Bluetooth. Bluefy is a free browser that can.
        </p>

        <ol className="mt-5 space-y-5">
          <Step n={1} title="Get Bluefy">
            <a href={BLUEFY_APP_STORE} target="_blank" rel="noreferrer" className={cx(STORE_LINK, 'min-w-[9.5rem]')}>
              <Icon icon={faAppStoreIos} className="text-[18px]" /> App Store
            </a>
          </Step>
          <Step n={2} title="Open this page in Bluefy">
            <input ref={field} readOnly value={href} aria-label="This page's link" onFocus={(e) => selectAll(e.currentTarget)}
                   className={cx(control, 'mb-2 h-10 px-3 font-mono text-[12px]')} />
            <Button variant="primary" size="lg" className="min-w-[9.5rem]" onClick={() => void copy()}>
              <Icon icon={copied === 'yes' ? faCheck : faCopy} className="text-[16px]" />
              {copied === 'yes' ? 'Copied' : 'Copy link'}
            </Button>
            <Hint className="mt-2">
              {copied === 'failed' ? "Couldn't copy it. Copy the link from the box." : "Then paste it in Bluefy's address bar."}
            </Hint>
            <span role="status" className="sr-only">{copied === 'yes' ? 'Link copied' : ''}</span>
          </Step>
        </ol>
      </div>
    </dialog>
  )
}

/** All of a field's text, selected: iOS Safari ignores select() alone. */
function selectAll(el: HTMLInputElement) {
  el.select()
  el.setSelectionRange(0, el.value.length)
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-block bg-sun font-display text-[14px] font-black text-[#141311]">{n}</span>
      <div className="min-w-0 flex-1">
        <p className="mb-2 mt-0.5 font-display text-[16px] font-bold leading-tight">{title}</p>
        {children}
      </div>
    </li>
  )
}
