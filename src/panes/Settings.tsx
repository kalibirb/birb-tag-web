import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { faArrowsLeftRight, faFileArrowDown, faFileLines, faFolderOpen, faPalette, faPaperPlane } from '@fortawesome/free-solid-svg-icons'
import { faLightbulb } from '@fortawesome/free-regular-svg-icons'
import { link } from '../lib/transport.ts'
import { displaySize, type Orientation, type Panel } from '../lib/panel.ts'
import type { Run } from '../types.ts'
import { Button, Card, Field, Hint, Segmented, Select, Switch, cx } from '../components/ui.tsx'
import { Icon } from '../components/icons.tsx'
import { LedCard, NfcCard } from './TagTools.tsx'
import { TIPS_ENABLED, useTips } from '../hooks/useTips.ts'
import { DEFAULT_ADJUST, DITHER_MODES, PALETTES, paintPreview, process, type PaletteKey } from '../lib/image.ts'
import { testPattern } from '../lib/testpattern.ts'

/** Tools: the colour test with the tag's LED and NFC link (they act on the
 *  connected tag at once), design files and the editor's tips. The tag's own
 *  settings are on the Tag Settings tab. */
export function SettingsPane({ busy, painting, run, panel, orientation, online, onSaveDesign, onOpenDesign }: {
  busy: boolean
  /** The tag is repainting and can't take a picture. */
  painting: boolean
  run: Run
  /** The tag's screen (the last one's, with none connected), and which way up. */
  panel: Panel
  orientation: Orientation
  /** The colour test can go on the tag: the owner's link is up, or run()
   *  brings it back first. */
  online: boolean
  /** Design files, handled by the editor. Call from the click. */
  onSaveDesign: () => void
  onOpenDesign: () => void
}) {
  /* The tag's own tools wait for the owner's link (run() can't bring back one
   * that was never there). */
  const locked = online ? null : 'Connect and unlock the tag first.'
  return (
    /* Each column its own stack, so a short card never leaves a hole beside a
     * tall one. */
    <div className="grid gap-6 lg:grid-cols-2 lg:items-start">
      <ColourTest run={run} panel={panel} orientation={orientation} busy={busy} painting={painting} locked={locked} />
      <div className="flex min-w-0 flex-col gap-6">
        <LedCard run={run} locked={locked} />
        <NfcCard run={run} locked={locked} />
      </div>
      <div className="flex min-w-0 flex-col gap-6">
        <DesignFiles onSave={onSaveDesign} onOpen={onOpenDesign} />
        {TIPS_ENABLED && <EditorTips />}
      </div>
    </div>
  )
}

/** The colour test: a rainbow dithered to the four inks and sent straight to
 *  the panel. Nothing is saved: the slots stay as they are. */
function ColourTest({ run, panel, orientation, busy, painting, locked }: {
  run: Run; panel: Panel; orientation: Orientation; busy: boolean; painting: boolean
  /** Why it can't be sent right now, or null. */
  locked: string | null
}) {
  const [mode, setMode] = useState<number>(DITHER_MODES[0].mode)
  const [palette, setPalette] = useState<PaletteKey>(DEFAULT_ADJUST.palette)
  const [view, setView] = useState<'full' | 'compare' | 'tag'>('compare')
  /** Where the wipe is, % from the left: full colour left of it, the tag right. */
  const [split, setSplit] = useState(50)
  const { width, height } = displaySize(orientation, panel)
  const rgb = useMemo(() => testPattern({ width, height }), [width, height])
  const done = useMemo(
    () => process(rgb, { ...DEFAULT_ADJUST, mode, palette }, orientation, panel),
    [rgb, mode, palette, orientation, panel],
  )
  const canvas = useRef<HTMLCanvasElement>(null)
  const full = useRef<HTMLCanvasElement>(null)
  useEffect(() => { if (canvas.current) paintPreview(canvas.current, done.dithered) }, [done])
  useEffect(() => {
    const c = full.current
    if (!c) return
    c.width = rgb.width; c.height = rgb.height
    c.getContext('2d')!.putImageData(rgb, 0, 0)
  }, [rgb])
  const tag = view !== 'full', rgbShown = view !== 'tag'
  /* The wipe follows the pointer anywhere on the picture (a range input alone
   * only drags from its thumb on iPhone), and the keyboard through the range
   * input, which stays for screen readers. */
  const wipe = useRef<HTMLDivElement>(null)
  const wipeTo = (clientX: number) => {
    const r = wipe.current?.getBoundingClientRect()
    if (r && r.width) setSplit(Math.max(0, Math.min(100, ((clientX - r.left) / r.width) * 100)))
  }
  const onWipeKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const step = e.shiftKey ? 1 : 5
    const to = { ArrowLeft: split - step, ArrowDown: split - step, ArrowRight: split + step, ArrowUp: split + step, Home: 0, End: 100 }[e.key]
    if (to === undefined) return
    e.preventDefault()
    setSplit(Math.max(0, Math.min(100, to)))
  }
  const tall = height > width
  const why = locked ?? (painting ? 'The tag is repainting.' : null)

  return (
    <Card eyebrow="Display" title="Colour test" icon={faPalette} className="lg:col-span-2">
      <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,17rem)] md:items-start">
        <div className="space-y-3">
          <div className="grid place-items-center rounded-block border border-line bg-paper p-3">
            <div ref={wipe}
                 className={cx('group/wipe relative w-full overflow-hidden border-2 border-ink', view === 'compare' && 'cursor-ew-resize')}
                 style={{ aspectRatio: `${width} / ${height}`, maxWidth: `${Math.round((320 * width) / height)}px`,
                   touchAction: view === 'compare' ? 'pan-y' : undefined }}
                 onPointerDown={(e) => {
                   if (view !== 'compare') return
                   try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* not an active pointer */ }
                   wipeTo(e.clientX)
                 }}
                 onPointerMove={(e) => { if (view === 'compare' && e.currentTarget.hasPointerCapture(e.pointerId)) wipeTo(e.clientX) }}>
              <canvas ref={full} hidden={!rgbShown} aria-label="The colour test in full colour"
                      className="absolute inset-0 h-full w-full [image-rendering:pixelated]" />
              <canvas ref={canvas} hidden={!tag} aria-label="The colour test as the tag will show it"
                      className="absolute inset-0 h-full w-full [image-rendering:pixelated]"
                      style={view === 'compare' ? { clipPath: `inset(0 0 0 ${split}%)` } : undefined} />
              {view === 'compare' && (
                <>
                  <input type="range" min={0} max={100} step={1} value={Math.round(split)}
                         onChange={(e) => setSplit(Number(e.target.value))} onKeyDown={onWipeKey}
                         aria-label="Wipe between full colour and the tag's four inks" aria-valuetext={`${Math.round(split)}% full colour`}
                         className="sr-only" />
                  <div aria-hidden className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-ink" style={{ left: `${split}%` }}>
                    <span className="absolute left-1/2 top-1/2 grid h-7 w-7 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-[2px] border-2 border-paper bg-ink text-paper shadow-hard group-has-[input:focus-visible]/wipe:outline-2 group-has-[input:focus-visible]/wipe:outline-offset-2 group-has-[input:focus-visible]/wipe:outline-accent">
                      <Icon icon={faArrowsLeftRight} className="text-[11px]" />
                    </span>
                  </div>
                  <span aria-hidden className="pointer-events-none absolute left-1.5 top-1.5 bg-ink/80 px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-paper">Full colour</span>
                  {/* On a tall screen both labels don't fit across the top. */}
                  <span aria-hidden className={cx('pointer-events-none absolute right-1.5 bg-ink/80 px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-paper',
                    tall ? 'bottom-1.5' : 'top-1.5')}>On the tag</span>
                </>
              )}
            </div>
          </div>
          <Segmented size="sm" value={view} onChange={setView}
                     options={[{ value: 'full', label: 'Full colour' }, { value: 'compare', label: 'Compare' }, { value: 'tag', label: 'On the tag' }]} />
        </div>
        <div className="space-y-4">
          <Hint className="!mt-0">Drag across the picture to compare full colour with the tag's four inks.</Hint>
          <Hint><b>Show on the tag</b> doesn't save it: your slots stay as they are.</Hint>
          <Field label="Dithering">
            <Select value={mode} onChange={(e) => setMode(Number(e.target.value))}>
              {DITHER_MODES.map((m) => <option key={m.key} value={m.mode}>{m.label}</option>)}
            </Select>
          </Field>
          <Field label="Colours">
            <Select value={palette} onChange={(e) => setPalette(e.target.value as PaletteKey)}>
              {Object.entries(PALETTES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </Select>
          </Field>
          <Button variant="primary" block icon={faPaperPlane} disabled={busy || why !== null}
                  onClick={() => void run('Sent — the tag is showing the colour test', async () => { await link.pushFrame(done.frame) })}>
            Show on the tag
          </Button>
          {why && <p className="text-[12px] text-muted">{why}</p>}
        </div>
      </div>
    </Card>
  )
}

/** Save what's in the editor to a file, or open one into it. */
function DesignFiles({ onSave, onOpen }: { onSave: () => void; onOpen: () => void }) {
  return (
    <Card title="Design files" icon={faFileLines}>
      {/* Text and buttons side by side when the card is the page's width (a
       * tablet); stacked in its column on a wide screen. */}
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between lg:flex-col lg:items-start">
        <Hint className="!mt-0 max-w-prose">
          Save the editor's design as a <b>.birb</b> file to keep editing later or elsewhere. Nothing is sent to the tag.
        </Hint>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button icon={faFileArrowDown} onClick={onSave}>Save the current design</Button>
          <Button icon={faFolderOpen} onClick={onOpen}>Open a design</Button>
        </div>
      </div>
    </Card>
  )
}

/** The editor's tips, on or off: the tip's own × turns them off, and this is where they come back. */
function EditorTips() {
  const [on, setOn] = useTips()
  return (
    <Card title="Tips" icon={faLightbulb}>
      <Switch checked={on} onChange={setOn} label="Show tips while designing"
              hint="What a tap or a drag on the picture does, at the bottom right." />
    </Card>
  )
}
