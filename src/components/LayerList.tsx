import { useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { faArrowDown, faArrowUp, faGripVertical, faXmark } from '@fortawesome/free-solid-svg-icons'
import { Icon, type IconDefinition } from './icons.tsx'
import { cx } from './ui.tsx'

export interface LayerRow {
  key: string
  name: string
  on: boolean
  /** 28 px, or else `icon`. */
  thumb?: ReactNode
  icon?: IconDefinition
  /** `note` says what's wrong, to a screen reader. */
  warn?: boolean
  note?: string
  live?: boolean
}

const ROW_BTN = 'grid h-9 shrink-0 place-items-center disabled:opacity-30'
const BG_ROW = 'mt-1 flex h-9 w-full items-center gap-2 rounded-block border border-dashed border-line pl-1 pr-2 text-left text-[13px] text-muted'
/** Narrower when `dense`, except for a finger. */
const BTN_W = { wide: 'w-7 sm:w-8', dense: 'w-6 pointer-coarse:w-8 2xl:w-8' }

/**
 * A design's layers, top first, with the background as a fixed last row
 * (lib/compose.ts layerRows decides the order). Nothing moves until a drag is
 * dropped: moving the handle under the finger would end the drag.
 */
export function LayerList({ rows, canMove, dropAt, onMove, onPick, onRemove, background, onBackground, dense }: {
  rows: LayerRow[]
  canMove: (from: number, to: number) => boolean
  /** The row a dragged one would land on, from the rows' middles (px) and the pointer's y. */
  dropAt: (mids: number[], y: number, from: number) => number
  onMove: (from: number, to: number) => void
  onPick: (i: number) => void
  onRemove: (i: number) => void
  background: { color: string; name: string }
  /** Without it, the background row is only shown. */
  onBackground?: () => void
  dense?: boolean
}) {
  const list = useRef<HTMLOListElement>(null)
  const btn = cx(ROW_BTN, BTN_W[dense ? 'dense' : 'wide'])
  /** By key, not index: rows can be added or removed during a drag. */
  const [drag, setDrag] = useState<{ from: string; to: string } | null>(null)
  const rowAt = (key: string | undefined) => rows.findIndex((r) => r.key === key)
  const from = rowAt(drag?.from), to = rowAt(drag?.to)
  const grab = (e: PointerEvent<HTMLElement>, key: string) => {
    if (e.button) return
    e.preventDefault()
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* not an active pointer */ }
    setDrag({ from: key, to: key })
  }
  const carry = (e: PointerEvent<HTMLElement>) => {
    if (!drag || from < 0) return
    const mids = Array.from(list.current?.children ?? [], (el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2 })
    const key = rows[dropAt(mids, e.clientY, from)].key
    if (key !== drag.to) setDrag({ ...drag, to: key })
  }
  const drop = (e: PointerEvent<HTMLElement>) => {
    if (!drag) return
    setDrag(null)
    if (e.type === 'pointerup' && from >= 0 && to >= 0 && to !== from) onMove(from, to)
  }
  const bgRow = (
    <>
      <span aria-hidden className="h-7 w-7 shrink-0 rounded-[2px] border border-line" style={{ background: background.color }} />
      <span className="font-medium">Background</span>
      <span className="ml-auto font-mono text-[10px] uppercase tracking-wider">{background.name}</span>
    </>
  )
  return (
    <div>
      <ol ref={list} aria-label="Layers, top first" className="space-y-1">
        {rows.map((r, i) => {
          const quiet = r.on ? 'text-paper/70 hover:text-paper' : 'text-muted hover:text-ink'
          const movable = canMove(i, i - 1) || canMove(i, i + 1)
          return (
            <li key={r.key} className={cx('relative flex items-center rounded-block border', r.on ? 'border-ink bg-ink text-paper' : 'border-line bg-paper',
              from === i && 'opacity-50')}>
              {from >= 0 && to === i && from !== i && (
                <span aria-hidden className={cx('absolute inset-x-0 h-0.5 bg-accent', to < from ? '-top-[3px]' : '-bottom-[3px]')} />
              )}
              <button type="button" aria-pressed={r.on} onClick={() => onPick(i)}
                      className="flex h-9 min-w-0 flex-1 items-center gap-2 pl-1 pr-0.5 text-left">
                {r.thumb ?? (
                  <span className="grid h-7 w-7 shrink-0 place-items-center">
                    {r.icon && <Icon icon={r.icon} className={cx('text-[12px]', r.warn && !r.on && 'text-accent')} />}
                  </span>
                )}
                {r.live && <span className="shrink-0 bg-accent px-1 font-mono text-[9px] font-bold text-card">LIVE</span>}
                <span className="min-w-0 truncate text-[13px] font-medium" title={r.name}>{r.name}</span>
                {r.note && <span className="sr-only">{r.note}</span>}
              </button>
              <button type="button" aria-label={`Move ${r.name} up`} disabled={!canMove(i, i - 1)} onClick={() => onMove(i, i - 1)} className={cx(btn, quiet)}>
                <Icon icon={faArrowUp} className="text-[11px]" />
              </button>
              <button type="button" aria-label={`Move ${r.name} down`} disabled={!canMove(i, i + 1)} onClick={() => onMove(i, i + 1)} className={cx(btn, quiet)}>
                <Icon icon={faArrowDown} className="text-[11px]" />
              </button>
              <span aria-hidden title="Drag to move" style={{ touchAction: 'none' }} onPointerDown={(e) => { if (movable) grab(e, r.key) }}
                    onPointerMove={carry} onPointerUp={drop} onPointerCancel={drop}
                    className={cx(btn, quiet, movable ? 'cursor-grab active:cursor-grabbing' : 'opacity-30')}>
                <Icon icon={faGripVertical} className="text-[12px]" />
              </span>
              <button type="button" aria-label={`Remove ${r.name}`} onClick={() => onRemove(i)}
                      className={cx(btn, r.on ? 'text-paper/70 hover:text-paper' : 'text-muted hover:text-accent')}>
                <Icon icon={faXmark} className="text-[12px]" />
              </button>
            </li>
          )
        })}
      </ol>
      {onBackground
        ? <button type="button" onClick={onBackground} className={cx(BG_ROW, 'transition hover:border-ink/40 hover:text-ink')}>{bgRow}</button>
        : <p className={BG_ROW}>{bgRow}</p>}
    </div>
  )
}
