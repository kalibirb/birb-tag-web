import { useEffect, useState } from 'react'
import { FONTS, FONT_GROUPS, fontCss, fontGrid, type FontDef } from '../lib/compose.ts'
import { ListSelect, type ListGroup } from './ListSelect.tsx'

/** A font's name shows this big, px; a pixel font's at the next multiple of its grid, where it's sharp. */
const SIZE = 16
/** How long the list waits for a font to load before showing its name anyway, ms. */
const WAIT_MS = 2500

/** A name's font, in the text's weight where the font has it. */
const faceOf = (f: FontDef, bold: boolean) => {
  const g = fontGrid(f.css)
  return fontCss({ font: f.css, bold, size: g ? g * Math.ceil(SIZE / g) : SIZE })
}

/**
 * The tag's fonts, grouped, each name in its own face. Opening the list loads
 * them all; a name shows once its face is in (or after WAIT_MS), never in a
 * stand-in, and rows keep one height so nothing jumps.
 */
export function FontSelect({ value, bold, onChange, labelledBy }: {
  value: string; bold: boolean; onChange: (css: string) => void; labelledBy: string
}) {
  const [open, setOpen] = useState(false)
  const [, setLanded] = useState(0)
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    const fs = typeof document !== 'undefined' ? document.fonts : undefined
    if (!open || !fs) return
    let on = true
    for (const f of FONTS) void fs.load(faceOf(f, bold)).catch(() => []).then(() => { if (on) setLanded((n) => n + 1) })
    const t = setTimeout(() => setWaited(true), WAIT_MS)
    return () => { on = false; clearTimeout(t) }
  }, [open, bold])
  const loaded = (face: string) => {
    try { return document.fonts?.check(face) ?? true } catch { return true }
  }
  const groups: ListGroup<string>[] = FONT_GROUPS.map((g) => ({
    label: g,
    options: FONTS.filter((f) => f.group === g).map((f) => {
      const face = faceOf(f, bold)
      // Only the list waits: the button's font is in already, for the text on the picture.
      return { value: f.css, label: f.label, style: { font: face }, waiting: open && !waited && !loaded(face) }
    }),
  }))
  return <ListSelect value={value} onChange={onChange} groups={groups} labelledBy={labelledBy} onOpenChange={setOpen} />
}
