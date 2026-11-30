import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { faBookmark, faFileImport, faFloppyDisk, faShareNodes, faSwatchbook, faTrashCan } from '@fortawesome/free-solid-svg-icons'
import { DEFAULT_ADJUST, decodeFile, type PaletteKey } from '../lib/image.ts'
import { QR_DEFAULTS, canvasMeasure, fontCss } from '../lib/compose.ts'
import { DESIGN_EXT, MAX_DESIGN_FILE_BYTES, cleanName, designFileName, imagesLost, parseDesign, toBase64 } from '../lib/designfile.ts'
import { passOnFile } from '../lib/files.ts'
import {
  TEMPLATE_NAME_MAX, keepTemplate, listTemplates, nothingIn, readTemplate, removeTemplate, templateFrom, templateImages, templateScreen, type MyTemplate,
} from '../lib/mytemplates.ts'
import { displaySize, type Orientation, type Panel } from '../lib/panel.ts'
import { frameFit } from '../lib/photofit.ts'
import { photoFile } from '../lib/photoslot.ts'
import { NO_DITHER, SAMPLE_READINGS, phoneClock, renderDesign, tagPicture } from '../lib/render.ts'
import { TEMPLATE_GROUPS, layoutTemplate, showsTemp, templatesFor, type Template, type Unit } from '../lib/templates.ts'
import type { Run } from '../types.ts'
import { Icon } from './icons.tsx'
import { Button, Card, ConfirmButton, Field, Hint, Input, cx } from './ui.tsx'

/** Tiles made already, as pictures, kept across visits to the tab. */
const made = new Map<string, string>()
const keyOf = (t: Template, panel: Panel, orientation: Orientation, palette: PaletteKey, unit: Unit) =>
  `${t.id}|${panel.key}|${orientation}|${palette}${showsTemp(t) ? `|${unit}` : ''}`

/** A template as the tag would show it, once its fonts are in: a tile is a picture, as Safari limits live canvases. */
async function picture(t: Template, panel: Panel, orientation: Orientation, palette: PaletteKey, unit: Unit): Promise<string> {
  const size = displaySize(orientation, panel)
  await Promise.all(layoutTemplate(t, size, canvasMeasure).boxes.map((b) => document.fonts?.load(fontCss(b), b.text || ' ').catch(() => [])))
  const d = layoutTemplate(t, size, canvasMeasure, QR_DEFAULTS.margin, unit)
  const bitmap = d.photo && await decodeFile(await photoFile(d.photo))
  const images = bitmap && d.photo
    ? [{ id: 'photo', bitmap, frame: d.photo.frame, blank: true as const, t: frameFit(bitmap.width, bitmap.height, size.width, size.height, d.photo.frame, 'cover') }] : []
  const img = tagPicture({ ...d, panel, orientation, images, adjust: { ...DEFAULT_ADJUST, palette, mode: NO_DITHER }, readings: SAMPLE_READINGS, clock: phoneClock() })
  bitmap?.close()
  const c = document.createElement('canvas')
  c.width = img.width; c.height = img.height
  c.getContext('2d')!.putImageData(img, 0, 0)
  const url = c.toDataURL('image/png')
  c.width = 0; c.height = 0
  return url
}

/** A design as a design file holds it, for Add from file and Share. */
const DESIGN_KIND = { description: 'BirB Tag design', mime: 'application/json', ext: DESIGN_EXT }
const TAG_LINK_SWAPPED = 'Its tag link became birbtag.com.'
/** How long after a Share or a Remove the next tap of a double tap is let go by,
 *  or a tap meant for a tile that's gone and landing on the next. */
const TAP_HOLD_MS = 1000
/** A double click's length (Windows' own): a tile's press brings the editor
 *  up where the tile was, and a second press so soon is the rest of that one. */
const DOUBLE_PRESS_MS = 500
/** What a press is, from its first event to its last: the rest of a double press is let go by whole. */
const PRESS_EVENTS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick'] as const
/** Tiles about as big on any screen: more of them across a wider one. */
const TILES_TALL = 'grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(7rem,1fr))]'
const TILES_WIDE = 'grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]'

/**
 * The Templates tab (panes/Create.tsx puts it in the tab's place). Tiles are
 * drawn the first time the tab opens, and can be tapped once drawn: their fonts
 * are in by then, so a tap lays the template out measuring the real thing.
 *
 * My templates (lib/mytemplates.ts) show only with `unlocked`: until a PIN is
 * in, nothing of them is read or shown, not even how many, and they go when it
 * goes, even with this tab hidden and still mounted.
 */
export function TemplatePicker({ open, panel, orientation, palette, unit, disabled, onPick, unlocked, run, design, designId, onMake, onUse }: {
  /** The tab is the one showing. */
  open: boolean
  panel: Panel
  orientation: Orientation
  palette: PaletteKey
  /** The °F/°C setting: a temperature's shown in it. */
  unit: Unit
  disabled: boolean
  onPick: (t: Template) => void
  /** A session, with its PIN in. */
  unlocked: boolean
  /** For what stays in this browser: says what comes of it, unless the PIN has gone by then. */
  run: Run
  /** What Save as template offers of the design in the editor (`photos` are its
   *  framed images, `pictures` every real one, by id; `picture`, a copy of all of
   *  it as the tag shows it, kept up to date); null with nothing in it. */
  design: { name: string; photos: { id: string; name: string; thumb: ReactNode }[]; pictures: string[]; picture: ReactNode } | null
  /** Changes when another design comes in: the form was for the last one. */
  designId: number
  /** The design as a template's text, the images `empty` names left empty for a
   *  new photo. `swapped`: a tag's link in it became the site. `notes`: what
   *  became of its images. Throws what to say. */
  onMake: (name: string, empty: readonly string[]) => Promise<{ text: string; swapped: boolean; notes: string[] }>
  /** Put one in the editor; resolves to what to say. */
  onUse: (n: number) => Promise<string>
}) {
  const [, setDrawn] = useState(0)
  useEffect(() => {
    if (!open) return
    let live = true
    void (async () => {
      let since = performance.now()
      for (const t of templatesFor(panel.key)) {
        const key = keyOf(t, panel, orientation, palette, unit)
        if (made.has(key)) continue
        // A new task every 50 ms or so: a tap while they're drawn is answered soon, not after them all.
        if (performance.now() - since > 50) {
          await new Promise((r) => setTimeout(r, 0))
          if (!live) return
          since = performance.now()
        }
        // One that can't be drawn stays empty until the tab opens again.
        try { made.set(key, await picture(t, panel, orientation, palette, unit)) } catch { continue }
        if (!live) return
        setDrawn((n) => n + 1)
      }
    })()
    return () => { live = false }
  }, [open, panel, orientation, palette, unit])

  const shown = open && unlocked
  const [wasIn, setWasIn] = useState(unlocked)
  /** As last read: undefined before that, null if they couldn't be. Kept while
   *  the tab's hidden, until the PIN goes: dropped, every visit would show the
   *  built-in tiles at the top a moment, then slide them from under a finger. */
  const [mine, setMine] = useState<MyTemplate[] | null | undefined>(undefined)
  /** Save as template's form, while it's open: `empty` names the images to leave empty. */
  const [form, setForm] = useState<{ name: string; empty: string[] } | null>(null)
  /** A template is on its way in. */
  const [working, setWorking] = useState(false)
  /** One was just removed: the tile that's slid under the finger waits a moment. */
  const [removing, setRemoving] = useState(false)
  const formFor = `${unlocked} ${designId}`
  const [wasFor, setWasFor] = useState(formFor)
  // While rendering, so no frame has one in it once the PIN has gone.
  if (wasIn !== unlocked) { setWasIn(unlocked); setMine(undefined) }
  if (wasFor !== formFor) { setWasFor(formFor); setForm(null) }
  /** The PIN is in: what's on its way may land. */
  const inNow = useRef(unlocked)
  /** The latest list asked for: one overtaken, or from before the PIN went, is dropped. */
  const listing = useRef(0)
  const sharing = useRef(false)
  const fileInput = useRef<HTMLInputElement>(null)
  /** The tab's own content: a press outside it, just after a tile's, landed on the editor that tile brought up. */
  const root = useRef<HTMLDivElement>(null)
  /** Until when a press outside it is the rest of a tile's double press. */
  const holdUntil = useRef(0)
  /** A tile's press by mouse or finger (a key's click has no count): the editor's coming up under it. Timed
   *  on the native event's clock, which the listener below reads. */
  const held = (e: { detail: number; nativeEvent: Event }) => { if (e.detail) holdUntil.current = e.nativeEvent.timeStamp + DOUBLE_PRESS_MS }
  useEffect(() => {
    // Decided as a press starts, for all of it: so its click goes too, however long it's held.
    let eating = false
    const stop = (e: Event) => {
      if (e.type === 'pointerdown') eating = e.timeStamp < holdUntil.current && !(e.target instanceof Node && root.current?.contains(e.target))
      // Never a key's click, or one a page's own code makes (a file input's, from a button).
      if (!eating || (e.type === 'click' && !(e as UIEvent).detail)) return
      e.stopPropagation()
      e.preventDefault()
    }
    for (const k of PRESS_EVENTS) window.addEventListener(k, stop, true)
    return () => { for (const k of PRESS_EVENTS) window.removeEventListener(k, stop, true) }
  }, [])
  const refresh = useCallback(async () => {
    if (!inNow.current) return
    const asked = ++listing.current
    const got = await listTemplates()
    if (listing.current === asked) setMine(got)
  }, [])
  useEffect(() => {
    inNow.current = unlocked
    if (shown) void refresh()
    else if (!unlocked) ++listing.current
  }, [shown, unlocked, refresh])

  /** A template that couldn't be had may have gone, in another tab: the list is looked at again. */
  const lookAgain = (e: unknown): never => { void refresh(); throw e }
  /** Keep a design file's text as a template, its tile drawn from that text, as
   *  it'll be read back: never a picture a file brought. False if the PIN went meanwhile. */
  const keep = async (text: string) => {
    if (new TextEncoder().encode(text).length > MAX_DESIGN_FILE_BYTES) throw new Error('Too big to keep: remove an image or two.')
    const { doc } = parseDesign(text)
    const { tag } = await renderDesign(doc)
    if (!inNow.current) return false
    const got = await keepTemplate({ name: doc.name, ...templateScreen(doc), thumb: `data:${tag.type};base64,${toBase64(tag.bytes)}` }, text)
    if (got !== 'kept') throw new Error(got === 'full' ? 'My templates is full: remove one first.' : "This browser couldn't keep that template.")
    await refresh()
    return true
  }
  const save = (name: string, empty: string[]) => {
    setWorking(true)
    void run('', async () => {
      const { text, swapped, notes } = await onMake(name, empty)
      if (!await keep(text)) return ''
      setForm(null)
      return [`Saved “${name}” to My templates.`, ...(swapped ? [TAG_LINK_SWAPPED] : []), ...notes].join(' ')
    }).finally(() => setWorking(false))
  }
  const add = (f: File) => {
    setWorking(true)
    void run('', async () => {
      if (f.size > MAX_DESIGN_FILE_BYTES) throw new Error('That file is too big to be a BirB Tag design.')
      const { doc, warnings } = parseDesign(await f.text())
      const { doc: plain, lost } = await templateImages(doc)
      if (nothingIn(plain)) throw new Error("There's nothing in that file to keep.")
      const { text, name, swapped } = templateFrom(plain, f.name)
      if (!await keep(text)) return ''
      return [`Added “${name}” to My templates.`, ...(swapped ? [TAG_LINK_SWAPPED] : []), ...warnings, ...(lost ? [imagesLost(lost, doc.images.length)] : [])].join(' ')
    }).finally(() => setWorking(false))
  }
  /** From the click: the share sheet and the save dialog both need it, so nothing's awaited before them. */
  const share = (t: MyTemplate) => {
    if (sharing.current) return
    sharing.current = true
    void run('', async () => {
      const saved = await passOnFile(designFileName(t.name), DESIGN_KIND, async () => {
        if (!inNow.current) return null     // the dialog was up as the PIN went
        const { text } = await readTemplate(t.n).catch(lookAgain)
        return inNow.current ? text : null
      })
      return saved ? `Saved “${saved}”. Send that file to share it.` : ''
    }).finally(() => { setTimeout(() => { sharing.current = false }, TAP_HOLD_MS) })
  }
  const remove = (t: MyTemplate) => {
    setRemoving(true)
    void run('', async () => {
      if (!await removeTemplate(t.n)) throw new Error("This browser couldn't remove that template.")
      await refresh()
      return `Removed “${t.name}”.`
    }).finally(() => { setTimeout(() => setRemoving(false), TAP_HOLD_MS) })
  }

  const { width, height } = displaySize(orientation, panel)
  const tall = height > width
  const tiles = tall ? TILES_TALL : TILES_WIDE
  const formName = cleanName(form?.name, TEMPLATE_NAME_MAX)
  /** The built-in ones made for this screen, by group: a group with none for it isn't shown. */
  const offered = templatesFor(panel.key)
  const groups = TEMPLATE_GROUPS.map((group) => ({ group, list: offered.filter((t) => t.group === group) })).filter((g) => g.list.length)
  /** The form's ticks that still count: an image that's lost its frame stays whole. */
  const leaving = form?.empty.filter((id) => design?.photos.some((p) => p.id === id)) ?? []
  if (!open) return null
  return (
    /* One column, never wider than the page: a long name (a photo's, in the
     * form) is cut short there, rather than making the page wider. */
    <div ref={root} className="grid grid-cols-1 gap-6">
      {unlocked && (
        <Card title="My templates" icon={faBookmark}
              action={
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" icon={faFloppyDisk} className="!h-10 sm:!h-8" aria-expanded={!!form} disabled={disabled || working || !design}
                          onClick={() => setForm(form ? null : { name: design!.name, empty: [] })}>Save as template</Button>
                  <Button size="sm" icon={faFileImport} className="!h-10 sm:!h-8" disabled={working} onClick={() => fileInput.current?.click()}>Add from file</Button>
                </div>
              }>
          <input ref={fileInput} type="file" accept={`${DESIGN_EXT},.json,application/json`} className="hidden" tabIndex={-1}
                 onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) add(f) }} />
          <div className="space-y-3">
            {form && (
              <form className="space-y-3 rounded-block border border-line bg-paper p-3"
                    onSubmit={(e) => { e.preventDefault(); if (formName && design && !disabled && !working) save(formName, leaving) }}>
                {/* The design in the editor, which isn't on screen, as it is now. */}
                <div className="flex flex-wrap items-start gap-3">
                  {design && (
                    <span className={cx('block shrink-0 overflow-hidden border border-line bg-white', tall ? 'h-28' : 'w-40')}
                          style={{ aspectRatio: `${width} / ${height}` }}>
                      {design.picture}
                    </span>
                  )}
                  <div className="min-w-36 max-w-md flex-1 space-y-3">
                    <Field label="Name">
                      <Input value={form.name} required maxLength={TEMPLATE_NAME_MAX} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                    </Field>
                    {!!design?.photos.length && (
                      <Field group label="Leave empty for a new photo">
                        {design.photos.map((p) => (
                          <label key={p.id} className="flex min-h-10 items-center gap-2 text-[13px] sm:min-h-8">
                            <input type="checkbox" className="h-5 w-5 shrink-0 accent-[var(--accent)]" checked={form.empty.includes(p.id)}
                                   onChange={(e) => setForm({ ...form, empty: e.target.checked ? [...form.empty, p.id] : form.empty.filter((x) => x !== p.id) })} />
                            {p.thumb}
                            <span className="min-w-0 truncate">{p.name}</span>
                          </label>
                        ))}
                      </Field>
                    )}
                    {design?.pictures.some((p) => !leaving.includes(p)) && <Hint>Pictures go with it when you share it.</Hint>}
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button type="submit" size="sm" variant="primary" className="!h-10 sm:!h-8" disabled={!formName || !design || disabled || working}>Save</Button>
                  <Button size="sm" variant="ghost" className="!h-10 sm:!h-8" disabled={working} onClick={() => setForm(null)}>Cancel</Button>
                </div>
              </form>
            )}
            {mine === null ? <Hint tone="err">This browser can't keep templates.</Hint>
              : !design ? <Hint>Make a design in Create to save it here.</Hint>
                : mine?.length === 0 && !form && <Hint>Save a design here to reuse or share it.</Hint>}
            {!!mine?.length && (
              <div className={tiles}>
                {mine.map((t) => (
                  <div key={t.n} className="flex min-w-0 flex-col rounded-block border border-line bg-paper p-1.5 transition hover:border-ink">
                    <button type="button" disabled={disabled} aria-label={`Use the ${t.name} template`} className="min-w-0 flex-1 disabled:cursor-default disabled:opacity-50"
                            onClick={(e) => { held(e); void run('', () => onUse(t.n).catch(lookAgain)) }}>
                      <span className={cx('mx-auto block overflow-hidden border border-line bg-white', t.height > t.width ? 'h-28 max-w-full' : 'w-full')}
                            style={{ aspectRatio: `${t.width} / ${t.height}` }}>
                        <img src={t.thumb} alt="" className="h-full w-full" />
                      </span>
                      <span className="mt-1 block truncate font-display text-[13px] font-semibold">{t.name}</span>
                    </button>
                    <div className="mt-1 grid grid-cols-2 gap-1">
                      <Button size="sm" variant="ghost" icon={faShareNodes} className="!h-11 !px-0 sm:!h-8" title="Share" aria-label={`Share the ${t.name} template`} onClick={() => share(t)} />
                      <ConfirmButton size="sm" variant="ghost" className="!h-11 !px-0 sm:!h-8" title="Remove" disabled={removing} onConfirm={() => remove(t)}
                                     confirmLabel={<>Sure?<span className="sr-only"> Tap again to remove the {t.name} template</span></>}>
                        <Icon icon={faTrashCan} className="text-[14px]" /><span className="sr-only">Remove the {t.name} template</span>
                      </ConfirmButton>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>
      )}
      <Card title="Templates" icon={faSwatchbook}>
        <div className="space-y-4">
          {groups.map(({ group, list }) => (
            <div key={group}>
              <h3 className="mb-1.5 font-display text-[13px] font-bold text-muted">{group}</h3>
              <div className={tiles}>
                {list.map((t) => {
                  const url = made.get(keyOf(t, panel, orientation, palette, unit))
                  return (
                    <button key={t.id} type="button" disabled={disabled || !url} aria-label={`Use the ${t.label} template`} onClick={(e) => { held(e); onPick(t) }}
                            className="min-w-0 rounded-block border border-line bg-paper p-1.5 transition hover:border-ink disabled:cursor-default disabled:opacity-50 disabled:hover:border-line">
                      <span className={cx('mx-auto block overflow-hidden border border-line bg-white', tall ? 'h-28 max-w-full' : 'w-full')}
                            style={{ aspectRatio: `${width} / ${height}` }}>
                        {url && <img src={url} alt="" className="h-full w-full" />}
                      </span>
                      <span className="mt-1 block truncate font-display text-[13px] font-semibold">{t.label}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  )
}
