import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import { BIRB_MARK as BIRB } from '../lib/bootscreen.ts'

export type { IconDefinition }

/** A Font Awesome icon, sized by font-size (text-sm, text-lg, ...). */
export function Icon({ icon, className }: { icon: IconDefinition; className?: string }) {
  return <FontAwesomeIcon icon={icon} className={className} aria-hidden />
}

/* The birb mark's pixels (lib/bootscreen.ts): the tag's own screen draws the same rows. */
const PX: Record<string, string> = { w: 'var(--paper)', k: 'var(--ink)', r: 'var(--accent)', y: 'var(--sun)' }

/** The birb mark: a pixel bird on an ink block. */
export function BirbMark({ className = 'h-8 w-8' }: { className?: string }) {
  return (
    <svg viewBox="0 0 12 12" className={className} shapeRendering="crispEdges" aria-hidden>
      <rect width="12" height="12" fill="var(--ink)" />
      {BIRB.flatMap((row, y) => [...row].map((c, x) =>
        PX[c] ? <rect key={`${x}.${y}`} x={x} y={y} width="1" height="1" fill={PX[c]} /> : null))}
    </svg>
  )
}
