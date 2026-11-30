import { useCallback, useEffect, useId, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MutableRefObject, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  faAlignCenter, faAlignLeft, faAlignRight, faArrowDown, faArrowPointer, faArrowRightArrowLeft, faArrowUp, faCheck, faClock,
  faClockRotateLeft, faCloudArrowUp, faCompress, faCrosshairs, faExpand, faFileArrowDown, faFileImage, faFileLines, faFloppyDisk,
  faFolderOpen, faFont, faImage, faImages, faLayerGroup, faLink, faPaperPlane, faPen, faPlus, faQrcode, faRotate, faRotateLeft, faRotateRight,
  faSlash, faSliders, faSquare as faSquareSolid, faSwatchbook, faTrashCan, faTriangleExclamation, faXmark,
} from '@fortawesome/free-solid-svg-icons'
import { faCircle, faLightbulb, faSquare } from '@fortawesome/free-regular-svg-icons'
/* One module, not the package's index: only the editor has it, and an icon from the index
 * goes into the chunk every page loads first (lib/passicons.ts). */
import { faIcons } from '@fortawesome/free-solid-svg-icons/faIcons'
import { link } from '../lib/transport.ts'
import type { Msd } from '../lib/protocol.ts'
import { DEFAULT_PANEL, displaySize, orientationLabel, packPanelNative, panelByKey, sameView, shapeOf, type Orientation, type Panel, type Size } from '../lib/panel.ts'
import {
  DEFAULT_ADJUST, DITHER_MODES, LOOK_PROFILES, MAX_IMAGE_SIDE, PALETTES, alphaMask, coverOf, decodeFile, dither, encodeImage, profileOf,
  inkMap, keyedBitmap, type Adjust, type ImageBlend, type PaletteKey,
} from '../lib/image.ts'
import {
  FONTS, ICON_SIZE, INK_CSS, MAX_ICONS, MAX_QR, OUTLINE_W, QR_DARK, QR_DEFAULTS, QR_LEVELS, QR_LIGHT, QR_MARGIN, QR_MAX_BYTES,
  boxRect, boxSize, canMoveRow, canvasMeasure, centreShift, changeIcon, changeQr, clearSpot, coverTouches, drawStroke, dropRow, fitIcon, fitQr, fitTextBox, fontCss, fontFor, fontGrid,
  iconBox, iconInkRect, iconRect, inStackOrder, isDefaultStack, isLive, keepTextOn, layerIds, layerRows, mmPerPx, moveRow, newIcon, newQr, newTextBox, overlaps, placeQr, qrCovers, qrMaxVersion,
  orderWithout, qrProblem, qrRect, shiftDesign, stackFromFile, stackOf, stackToFile, stampRuns, stampStack, strokeBounds, strokeLayerFor, strokeLayerId, utf8Length,
  type IconDrawing, type IconItem, type InkName, type LayerKind, type LayerRef, type QrEcc, type QrItem, type Rect, type StampCache, type Stroke, type TextBox, type Tool,
} from '../lib/compose.ts'
import { ICON_SET_LABELS, iconKey } from '../lib/icons.ts'
import { bootUrl } from '../lib/bootscreen.ts'
import { TOKENS, compileTemplate, encodeLayout, liveMaxWidth, readingsFromMsd, renderLive, rotOf } from '../lib/live.ts'
import {
  DESIGN_EXT, DesignFileError, MAX_DESIGN_FILE_BYTES, MAX_IMAGES, MAX_PHOTO_BYTES, NewerDesignError, PORTABLE_PHOTO_TYPES, designFileBytes, designFileName, imagesLost,
  baseName, encodeDesign, encodeDraft, parseDesign, type DesignDoc, type DesignImage, type DesignRender, type DraftImage, type RenderImage,
} from '../lib/designfile.ts'
import { stripImageMetadata } from '../lib/imagemeta.ts'
import {
  COLOR_SCALE, NO_DITHER, SAMPLE_READINGS, backdropOf, colorPng, coversOf, liveBoxFor, lookOf, overBackground, paintTag, phoneClock, photosOf, renderScene,
  tagPng, type Scene,
} from '../lib/render.ts'
import { chooseSaveFile, type SaveTarget } from '../lib/files.ts'
import { clearDraft, keepDraftImage, loadDraft, markDraftStale, saveDraft, type KeptDraft } from '../lib/draft.ts'
import { dropDesign } from '../lib/slotdesign.ts'
import { plainQrs, readTemplate, templateImageName } from '../lib/mytemplates.ts'
import { UNDO_STEPS, countedPictures, trimPast } from '../lib/history.ts'
import { layoutTemplate, type Template } from '../lib/templates.ts'
import { photoFile } from '../lib/photoslot.ts'
import {
  PHOTO_IDENTITY, ZOOM_MAX, ZOOM_MIN, carryFrame, circleFrame, clampFramed, clampTransform, fillZoom, fitZoom, frameFit, frameSides, framedZoomMin, imageAtPoint, inFrame,
  normalizeDeg, photoHit, photoHitOpaque, photoRect, pinch, resizeFrame, startFrame, zoomAbout, type AlphaMask, type PhotoFrame, type PhotoTransform,
} from '../lib/photofit.ts'
import type { Run, Say } from '../types.ts'
import { usePref } from '../hooks/usePref.ts'
import { NARROW, useMedia } from '../hooks/useMedia.ts'
import { useBarsHidden } from '../hooks/useBarsHidden.ts'
import { bringIn, scrollToId, showTop } from '../lib/scroll.ts'
import { TagFrame } from '../components/TagFrame.tsx'
import { FontSelect } from '../components/FontSelect.tsx'
import { LayerList, type LayerRow } from '../components/LayerList.tsx'
import { TemplatePicker } from '../components/TemplatePicker.tsx'
import { IconPicker, IconShape } from '../components/IconPicker.tsx'
import { TipBubble } from '../components/Tips.tsx'
import { TIPS_ENABLED, useTips } from '../hooks/useTips.ts'
import {
  Badge, Button, Card, ConfirmButton, Disclosure, Field, Hint, Input, Segmented, Select, Slider, Swatches, Textarea, cx,
} from '../components/ui.tsx'
import { Icon, type IconDefinition } from '../components/icons.tsx'

/** What Create hands the rest of the app. */
export interface Design {
  frame: Uint8Array
  /** Encoded live layout (lib/live.ts), or null when nothing on it is live. */
  live: Uint8Array | null
  /** The preview as a PNG, for thumbnails. */
  preview: () => string
  /** Why the live layout can't be sent (then `live` is null and saving must not
   *  quietly store the picture without its text). */
  liveError: string | null
  /** A note for when it's saved, e.g. values frozen in. */
  note: string | null
}

/** What became of an image on its way into a design file; `smaller` wins when there's both. */
type ImagesChanged = 'smaller' | 'converted' | null

/** Design files, for the Tools tab: both must be called from a click. */
export interface DesignIO {
  save: () => void
  open: () => void
  /** The design as a slot keeps it (lib/slotdesign.ts), and whether its images
   *  had to go in changed: null if it can't be made, or doesn't fit. */
  text: () => Promise<{ text: string; changed: ImagesChanged } | null>
}

/** A slot on a tag: `tag` as lib/slotdesign.ts keeps it, not a session's id. */
export interface SlotRef { tag: string; slot: number }
/** A kept design on its way to the editor: Edit design, in Slots. */
export interface SlotDesign { text: string; from: SlotRef }

export interface TagCaps {
  /** The tag's INFO has been read, so `live` is known rather than assumed. */
  known: boolean
  /** Firmware draws live text and keeps a clock (gallery INFO rev >= 2). */
  live: boolean
  clockSet: boolean
  deviceName: string | null
}

const inkOpt = <K extends InkName>(k: K) => ({ value: k, color: INK_CSS[k], label: k[0].toUpperCase() + k.slice(1) })
const INK_OPTS = (Object.keys(INK_CSS) as InkName[]).map(inkOpt)
/** A QR code's inks, named for what they colour (the swatches only say it by colour). */
const QR_DARK_OPTS = QR_DARK.map((k) => ({ ...inkOpt(k), label: `Dark modules: ${k}` }))
const QR_LIGHT_OPTS = QR_LIGHT.map((k) => ({ ...inkOpt(k), label: `Light modules: ${k}` }))
const NONE_SWATCH = 'repeating-conic-gradient(#d8d1c3 0 25%, #fbfaf6 0 50%) 50% / 10px 10px'
const FILL_OPTS = [{ value: 'none' as const, color: NONE_SWATCH, label: 'No fill' }, ...INK_OPTS]
const OUTLINE_OPTS = [{ value: 'none' as const, color: NONE_SWATCH, label: 'No outline' },
  ...INK_OPTS.map((o) => ({ ...o, label: `${o.label} outline` }))]
/** The tool bar, left to right. `name` is what the Tool card calls it. */
const TOOLS: { value: Tool; label: string; name: string; icon: IconDefinition }[] = [
  { value: 'move', label: 'Move', name: 'Move', icon: faArrowPointer },
  { value: 'pen', label: 'Pen', name: 'Pen', icon: faPen },
  { value: 'line', label: 'Line', name: 'Line', icon: faSlash },
  { value: 'rect', label: 'Box', name: 'Box', icon: faSquare },
  { value: 'fillRect', label: 'Solid', name: 'Filled box', icon: faSquareSolid },
  { value: 'ellipse', label: 'Oval', name: 'Oval', icon: faCircle },
  { value: 'text', label: 'Text', name: 'Text', icon: faFont },
]
/** The picture's keys, for the visible hint and for screen readers. */
const KEYS_HELP = 'Arrow keys move what is selected, or the bottom image when nothing is (with Shift, 10 px at a time). For an image, + and − zoom, [ and ] turn it, and 0 resets it. Delete removes what is selected; Esc lets go.'
/** A word on an empty tag's button: for a screen reader alone where the buttons have no room for it. */
const EMPTY_WORD = '@max-[6rem]:sr-only'
/** On a computer with a screen tall enough (34rem): stays in view under the header and the reconnect bar. */
const PINNED = 'lg:[@media(min-height:34rem)]:sticky lg:[@media(min-height:34rem)]:top-(--pane-top)'
const LIVE_PRESETS: { label: string; text: (unit: 'C' | 'F') => string }[] = [
  { label: 'Temperature', text: (u) => (u === 'F' ? '{tempF}°F' : '{tempC}°C') },
  { label: 'Battery (volts)', text: () => '{battV}V' },
  { label: 'Battery (%)', text: () => '{battPct}%' },
  { label: 'Time (24 h)', text: () => '{time24}' },
  { label: 'Time (12 h)', text: () => '{time12}' },
  { label: 'Day and date', text: () => '{weekday} {day} {monthName}' },
  { label: 'Date (numbers)', text: () => '{day}/{month}/{year}' },
]
const PERIODS = [
  { v: 0, label: 'Off' }, { v: 5, label: 'Every 5 min' }, { v: 15, label: 'Every 15 min' },
  { v: 30, label: 'Every 30 min' }, { v: 60, label: 'Every hour' }, { v: 180, label: 'Every 3 hours' },
  { v: 360, label: 'Every 6 hours' }, { v: 720, label: 'Every 12 hours' }, { v: 1440, label: 'Once a day' },
]
/** Token codes that need the tag's clock: TIME_24 .. YEAR (live-spec 3.2). */
const usesClockCodes = (text: string) => Array.from(compileTemplate(text).bytes).some((c) => c >= 0x05 && c <= 0x0b)

/** Portrait either way up on this panel: the screen is taller than wide (rot 0 is landscape on the 4.2"). */
const tall = (o: Orientation, p: Panel) => shapeOf(o, p) === 'portrait'
const isDesignFile = (f: File) => /\.(birb|json)$/i.test(f.name) || f.type === 'application/json'

/* ------------------------------------------------------------ images */
/** One image in the design. The list is bottom to top: each covers those before it. */
interface Layer {
  id: string
  /** What's drawn: `source`, or a copy of it its overlay made (shownAs). */
  bitmap: ImageBitmap
  /** The picture itself: what's saved, whatever the overlay. */
  source: ImageBitmap
  /** Where `bitmap` is see-through, so a tap there picks what's under it (null: nowhere). */
  mask: AlphaMask | null
  /** The file as chosen, so a design file can carry it unchanged (portable). */
  file: Blob
  name: string
  /** Where it sits: zoom, rotation, position (lib/photofit.ts). */
  t: PhotoTransform
  /** Its overlay. None: Normal. */
  blend?: ImageBlend
  /** The window it shows through. None: all of it shows. */
  frame?: PhotoFrame
  /** The screen `frame` and `t` are laid out for (framedOn); fitLayers takes them to another. */
  laidOn?: Size
  /** Still a template's placeholder. */
  blank?: true
}
type Picture = Omit<Layer, 'id' | 't' | 'blend' | 'frame' | 'laidOn' | 'blank'>
let layerCount = 0
/** Ids only need to tell this page's images apart. */
const newLayerId = () => `img${++layerCount}`
/** Where each image added after the first lands, in steps from the centre, so they don't stack exactly. */
const NUDGE = [0, 1, -1, 2, -2, 3, -3]
/** What a new QR code starts with, selected: the start of a link, for one to be pasted over or typed after. */
const QR_START = 'https://'
/** How close to a part of an image that shows a finger still picks it, display px. */
const HIT_SLOP = 3
/** How far a finger moves before a tap on an image becomes a drag, display px. */
const TAP_SLOP = 2

/** A design file carries an image as chosen when every browser opens its type and it isn't huge. */
const keepsAsChosen = (f: Blob) => f.size <= MAX_PHOTO_BYTES && PORTABLE_PHOTO_TYPES.includes(f.type)

const pictureOf = (bitmap: ImageBitmap, file: Blob, name: string): Picture => ({ bitmap, source: bitmap, mask: alphaMask(bitmap), file, name })

/** A picture under an overlay: what's drawn, and where that's see-through. */
async function shownAs(source: ImageBitmap, blend: ImageBlend | undefined): Promise<Pick<Layer, 'bitmap' | 'mask' | 'blend'>> {
  const bitmap = blend === 'white' ? await keyedBitmap(source) : source
  return { bitmap, mask: alphaMask(bitmap), blend }
}

/** A picture chosen or dropped, decoded. Bytes a design file will carry are copied now, as the file on
 *  disk may change before then; any other is redrawn when saving. */
async function readPicture(f: File): Promise<Picture> {
  const bitmap = await decodeFile(f)
  let file: Blob = f
  if (keepsAsChosen(f)) {
    try { file = new File([await f.arrayBuffer()], f.name, { type: f.type, lastModified: f.lastModified }) } catch { /* saving redraws it */ }
  }
  return pictureOf(bitmap, file, f.name || 'image')
}

/** How a design file carries an image, and why it isn't as chosen, if it isn't. */
interface Portable { image: Omit<DesignImage, 'fit'>; note: ImagesChanged }
/** Redrawing an image for a design file, gentlest first. A later step is only
 *  taken when the file would otherwise be too big to open again. */
const REDRAW = [
  { side: MAX_IMAGE_SIDE, quality: 0.92 },
  { side: MAX_IMAGE_SIDE, quality: 0.8 },
  { side: MAX_IMAGE_SIDE / 2, quality: 0.8 },
]

/** Step 0 (no `before`): as chosen where that works, else redrawn at the editor's size. A later step
 *  redraws it smaller, keeping whichever of that and `before` is smaller. */
async function portable(l: Layer, step: number, before?: Portable): Promise<Portable> {
  const redraw = async (): Promise<Omit<DesignImage, 'fit'>> => {
    const { type, bytes } = await encodeImage(l.source, REDRAW[step].side, REDRAW[step].quality)
    return { type, name: `${l.name.replace(/\.[^.]*$/, '') || 'image'}.${type === 'image/png' ? 'png' : 'jpg'}`, bytes }
  }
  if (before) {
    const now = await redraw()
    return now.bytes.length < before.image.bytes.length ? { image: now, note: 'smaller' } : before
  }
  if (keepsAsChosen(l.file)) {
    // Without where it was taken and the rest (lib/imagemeta.ts); one it can't read is redrawn.
    try {
      const bytes = stripImageMetadata(new Uint8Array(await l.file.arrayBuffer()), l.file.type)
      if (bytes) return { image: { type: l.file.type, name: l.name, bytes: bytes as Uint8Array<ArrayBuffer> }, note: null }  // a new buffer
    } catch { /* moved or changed: redraw it from memory */ }
  }
  const tooBig = l.file.size > MAX_PHOTO_BYTES && PORTABLE_PHOTO_TYPES.includes(l.file.type)
  return { image: await redraw(), note: tooBig ? 'smaller' : 'converted' }
}

/**
 * The design as a design file's text, with notes on any image not saved as
 * chosen. Images too big for the file are redrawn smaller, one at a time (a
 * phone can't hold several), until it fits; `fits` is false if even that
 * fails. `render` is dropped before any image is made smaller.
 */
async function designText(d: Omit<DesignDoc, 'images'>, layers: Layer[]): Promise<{ text: string; fits: boolean; notes: string[]; changed: ImagesChanged }> {
  const at = new Date()
  let before: Portable[] = []
  for (let step = 0; step < REDRAW.length; step++) {
    const done: Portable[] = []
    for (const [i, l] of layers.entries()) done.push(await portable(l, step, before[i]))
    const doc: DesignDoc = { ...d, images: done.map((p, i) => ({ ...p.image, fit: layers[i].t, blend: layers[i].blend, frame: layers[i].frame, blank: layers[i].blank })) }
    const changed = done.some((p) => p.note === 'smaller') ? 'smaller' : done.some((p) => p.note === 'converted') ? 'converted' : null
    if (designFileBytes(doc, at) <= MAX_DESIGN_FILE_BYTES) return { text: encodeDesign(doc, at), fits: true, notes: savingNotes(done), changed }
    if (doc.render) {
      const bare: DesignDoc = { ...doc, render: null }
      if (designFileBytes(bare, at) <= MAX_DESIGN_FILE_BYTES) {
        return { text: encodeDesign(bare, at), fits: true, notes: [...savingNotes(done), 'It was saved without its pictures of the design, to fit in one file.'], changed }
      }
    }
    if (!layers.length) break                 // too big without any image: redrawing can't help
    before = done
  }
  return { text: '', fits: false, notes: [], changed: null }
}

function savingNotes(done: Portable[]): string[] {
  const was = (n: number) => (n > 1 ? `${n} images were` : done.length > 1 ? 'An image was' : 'The image was')
  const smaller = done.filter((p) => p.note === 'smaller').length
  const converted = done.filter((p) => p.note === 'converted').length
  return [
    ...(smaller ? [`${was(smaller)} saved smaller, to keep the file easy to share.`] : []),
    ...(converted ? [`${was(converted)} converted, so any browser can open ${converted > 1 ? 'them' : 'it'}.`] : []),
  ]
}

/** How the draft keeps an image (lib/draft.ts): step 0 of `portable`, under a key of its own, worked
 *  out once per file. */
const draftImages = new WeakMap<Blob, { key: string; type: string }>()
const newDraftKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

/** A small picture of an image for the Layers list, drawn from the bitmap. */
function Thumb({ bitmap }: { bitmap: ImageBitmap }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current
    if (!c) return
    const n = 56                                  // 28 CSS px, sharp on a phone's screen
    c.width = n; c.height = n
    const ctx = c.getContext('2d')!
    ctx.imageSmoothingQuality = 'high'
    const k = Math.min(n / bitmap.width, n / bitmap.height), w = bitmap.width * k, h = bitmap.height * k
    ctx.drawImage(bitmap, (n - w) / 2, (n - h) / 2, w, h)
  }, [bitmap])
  return <canvas ref={ref} aria-hidden className="h-7 w-7 shrink-0 rounded-[2px] border border-line" style={{ background: NONE_SWATCH }} />
}

function copyPicture(to: HTMLCanvasElement | null, from: HTMLCanvasElement | null) {
  if (!to || !from?.width) return
  to.width = from.width; to.height = from.height
  to.getContext('2d')!.drawImage(from, 0, 0)
}

/** The design as Undo goes back through it: everything a tap or drag changes on the picture. */
interface Edit { layers: Layer[]; bg: InkName; strokes: Stroke[]; boxes: TextBox[]; qrs: QrItem[]; icons: IconItem[]; order: LayerRef[] | null; adjust: Adjust }
interface History {
  /** Older steps, oldest first. */
  past: Edit[]
  /** The design as it last settled: Undo goes back here first if it has changed since. */
  base: Edit
}
/** A new editor, Start fresh and Clear. One set of values, so an untouched editor has nothing to undo. */
const START: Edit = { layers: [], bg: 'white', strokes: [], boxes: [], qrs: [], icons: [], order: null, adjust: { ...DEFAULT_ADJUST, mode: NO_DITHER } }
const sameEdit = (a: Edit, b: Edit) =>
  a.layers === b.layers && a.bg === b.bg && a.strokes === b.strokes && a.boxes === b.boxes && a.qrs === b.qrs && a.icons === b.icons
  && a.order === b.order && a.adjust === b.adjust
/** Changes this close together (typing, a slider being dragged, a scroll-zoom) are one step to undo, ms. */
const SETTLE_MS = 500
/** How long App shows a toast that went well. */
const TOAST_MS = 4000

/** A layer's decoded pictures: one, or the picture and the copy that's drawn. */
const bitmapsOf = (l: Layer) => [l.bitmap, l.source]
const picturesOf = (e: Edit) => e.layers.flatMap(bitmapsOf)
/** The steps to keep as `now` takes over from what settled. What Clear or a template put away (`away`) is one Undo has promised. */
const pastBefore = (now: Edit, h: History, away: readonly { edit: Edit }[]) =>
  trimPast([...h.past, h.base], now, (e) => countedPictures(e.layers), (e) => away.some((c) => sameEdit(c.edit, e)))

/** Everything in the editor, for Undo after opening a file. */
interface Snapshot {
  /** The orientation before, and whether opening the file changed it. */
  orientation: Orientation; turned: boolean
  layers: Layer[]; bg: InkName; strokes: Stroke[]; boxes: TextBox[]; qrs: QrItem[]; icons: IconItem[]; order: LayerRef[] | null; adjust: Adjust; name: string; periodMin: string
  history: History
}
/** What opening a file put in the editor: any change to these ends its Undo. */
type Opened = Edit
/** What to call a design opened: a slot's may have no name of its own, and this one isn't for keeping. */
const openedName = (doc: DesignDoc, from: SlotRef | null) => doc.name || (from ? `Slot ${from.slot + 1}` : '')
/** The draft kept across a reload is dated this, always: the same design then
 *  gives the same text, so an unchanged one isn't written again. */
const DRAFT_TIME = new Date(0)

/** Keep some of every box on a W x H panel (keepTextOn); the same array when none moved, so nothing downstream sees an edit. */
function fitBoxes(bs: TextBox[], W: number, H: number, maxW: number): TextBox[] {
  const next = bs.map((b) => fitTextBox(b, W, H, maxW))
  return next.some((b, i) => b !== bs[i]) ? next : bs
}
/** Keep every QR code whole on a W x H panel (fitQr), at the module size chosen; the same array when none moved. */
function fitQrs(qs: QrItem[], W: number, H: number): QrItem[] {
  const next = qs.map((q) => fitQr(q, W, H))
  return next.some((q, i) => q !== qs[i]) ? next : qs
}
/** Keep some of every icon on a W x H panel, as text is (fitIcon); the same array when none moved. */
function fitIcons(is: IconItem[], W: number, H: number): IconItem[] {
  const next = is.map((it) => fitIcon(it, W, H))
  return next.some((it, i) => it !== is[i]) ? next : is
}
/** A frame as a layer holds it: with the screen it's on. */
const framedOn = (frame: PhotoFrame, screen: Size) => ({ frame, laidOn: screen })
const sameFit = (a: PhotoTransform, b: PhotoTransform) => a.x === b.x && a.y === b.y && a.zoom === b.zoom && a.rotate === b.rotate
const sameFrame = (a: PhotoFrame, b: PhotoFrame) => a.round === b.round && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h
/** Where it may go: some of it on the screen, or in its frame. */
const fitTo = (l: Layer, t: PhotoTransform, W: number, H: number) => (l.frame
  ? clampFramed(t, l.frame, l.bitmap.width, l.bitmap.height, W, H) : clampTransform(t, l.bitmap.width, l.bitmap.height, W, H))
/** Keep some of every image on a W x H panel, framed ones laid out for it (the same way up, a frame
 *  keeps its place about the middle; turned, it's only kept on); the same array when none moved. */
function fitLayers(ls: Layer[], W: number, H: number): Layer[] {
  const to = { width: W, height: H }
  const next = ls.map((l) => {
    if (!l.frame) {
      const t = fitTo(l, l.t, W, H)
      return sameFit(t, l.t) ? l : { ...l, t }
    }
    const was = l.frame, from = l.laidOn ?? to
    const { dx, dy } = (from.height > from.width) === (H > W) ? centreShift(from, to) : { dx: 0, dy: 0 }
    const { t, frame } = carryFrame(l.t, was, l.bitmap.width, l.bitmap.height, from, to, dx, dy)
    const same = from.width === W && from.height === H && sameFit(t, l.t) && sameFrame(frame, was)
    return same ? l : { ...l, t, ...framedOn(frame, to) }
  })
  return next.some((l, i) => l !== ls[i]) ? next : ls
}

export function CreatePane({
  busy, painting, run, runLocal, say, onReady, panel, orientation, onSaveToSlot, onSyncClock, caps, ioRef, onOpened, onSetOrientation,
  online, epoch, tagId, gated, reconnectBar, slotDesign, onSlotDesignTaken, templatesHost, templatesShown, onShowTemplates,
}: {
  busy: boolean
  painting: boolean
  /** For what goes to the tag: brings a dropped link back first. */
  run: Run
  /** For what stays in this browser (design files): never touches the link. */
  runLocal: Run
  say: Say
  /** The owner's link is up: the tag's readings are read then, once per link (`epoch`). */
  online: boolean
  epoch: number
  /** The tag this page works with (its device id): its readings show only for it. */
  tagId: string | null
  /** That tag wants its PIN typed: nothing read from it shows, and nothing is
   *  sent to it, until then. The design itself stays. */
  gated: boolean
  /** App's reconnect bar shows, at the top: the small picture stays away (the bar needs the room). */
  reconnectBar?: boolean
  /** Filled in with save/open for design files, so Tools can offer them. */
  ioRef?: MutableRefObject<DesignIO | null>
  /** A slot's design to open: a prop, as this pane may still be loading when it's asked for. */
  slotDesign?: SlotDesign | null
  onSlotDesignTaken?: () => void
  /** A design file was chosen and read, or a template is going in: show the editor. */
  onOpened?: () => void
  /** The Templates tab's element, where the editor's Templates go by a portal; null until it's there. */
  templatesHost?: HTMLElement | null
  templatesShown?: boolean
  /** Show it: the empty tag's Templates button. */
  onShowTemplates?: () => void
  /** Change which way up the tag is (a file made for the other shape). */
  onSetOrientation?: (o: Orientation) => void
  /** The design as it is now: handed up once it settles, not on every drag frame. */
  onReady: (d: Design) => void
  /** The tag's screen (the last tag's, with none connected): the design is made
   *  at its size. */
  panel: Panel
  orientation: Orientation
  /** Save to slot: `from`, the slot this design was opened from. */
  onSaveToSlot: (from: SlotRef | null) => void
  onSyncClock: () => void
  caps: TagCaps
}) {
  const { width: DW, height: DH } = displaySize(orientation, panel)
  /** The widest live box this tag takes: 400 on the 4.2", else 360. */
  const liveW = liveMaxWidth(panel)
  /** The biggest QR code that still scans on this screen (compose.ts qrMaxVersion). */
  const qrMax = qrMaxVersion(Math.min(DW, DH))
  /** The screen now, for a design going in over a wait (applyDoc). */
  const panelNow = useRef(panel)
  useEffect(() => { panelNow.current = panel }, [panel])
  const [adjust, setAdjust] = useState<Adjust>(START.adjust)
  /** Each new design (an opened file, Undo, Start fresh) takes a number:
   *  images still decoding for an older one are dropped. */
  const docGen = useRef(0)
  /** A design being put in the editor (an opened file, the kept draft): the
   *  picture waits for it, and images added meanwhile wait until it's in. */
  const [applying, setApplying] = useState(false)
  const opening = useRef<Promise<unknown> | null>(null)
  /** The design file this came from, or was last saved as. */
  const [designName, setDesignName] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  /** A file made for the other shape of screen, waiting for a choice. `mine`: it's one of My templates. */
  const [pending, setPending] = useState<{ doc: DesignDoc; warnings: string[]; from: SlotRef | null; mine: boolean } | null>(null)
  /** Just opened: its name, what was left out, and how to go back. */
  const [opened, setOpened] = useState<{ name: string; warnings: string[]; undo: Snapshot; after: Opened } | null>(null)
  /** The slot this design was opened from, until something else replaces it: Save to slot goes back to it. */
  const [fromSlot, setFromSlot] = useState<SlotRef | null>(null)
  /** An open under way: what its Undo will go back to, so those pictures stay, and the slot or template it's from. */
  const going = useRef<{ undo: Snapshot; from: SlotRef | null; mine: boolean } | null>(null)
  const saving = useRef(false)
  const [dragging, setDragging] = useState(false)
  const keysHelp = useId()
  const lookLabel = useId()
  const qrErrId = useId()
  const exportId = useId()
  const fontLabel = useId()

  /* images */
  const [layers, setLayersState] = useState<Layer[]>(START.layers)
  /** The latest, ahead of the state while a finger drags one (the state follows once a frame). */
  const liveLayers = useRef<Layer[]>(START.layers)
  /** Every picture taken in and not yet closed: one is closed once nothing
   *  can bring it back (sweep, below), as a decoded picture is big. */
  const held = useRef(new Set<ImageBitmap>())
  const commitLayers = useCallback((ls: Layer[]) => {
    for (const b of ls.flatMap(bitmapsOf)) held.current.add(b)
    liveLayers.current = ls
    setLayersState(ls)
  }, [])
  const updateLayers = (f: (ls: Layer[]) => Layer[]) => commitLayers(f(liveLayers.current))
  const hasImages = layers.length > 0
  const addInput = useRef<HTMLInputElement>(null)
  const replaceInput = useRef<HTMLInputElement>(null)
  /** The image Replace was pressed for, while its file chooser is open. */
  const replacing = useRef<string | null>(null)
  /** The latest overlay asked for: one still being made when another's asked for goes. */
  const blendAsked = useRef(0)
  /** The latest template asked for, likewise. */
  const templateAsked = useRef(0)
  /** Bumps when the PIN goes or the tag changes: one of My templates on its way goes no further. */
  const pinGone = useRef(0)
  /** How many docGen's bumps were a template with a photo slot going in: a picture on its way isn't overtaken by those, it fills the slot. */
  const slotsPut = useRef(0)
  /** A frame being resized, from where the slider started, so up and back is back where it was. */
  const sizing = useRef<{ id: string; from: PhotoFrame; to: PhotoFrame } | null>(null)
  /** This render's, for after a wait (set below). */
  const latest = useRef<{ settle: () => void; putAway: () => void; putTemplate: (t: Template, pic: Picture | null) => void }>({ settle: () => {}, putAway: () => {}, putTemplate: () => {} })
  /** Drag moves: a frame and its picture together, rather than the picture in it. Editor state only. */
  const [dragsFrame, setDragsFrame] = useState(false)

  /* drawing */
  const [bg, setBg] = useState<InkName>(START.bg)
  const [strokes, setStrokes] = useState<Stroke[]>(START.strokes)
  const [tool, setTool] = useState<Tool>('move')
  const [ink, setInk] = useState<InkName>('black')
  const [penW, setPenW] = useState(6)

  /* text boxes */
  const [boxes, setBoxes] = useState<TextBox[]>(START.boxes)
  /** Put the cursor in the selected box's text (just added). */
  const [focusText, setFocusText] = useState(false)
  const textArea = useRef<HTMLTextAreaElement>(null)
  /** Bumps when a web font finishes loading, so text drawn in a fallback redraws. */
  const [fontEpoch, setFontEpoch] = useState(0)
  /** Change a text box, kept on the screen (fitTextBox) in the same Undo step: a smaller text, scale or
   *  outline could otherwise leave it off an edge, out of reach. */
  const patchBox = useCallback((id: string, p: Partial<TextBox>) =>
    setBoxes((bs) => bs.map((b) => (b.id === id ? fitTextBox({ ...b, ...p }, DW, DH, liveW) : b))), [DW, DH, liveW])

  /* QR codes */
  const [qrs, setQrs] = useState<QrItem[]>(START.qrs)
  /** Change a QR code, kept whole on the screen, about its centre (changeQr). Its module size stays as
   *  chosen, only drawn smaller while it doesn't fit (placeQr). The same list when nothing changed, so a
   *  nudge against the edge isn't a step to undo. */
  const patchQr = useCallback((id: string, p: Partial<QrItem>) => setQrs((qs) => {
    const i = qs.findIndex((q) => q.id === id)
    if (i < 0) return qs
    const next = changeQr(qs[i], p, DW, DH)
    return (Object.keys(next) as (keyof QrItem)[]).every((k) => next[k] === qs[i][k]) ? qs : qs.map((q, j) => (j === i ? next : q))
  }), [DW, DH])
  /** Text or a level that makes no code (too long, say): shown in the settings with why, while the code
   *  keeps the last one that did. Only while the code is still `from`, so Undo doesn't bring back stale typing. */
  const [qrTyped, setQrTyped] = useState<{ id: string; text: string; ecc: QrEcc; from: string } | null>(null)

  /* icons */
  const [icons, setIcons] = useState<IconItem[]>(START.icons)
  /** Change an icon, kept on the screen, sized about its centre (changeIcon); the same list when nothing changed. */
  const patchIcon = useCallback((id: string, p: Partial<IconItem>) => setIcons((is) => {
    const i = is.findIndex((it) => it.id === id)
    if (i < 0) return is
    const next = changeIcon(is[i], p, DW, DH)
    return (Object.keys(next) as (keyof IconItem)[]).every((k) => next[k] === is[i][k]) ? is : is.map((it, j) => (j === i ? next : it))
  }), [DW, DH])
  /** One column (a phone or a narrow window), else the editor's three: lists left, picture, settings right. */
  const narrow = useMedia(NARROW)
  /** A short screen (a phone on its side): an icon picker brings itself into view, not the row over it. */
  const shortScreen = useMedia('(max-height: 27.5rem)')
  /** The icon picker is open, to add one: under the Add buttons in one column ('inline'), or over the
   *  settings `over` on a computer ('side'). */
  const [adding, setAdding] = useState<{ spot: 'inline' | 'side'; over: string } | null>(null)
  /** The selected icon's picker is open, to change it: the icon's id. It closes with a new selection. */
  const [changing, setChanging] = useState<string | null>(null)

  /* layers */
  /** How the lists above interleave, bottom to top; null: the usual order (lib/compose.ts stackOf). */
  const [order, setOrder] = useState<LayerRef[] | null>(START.order)
  const ids = useMemo(() => layerIds({ images: layers, strokes, qrs, boxes, icons }), [layers, strokes, qrs, boxes, icons])
  const stack = useMemo(() => stackOf(order, ids), [order, ids])
  const { rows, pinned } = useMemo(() => layerRows(stack, (id) => boxes.some((b) => b.id === id && isLive(b))), [stack, boxes])
  /** Something's being taken out: one layer, or all of a kind. The rest stay where they are. */
  const unstack = (kind: LayerKind, id?: string) => setOrder((o) => o && orderWithout(stack, (r) => r.kind === kind && (id === undefined || r.id === id)))

  /* selection */
  /** What's selected: one text box, image, QR code, icon or drawing layer, never more. */
  const [picked, setPicked] = useState<{ kind: LayerKind; id: string } | null>(null)
  const selId = picked?.kind === 'text' ? picked.id : null
  const sel = boxes.find((b) => b.id === selId) ?? null
  const selImg = picked?.kind === 'image' ? layers.find((l) => l.id === picked.id) ?? null : null
  const selQr = picked?.kind === 'qr' ? qrs.find((q) => q.id === picked.id) ?? null : null
  const selIcon = picked?.kind === 'icon' ? icons.find((it) => it.id === picked.id) ?? null : null
  /** The drawing layer selected: new lines go on it, whichever tool draws them. */
  const selDraw = picked?.kind === 'drawing' && ids.drawing.includes(picked.id) ? picked.id : null
  /** Drags and arrow keys move the selected image's frame. */
  const framing = dragsFrame && !!selImg?.frame
  // A new selection: not moving a frame, no icon picker open.
  useEffect(() => { setDragsFrame(false); setChanging(null) }, [picked?.kind, picked?.id])
  const settingsBox = useRef<HTMLDivElement>(null)
  /** The small copy of the picture a phone shows once the picture is scrolled away. */
  const mini = useRef<HTMLCanvasElement | null>(null)
  /** Bumps when something is picked from the layers (or added), whose settings then come into view. */
  const [reveal, setReveal] = useState(0)
  /** Bumps when a phone should bring up Add photo, which is further down than the picture. */
  const [askPhoto, setAskPhoto] = useState(0)
  /** Bumps when a phone should bring up what's said of a design just opened, which is above the picture. */
  const [askOpened, setAskOpened] = useState(0)
  /** Bumps when a phone should bring up the picture, once the editor shows (a template just in). */
  const [askFrame, setAskFrame] = useState(0)
  /** Bumps when the picture should take the keyboard's focus: it picked a template, on a tab that's gone with it. */
  const [askFocus, setAskFocus] = useState(0)
  const openedId = useId()
  const addPhotoId = useId()
  const iconsId = useId()
  const iconBtnId = useId()
  const pickerId = useId()
  const changeBtnId = useId()
  const changePickerId = useId()
  const changeRowId = useId()
  const settingsId = useId()
  const pictureId = useId()

  /* live */
  /** How often the tag redraws the slot's live values, in minutes; 0: only when the slot is shown. Part of
   *  the design. */
  const [periodMin, setPeriodMin] = useState<string>('0')
  const [unit] = usePref<'C' | 'F'>('birb.unit', 'F')
  const [msd, setMsd] = useState<{ tag: string; msd: Msd } | null>(null)
  const [tick, setTick] = useState(0)

  const canvas = useRef<HTMLCanvasElement>(null)
  /** Save as template's copy of the picture, on the Templates tab, while its form is open. */
  const shot = useRef<HTMLCanvasElement | null>(null)
  const overlay = useRef<HTMLCanvasElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const drag = useRef<{ kind: 'text' | 'qr' | 'icon'; id: string; ox: number; oy: number } | null>(null)
  const pen = useRef<Stroke | null>(null)
  const [interacting, setInteracting] = useState(false)

  /* The tag's own readings for the live values' preview, once its owner's PIN is in and on each new link;
   * samples for another tag, or while this one wants its PIN. */
  useEffect(() => {
    if (!online || !tagId) return
    const t = tagId
    void link.readMsd().then((m) => setMsd({ tag: t, msd: m })).catch(() => {})
  }, [online, epoch, tagId])
  const tagMsd = msd && msd.tag === tagId && !gated ? msd.msd : null

  /* ---------------------------------------------------------- pipeline */
  // A. the images over the background ink, dithered once; drawing and text never trigger this.
  // Without images, the background is one exact ink and isn't dithered.
  const look = useMemo(() => lookOf(adjust, hasImages), [hasImages, adjust])
  // In greyscale, the images over nothing: drawn once a frame, and the background keeps its ink where none covers it.
  const photos = useMemo(() => photosOf(look.grayscale, layers, { width: DW, height: DH }), [look.grayscale, layers, DW, DH])
  const bgImage = useMemo(() => overBackground(photos, layers, { width: DW, height: DH }, bg), [photos, layers, DW, DH, bg])
  const backdrop = useMemo(() => backdropOf(photos, bg), [photos, bg])
  const { dithered, ms } = useMemo(() => {
    const t0 = performance.now()
    const d = dither(bgImage, look, backdrop, panel)
    return { dithered: d, ms: performance.now() - t0 }
  }, [bgImage, look, backdrop, panel])
  const map = useMemo(() => inkMap(dithered.palette), [dithered])

  // B. the stack walked over that, with drawing, icons, QR codes and static text stamped in exact inks
  // (lib/compose.ts stampStack); C. packed frame (QR codes and static text in it, live text never).
  const staticBoxes = useMemo(() => boxes.filter((b) => !isLive(b)), [boxes])
  const liveBoxes = useMemo(() => boxes.filter(isLive), [boxes])
  /** Cover masks, for images over something stamped or a QR code: each kept until its image moves. */
  const masks = useRef(new WeakMap<Layer, { W: number; H: number; mask: Uint8Array }>())
  const maskOf = useCallback((l: Layer) => {
    const kept = masks.current.get(l)
    if (kept && kept.W === DW && kept.H === DH) return kept.mask
    const mask = coverOf(l, { width: DW, height: DH })
    masks.current.set(l, { W: DW, H: DH, mask })
    return mask
  }, [DW, DH])
  const runs = useMemo(() => stampRuns(stack, { strokes, qrs, boxes, icons }), [stack, strokes, qrs, boxes, icons])
  const covers = useMemo(() => coversOf(runs, layers, maskOf), [runs, layers, maskOf])
  // Each step stays until what goes into it changes, so a stroke-heavy drawing isn't stamped again for moving text.
  // fontEpoch: a font that was still loading is drawn properly now, so nothing kept will do.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stampCache = useMemo<StampCache>(() => [], [fontEpoch])
  const stamped = useMemo(() => stampStack(dithered.indices, DW, DH, runs, map.indexOf, covers, stampCache),
    [dithered, map, runs, covers, DW, DH, stampCache])
  // Web fonts load on first use; ask for each box's, and redraw when one lands.
  useEffect(() => {
    const fs = typeof document !== 'undefined' ? document.fonts : undefined
    if (!fs) return
    const done = () => setFontEpoch((n) => n + 1)
    fs.addEventListener('loadingdone', done)
    return () => fs.removeEventListener('loadingdone', done)
  }, [])
  useEffect(() => {
    for (const b of staticBoxes) void document.fonts?.load(fontCss(b)).catch(() => {})
  }, [staticBoxes])
  useEffect(() => {
    if (!focusText) return
    // Asked once: a box that isn't there now isn't focused later, on some other pick.
    setFocusText(false)
    const t = textArea.current
    if (!t) return
    // Its card is brought into view, not the box: on a phone only when it's under the bars or the box
    // isn't all there.
    t.focus({ preventScroll: true })
    if (matchMedia(NARROW).matches) bringIn(settingsBox.current, 'start', t)
    else showTop(settingsBox.current)
    t.select()
  }, [focusText, selId])
  const frame = useMemo(() => packPanelNative(stamped, dithered.palette, orientation, panel), [stamped, dithered, orientation, panel])

  // Live layout: validated here, so problems show before anything is sent.
  const period = Number(periodMin)
  const layout = useMemo(() => ({ rot: rotOf(orientation), periodMin: period, boxes: liveBoxes.map(liveBoxFor(panel)) }),
    [orientation, period, liveBoxes, panel])
  const { blob, layoutError } = useMemo(() => {
    if (!liveBoxes.length) return { blob: null, layoutError: null }
    try { return { blob: encodeLayout(layout, liveW), layoutError: null } }
    catch (e) { return { blob: null, layoutError: (e as Error).message } }
  }, [layout, liveBoxes.length, liveW])
  const readings = useMemo(() => (tagMsd ? readingsFromMsd(tagMsd) : SAMPLE_READINGS), [tagMsd])
  const usesClock = liveBoxes.some((b) => usesClockCodes(b.text))

  // D. preview: stamped picture, then live boxes the way the tag draws them (as Export image and saved files do, lib/render.ts).
  useEffect(() => {
    const cv = canvas.current
    if (!cv) return
    cv.width = DW; cv.height = DH
    cv.getContext('2d')!.putImageData(paintTag(stamped, dithered.palette, map.indexOf, layout, readings, phoneClock(), DW, DH), 0, 0)
    copyPicture(mini.current, cv)
    copyPicture(shot.current, cv)
  }, [stamped, dithered, map, layout, readings, DW, DH, tick])

  // Time tokens: keep the preview's clock current (redraws the overlay only).
  useEffect(() => {
    if (!usesClock) return
    const id = setInterval(() => setTick((n) => n + 1), 30_000)
    return () => clearInterval(id)
  }, [usesClock])

  // Hand the design up once it settles. On firmware without live text, the values are frozen into the
  // picture so a slot can still hold it.
  const bake = liveBoxes.length > 0 && caps.known && !caps.live
  useEffect(() => {
    if (interacting) return
    const t = setTimeout(() => {
      const preview = () => canvas.current?.toDataURL('image/png') ?? ''
      if (bake && blob) {
        onReady({ frame: renderLive(frame, blob, readings, phoneClock(), panel), live: null, preview, liveError: null,
          note: "Live values are frozen into this picture: this tag's firmware can't update them." })
      } else {
        onReady({ frame, live: blob, preview, liveError: layoutError, note: null })
      }
    }, 120)
    return () => clearTimeout(t)
  }, [frame, blob, layoutError, bake, readings, interacting, onReady, panel])

  // Another screen the same way up (a 2.9" tag after a 2.6", or back): text, drawing, icons and QR
  // codes keep their place about the middle (centreShift), images are fitted to cover it again, and
  // Undo's steps and what Clear kept follow (through `once`, so an unchanged step stays the same lists).
  // Then, and on an orientation change, everything is kept on the panel.
  const screenWas = useRef({ o: orientation, W: DW, H: DH })
  useEffect(() => {
    const was = screenWas.current
    screenWas.current = { o: orientation, W: DW, H: DH }
    if (was.W !== DW || was.H !== DH) {
      const { dx, dy } = (was.H > was.W) === (DH > DW) ? centreShift({ width: was.W, height: was.H }, { width: DW, height: DH }) : { dx: 0, dy: 0 }
      const moved = new WeakMap<object, unknown>()
      const once = <T extends object>(a: T, f: (a: T) => T): T => {
        if (!moved.has(a)) moved.set(a, f(a))
        return moved.get(a) as T
      }
      const mvBoxes = (bs: TextBox[]) => once(bs, (x) => shiftDesign({ boxes: x, strokes: [], qrs: [] }, dx, dy).boxes)
      const mvStrokes = (ss: Stroke[]) => once(ss, (x) => shiftDesign({ boxes: [], strokes: x, qrs: [] }, dx, dy).strokes)
      const mvQrs = (qs: QrItem[]) => once(qs, (x) => shiftDesign({ boxes: [], strokes: [], qrs: x }, dx, dy).qrs)
      const mvIcons = (is: IconItem[]) => once(is, (x) => shiftDesign({ boxes: [], strokes: [], qrs: [], icons: x }, dx, dy).icons ?? x)
      const mvLayers = (ls: Layer[]) => once(ls, (x) => (x.some((l) => l.frame) ? fitLayers(x, DW, DH) : x))
      const mvEdit = (e: Edit): Edit => ({ ...e, layers: mvLayers(e.layers), boxes: mvBoxes(e.boxes), strokes: mvStrokes(e.strokes), qrs: mvQrs(e.qrs), icons: mvIcons(e.icons) })
      if (dx || dy) { setBoxes(mvBoxes); setStrokes(mvStrokes); setQrs(mvQrs); setIcons(mvIcons) }
      setHistory((h) => ({ past: h.past.map(mvEdit), base: mvEdit(h.base) }))
      cleared.current = cleared.current.map((c) => ({ ...c, edit: mvEdit(c.edit) }))
      commitLayers(mvLayers(liveLayers.current))
    }
    setBoxes((bs) => fitBoxes(bs, DW, DH, liveW))
    setQrs((qs) => fitQrs(qs, DW, DH))
    setIcons((is) => fitIcons(is, DW, DH))
    const ls = liveLayers.current, next = fitLayers(ls, DW, DH)
    if (next !== ls) commitLayers(next)
  }, [DW, DH, liveW, orientation, commitLayers])

  // Something picked from a list further down: bring its settings into view.
  useEffect(() => {
    if (!reveal) return
    if (matchMedia(NARROW).matches) bringIn(settingsBox.current)
    else showTop(settingsBox.current)
  }, [reveal])
  // Selected a moment ago, so it's there by now. 'end', so the picture stays above it.
  useEffect(() => { if (askPhoto) scrollToId(addPhotoId, 'end') }, [askPhoto, addPhotoId])
  useEffect(() => { if (askOpened) scrollToId(openedId) }, [askOpened, openedId])

  /* ------------------------------------------------------------ boxes */
  /** A new text box, selected, its text ready to type over: at `at` (a Text tool tap), else down the
   *  panel, clear of QR codes (text over one can stop it scanning) and other text where it can be. */
  const addBox = (text: string, live: boolean, at?: { x: number; y: number }) => {
    const k = boxes.length
    const b = newTextBox({ width: DW, height: DH }, text, {
      x: at ? Math.round(at.x) : Math.round(DW * 0.06) + (k % 4) * 14,
      y: at ? Math.round(at.y) : Math.round(DH * 0.08) + ((k * 38) % Math.max(40, DH - 60)),
      ...(live ? { scale: 3, font: FONTS[1].css } : {}),
    })
    const { w, h } = boxSize(b, liveW)
    const codes = qrRects()
    const spot = at ? null : clearSpot(w, h, DW, DH, b, [...codes, ...boxes.map((o) => boxRect(o, liveW))]) ?? clearSpot(w, h, DW, DH, b, codes)
    b.x = spot?.x ?? Math.max(0, Math.min(DW - w, b.x))
    b.y = spot?.y ?? Math.max(0, Math.min(DH - h, b.y))
    setBoxes((bs) => [...bs, b])
    setPicked({ kind: 'text', id: b.id })
    setTool('move')
    setFocusText(true)
  }
  const removeBox = (id: string) => {
    setBoxes((bs) => bs.filter((b) => b.id !== id))
    unstack('text', id)
    setPicked((p) => (p?.id === id ? null : p))
  }
  /** A new outline or width, with the letters left where they are: the box grows or shrinks around them. */
  const setOutline = (b: TextBox, p: { outline?: InkName | null; outlineW?: number }) => {
    const next = { ...b, ...p }
    const d = (next.outline ? next.outlineW : 0) - (b.outline ? b.outlineW : 0)
    patchBox(b.id, { ...p, x: b.x - d, y: b.y - d })
  }

  /** The text, icon or QR code at a point, with its top-left corner (for dragging); null elsewhere, or
   *  under an image (onDown decides then). */
  const hit = (x: number, y: number): { kind: 'text' | 'qr' | 'icon'; id: string; x: number; y: number } | null => {
    const slop = 4
    const near = (l: number, t: number, w: number, h: number) => x >= l - slop && x <= l + w + slop && y >= t - slop && y <= t + h + slop
    const onText = (b: TextBox) => { const { w, h } = boxSize(b, liveW); return near(b.x, b.y, w, h) }
    const qrAt = (q: QrItem) => { const p = placeQr(q, DW, DH); return p && near(p.x, p.y, p.side, p.side) ? p : null }
    // By its box, as text is: a thin icon is easy to miss otherwise.
    const onIcon = (it: IconItem) => { const r = iconRect(it); return near(r.x, r.y, r.w, r.h) }
    const text = (b: TextBox) => ({ kind: 'text' as const, id: b.id, x: b.x, y: b.y })
    const code = (q: QrItem) => { const p = qrAt(q); return p && { kind: 'qr' as const, id: q.id, x: p.x, y: p.y } }
    const icon = (it: IconItem) => ({ kind: 'icon' as const, id: it.id, x: it.x, y: it.y })
    // The selected one wins where things overlap, so pick-then-drag works.
    if (sel && onText(sel)) return text(sel)
    if (selQr && qrAt(selQr)) return code(selQr)
    if (selIcon && onIcon(selIcon)) return icon(selIcon)
    // Otherwise the first thing the layers show there, top first. Drawing can't be
    // tapped, so a tap goes through it.
    for (const r of rows) {
      if (r.kind === 'text') {
        const b = boxes.find((o) => o.id === r.id)
        if (b && onText(b)) return text(b)
      } else if (r.kind === 'icon') {
        const it = icons.find((o) => o.id === r.id)
        if (it && onIcon(it)) return icon(it)
      } else if (r.kind === 'qr') {
        const q = qrs.find((o) => o.id === r.id)
        const c = q && code(q)
        if (c) return c
      } else if (r.kind === 'image') {
        const l = liveLayer(r.id)
        if (l && onImage(l, x, y)) return null
      }
    }
    return null
  }

  /* --------------------------------------------------------- QR codes */
  /** This tag's own link (what the code on its boot screen opens), once its name is known. */
  const tagLink = caps.deviceName ? bootUrl(caps.deviceName) : null
  /** Where each QR code is drawn, quiet zone and all. */
  const qrRects = () => qrs.flatMap((q) => { const p = placeQr(q, DW, DH); return p ? [qrRect(p)] : [] })
  /** A new QR code, selected, at up to 4 px a module, as near the centre as it can be clear of text and
   *  other codes (they'd stop it scanning). Its text is ready to type over. */
  const addQr = (text: string) => {
    if (qrs.length >= MAX_QR) return
    const q = newQr({ width: DW, height: DH }, text)
    const p = placeQr(q, DW, DH)
    const codes = qrRects()
    const spot = p && (clearSpot(p.side, p.side, DW, DH, q, [...codes, ...boxes.map((o) => boxRect(o, liveW))]) ?? clearSpot(p.side, p.side, DW, DH, q, codes))
    const d = 14 * NUDGE[qrs.length % NUDGE.length]
    const placed = fitQr({ ...q, ...(spot ?? { x: q.x + d, y: q.y + d }) }, DW, DH)
    setQrs((qs) => [...qs, placed])
    setPicked({ kind: 'qr', id: placed.id })
    setTool('move')
    setFocusText(true)
  }
  const removeQr = (id: string) => {
    setQrs((qs) => qs.filter((q) => q.id !== id))
    unstack('qr', id)
    setPicked((p) => (p?.id === id ? null : p))
  }
  /** What the selected code's settings show: what was typed when that makes no code, else the code's own. */
  const qrShown = selQr && qrTyped?.id === selQr.id && qrTyped.from === selQr.ecc + selQr.text ? qrTyped : selQr
  /** New text or level for a code: it takes them only when they make a code; otherwise they wait, with why. */
  const setQrCode = (q: QrItem, change: { text?: string; ecc?: QrEcc }) => {
    const want = { text: qrShown?.text ?? q.text, ecc: qrShown?.ecc ?? q.ecc, ...change }
    if (qrProblem(want.text, want.ecc, qrMax)) { setQrTyped({ id: q.id, ...want, from: q.ecc + q.text }); return }
    setQrTyped(null)
    patchQr(q.id, want)
  }
  /** A web address without https:// (e.g. "birbtag.com"): phone cameras read it as plain
   *  text and don't offer to open it, so the editor offers to add the scheme. */
  const qrNeedsScheme = !!qrShown && !/^[a-z][a-z0-9+.-]*:/i.test(qrShown.text.trim())
    && /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(:\d+)?([/?#]\S*)?$/i.test(qrShown.text.trim())
  /** What lies over each QR code (lib/compose.ts qrCovers), by kind, by the
   *  covered code's id; and every layer that covers one, by its id. */
  const cover = useMemo(() => {
    const rectOf = (id: string) => { const q = qrs.find((o) => o.id === id); const p = q && placeQr(q, DW, DH); return p ? qrRect(p) : null }
    const touches = (r: LayerRef, code: Rect) => {
      if (r.kind === 'text') { const b = boxes.find((o) => o.id === r.id); return !!b && overlaps(boxRect(b, liveW), code) }
      if (r.kind === 'qr') { const o = rectOf(r.id); return !!o && overlaps(o, code) }
      // By its drawing, past its box too, not the box: a box's corners are often empty.
      if (r.kind === 'icon') { const it = icons.find((o) => o.id === r.id), ink = it && iconInkRect(it); return !!ink && overlaps(ink, code) }
      if (r.kind === 'drawing') return strokes.some((s) => strokeLayerId(s) === r.id && overlaps(strokeBounds(s), code))
      // A see-through image over a code hides none of it, so by the parts of it that show.
      const l = layers.find((o) => o.id === r.id)
      return !!l && coverTouches(maskOf(l), DW, code)
    }
    const over = qrCovers(stack, (id) => boxes.some((b) => b.id === id && isLive(b)), rectOf, touches)
    const by = (kind: LayerKind) => new Set([...over].filter(([, rs]) => rs.some((r) => r.kind === kind)).map(([id]) => id))
    return { any: new Set(over.keys()), byText: by('text'), byCode: by('qr'), byImage: by('image'), byDrawing: by('drawing'), byIcon: by('icon'),
      onCode: new Set([...over.values()].flat().map((r) => r.id)) }
  },
  // fontEpoch: static text measures differently once its font has loaded.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [stack, qrs, boxes, strokes, icons, layers, maskOf, DW, liveW, fontEpoch])

  const moving = tool === 'move'
  const drawing = !moving && tool !== 'text'
  const pickedKey = picked ? `${picked.kind} ${picked.id}` : ''
  /** Whose settings the settings column shows: what's selected, or the drawing tool. */
  const settingsFor = `${pickedKey}|${drawing ? tool : ''}`

  /* ------------------------------------------------------------ icons */
  const iconsFull = icons.length >= MAX_ICONS
  const pickerSpot = narrow ? 'inline' : 'side'
  /** Full, the picker is forgotten, so it doesn't open by itself when one goes (an Undo can fill it); so it
   *  is when the layout changes under it, and on a computer when other settings would show. */
  if (adding && (iconsFull || adding.spot !== pickerSpot || (adding.spot === 'side' && adding.over !== settingsFor))) setAdding(null)
  const picking = adding?.spot === pickerSpot && !iconsFull && !applying
  const openPicker = () => setAdding({ spot: pickerSpot, over: settingsFor })
  /** A new icon from the picker, selected: half the screen's short side, as near the centre as it can be
   *  clear of QR codes, text and other icons, else nudged from the centre. */
  const addIcon = (d: IconDrawing, keys = false) => {
    if (iconsFull) return
    const it = newIcon({ width: DW, height: DH }, d)
    // Whole px, so where it's put is too (fitIcon).
    const box = iconBox(it), w = Math.ceil(box.w), h = Math.ceil(box.h)
    const codes = qrRects(), others = icons.map(iconRect)
    const k = icons.length
    const nudged = { x: it.x + 14 * NUDGE[k % NUDGE.length], y: it.y + 14 * NUDGE[Math.floor(k / NUDGE.length) % NUDGE.length] }
    const spot = clearSpot(w, h, DW, DH, it, [...codes, ...boxes.map((o) => boxRect(o, liveW)), ...others])
      ?? clearSpot(w, h, DW, DH, it, [...codes, ...others]) ?? clearSpot(w, h, DW, DH, nudged, codes) ?? nudged
    const placed = fitIcon({ ...it, ...spot }, DW, DH)
    setIcons((is) => [...is, placed])
    setPicked({ kind: 'icon', id: placed.id })
    setTool('move')
    setAdding(null)
    // The tile picked is gone with the picker: the keys go on from the new icon's Change icon. Picked from the
    // keyboard in one column, its row is what's brought into view (the card can be taller than the screen).
    const row = keys && narrow
    if (!row) setReveal((k) => k + 1)
    requestAnimationFrame(() => {
      document.getElementById(changeBtnId)?.focus({ preventScroll: true })
      if (row) bringIn(document.getElementById(changeRowId))
    })
  }
  /** The empty tag's Add icon: the icon picker, brought into view (with the row over it unless the screen is short). */
  const showIconPicker = () => {
    if (picking) bringIn(document.getElementById(pickerSpot === 'side' ? settingsId : shortScreen ? pickerId : iconsId))
    else openPicker()
  }
  /** The picker closed (Esc, Cancel): back on Add's Icon, brought out from under a phone's small picture if it's there. */
  const closePicker = () => {
    setAdding(null)
    requestAnimationFrame(() => { document.getElementById(iconBtnId)?.focus({ preventScroll: true }); bringIn(document.getElementById(iconsId)) })
  }
  const removeIcon = (id: string) => {
    setIcons((is) => is.filter((it) => it.id !== id))
    unstack('icon', id)
    setPicked((p) => (p?.id === id ? null : p))
  }

  /* ------------------------------------------------------------ images */
  const screen = { width: DW, height: DH }
  /** Kept at least partly on the screen, or in its frame (lib/photofit.ts). */
  const fitOn = (l: Layer, t: PhotoTransform) => fitTo(l, t, DW, DH)
  const liveLayer = (id: string) => liveLayers.current.find((l) => l.id === id)
  /** Put an image somewhere new, at once. The same list when it can't go there, so a nudge against its limit isn't a step to undo. */
  const placeImage = (id: string, to: (l: Layer) => PhotoTransform) => updateLayers((ls) => {
    const l = ls.find((o) => o.id === id), t = l && fitOn(l, to(l))
    return !l || !t || sameFit(t, l.t) ? ls : ls.map((o) => (o === l ? { ...o, t } : o))
  })
  /** On a part of the image that shows, give or take HIT_SLOP: see-through parts and outside its frame don't count. */
  const onImage = (l: Layer, x: number, y: number) => (!l.frame || inFrame(l.frame, x, y, HIT_SLOP))
    && photoHitOpaque(l.mask, l.bitmap.width, l.bitmap.height, DW, DH, l.t, x, y, HIT_SLOP)
  /** The topmost image showing at the point, or the frame there with nothing to show: it's the one the finger lands on. */
  const imageAt = (x: number, y: number): Layer | null => imageAtPoint(liveLayers.current, (l) => onImage(l, x, y), coversScreen, x, y, HIT_SLOP)
  /** Covers the whole screen (all four corners), so a tap on it is a tap on the background. Never a framed one. */
  const coversScreen = (l: Layer) => !l.frame && [[0, 0], [DW, 0], [0, DH], [DW, DH]].every(([x, y]) =>
    photoHit(l.bitmap.width, l.bitmap.height, DW, DH, l.t, x, y, 0.5))
  /** As small as it goes: in a frame, whatever fits the frame (lib/photofit.ts). */
  const zoomLeast = (l: Layer) => (l.frame ? framedZoomMin(l.bitmap.width, l.bitmap.height, DW, DH) : ZOOM_MIN)
  /** What zooming keeps still: the middle of its frame; the screen's centre
   *  when the image is under it; else the image's own centre (a small one
   *  grows in place). */
  const zoomPivot = (l: Layer): [number, number] => (l.frame ? [l.frame.x + l.frame.w / 2, l.frame.y + l.frame.h / 2]
    : photoHit(l.bitmap.width, l.bitmap.height, DW, DH, l.t, DW / 2, DH / 2) ? [DW / 2, DH / 2] : [DW / 2 + l.t.x, DH / 2 + l.t.y])
  /** Where an image added to a design that has some already lands: at 60 % of
   *  the screen, so it stands apart and is easy to grab, nudged along from the last. */
  const arrival = (b: ImageBitmap, n: number): PhotoTransform => {
    const d = 14 * NUDGE[(n - 1) % NUDGE.length]
    return clampTransform({ zoom: 0.6 * fitZoom(b.width, b.height, DW, DH, 0), rotate: 0, x: d, y: d }, b.width, b.height, DW, DH)
  }
  /** A picture decoded but not put in the design: its memory back now, not at the next garbage collection. */
  const discard = (b: ImageBitmap) => { if (!held.current.has(b)) b.close() }

  /** Pictures from the chooser or a drop, decoded one at a time (a phone
   *  holds one full-size picture at once) and added as each is ready. One
   *  that won't open doesn't stop the rest. */
  const addImages = async (files: File[], into = picked?.kind === 'image' ? picked.id : '') => {
    const pics = files.filter((f) => f.type.startsWith('image/'))
    const problems: string[] = []
    const others = files.length - pics.length
    if (others) problems.push(files.length === 1 ? "That isn't a picture or a BirB Tag design." : `${others} of those ${others === 1 ? "isn't a picture" : "aren't pictures"}.`)
    // A design still going into the editor (the kept draft, a file) goes in first; these join it.
    while (opening.current) await opening.current.then(() => {}, () => {})
    const genNow = () => docGen.current - slotsPut.current
    const gen = genNow()
    const failed: string[] = [], dropped: string[] = []
    let over = 0
    /** A template's photo slot still to fill, the one asked for while it is: it takes the next picture. */
    const blank = () => (liveLayer(into)?.blank ? liveLayer(into) : liveLayers.current.find((l) => l.blank))
    for (const f of pics) {
      if (genNow() !== gen) { dropped.push(f.name); continue }
      if (!blank() && liveLayers.current.length >= MAX_IMAGES) { over++; continue }
      let pic
      try { pic = await readPicture(f) } catch { failed.push(f.name); continue }
      if (genNow() !== gen) { discard(pic.bitmap); dropped.push(f.name); continue }
      const slot = blank()
      if (slot) {
        let put
        try { put = await putPicture(slot.id, pic, () => genNow() !== gen || !liveLayer(slot.id)) } catch { failed.push(f.name); continue }
        if (!put) dropped.push(f.name)
        else { setPicked({ kind: 'image', id: slot.id }); setTool('move') }
        continue
      }
      const ls = liveLayers.current
      if (ls.length >= MAX_IMAGES) { discard(pic.bitmap); over++; continue }
      // The first comes in as a background, covering the screen.
      const layer: Layer = { id: newLayerId(), ...pic, t: ls.length ? arrival(pic.bitmap, ls.length) : PHOTO_IDENTITY }
      commitLayers([...ls, layer])
      if (!ls.length) setAdjust((a) => (a.mode === NO_DITHER ? { ...a, mode: DITHER_MODES[0].mode } : a))
      setPicked({ kind: 'image', id: layer.id })
      setTool('move')
    }
    if (failed.length) {
      problems.push(failed.length === 1 ? `“${failed[0]}” couldn't be opened in this browser.` : `${failed.length} pictures couldn't be opened in this browser.`)
    }
    if (over) problems.push(`A design holds ${MAX_IMAGES} images at most, so ${over === 1 ? 'one was' : `${over} were`} left out.`)
    if (dropped.length) {
      problems.push(`${dropped.length === 1 ? `“${dropped[0]}” wasn't` : `${dropped.length} pictures weren't`} added: the design was cleared, or another opened, meanwhile.`)
    }
    if (problems.length) say('err', problems.join(' '))
  }
  /** A different picture in an image's place: same spot, size, turn and overlay (in a frame, covering it).
   *  Filling a template's slot is a step to undo of its own. False if `gone`. */
  const putPicture = async (id: string, pic: Picture, gone: () => boolean) => {
    const next = gone() ? pic : { ...pic, ...await shownAs(pic.source, liveLayer(id)?.blend) }
    if (gone()) { discard(next.bitmap); discard(pic.source); return false }
    const { width: w, height: h } = pic.bitmap, filled = liveLayer(id)?.blank
    // A drag counts once it's let go: landing during one, this goes with it.
    if (filled && !gesture.current && !drag.current) latest.current.settle()
    updateLayers((ls) => ls.map((l) => {
      if (l.id !== id) return l
      const { blank: _blank, ...kept } = l
      return { ...kept, ...next, t: l.frame ? frameFit(w, h, DW, DH, l.frame, 'cover', l.t.rotate) : clampTransform(l.t, w, h, DW, DH) }
    }))
    if (filled) setAdjust((a) => (a.mode === NO_DITHER ? { ...a, mode: DITHER_MODES[0].mode } : a))
    return true
  }
  const replaceImage = (id: string, f: File) => {
    const gen = docGen.current
    readPicture(f).then((pic) => putPicture(id, pic, () => docGen.current !== gen || !liveLayer(id)))
      .catch(() => say('err', `“${f.name}” couldn't be opened in this browser.`))
  }
  /** An image's overlay. Its picture stays as it is, for saving: only what's drawn changes. */
  const setBlend = (id: string, blend: ImageBlend | undefined) => {
    const gen = docGen.current, asked = ++blendAsked.current, l = liveLayer(id), source = l?.source
    // The one that's on, tapped again: nothing to do but call off one on its way.
    if (!source || l?.blend === blend) return
    shownAs(source, blend).then((shown) => {
      if (docGen.current !== gen || blendAsked.current !== asked || liveLayer(id)?.source !== source) {
        if (shown.bitmap !== source) discard(shown.bitmap)
        return
      }
      updateLayers((ls) => ls.map((l) => (l.id === id ? { ...l, ...shown } : l)))
    }, () => say('err', "That overlay couldn't be made in this browser."))
  }
  /** Take an image out. With none left, the plain background needs no dithering. */
  const removeImage = (id: string) => {
    const next = liveLayers.current.filter((l) => l.id !== id)
    commitLayers(next)
    unstack('image', id)
    setPicked((p) => (p?.id === id ? null : p))
    if (!next.length) setAdjust((a) => ({ ...a, mode: NO_DITHER }))
  }
  /** A new order for the stack in one tick: one step to undo. Lists it doesn't change stay as they are, so
   *  moving text doesn't dither again. */
  const applyStack = (next: LayerRef[]) => {
    commitLayers(inStackOrder(liveLayers.current, next, 'image'))
    setBoxes((bs) => inStackOrder(bs, next, 'text'))
    setQrs((qs) => inStackOrder(qs, next, 'qr'))
    setIcons((is) => inStackOrder(is, next, 'icon'))
    setOrder(isDefaultStack(next) ? null : next)
  }
  const shiftRow = (from: number, to: number) => { if (canMoveRow(rows, pinned, from, to)) applyStack(moveRow(stack, rows, from, to)) }
  const restack = (id: string, by: 1 | -1) => {
    const i = rows.findIndex((r) => r.kind === 'image' && r.id === id)
    shiftRow(i, i - by)
  }
  /** A quarter turn, snapped to the nearest quarter. An image that filled (or
   *  fitted) the screen or its frame still does afterwards. */
  const turnImage = (id: string, delta: number) => placeImage(id, ({ t, frame, bitmap: { width: sw, height: sh } }) => {
    const to = normalizeDeg(Math.round((t.rotate + delta) / 90) * 90)
    const near = (z: number) => Math.abs(t.zoom - z) < 1e-3
    const fills = (deg: number) => (frame ? frameFit(sw, sh, DW, DH, frame, 'cover', deg).zoom : fillZoom(sw, sh, DW, DH, deg))
    const fits = (deg: number) => (frame ? frameFit(sw, sh, DW, DH, frame, 'contain', deg).zoom : fitZoom(sw, sh, DW, DH, deg))
    const zoom = near(fills(t.rotate)) ? fills(to) : near(fits(t.rotate)) ? fits(to) : t.zoom
    return { ...t, rotate: to, zoom }
  })
  /** Just cover the screen or its frame (`fill`) or show all of the image in it (`fit`), centred, at its current angle. */
  const sizeImage = (id: string, how: 'fill' | 'fit') => placeImage(id, ({ t, frame, bitmap: b }) => (frame
    ? frameFit(b.width, b.height, DW, DH, frame, how === 'fill' ? 'cover' : 'contain', t.rotate)
    : { ...t, zoom: (how === 'fill' ? fillZoom : fitZoom)(b.width, b.height, DW, DH, t.rotate), x: 0, y: 0 }))
  /** Where Reset puts it: upright, centred and covering the screen, or its frame. */
  const resetOf = (l: Layer) => (l.frame ? frameFit(l.bitmap.width, l.bitmap.height, DW, DH, l.frame, 'cover') : PHOTO_IDENTITY)
  /** Where Centre puts it: x and y on the middle of the screen, or of its frame. */
  const centreOf = (l: Layer) => (l.frame ? { x: l.frame.x + l.frame.w / 2 - DW / 2, y: l.frame.y + l.frame.h / 2 - DH / 2 } : { x: 0, y: 0 })
  /** Frame on, as a square on the picture's centre (Round: the circle in it); off drops it. The picture stays where it is. */
  const setFrame = (id: string, shape: 'none' | 'square' | 'round') => {
    const on = liveLayer(id)?.frame
    if (shape === (!on ? 'none' : on.round ? 'round' : 'square')) return   // the one that's on, tapped again
    if (shape === 'none') setDragsFrame(false)
    updateLayers((ls) => ls.map((l) => {
      if (l.id !== id) return l
      if (shape === 'none') {
        const { frame: _frame, laidOn: _laidOn, ...plain } = l
        return { ...plain, t: fitTo(plain, l.t, DW, DH) }
      }
      const box = l.frame ?? startFrame(l.t, DW, DH)
      const framed = { ...l, ...framedOn(shape === 'round' ? circleFrame(box) : { ...box, round: false }, screen) }
      return { ...framed, t: fitOn(framed, l.t) }
    }))
  }
  /** Where a frame's size is being taken from: where the slider started, while it's still where the slider left it. */
  const sizeBase = (id: string, frame: PhotoFrame) => {
    const s = sizing.current
    return s && s.id === id && sameFrame(s.to, frame) ? s.from : frame
  }
  /** A new size for a frame, about its centre. The picture stays where it is. */
  const sizeFrame = (id: string, side: number) => updateLayers((ls) => ls.map((l) => {
    if (l.id !== id || !l.frame) return l
    const from = sizeBase(id, l.frame), framed = { ...l, frame: resizeFrame(from, side, DW, DH) }
    sizing.current = { id, from, to: framed.frame }
    return { ...framed, t: fitOn(framed, l.t) }
  }))
  const pickImage = (id: string) => setPicked((p) => (p?.kind === 'image' && p.id === id ? p : { kind: 'image', id }))

  /** A tool shows its own settings, so picking one lets go of what was
   *  selected, except what it works on: the Text tool keeps text, a QR code or
   *  an icon (it moves them like Move), a drawing tool a drawing layer. */
  const chooseTool = (t: Tool) => {
    setTool(t)
    if (t !== 'move') setPicked((p) => (p && (t === 'text' ? p.kind === 'text' || p.kind === 'qr' || p.kind === 'icon' : p.kind === 'drawing') ? p : null))
  }
  /** Picked from the layers: its settings show, so a drawing tool gives way to Move unless it works on
   *  what's picked (as in chooseTool). */
  const pickFromList = (kind: LayerKind, id: string) => {
    setPicked({ kind, id })
    // Its settings, even when it was selected already: a computer's icon picker gives way to them.
    if (!narrow) setAdding(null)
    if (kind === 'drawing' ? tool === 'text' : kind === 'image' || tool !== 'text') setTool('move')
    setReveal((n) => n + 1)
  }
  const removeDrawing = (id: string) => {
    setStrokes((ss) => ss.filter((s) => strokeLayerId(s) !== id))
    unstack('drawing', id)
    setPicked((p) => (p?.kind === 'drawing' && p.id === id ? null : p))
  }
  const clearDrawing = () => { setStrokes([]); unstack('drawing') }
  const removeLayer = (r: LayerRef) => {
    if (r.kind === 'image') removeImage(r.id)
    else if (r.kind === 'qr') removeQr(r.id)
    else if (r.kind === 'icon') removeIcon(r.id)
    else if (r.kind === 'text') removeBox(r.id)
    else removeDrawing(r.id)
  }

  /* -------------------------------------------------------------- undo */
  /* Undo steps back through the design's edits. Changes close together settle
   * into one step once things are still for SETTLE_MS; a drag counts once it's
   * let go. A new design (an opened file, the draft, Start fresh) starts a new
   * history. */
  const [history, setHistory] = useState<History>({ past: [], base: START })
  const edit = useMemo<Edit>(() => ({ layers, bg, strokes, boxes, qrs, icons, order, adjust }), [layers, bg, strokes, boxes, qrs, icons, order, adjust])
  const canUndo = history.past.length > 0 || !sameEdit(history.base, edit)
  useEffect(() => {
    if (interacting || sameEdit(history.base, edit)) return
    const t = setTimeout(() => setHistory((h) => ({ past: pastBefore(edit, h, cleared.current), base: edit })), SETTLE_MS)
    return () => clearTimeout(t)
  }, [edit, interacting, history.base])
  /** A drag is a step of its own: whatever changed just before it is settled first. */
  const settle = () => setHistory((h) => (sameEdit(h.base, edit) ? h : { past: pastBefore(edit, h, cleared.current), base: edit }))
  const undo = () => {
    const settling = !sameEdit(history.base, edit)
    const to = settling ? history.base : history.past.at(-1)
    if (!to) return
    // Fitted to the screen as it is now: it may have turned since.
    const back: Edit = { ...to, layers: fitLayers(to.layers, DW, DH), boxes: fitBoxes(to.boxes, DW, DH, liveW), qrs: fitQrs(to.qrs, DW, DH), icons: fitIcons(to.icons, DW, DH) }
    setHistory((h) => ({ past: settling ? h.past : h.past.slice(0, -1), base: back }))
    commitLayers(back.layers); setBg(back.bg); setStrokes(back.strokes); setBoxes(back.boxes); setQrs(back.qrs); setIcons(back.icons); setOrder(back.order)
    setAdjust(back.adjust)
    // Back to what Clear or a template replaced: its name and refresh setting come back with it.
    const c = cleared.current.findLastIndex((x) => sameEdit(to, x.edit))
    if (c >= 0) { setDesignName(cleared.current[c].name); setPeriodMin(cleared.current[c].periodMin); cleared.current = cleared.current.slice(0, c) }
    setPicked((p) => {
      if (!p) return p
      if (p.kind === 'drawing') return back.strokes.some((s) => strokeLayerId(s) === p.id) ? p : null
      return (p.kind === 'image' ? back.layers : p.kind === 'qr' ? back.qrs : p.kind === 'icon' ? back.icons : back.boxes).some((x) => x.id === p.id) ? p : null
    })
  }

  /* ---------------------------------------------------------- pointer */
  const toPanel = (e: PointerEvent<HTMLElement>): [number, number] => {
    const r = canvas.current!.getBoundingClientRect()
    return [((e.clientX - r.left) / r.width) * DW, ((e.clientY - r.top) / r.height) * DH]
  }
  const drawPen = () => {
    const o = overlay.current
    if (!o) return
    o.width = DW; o.height = DH
    const ctx = o.getContext('2d')!
    ctx.clearRect(0, 0, DW, DH)
    if (pen.current) drawStroke(ctx, pen.current)
  }
  /* An image follows one finger (move) or two (zoom and turn too). Each time
   * a finger comes or goes the gesture starts afresh from where the image is,
   * so nothing jumps. Updates land once per frame. */
  const gesture = useRef<{
    id: string; t0: PhotoTransform; start: Map<number, [number, number]>; now: Map<number, [number, number]>
    /** Moving a frame with its picture: where the frame was. */
    f0?: PhotoFrame
    /** Nothing has moved yet: lifted now, it's a tap. */
    tap: boolean
    /** What a tap selects: an image, null to let go, undefined to leave the selection be. */
    tapPicks: string | null | undefined
  } | null>(null)
  const raf = useRef(0)
  const dragImage = (id: string, t: PhotoTransform, frame?: PhotoFrame) => {
    liveLayers.current = liveLayers.current.map((l) => (l.id === id ? { ...l, t, ...(frame ? { frame } : {}) } : l))
    if (!raf.current) {
      raf.current = requestAnimationFrame(() => { raf.current = 0; setLayersState(liveLayers.current) })
    }
  }
  const restartGesture = () => {
    const g = gesture.current
    const l = g && liveLayer(g.id)
    if (g && l) { g.t0 = l.t; g.f0 = g.f0 && l.frame; g.start = new Map(g.now) }
  }
  /** Keep receiving moves outside the box; harmless if the browser refuses. */
  const capture = (e: PointerEvent<HTMLDivElement>) => {
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* not an active pointer */ }
  }
  /** Where the Text tool was pressed. Its box goes in on the click, with the
   *  press over: typing in it scrolls the page, and a phone's click would land
   *  on whatever that brought under the finger. */
  const textAt = useRef<{ x: number; y: number } | null>(null)
  const onClick = () => {
    const at = textAt.current
    textAt.current = null
    if (at) addBox('Text', false, at)
  }
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    const [x, y] = toPanel(e)
    textAt.current = null
    const g = gesture.current
    if (g) {                                     // a second finger on the image: zoom and turn
      if (g.now.size < 2) { capture(e); g.now.set(e.pointerId, [x, y]); restartGesture(); g.tap = false; pickImage(g.id) }
      return
    }
    if (drag.current || pen.current || applying) return     // one thing at a time
    const it = hit(x, y)
    const moving = tool === 'move'
    // Text, an icon or a QR code on top, unless an image lies over it (hit). The Text
    // tool picks those up like Move; elsewhere it adds text there.
    if (it && (moving || tool === 'text' || it.id === picked?.id)) {
      capture(e)
      settle()
      setPicked({ kind: it.kind, id: it.id })
      drag.current = { kind: it.kind, id: it.id, ox: x - it.x, oy: y - it.y }
      setInteracting(true)
      return
    }
    if (tool === 'text') { textAt.current = { x, y }; return }
    if (moving) {
      // A tap picks the image on top. A drag moves the selected image when
      // it's under the finger too, so one picked from the list can be moved
      // where others cover it.
      const top = imageAt(x, y)
      const mine = selImg ? liveLayer(selImg.id) : undefined
      // All of a selected frame is its own, what's showing in it or not.
      const l = mine && (mine.frame ? inFrame(mine.frame, x, y, HIT_SLOP) : onImage(mine, x, y)) ? mine : top
      if (!l) { setPicked(null); return }        // the background: let go
      let tapPicks: string | null | undefined
      if (top && top !== l) tapPicks = top.id
      // One that covers the screen is the background: a tap on it lets go of
      // what's selected, or picks it when nothing is. Dragging moves it.
      else if (coversScreen(l)) tapPicks = picked ? null : l.id
      else pickImage(l.id)                        // at once, so its outline shows as it's dragged
      capture(e)
      settle()
      gesture.current = { id: l.id, t0: l.t, f0: framing && l === mine ? l.frame : undefined, start: new Map([[e.pointerId, [x, y]]]), now: new Map([[e.pointerId, [x, y]]]), tap: true, tapPicks }
      setInteracting(true)
      return
    }
    capture(e)
    settle()
    const layer = strokeLayerFor(stack, selDraw)
    pen.current = { tool: tool as Stroke['tool'], ink, w: penW, pts: [[x, y]], ...(layer ? { layer } : {}) }
    setInteracting(true)
    drawPen()
  }
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current
    if (g) {
      const l = liveLayer(g.id)
      if (!g.now.has(e.pointerId) || !l) return
      g.now.set(e.pointerId, toPanel(e))
      const [a, b] = [...g.now.keys()]
      if (b !== undefined) {
        dragImage(g.id, fitOn(l, pinch(g.t0, g.start.get(a)!, g.start.get(b)!, g.now.get(a)!, g.now.get(b)!, DW, DH, zoomLeast(l))))
      } else {
        const s0 = g.start.get(a)!, p = g.now.get(a)!
        if (g.tap) {
          if (Math.hypot(p[0] - s0[0], p[1] - s0[1]) < TAP_SLOP) return
          g.tap = false
          pickImage(g.id)
        }
        if (g.f0) {
          const { t, frame } = carryFrame(g.t0, g.f0, l.bitmap.width, l.bitmap.height, screen, screen, p[0] - s0[0], p[1] - s0[1])
          dragImage(g.id, t, frame)
        } else dragImage(g.id, fitOn(l, { ...g.t0, x: g.t0.x + p[0] - s0[0], y: g.t0.y + p[1] - s0[1] }))
      }
      return
    }
    const d = drag.current
    if (d) {
      const [x, y] = toPanel(e)
      // A code is kept whole on the screen by patchQr, and some of an icon on it by patchIcon.
      if (d.kind === 'qr') { patchQr(d.id, { x: Math.round(x - d.ox), y: Math.round(y - d.oy) }); return }
      if (d.kind === 'icon') { patchIcon(d.id, { x: Math.round(x - d.ox), y: Math.round(y - d.oy) }); return }
      // Text may run off any edge, as long as some of it stays on (keepTextOn).
      const b = boxes.find((bb) => bb.id === d.id)
      if (!b) return
      const { w, h } = boxSize(b, liveW)
      const to = keepTextOn(Math.round(x - d.ox), Math.round(y - d.oy), w, h, DW, DH)
      if (to.x !== b.x || to.y !== b.y) patchBox(d.id, to)
      return
    }
    const p = pen.current
    if (!p) return
    const pt = toPanel(e)
    p.pts = p.tool === 'pen' ? [...p.pts, pt] : [p.pts[0], pt]
    drawPen()
  }
  const onUp = (e: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current
    if (g) {
      if (!g.now.delete(e.pointerId)) return
      if (g.now.size) { restartGesture(); return }
      gesture.current = null
      if (raf.current) { cancelAnimationFrame(raf.current); raf.current = 0 }
      setLayersState(liveLayers.current)
      if (g.tap && e.type === 'pointerup') {
        if (g.tapPicks !== undefined) setPicked(g.tapPicks === null ? null : { kind: 'image', id: g.tapPicks })
        else if (narrow && liveLayer(g.id)?.blank) setAskPhoto((n) => n + 1)
      }
      setInteracting(false)
      return
    }
    if (drag.current) { drag.current = null; setInteracting(false); return }
    const p = pen.current
    if (p) {
      pen.current = null
      setStrokes((ss) => [...ss, p])
      drawPen()
      setInteracting(false)
    }
  }
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (applying) return                          // the design is being replaced
    const step = e.shiftKey ? 10 : 1
    const mv = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, [number, number]>)[e.key]
    if (e.key === 'Escape') {
      if (sel || selImg || selQr || selIcon || selDraw) { e.preventDefault(); setPicked(null) }
      return
    }
    if (selDraw) {
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeDrawing(selDraw) }
      return
    }
    // The selected image; with nothing selected, the bottom one.
    const l = selImg ? liveLayer(selImg.id) : !sel && !selQr && !selIcon ? liveLayers.current[0] : undefined
    if (l) {
      // Arrows move it, + and - zoom, [ and ] turn it (Shift: bigger steps), 0 resets.
      const t = l.t
      let next: PhotoTransform | null = null
      if (mv && framing && l.frame) {
        e.preventDefault()
        const moved = carryFrame(t, l.frame, l.bitmap.width, l.bitmap.height, screen, screen, mv[0], mv[1])
        if (!sameFrame(moved.frame, l.frame) || !sameFit(moved.t, t)) updateLayers((ls) => ls.map((o) => (o.id === l.id ? { ...o, ...moved } : o)))
        return
      }
      if (mv) next = { ...t, x: t.x + mv[0], y: t.y + mv[1] }
      else if (e.key === '+' || e.key === '=') next = zoomAbout(t, 1.1, ...zoomPivot(l), DW, DH, zoomLeast(l))
      else if (e.key === '-' || e.key === '_') next = zoomAbout(t, 1 / 1.1, ...zoomPivot(l), DW, DH, zoomLeast(l))
      else if (e.key === '[' || e.key === '{') next = { ...t, rotate: t.rotate - (e.key === '{' ? 15 : 1) }
      else if (e.key === ']' || e.key === '}') next = { ...t, rotate: t.rotate + (e.key === '}' ? 15 : 1) }
      else if (e.key === '0') next = resetOf(l)
      else if ((e.key === 'Delete' || e.key === 'Backspace') && selImg) { e.preventDefault(); removeImage(l.id); return }
      if (next) {
        e.preventDefault()
        const to = next
        placeImage(l.id, () => to)
        pickImage(l.id)                           // so its outline shows what the keys move
      }
      return
    }
    if (selQr) {
      // Kept whole on the screen by patchQr.
      if (mv) { e.preventDefault(); patchQr(selQr.id, { x: selQr.x + mv[0], y: selQr.y + mv[1] }) }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeQr(selQr.id) }
      return
    }
    if (selIcon) {
      // Some of it kept on the screen by patchIcon, as text.
      if (mv) { e.preventDefault(); patchIcon(selIcon.id, { x: selIcon.x + mv[0], y: selIcon.y + mv[1] }) }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeIcon(selIcon.id) }
      return
    }
    if (!sel) return
    if (mv) {
      e.preventDefault()
      const { w, h } = boxSize(sel, liveW)
      patchBox(sel.id, keepTextOn(sel.x + mv[0], sel.y + mv[1], w, h, DW, DH))
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault(); removeBox(sel.id)
    }
  }

  /* Ctrl + scroll (and a trackpad pinch, which arrives as one) zooms the
   * selected image, or with Move the one under the pointer, about the pointer,
   * and never the page. Registered by hand: React's wheel listener is passive,
   * so it couldn't stop the page zooming. */
  const selImgId = selImg?.id ?? null
  useEffect(() => {
    const el = wrap.current
    if (!el || !hasImages) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return
      e.preventDefault()
      const r = canvas.current?.getBoundingClientRect()
      if (!r || !r.width) return
      const px = ((e.clientX - r.left) / r.width) * DW, py = ((e.clientY - r.top) / r.height) * DH
      const l = (selImgId && liveLayer(selImgId)) || (tool === 'move' ? imageAt(px, py) : null)
      if (!l) return
      if (l.id !== selImgId) setPicked({ kind: 'image', id: l.id })
      // Lines and pages into pixels; a mouse notch (~100) is capped so it zooms ~1.5x, a trackpad pinch stays smooth.
      const d = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1)
      dragImage(l.id, fitOn(l, zoomAbout(l.t, 2 ** (-Math.max(-60, Math.min(60, d)) * 0.01), px, py, DW, DH, zoomLeast(l))))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasImages, selImgId, tool, DW, DH])

  /* ----------------------------------------------------------- actions */
  /** Files chosen or dropped: a design file opens; pictures are added. */
  const takeFiles = (list: FileList | null) => {
    const files = Array.from(list ?? [])
    const design = files.find(isDesignFile)
    if (design) void openDesignFile(design)
    else if (files.length) void addImages(files)
  }
  const dropTarget = {
    onDragOver: (e: DragEvent) => { e.preventDefault(); setDragging(true) },
    onDragLeave: () => setDragging(false),
    onDrop: (e: DragEvent) => { e.preventDefault(); setDragging(false); takeFiles(e.dataTransfer.files) },
  }

  /* ------------------------------------------------------ design files */
  const snapshot = (turned: boolean): Snapshot => ({
    orientation, turned, layers, bg, strokes, boxes, qrs, icons, order, adjust, name: designName, periodMin, history,
  })
  /** Back to the editor as it was before a file was opened (Undo open). */
  const restore = (s: Snapshot) => {
    ++docGen.current
    setApplying(false)
    if (s.turned && s.orientation !== orientation) onSetOrientation?.(s.orientation)
    commitLayers(s.turned ? s.layers : fitLayers(s.layers, DW, DH))     // turned, the screen's own change fits them
    setBg(s.bg); setStrokes(s.strokes); setBoxes(s.boxes); setQrs(s.qrs); setIcons(s.icons); setOrder(s.order); setAdjust(s.adjust); setDesignName(s.name)
    setPeriodMin(s.periodMin)
    setHistory(s.history)
    setPicked(null)
    setFromSlot(null)
  }
  /** Put a design in the editor, laid out for orientation `o`. Resolves to what was left out and what it
   *  put in, or null if something newer came in meanwhile. One of My templates (`mine`) is one Undo step. */
  const applyDoc = (doc: DesignDoc, o: Orientation, from: SlotRef | null = null, mine = false): Promise<{ warnings: string[]; lost: number; after: Opened; madeFor: Panel } | null> => {
    const gen = ++docGen.current
    setApplying(true)
    // The icon picker closed, so it doesn't open again over the new design.
    setAdding(null)
    const run = (async () => {
      const warnings: string[] = []
      const { width: W, height: H } = displaySize(o, panelNow.current)
      /** The screen it was made for: what a frame in it is laid out on. */
      const made = displaySize(doc.orientation, panelByKey(doc.panel) ?? DEFAULT_PANEL)
      // One at a time, as when they're added: a phone holds one full-size picture at once.
      const layers: Layer[] = []
      /** Each of the file's images' ids, by its place there: what its stack calls them. */
      const imageIds: string[] = []
      /** Overtaken by something newer: what was decoded goes. */
      const overtaken = () => { for (const b of layers.flatMap(bitmapsOf)) discard(b); return null }
      for (const im of doc.images) {
        const file = new File([im.bytes], im.name || 'image', { type: im.type })
        let bitmap: ImageBitmap | undefined
        try {
          bitmap = await decodeFile(file)
          if (im.key) draftImages.set(file, { key: im.key, type: im.type })     // from the draft: kept there already
          const id = newLayerId()
          const at = im.frame ? { t: clampFramed(im.fit, im.frame, bitmap.width, bitmap.height, made.width, made.height), ...framedOn(im.frame, made) }
            : { t: clampTransform(im.fit, bitmap.width, bitmap.height, W, H) }
          layers.push({ id, ...pictureOf(bitmap, file, im.name || 'image'), ...await shownAs(bitmap, im.blend), ...at, ...(im.blank ? { blank: true as const } : {}) })
          imageIds.push(id)
        } catch { if (bitmap) discard(bitmap); imageIds.push('') /* counted below; the rest opens */ }
        if (docGen.current !== gen) return overtaken()
      }
      const lost = doc.images.length - layers.length
      if (lost) {
        warnings.push(imagesLost(lost, doc.images.length))
      }
      // Load each font before measuring, so boxes are kept on screen at their real size.
      await Promise.all(doc.boxes.map((b) => document.fonts.load(`${b.bold ? 700 : 400} ${b.size}px ${b.font}`).catch(() => [])))
      if (docGen.current !== gen) return overtaken()
      // Made for the other screen: the same way up, text, drawing, icons and QR codes keep their place about
      // the middle; turned, they're only kept on it. The screen as it is now: a tag's may have come in meanwhile.
      const madeFor = panelByKey(doc.panel) ?? DEFAULT_PANEL
      const screen = displaySize(o, panelNow.current)
      const { dx, dy } = tall(doc.orientation, madeFor) === tall(o, panelNow.current) ? centreShift(displaySize(doc.orientation, madeFor), screen) : { dx: 0, dy: 0 }
      const moved = shiftDesign(doc, dx, dy)
      const docIcons = moved.icons ?? []
      const after: Opened = {
        layers: fitLayers(layers, screen.width, screen.height), bg: doc.background, strokes: moved.strokes,
        boxes: fitBoxes(moved.boxes, screen.width, screen.height, liveMaxWidth(panelNow.current)),
        qrs: fitQrs(moved.qrs, screen.width, screen.height), icons: fitIcons(docIcons, screen.width, screen.height), adjust: doc.adjust,
        order: stackFromFile(doc.stack, { image: imageIds, qr: moved.qrs.map((q) => q.id), text: moved.boxes.map((b) => b.id), icon: docIcons.map((it) => it.id) }),
      }
      if (mine) { latest.current.settle(); latest.current.putAway() }
      commitLayers(after.layers)
      setBg(after.bg); setStrokes(after.strokes); setAdjust(after.adjust); setBoxes(after.boxes); setQrs(after.qrs); setIcons(after.icons); setOrder(after.order)
      if (!mine) setHistory({ past: [], base: after })     // a new design: Undo starts here
      setPicked(null); setTool('move'); setDesignName(doc.name); setFromSlot(from)
      setPeriodMin(String(doc.periodMin !== null && PERIODS.some((p) => p.v === doc.periodMin) ? doc.periodMin : 0))
      return { warnings, lost, after, madeFor }
    })()
    opening.current = run
    const done = () => {
      if (opening.current === run) opening.current = null
      if (docGen.current === gen) setApplying(false)
    }
    run.then(done, done)
    return run
  }
  /** Open it, turning the tag's orientation to the file's first if asked. One of
   *  My templates (`mine`) comes in with its photo slot picked, for its Add photo,
   *  but a phone's next tap ends the banner, so what that has to say comes first. */
  const finishOpen = async (doc: DesignDoc, warnings: string[], turn: boolean, from: SlotRef | null, mine = false): Promise<string> => {
    // Over an open nothing has changed since: its Undo goes back past both.
    const undo = opened ? { ...opened.undo, turned: opened.undo.turned || turn } : snapshot(turn)
    const open = { undo, from, mine }
    going.current = open
    const o = turn ? sameView(doc.orientation, panelByKey(doc.panel) ?? DEFAULT_PANEL, panelNow.current) : orientation
    if (turn) onSetOrientation?.(o)
    setPending(null)
    setOpened(null)
    const done = await applyDoc(doc, o, from, mine)
    if (going.current === open) going.current = null
    if (!done) return from || mine ? '' : `Didn't open “${doc.name}”: you chose something else meanwhile.`
    const here = panelNow.current
    const short = Math.min(here.nativeWidth, here.nativeHeight)
    const big = done.after.qrs.filter((q) => qrProblem(q.text, q.ecc, qrMaxVersion(short))).length
    const fitted = done.madeFor.key !== here.key
      ? [`It was made for the ${done.madeFor.name} screen, and is fitted to this tag's ${here.name} one: have a look at the edges.`,
        ...(big ? [`${big === 1 ? 'A QR code in it holds' : `${big} QR codes in it hold`} too much to scan on this screen: pick ${big === 1 ? 'it' : 'each'} for what to do.`] : [])]
      : tall(doc.orientation, done.madeFor) !== tall(o, here) ? [`It was made for a ${orientationLabel(doc.orientation, done.madeFor).toLowerCase()} screen: have a look at the edges.`] : []
    const said = [...warnings, ...fitted, ...done.warnings]
    setOpened({ name: openedName(doc, from), warnings: said, undo, after: done.after })
    setRestored(null)
    if (mine) {
      const slot = done.after.layers.find((l) => l.blank)
      if (slot) setPicked({ kind: 'image', id: slot.id })
      if (narrow && said.length) setAskOpened((n) => n + 1)
      else if (narrow && slot) setAskPhoto((n) => n + 1)
      else if (narrow) setAskFrame((n) => n + 1)
    }
    if (from) return ''
    return `Opened “${doc.name}”.${mine && !undesigned ? ' Undo brings your design back.' : ''}`
  }
  /* A slot's design is for this tag's session, and My templates are behind a
   * PIN: on its way in when that ends, or the tag wants its PIN, one goes no further. */
  const sessionTag = useRef(tagId)
  useEffect(() => {
    if (sessionTag.current === tagId && !gated) return
    sessionTag.current = tagId
    ++pinGone.current
    setPending((p) => (p?.from || p?.mine ? null : p))
    if (going.current?.from || going.current?.mine) { ++docGen.current; setApplying(false) }
  }, [tagId, gated])
  /* And with no PIN in, nothing's said of My templates, not even that they're
   * full, and what's been said goes. */
  const pinIn = !!tagId && !gated
  const pinNow = useRef(pinIn)
  /** Until when a toast about them may be up: one that went well fades, an error stays until it's dismissed. */
  const saidUntil = useRef(0)
  useEffect(() => {
    pinNow.current = pinIn
    if (!pinIn && Date.now() < saidUntil.current) { saidUntil.current = 0; void runLocal('', async () => {}) }
  }, [pinIn, runLocal])
  /** `runLocal`, for what may name a template. */
  const runMine: Run = useCallback((label, fn, opts) => runLocal(label, async () => {
    try {
      const said = await fn()
      if (!pinNow.current) return ''
      if (said) saidUntil.current = Date.now() + TOAST_MS
      return said
    } catch (e) {
      if (!pinNow.current) return ''
      saidUntil.current = Infinity
      throw e
    }
  }, opts), [runLocal])
  /** A finger or mouse is down, on the picture or anything else, with the Opened banner up. */
  const [pressed, setPressed] = useState(false)
  const bannerUp = !!opened
  useEffect(() => {
    if (!bannerUp) return
    const down = () => setPressed(true), up = () => setPressed(false)
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', up, true)
    return () => {
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', up, true)
      setPressed(false)
    }
  }, [bannerUp])
  // Opening's Undo is for going straight back: the first edit afterwards ends it, once
  // it's let go. With a press under way, the banner going would move what's under it.
  useEffect(() => {
    if (opened && !interacting && !pressed && !sameEdit(opened.after, edit)) setOpened(null)
  }, [opened, edit, interacting, pressed])

  /* ------------------------------------------------- kept across a reload */
  /* The editor is kept in this browser (lib/draft.ts) a second after it last changed, so a reload, or a
   * phone dropping the tab, doesn't lose it; images are stored once, then only the text. It's put back in
   * the editor only: nothing goes to the tag, and the tag's orientation is left as it is. */
  const [restored, setRestored] = useState<{
    warnings: string[]
    /** A newer design couldn't be kept, so this is an earlier one. */
    stale: boolean
    /** Something was left out: the kept draft isn't saved over until the user says so. */
    holding: boolean
    /** Images were left out, which trying again might bring back. */
    retry: boolean
    /** A version 1 photo that wasn't showing (Plain colour was chosen), to add back if wanted. */
    setAside: DesignImage | null
  } | null>(null)
  const holding = restored?.holding ?? false
  /** The kept draft has been looked for: until then, nothing is saved over it. */
  const [draftRead, setDraftRead] = useState(false)
  /** The text last kept (null: none), so an unchanged design isn't written again. */
  const draftKept = useRef<string | null>(null)
  /** The keys of the image records kept now (lib/draft.ts). */
  const draftStored = useRef(new Set<string>())
  /** Draft work in turn: one save's images and text never cross another save, or a clear. */
  const draftQueue = useRef<Promise<void>>(Promise.resolve())
  const queueDraft = (job: () => Promise<void>) => { draftQueue.current = draftQueue.current.then(job).catch(() => {}) }
  /** Bumps with each save and Start fresh: a save overtaken by a newer one is dropped. */
  const draftSeq = useRef(0)
  /** A save failed and the user was told: once, until one works again. */
  const draftFailed = useRef(false)
  const orientationNow = useRef(orientation)
  useEffect(() => { orientationNow.current = orientation }, [orientation])

  /** Put the kept draft back in the editor. Anything left out holds the kept
   *  draft as it is, so the user can try again or let it go. */
  const restoreDraft = async (kept: KeptDraft) => {
    const { doc, warnings, setAside } = parseDesign(kept.text, { stored: kept.image, setAside: true })
    draftStored.current = new Set(kept.keys)
    const done = await applyDoc(doc, orientationNow.current)
    if (!done) return
    const all = [...warnings, ...done.warnings]
    if (setAside) all.push("It had a photo set aside that wasn't showing, so it was left out.")
    draftKept.current = kept.text
    setRestored({ warnings: all, stale: kept.stale, holding: all.length > 0, retry: warnings.length + done.warnings.length > 0, setAside })
  }
  useEffect(() => {
    let live = true
    void (async () => {
      try {
        const kept = await loadDraft()
        if (live && kept) await restoreDraft(kept)
      } catch { /* unreadable: the editor starts empty, and the draft stays */ } finally {
        if (live) setDraftRead(true)
      }
    })()
    return () => { live = false }
    // Once, when the editor first opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const retryDraft = () => runLocal('', async () => {
    const kept = await loadDraft()
    if (!kept) throw new Error('Your last design is no longer kept in this browser.')
    await restoreDraft(kept)
  })
  /** Let go of what the draft left out: saving resumes, over the kept draft. */
  const letGo = () => setRestored((r) => r && { ...r, warnings: [], holding: false, retry: false, setAside: null })
  /** Put a set-aside photo back, as the background it was. */
  const addSetAside = (im: DesignImage) => runLocal('', async () => {
    const file = new File([im.bytes], im.name || 'photo', { type: im.type })
    let bitmap
    try { bitmap = await decodeFile(file) } catch { throw new Error("That photo couldn't be opened in this browser.") }
    if (liveLayers.current.length >= MAX_IMAGES) { discard(bitmap); throw new Error(`A design holds ${MAX_IMAGES} images at most.`) }
    const layer: Layer = { id: newLayerId(), ...pictureOf(bitmap, file, im.name || 'photo'), t: clampTransform(im.fit, bitmap.width, bitmap.height, DW, DH) }
    commitLayers([layer, ...liveLayers.current])
    setAdjust((a) => (a.mode === NO_DITHER ? { ...a, mode: DITHER_MODES[0].mode } : a))
    pickImage(layer.id); setTool('move')
    letGo()
  })
  /** The kept draft is now behind what's on screen: marked so, and the user told once. */
  const draftNotKept = async () => {
    draftKept.current = null
    await markDraftStale()
    if (draftFailed.current) return
    draftFailed.current = true
    say('err', "This browser couldn't keep your latest changes (it may be out of space). Save the design as a file to keep it safe.")
  }
  useEffect(() => {
    // Not mid-drag, nor while a design goes in, nor over a draft that lost something.
    if (!draftRead || holding || interacting || applying) return
    const t = setTimeout(() => {
      const seq = ++draftSeq.current
      const d = { name: designName, panel: panel.key, orientation, background: bg, strokes, boxes, qrs, icons, stack: stackToFile(stack, ids), adjust, periodMin: Number(periodMin) }
      queueDraft(async () => {
        if (seq !== draftSeq.current) return
        // Nothing made yet (or everything cleared): nothing to keep.
        if (!layers.length && !strokes.length && !boxes.length && !qrs.length && !icons.length && bg === 'white') {
          if (draftKept.current !== null) { draftKept.current = null; draftStored.current.clear(); await clearDraft() }
          return
        }
        // Each image is written once, the first time a draft names it.
        const images: DraftImage[] = []
        for (const l of layers) {
          let kept = draftImages.get(l.file)
          if (!kept || !draftStored.current.has(kept.key)) {
            let made
            try { made = await portable(l, 0) } catch { return }    // it couldn't be redrawn: the last draft stays
            kept = { key: kept?.key ?? newDraftKey(), type: made.image.type }
            if (!await keepDraftImage(kept.key, made.image.bytes)) { await draftNotKept(); return }
            draftImages.set(l.file, kept)
            draftStored.current.add(kept.key)
          }
          images.push({ key: kept.key, type: kept.type, name: l.name, fit: l.t, blend: l.blend, frame: l.frame, blank: l.blank })
        }
        const text = encodeDraft(d, images, DRAFT_TIME)
        if (seq !== draftSeq.current || text === draftKept.current) return
        const keys = images.map((im) => im.key)
        if (!await saveDraft(text, keys)) { await draftNotKept(); return }
        draftKept.current = text
        draftStored.current = new Set(keys)
        draftFailed.current = false
      })
    }, 1000)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftRead, holding, interacting, applying, layers, bg, strokes, boxes, qrs, icons, order, adjust, designName, periodMin, orientation])
  /** What Clear and templates put away beyond the picture (the name and refresh setting), for Undo to
   *  bring back with it. Latest last. */
  const cleared = useRef<{ edit: Edit; name: string; periodMin: string }[]>([])
  const putAway = () => { cleared.current = [...cleared.current, { edit, name: designName, periodMin }].slice(-UNDO_STEPS) }
  /** Empty the editor, as one step Undo can take back (Start fresh forgets the history and the draft). A
   *  draft that's holding stays as it is until its banner is answered. */
  const clearDesign = () => {
    settle()                                     // what's here becomes the step Undo goes back to
    ++docGen.current                             // images still decoding for it are dropped
    putAway()
    commitLayers(START.layers)
    setBg(START.bg); setStrokes(START.strokes); setBoxes(START.boxes); setQrs(START.qrs); setIcons(START.icons); setOrder(START.order); setAdjust(START.adjust)
    setDesignName(''); setPeriodMin('0'); setPicked(null); setTool('move')
    setOpened(null); setFromSlot(null)
    setRestored((r) => (r?.holding ? r : null))
    say('ok', 'Cleared. Undo brings it all back.')
  }
  const templatesNow = useRef(!!templatesShown)
  useEffect(() => { templatesNow.current = !!templatesShown }, [templatesShown])
  /** A template picked on the Templates tab is going in: the editor shows, unless another tab's been
   *  picked since. Picked by keyboard, the picture takes the focus (a click's isn't moved, or the arrow
   *  keys would move the picture's selection). */
  const showPicked = () => {
    if (!templatesNow.current) return
    const a = document.activeElement
    let keys = false
    try { keys = !!a && !!templatesHost?.contains(a) && a.matches(':focus-visible') } catch { keys = true }
    if (keys) setAskFocus((n) => n + 1)
    onOpened?.()
  }
  /**
   * Replace the design with a template laid out for this screen, one step for Undo. It never turns the
   * tag, and it's in the usual stacking order (an old order could lay a template's band over its text).
   * The palette stays; no name, so saving names the file from its first line of text. A photo slot's
   * placeholder (`pic`) comes in selected; a temperature in the °F/°C setting's unit.
   */
  const putTemplate = (t: Template, pic: Picture | null) => {
    const d = layoutTemplate(t, screen, canvasMeasure, QR_DEFAULTS.margin, unit)
    showPicked()
    setAdding(null)
    settle()
    ++docGen.current
    if (pic) ++slotsPut.current
    putAway()
    const slot: Layer | null = pic && d.photo && {
      id: newLayerId(), ...pic, t: frameFit(pic.bitmap.width, pic.bitmap.height, DW, DH, d.photo.frame, 'cover'), ...framedOn(d.photo.frame, screen), blank: true,
    }
    commitLayers(slot ? [slot] : START.layers)
    setBg(d.background); setStrokes(d.strokes); setBoxes(d.boxes); setQrs(d.qrs); setIcons(d.icons); setOrder(START.order)
    setAdjust({ ...START.adjust, palette: adjust.palette })
    setDesignName(''); setPeriodMin(String(d.periodMin)); setPicked(slot && { kind: 'image', id: slot.id }); setTool('move')
    setOpened(null); setPending(null); setFromSlot(null)
    setRestored((r) => (r?.holding ? r : null))
    if (!undesigned) say('ok', 'Undo brings your design back.')
    if (narrow && slot) setAskPhoto((n) => n + 1)
    else if (narrow) setAskFrame((n) => n + 1)
  }
  /** A template, its placeholder made first if it has a photo slot: tapping another meanwhile, or a new design, calls it off. */
  const applyTemplate = (t: Template) => {
    const gen = docGen.current, asked = ++templateAsked.current
    const { photo } = layoutTemplate(t, screen, canvasMeasure)
    if (!photo) { putTemplate(t, null); return }
    photoFile(photo).then(readPicture).then((pic) => {
      if (docGen.current !== gen || templateAsked.current !== asked) discard(pic.bitmap)
      else latest.current.putTemplate(t, pic)
    }).catch(() => say('err', "That template couldn't be drawn in this browser."))
  }
  // After a wait, what's in the editor by then: what these take from a render may be out of date.
  useEffect(() => { latest.current = { settle, putAway, putTemplate } })
  /** Put the editor back as it opens the first time, and forget the draft. */
  const startFresh = () => {
    ++docGen.current
    ++draftSeq.current
    setApplying(false)
    commitLayers(START.layers)
    setBg(START.bg); setStrokes(START.strokes); setBoxes(START.boxes); setQrs(START.qrs); setIcons(START.icons); setOrder(START.order); setAdjust(START.adjust)
    setHistory({ past: [], base: START })
    setDesignName(''); setPeriodMin('0'); setPicked(null); setTool('move')
    setOpened(null); setPending(null); setRestored(null); setFromSlot(null)
    cleared.current = []
    draftKept.current = null
    queueDraft(async () => { draftStored.current.clear(); await clearDraft() })
  }

  /* A picture is closed once nothing can bring it back -- not the design, Undo
   * or Undo open -- rather than whenever the browser gets round to it: each is
   * up to 16 MB decoded, and a phone runs short. */
  useEffect(() => {
    const keep = new Set(liveLayers.current.flatMap(bitmapsOf))
    const add = (es: Edit[]) => { for (const b of es.flatMap(picturesOf)) keep.add(b) }
    add([...history.past, history.base])
    if (opened) add([opened.after])
    const back = going.current?.undo ?? opened?.undo
    if (back) add([back, ...back.history.past, back.history.base])
    for (const b of held.current) if (!keep.has(b)) { b.close(); held.current.delete(b) }
  }, [layers, history, opened])

  /** Show the editor and open a design read from a file or a slot (`from`), asking first when it's for
   *  the other shape of screen. */
  const openDoc = (doc: DesignDoc, warnings: string[], from: SlotRef | null, mine = false) => {
    if (mine) showPicked()
    else onOpened?.()
    const docPanel = panelByKey(doc.panel) ?? DEFAULT_PANEL
    if (tall(doc.orientation, docPanel) !== tall(orientation, panel)) {
      setPending({ doc, warnings, from, mine })
      return from ? '' : `“${doc.name}” is for a ${orientationLabel(doc.orientation, docPanel).toLowerCase()} screen: choose how to open it.`
    }
    return finishOpen(doc, warnings, false, from, mine)
  }
  const openDesignFile = (f: File) => runLocal('', async () => {
    if (f.size > MAX_DESIGN_FILE_BYTES) throw new Error('That file is too big to be a BirB Tag design.')
    const { doc, warnings } = parseDesign(await f.text())
    doc.name ||= baseName(f.name)
    return openDoc(doc, warnings, null)
  })
  // Once the kept draft has gone in, so Undo open goes back to it.
  useEffect(() => {
    if (!slotDesign || !draftRead) return
    onSlotDesignTaken?.()
    const { text, from } = slotDesign
    void runLocal('', async () => {
      let read
      try {
        if (text.length > MAX_DESIGN_FILE_BYTES) throw new DesignFileError('Too big.')
        read = parseDesign(text)
      } catch (e) {
        if (e instanceof NewerDesignError) throw e
        await dropDesign(from.tag, from.slot)     // nothing will open it: the slot says so instead
        throw new Error("This browser's copy of its design is damaged.")
      }
      return openDoc(read.doc, read.warnings, from)
    })
    // Each one asked for, once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slotDesign, draftRead])
  /** One of My templates, as a file opens, but keeping the palette (as putTemplate does). Tapping another
   *  meanwhile, or a new design, calls it off. */
  const openTemplate = async (n: number) => {
    const gen = docGen.current, asked = ++templateAsked.current, pin = pinGone.current
    const { doc, warnings } = await readTemplate(n)
    if (docGen.current !== gen || templateAsked.current !== asked || pinGone.current !== pin) return ''
    return openDoc({ ...doc, adjust: { ...doc.adjust, palette: adjust.palette } }, warnings, null, true)
  }
  /**
   * The design as a template's text, the editor's own left as it is: an image
   * left empty keeps only a placeholder in its frame, as putTemplate's, and no
   * `render` is made. What's here is what Use reads and Share gives.
   */
  const makeTemplate = async (name: string, empty: readonly string[]) => {
    const placeholders: ImageBitmap[] = []
    try {
      const images: Layer[] = []
      for (const l of layers) {
        if (!l.frame || !empty.includes(l.id)) { images.push({ ...l, name: templateImageName(l.blank) }); continue }
        const pic = await readPicture(await photoFile({ frame: l.frame, field: bg === 'white' ? 'yellow' : 'white', figure: 'black' }))
        placeholders.push(pic.bitmap)
        images.push({ ...l, ...pic, name: templateImageName(true), t: frameFit(pic.bitmap.width, pic.bitmap.height, DW, DH, l.frame, 'cover'), blend: undefined, blank: true })
      }
      const plain = plainQrs(qrs, DW, DH)
      const { text, fits, notes } = await designText({ name, panel: panel.key, orientation, background: bg, strokes, boxes, qrs: plain, icons, stack: stackToFile(stack, ids), adjust, periodMin: period, render: null }, images)
      if (!fits) throw new Error('Too big to keep: remove an image or two.')
      return { text, swapped: plain !== qrs, notes }
    } finally { for (const b of placeholders) b.close() }
  }
  const fileBase = () => designName || (boxes.find((b) => !isLive(b) && b.text.trim())?.text.trim().split('\n')[0].slice(0, 40) ?? '')
  /** Save what's in the editor as a design file. Asks where first, from the click. */
  const saveDesign = async () => {
    if (saving.current) return        // a second click while the save dialog is open
    saving.current = true
    try {
      let target
      try {
        target = await chooseSaveFile(designFileName(fileBase()),
          { description: 'BirB Tag design', mime: 'application/json', ext: DESIGN_EXT })
      } catch (e) { say('err', `Couldn't save: ${(e as Error).message}`); return }
      if (!target) return
      await saveTo(target)
    } finally { saving.current = false }
  }
  /** Export image: the design as a PNG, as the tag shows it or in full colour. Asks where first, from the click. */
  const [exportOpen, setExportOpen] = useState(false)
  // On a computer it opens at the foot of the left column, maybe below what shows: into view.
  useEffect(() => { if (exportOpen && !matchMedia(NARROW).matches) bringIn(document.getElementById(exportId)) }, [exportOpen, exportId])
  const exportImage = async (kind: 'tag' | 'color') => {
    if (saving.current) return
    saving.current = true
    try {
      const name = `${designFileName(fileBase()).slice(0, -DESIGN_EXT.length)}-${kind === 'tag' ? 'tag' : 'colour'}.png`
      let target
      try { target = await chooseSaveFile(name, { description: 'PNG picture', mime: 'image/png', ext: '.png' }) }
      catch (e) { say('err', `Couldn't save: ${(e as Error).message}`); return }
      if (!target) return
      const t = target
      await runLocal('', async () => {
        const im: RenderImage = await (kind === 'tag' ? tagPng : colorPng)(scene())
        const saved = await t.write(new Blob([im.bytes], { type: im.type }))
        return `Saved “${saved}”, ${im.width}×${im.height}.`
      })
    } finally { saving.current = false }
  }
  /** The design as it is now, for pictures of it (lib/render.ts): live values as the preview shows them. */
  const scene = (): Scene => ({
    panel, orientation, images: layers, background: bg, strokes, boxes, qrs, icons, order, adjust, periodMin: period, readings, clock: phoneClock(),
  })
  /** What a slot keeps of it: no pictures of it, and all the rest as a design file has it. */
  const slotText = async () => {
    try {
      const { text, fits, changed } = await designText({ name: designName, panel: panel.key, orientation, background: bg, strokes, boxes, qrs, icons, stack: stackToFile(stack, ids), adjust, periodMin: period, render: null }, layers)
      return fits ? { text, changed } : null
    } catch { return null }
  }
  const saveTo = (target: SaveTarget) =>
    runLocal('', async () => {
      const name = baseName(target.name)
      // Pictures of it go in too, for showing it without the editor; the design is what's opened.
      let render: DesignRender | null = null
      try { render = await renderScene(scene()) } catch { /* saved without them */ }
      const { text, fits, notes } = await designText({ name, panel: panel.key, orientation, background: bg, strokes, boxes, qrs, icons, stack: stackToFile(stack, ids), adjust, periodMin: period, render }, layers)
      if (!fits) {
        throw new Error(`Not saved: this design is too big for one file, even with its images saved smaller (a design file holds ${MAX_DESIGN_FILE_BYTES / 2 ** 20} MB). Remove an image or two, then save again.`)
      }
      const saved = await target.write(new Blob([text], { type: 'application/json' }))
      setDesignName(name)
      return `Saved “${saved}”.${notes.length ? ` ${notes.join(' ')}` : ''}`
    })
  useEffect(() => {
    if (ioRef) ioRef.current = { save: () => void saveDesign(), open: () => fileInput.current?.click(), text: slotText }
  })
  const set = <K extends keyof Adjust>(k: K, v: Adjust[K]) => setAdjust((a) => ({ ...a, [k]: v }))
  const hasLive = liveBoxes.length > 0

  const send = () => {
    if (!hasLive) {
      void run('Sent — the tag is refreshing', async () => { await link.pushFrame(frame) })
      return
    }
    if (!blob) return
    // Straight to the screen, a picture can't carry live text: today's values
    // go in. A slot keeps them updating.
    const baked = renderLive(frame, blob, readings, phoneClock(), panel)
    void run(caps.live ? "Sent with today's values — save it to a slot to keep them updating" : 'Sent — values are frozen on this firmware',
      async () => { await link.pushFrame(baked) })
  }


  // On a computer, anything newly selected (or a drawing tool): its settings come into view, however it was
  // picked. Not on letting go of one (the background row brings Picture's instead).
  useEffect(() => { if (pickedKey && !matchMedia(NARROW).matches) showTop(settingsBox.current) }, [pickedKey])
  useEffect(() => { if (drawing && !matchMedia(NARROW).matches) showTop(settingsBox.current) }, [drawing])
  const toolDef = TOOLS.find((t) => t.value === tool) ?? TOOLS[0]
  const selSize = sel ? boxSize(sel, liveW) : null
  /** How far the selected text can go, each way: its two extremes from keepTextOn. */
  const selRange = selSize && (() => {
    const lo = keepTextOn(-Infinity, -Infinity, selSize.w, selSize.h, DW, DH), hi = keepTextOn(Infinity, Infinity, selSize.w, selSize.h, DW, DH)
    return { x: [Math.ceil(lo.x), Math.floor(hi.x)], y: [Math.ceil(lo.y), Math.floor(hi.y)] }
  })()
  const selBad = sel && isLive(sel) ? compileTemplate(sel.text).bad : []
  /** The rows that can be moved about, top first: all but live text. */
  const baked = rows.slice(pinned)
  /** The selected image's place among them, from the bottom. */
  const selAt = selImg ? baked.length - 1 - baked.findIndex((r) => r.kind === 'image' && r.id === selImg.id) : -1
  const selRect = selImg ? photoRect(selImg.bitmap.width, selImg.bitmap.height, DW, DH, selImg.t) : null
  const selCentre = selImg && centreOf(selImg)
  const selCovers = selImg ? coversScreen(selImg) : false
  const selSides = selImg?.frame ? frameSides(sizeBase(selImg.id, selImg.frame), DW, DH) : null
  const full = layers.length >= MAX_IMAGES
  /** The selected QR code as it's drawn, and what its settings say about what's typed. */
  const selQrAt = selQr ? placeQr(selQr, DW, DH) : null
  const qrCentre = { x: Math.floor((DW - (selQrAt?.side ?? 0)) / 2), y: Math.floor((DH - (selQrAt?.side ?? 0)) / 2) }
  const qrErr = qrShown ? qrProblem(qrShown.text, qrShown.ecc, qrMax) : null
  const qrBytes = qrShown ? utf8Length(qrShown.text) : 0
  const qrLevel = QR_LEVELS.find((l) => l.ecc === qrShown?.ecc) ?? QR_LEVELS[1]
  /** What lies over the selected code, in words: "text", "another QR code". */
  const qrOver = selQr ? [cover.byText.has(selQr.id) && 'text', cover.byCode.has(selQr.id) && 'another QR code',
    cover.byImage.has(selQr.id) && 'an image', cover.byIcon.has(selQr.id) && 'an icon', cover.byDrawing.has(selQr.id) && 'drawing'].filter((w): w is string => !!w) : []
  const qrsCovered = qrs.filter((q) => cover.any.has(q.id)).length
  const qrFull = qrs.length >= MAX_QR
  /** What there is to select and drag on the picture. */
  const kinds = [hasImages && 'image', boxes.length > 0 && 'text', icons.length > 0 && 'icon', qrs.length > 0 && 'QR code'].filter((k): k is string => !!k)
  /** The selected icon's box, and where Centre puts it; the most its size goes to on this screen (more, if a file made it bigger). */
  const selIconBox = selIcon ? iconBox(selIcon) : null
  const iconCentre = { x: Math.floor((DW - (selIconBox?.w ?? 0)) / 2), y: Math.floor((DH - (selIconBox?.h ?? 0)) / 2) }
  const iconMax = Math.max(selIcon?.size ?? 0, Math.min(ICON_SIZE[1], Math.max(DW, DH)))
  /** An image's place among the layers, in words. */
  const stackPlace = (i: number) => `${i + 1} of ${baked.length}${baked.length < 2 ? '' : i === baked.length - 1 ? ' · top' : i === 0 ? ' · bottom' : ''}`
  /** A drawing layer's name: which one it is, bottom first, when there's more than one. */
  const drawingName = (id: string) => {
    const all = stack.filter((r) => r.kind === 'drawing')
    return all.length > 1 ? `Drawing ${all.findIndex((r) => r.id === id) + 1}` : 'Drawing'
  }
  const drawingLines = (id: string) => strokes.filter((s) => strokeLayerId(s) === id).length
  const lines = (n: number) => `${n} ${n === 1 ? 'line' : 'lines'}`
  const rowOf = (r: LayerRef): LayerRow => {
    const key = `${r.kind} ${r.id}`, on = picked?.kind === r.kind && picked.id === r.id
    if (r.kind === 'image') {
      const l = layers.find((o) => o.id === r.id)
      return { key, on, name: l?.name ?? 'Image', thumb: l && <Thumb bitmap={l.bitmap} /> }
    }
    if (r.kind === 'drawing') return { key, on, name: `${drawingName(r.id)} · ${lines(drawingLines(r.id))}`, icon: faPen }
    if (r.kind === 'icon') {
      const it = icons.find((o) => o.id === r.id)
      return { key, on, name: it?.name ?? 'Icon', thumb: it && <span className="grid h-7 w-7 shrink-0 place-items-center"><IconShape icon={it} className="h-4 w-4" /></span> }
    }
    if (r.kind === 'qr') {
      const q = qrs.find((o) => o.id === r.id)
      const covered = cover.any.has(r.id)
      return { key, on, name: q?.text.split('\n').find((l) => l.trim())?.trim() ?? 'QR code', icon: covered ? faTriangleExclamation : faQrcode, warn: covered,
        note: covered ? '(covered: may not scan)' : undefined }
    }
    const b = boxes.find((o) => o.id === r.id)
    return { key, on, name: b?.text.split('\n')[0] || '(empty)', icon: faFont, live: !!b && isLive(b) }
  }

  const pendingPanel = pending ? panelByKey(pending.doc.panel) ?? DEFAULT_PANEL : null
  const madeFor = pending && pendingPanel ? displaySize(pending.doc.orientation, pendingPanel) : null
  const empty = !layers.length && !strokes.length && !boxes.length && !qrs.length && !icons.length
  /** No design here for a template to replace: the palette is for every design, and it stays. */
  const undesigned = empty && bg === START.bg && !designName && periodMin === '0'
  /** Nothing for Clear to clear: the editor as it first opens. */
  const blank = undesigned && (Object.keys(START.adjust) as (keyof Adjust)[]).every((k) => adjust[k] === START.adjust[k])

  /* The tip for what's happening now (components/Tips.tsx): what a tap or a drag on the picture will do. */
  const [tipsOn, setTipsOn] = useTips()
  const toolRow = useRef<HTMLDivElement>(null)
  const actionsBox = useRef<HTMLDivElement>(null)

  /* On a phone the design file row goes to the foot of the page, and once the picture is scrolled away a
   * small copy of it stays under the header. */
  /** How tall the small picture is, on a phone once the picture is scrolled away: at most 24vh, and a
   *  tall one 170 px, a wide one 64vw and 260 px wide. */
  const miniTall = DH > DW ? 'min(24vh, 170px)' : `min(${+(64 * DH / DW).toFixed(3)}vw, ${+(260 * DH / DW).toFixed(2)}px, 24vh)`
  /** The header is out of the way (scrolling down): the small copy takes its place. */
  const barsAway = useBarsHidden()
  /** On a phone, what's brought into view clears the small picture's bar or the reconnect bar (bringIn adds
   *  the header when it'll be there); elsewhere the settings column's line (--pane-top). */
  const clearOfBars = narrow
    ? { scrollMarginTop: reconnectBar ? 'calc(var(--recon-h, 0px) + 1rem)' : `calc(${miniTall} + 2rem)` }
    : undefined
  const frameId = useId()
  // After the tab's own scroll to the top, which showing the editor brings.
  useEffect(() => { if (askFrame) scrollToId(frameId) }, [askFrame, frameId])
  // Shown by then: a hidden pane's can't take it. Its scroll is the editor's own (askPhoto, askFrame).
  useEffect(() => { if (askFocus) wrap.current?.focus({ preventScroll: true }) }, [askFocus])
  /** The pictures Save as template can leave empty. */
  const framed = layers.filter((l) => l.frame && !l.blank)
  const frameBox = useRef<HTMLDivElement>(null)
  const [frameAway, setFrameAway] = useState(false)
  useEffect(() => {
    const el = frameBox.current
    if (!narrow || !el || typeof IntersectionObserver !== 'function') return
    // Below the 64 px header: away once less than a third of it shows, scrolled up past it.
    // The latest of a batch: a smooth scroll can bring two, and the first is already out of date.
    const io = new IntersectionObserver((es) => { const e = es[es.length - 1]; setFrameAway(e.intersectionRatio < 0.34 && e.boundingClientRect.top < 64) },
      { rootMargin: '-64px 0px 0px 0px', threshold: [0, 0.34, 0.67, 1] })
    io.observe(el)
    return () => io.disconnect()
  }, [narrow])
  const miniRef = useCallback((m: HTMLCanvasElement | null) => { mini.current = m; copyPicture(m, canvas.current) }, [])
  const shotRef = useCallback((m: HTMLCanvasElement | null) => { shot.current = m; copyPicture(m, canvas.current) }, [])
  const tip: { id: string; text: string; more?: string } | null = applying ? null
    : sel ? (isLive(sel)
      ? { id: 'live', text: "Drag the live value to move it, off the edges too: the tag leaves off what's off the screen. Arrow keys nudge it." }
      : { id: 'text', text: 'Drag the text to move it, off the edges too, as long as some of it stays on. Arrow keys nudge it; Shift nudges 10 px.' })
    : selImg ? { id: 'image', text: 'Drag the image to move it. Pinch with two fingers to zoom and turn it, or Ctrl + scroll to zoom.' }
    : selQr ? { id: 'qr', text: 'Drag the QR code to move it, or use the arrow keys. It always stays whole on the screen, so phones can scan it.' }
    : selIcon ? { id: 'icon', text: 'Drag the icon to move it, off the edges too, as long as some of it stays on. Arrow keys nudge it.' }
    : tool === 'text' ? { id: 'tool-text', text: "Tap the picture where the text should go, then type. Tap text, an icon or a QR code that's already there to move it." }
    : drawing ? { id: 'draw', text: `${toolDef.name}: draw right on the tag. Undo, above it, takes back the last line.` }
    : kinds.length ? {
      id: 'move', text: 'Tap an image, text, an icon or a QR code to select it, and drag to move it. Pinch to zoom and turn an image. Tap the background to let go.',
      more: 'With the keyboard, Tab to the picture: arrow keys move what is selected, Delete removes it and Esc lets go.',
    }
    : { id: 'empty', text: 'Start with the buttons on the tag: a template, images, text, an icon or a QR code. Or pick a tool above it to draw.' }
  const hideTips = () => {
    setTipsOn(false)
    say('ok', 'Tips are off. “Show tips” under the picture, or Tools, turns them back on.')
  }

  /** Saving to a slot first (it's quick, and the button brings it back), then showing. */
  const sendButtons = (
    <>
      <div className="grid grid-cols-2 gap-2">
        <Button variant="accent" size="lg" className="whitespace-nowrap !px-3" icon={faFloppyDisk}
                disabled={applying || (hasLive && (!blob || !caps.known))} onClick={() => onSaveToSlot(fromSlot)}>Save to slot</Button>
        <Button size="lg" className="whitespace-nowrap !px-3" icon={faPaperPlane}
                disabled={busy || painting || gated || applying || (hasLive && !blob)} onClick={send}>Show on tag</Button>
      </div>
    </>
  )
  const fileTools = (
    <>

      {/* A design file keeps everything editable, on this computer. */}
      <div className="flex flex-wrap items-center gap-2 border-t border-dashed border-line px-1 pt-3">
        <span className="mr-auto flex min-w-0 items-center gap-2 font-display text-[13px] font-semibold text-muted">
          <Icon icon={faFileLines} className="text-[12px]" />
          <span className="truncate" title={designName || undefined}>{designName || 'Design file'}</span>
        </span>
        <Button size="sm" icon={faFileArrowDown} onClick={() => void saveDesign()}>Save as file</Button>
        <Button size="sm" icon={faFolderOpen} onClick={() => fileInput.current?.click()}>Open file</Button>
        <Button size="sm" icon={faFileArrowDown} aria-expanded={exportOpen} aria-controls={exportId} onClick={() => setExportOpen((v) => !v)}>
          Export image
        </Button>
      </div>
      {exportOpen && (
        <div id={exportId} className="scroll-mb-2 space-y-2 rounded-block border border-line bg-card p-3">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" icon={faFileImage} disabled={applying} onClick={() => void exportImage('tag')}>
              As on the tag <span className="font-mono text-[11px] font-medium">{DW}×{DH}</span>
            </Button>
            <Button size="sm" icon={faFileImage} disabled={applying} onClick={() => void exportImage('color')}>
              Full colour <span className="font-mono text-[11px] font-medium">{DW * COLOR_SCALE}×{DH * COLOR_SCALE}</span>
            </Button>
          </div>
          <Hint>
            A PNG of the design: in the tag's four inks, exactly as the preview shows it, or in full colour before it's turned
            into inks. Save as file puts both in the design file too.
          </Hint>
        </div>
      )}
    </>
  )

  /** The images' look in one tap (lib/image.ts LOOK_PROFILES): all but Colours. None lit once a slider has moved. */
  const profile = profileOf(adjust)
  const profiles = (
    <Field group label="Profile">
      <div className="flex flex-wrap gap-1.5">
        {LOOK_PROFILES.map((p) => (
          <Button key={p.key} size="sm" variant={profile === p.key ? 'primary' : 'soft'} aria-pressed={profile === p.key} title={p.hint}
                  onClick={() => setAdjust((a) => ({ ...a, ...p.adjust }))}>{p.label}</Button>
        ))}
      </div>
    </Field>
  )
  /** The images' look: how they're dithered. With the picture's settings, and beside a selected image's. */
  const dithering = (
    <Field label="Dithering">
      <Select value={adjust.mode} onChange={(e) => set('mode', Number(e.target.value))}>
        {DITHER_MODES.map((m) => <option key={m.key} value={m.mode}>{m.label}</option>)}
      </Select>
    </Field>
  )
  /** Colours: the inks the images are dithered against and the preview shows. In the picture's Look and beside a selected image's. */
  const colours = (
    <Field label="Colours">
      <Select value={adjust.palette} onChange={(e) => set('palette', e.target.value as PaletteKey)}>
        {Object.entries(PALETTES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
      </Select>
    </Field>
  )
  const imageLook = (
    <>
      {/* The options say what it is, so no label on screen. */}
      <Segmented size="sm" label="Image colour" value={adjust.grayscale ? 'g' : 'c'} onChange={(v) => set('grayscale', v === 'g')}
                 options={[{ value: 'c', label: 'Colour' }, { value: 'g', label: 'Greyscale' }]} />
      <Field label="Brightness" value={adjust.exposure.toFixed(2)}>
        <Slider min={0.4} max={2.2} step={0.05} value={adjust.exposure}
                onChange={(e) => set('exposure', Number(e.target.value))} />
      </Field>
      {/* Greyscale has no colour to boost or tame. */}
      {!adjust.grayscale && (
        <Field label="Colour boost" value={adjust.saturation.toFixed(2)}>
          <Slider min={0} max={2} step={0.05} value={adjust.saturation}
                  onChange={(e) => set('saturation', Number(e.target.value))} />
        </Field>
      )}
      <Disclosure title="Fine-tune">
        <Hint>Dithering turns the images into dots of {adjust.grayscale ? 'black and white' : 'the four inks'}. Drawing, QR codes and text are never dithered: they go on in the exact inks.</Hint>
        <Field label="Lift shadows" value={adjust.shadows.toFixed(2)}>
          <Slider min={0} max={1} step={0.05} value={adjust.shadows} onChange={(e) => set('shadows', Number(e.target.value))} />
        </Field>
        <Field label="Soften highlights" value={adjust.highlights.toFixed(2)}>
          <Slider min={0} max={1} step={0.05} value={adjust.highlights} onChange={(e) => set('highlights', Number(e.target.value))} />
        </Field>
        {/* These two only work with measured Colours: the library leaves them out for the idealised inks. */}
        {adjust.palette !== 'ideal' && (
          <Field label="Even out contrast" value={adjust.tone.toFixed(2)}>
            <Slider min={0} max={1} step={0.05} value={adjust.tone} onChange={(e) => set('tone', Number(e.target.value))} />
          </Field>
        )}
        {!adjust.grayscale && adjust.palette !== 'ideal' && (
          <Field label="Tame vivid colours" value={adjust.gamut.toFixed(2)}>
            <Slider min={0} max={1} step={0.05} value={adjust.gamut} onChange={(e) => set('gamut', Number(e.target.value))} />
          </Field>
        )}
        <Field group label="Scan pattern">
          <Segmented size="sm" value={adjust.serpentine ? 'z' : 'r'} onChange={(v) => set('serpentine', v === 'z')}
                     options={[{ value: 'z', label: 'Zig-zag' }, { value: 'r', label: 'Rows' }]} />
        </Field>
        {/* The images' look only: Colours is the preview's, beside it in the Picture card alone. */}
        <Button size="sm" variant="ghost" onClick={() => setAdjust((a) => ({ ...DEFAULT_ADJUST, palette: a.palette }))}>Reset all</Button>
      </Disclosure>
    </>
  )
  /** How often live values are filled in: with the picture's settings, and beside a selected live value's. */
  const liveCard = hasLive && (
    <Card dense title="Live updates" icon={faClock}>
      <div className="space-y-4">
        {!caps.known ? (
          <Hint>Reading the tag… live text needs to know what its firmware can do.</Hint>
        ) : !caps.live ? (
          <Hint tone="warn">
            This tag's firmware can't draw live text yet, so today's values are frozen into the picture when you
            send it. Flash the latest BirB Tag firmware for live updates.
          </Hint>
        ) : (
          <>
            <Field label="Refresh">
              <Select value={periodMin} onChange={(e) => setPeriodMin(e.target.value)}>
                {PERIODS.map((p) => <option key={p.v} value={p.v}>{p.label}</option>)}
              </Select>
            </Field>
            <Hint>
              {period
                ? <>Saved with whichever slot you save this design to. <strong className="text-accent">Uses more battery:</strong> up to {Math.round(1440 / period)} repaints a day, each 20–60 s, though the tag skips one when nothing changed{usesClock ? ' — a clock always changes' : ''}. 30 min or longer is kindest to the batteries.</>
                : 'Off: the tag fills in the values each time the slot is put on screen — by the button, by cycling, or from here. Saved with whichever slot you save this design to.'}
            </Hint>
            {usesClock && !caps.clockSet && (
              <div className="flex items-center justify-between gap-3 rounded-block border border-accent/50 p-2.5">
                <Hint tone="err">The tag's clock isn't set, so times show as --:--.</Hint>
                <Button size="sm" icon={faClock} disabled={busy || painting || gated} onClick={onSyncClock}>Set clock</Button>
              </div>
            )}
          </>
        )}
        {layoutError && <Hint tone="err">{layoutError}</Hint>}
      </div>
    </Card>
  )
  /** With nothing selected, the picture's own settings take the settings' place. */
  const pictureShown = !(picking && !narrow) && !sel && !selImg && !selQr && !selIcon && !selDraw && !drawing

  /** Let go of what's selected. From the keyboard on a computer, focus goes back to the picture; not from
   *  a click, as the arrow keys would then move the bottom image. */
  const done = (keys: boolean) => { setPicked(null); if (!narrow && keys) wrap.current?.focus({ preventScroll: true }) }
  /** The background row of the layers: nothing selected, and the picture's own settings brought into view. */
  const showPicture = () => {
    setPicked(null)
    // A drawing tool's settings would stay in their place.
    if (drawing) setTool('move')
    if (!narrow) setAdding(null)
    requestAnimationFrame(() => bringIn(document.getElementById(pictureId), 'start'))
  }
  /** The layers, with adding at their head: on a phone under the settings, on a computer the left column. */
  const layersCard = (
    <Card dense title="Layers" icon={faLayerGroup}>
      <div className="space-y-3">
        {/* The Add buttons and, in one column, the icon picker they open: what the empty tag's Add icon brings into
            view, row and all, clear of the bars on a phone. */}
        <div id={iconsId} className={cx('space-y-3 scroll-mb-4', !narrow && 'scroll-mt-3 lg:[@media(height<34rem)]:scroll-mt-(--pane-top)')} style={clearOfBars}>
          {/* Each says "Add …" to a screen reader. */}
          {/* On a short screen (a phone on its side) the word is for a screen reader alone: the picker under it needs the room. */}
          <Field group label={<span className="[@media(max-height:27.5rem)]:sr-only">Add</span>}>
            {/* Two by two and the live value across the foot, for the left column at its narrowest (16rem); one row
                where there's room, so the icon picker under it shows. */}
            <div className={cx('grid grid-cols-2 gap-2 [&>button]:whitespace-nowrap [&>button]:!px-2',
              'sm:max-lg:grid-cols-5 min-[32rem]:max-lg:[@media(max-height:27.5rem)]:grid-cols-5')}>
              <Button icon={faImage} aria-label="Add images" title="Or drop them on the tag" disabled={applying || full}
                      onClick={() => addInput.current?.click()}>Image</Button>
              <Button icon={faFont} aria-label="Add text" disabled={applying} onClick={() => addBox(boxes.length ? 'Text' : 'Hello', false)}>Text</Button>
              <Button id={iconBtnId} icon={faIcons} aria-label="Add icon" aria-expanded={picking} aria-controls={picking ? pickerId : undefined}
                      disabled={applying || iconsFull} onClick={() => (picking ? setAdding(null) : openPicker())}>Icon</Button>
              <Button icon={faQrcode} aria-label="Add QR code" disabled={applying || qrFull} onClick={() => addQr(QR_START)}>QR code</Button>
              <div className="col-span-2 sm:max-lg:col-span-1 min-[32rem]:max-lg:[@media(max-height:27.5rem)]:col-span-1">
                <Select aria-label="Add a live value" value="" disabled={applying} className="!pl-2.5 !pr-7" onChange={(e) => {
                  const p = LIVE_PRESETS[Number(e.target.value)]
                  if (p) addBox(p.text(unit), true)
                }}>
                  <option value="">Live value</option>
                  {LIVE_PRESETS.map((p, i) => <option key={p.label} value={i}>{p.label}</option>)}
                </Select>
              </div>
            </div>
          </Field>
          {picking && narrow && <IconPicker id={pickerId} revealId={shortScreen ? undefined : iconsId} style={clearOfBars} onPick={addIcon} onClose={closePicker} />}
        </div>
        <LayerList dense={!narrow} rows={rows.map(rowOf)} canMove={(from, to) => canMoveRow(rows, pinned, from, to)}
                   dropAt={(mids, y, from) => dropRow(mids, y, rows, pinned, from)} onMove={shiftRow}
                   onPick={(i) => pickFromList(rows[i].kind, rows[i].id)} onRemove={(i) => removeLayer(rows[i])}
                   background={{ color: INK_CSS[bg], name: inkOpt(bg).label }} onBackground={showPicture} />
        {pinned > 0 && <Hint>Live text stays on top: the tag draws it.</Hint>}
        {qrsCovered > 0 && (
          <Hint tone="warn">
            Something lies over {qrsCovered === 1 ? 'the QR code' : `the ${qrsCovered} QR codes`} marked
            <Icon icon={faTriangleExclamation} className="mx-1 text-[10px]" /><span className="sr-only"> with a warning sign</span>,
            so {qrsCovered === 1 ? 'it' : 'they'} may not scan. Select one to see what.
          </Hint>
        )}
        {full && <Hint>A design holds {MAX_IMAGES} images at most.</Hint>}
        {qrFull && <Hint>A design holds {MAX_QR} QR codes at most.</Hint>}
        {iconsFull && <Hint>A design holds {MAX_ICONS} icons at most.</Hint>}
      </div>
    </Card>
  )
  /** What's said of a design opened, restored or made for another screen: above the picture on a phone, at
   *  the top of the settings column on a computer (so the pinned columns don't move down). */
  const banners = (
    <>
      {/* ------------------------------------------------ opened a file */}
      {pending && madeFor && (
        <div role="alert" className="space-y-3 rounded-block border-2 border-ink bg-card p-4 shadow-hard">
          <p className="flex items-start gap-2.5 text-[14px] leading-snug">
            <Icon icon={faFileLines} className="mt-0.5 text-[14px]" />
            <span className="min-w-0 break-words">
              <strong className="font-semibold">“{openedName(pending.doc, pending.from)}”</strong> was made for a {orientationLabel(pending.doc.orientation, pendingPanel!).toLowerCase()} screen
              ({madeFor.width}×{madeFor.height}), but this tag is set to {orientationLabel(orientation, panel).toLowerCase()} ({DW}×{DH}).
            </span>
          </p>
          <div className="flex flex-wrap gap-2">
            {onSetOrientation && (
              <Button size="sm" variant="primary" icon={faRotate}
                      onClick={() => { const { doc, warnings, from, mine } = pending; void (mine ? runMine : runLocal)('', () => finishOpen(doc, warnings, true, from, mine)) }}>
                Set this tag to {orientationLabel(pending.doc.orientation, pendingPanel!).toLowerCase()}
              </Button>
            )}
            <Button size="sm" onClick={() => { const { doc, warnings, from, mine } = pending; void (mine ? runMine : runLocal)('', () => finishOpen(doc, warnings, false, from, mine)) }}>
              Keep {orientationLabel(orientation, panel).toLowerCase()}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPending(null)}>Cancel</Button>
          </div>
          <Hint>Keeping it can cut off what no longer fits.</Hint>
        </div>
      )}
      {restored && !pending && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-block border border-line bg-card p-3" role="status">
          <Icon icon={faClockRotateLeft} className="text-[13px] text-muted" />
          <div className="min-w-0 flex-1 basis-48 space-y-1 text-[13px] leading-snug">
            <p>
              <strong className="font-semibold">Restored your last design.</strong>{' '}
              <span className="text-muted">This browser kept it; nothing has been sent to the tag.</span>
            </p>
            {restored.stale && <p className="text-warn">Your latest changes couldn't be kept in this browser, so this may be an earlier version.</p>}
            {restored.warnings.map((w) => <p key={w} className="text-accent">{w}</p>)}
            {restored.holding && <p className="text-muted">Until you choose, the copy this browser kept stays as it was.</p>}
          </div>
          {restored.setAside && (
            <Button size="sm" icon={faPlus} onClick={() => void addSetAside(restored.setAside!)}>Add it back</Button>
          )}
          {restored.retry && <Button size="sm" icon={faRotate} onClick={() => void retryDraft()}>Try again</Button>}
          {restored.holding && <Button size="sm" variant="ghost" onClick={letGo}>Leave it out</Button>}
          <ConfirmButton size="sm" variant="ghost" icon={faTrashCan} confirmLabel="Tap again to clear it" onConfirm={startFresh}>
            Start fresh
          </ConfirmButton>
          {!restored.holding && (
            <button type="button" aria-label="Dismiss" onClick={() => setRestored(null)}
                    className="grid h-8 w-8 shrink-0 place-items-center text-muted hover:text-ink">
              <Icon icon={faXmark} className="text-[12px]" />
            </button>
          )}
        </div>
      )}
      {opened && !pending && (
        <div id={openedId} className="flex scroll-mt-20 items-start gap-3 rounded-block border border-line bg-card p-3" role="status">
          <Icon icon={faFileLines} className="mt-1 text-[13px] text-muted" />
          <div className="min-w-0 flex-1 space-y-1 break-words text-[13px] leading-snug">
            <p><strong className="font-semibold">Opened “{opened.name}”.</strong>{!fromSlot && <span className="text-muted"> It's only in the editor until you show it or save it to a slot.</span>}</p>
            {opened.warnings.map((w) => <p key={w} className="text-accent">{w}</p>)}
          </div>
          <Button size="sm" variant="ghost" icon={faRotateLeft} className="shrink-0"
                  aria-label={`Undo opening “${opened.name}”`}
                  onClick={() => { restore(opened.undo); setOpened(null) }}>Undo open</Button>
          <button type="button" aria-label="Dismiss" onClick={() => setOpened(null)}
                  className="grid h-8 w-8 shrink-0 place-items-center text-muted hover:text-ink">
            <Icon icon={faXmark} className="text-[12px]" />
          </button>
        </div>
      )}
    </>
  )

  return (
    <div className="space-y-4">
      <input ref={fileInput} type="file" accept={`${DESIGN_EXT},.json,application/json`} className="hidden" tabIndex={-1}
             onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void openDesignFile(f) }} />
      <input ref={addInput} type="file" accept="image/*" multiple className="hidden" tabIndex={-1} disabled={full}
             onChange={(e) => { const fs = Array.from(e.target.files ?? []); e.target.value = ''; void addImages(fs) }} />
      <input ref={replaceInput} type="file" accept="image/*" className="hidden" tabIndex={-1}
             onChange={(e) => {
               const f = e.target.files?.[0], id = replacing.current
               e.target.value = ''
               // A slot's own way in, whatever template it's in by the time the picture's ready.
               if (f && id) { if (liveLayer(id)?.blank) void addImages([f], id); else replaceImage(id, f) }
             }} />

      {/* ------------------------------------------- opened, restored */}
      {narrow && banners}

    {/* One column on a phone; on a computer three: layers, picture, settings. The first two stay put under
        the bars (--bars-h) on a screen tall enough; the picture takes the height left (--room), 14.5rem being
        what's above and below it, and at least 8rem when pinned. */}
    <div className={cx('grid grid-cols-[minmax(0,1fr)] gap-4 lg:items-start',
      'lg:grid-cols-[16rem_minmax(0,1fr)_18rem] lg:gap-3 xl:grid-cols-[18rem_minmax(0,1fr)_22rem] xl:gap-5 2xl:grid-cols-[20rem_minmax(0,1fr)_25rem] 2xl:gap-6',
      'lg:[--pane-top:calc(var(--bars-h,calc(4rem_+_1px))_+_1rem)] lg:[--room:max(12rem,calc(100svh-var(--pane-top)-14.5rem))]',
      'lg:[@media(min-height:34rem)]:[--room:max(8rem,calc(100svh-var(--pane-top)-14.5rem))]')}>
      {/* ------------------------------------------------------- layers */}
      {/* Its own scroll when it's longer than the screen; the room on its right and foot keeps the cards' shadows. */}
      {!narrow && (
        <aside aria-label="Layers" className={cx('min-w-0 space-y-4 overscroll-contain lg:-mr-2 lg:pr-2 lg:pb-2', PINNED,
          'lg:[@media(min-height:34rem)]:max-h-[calc(100svh-var(--pane-top)-1rem)] lg:[@media(min-height:34rem)]:overflow-y-auto')}>
          {layersCard}
          <div className="space-y-3">{fileTools}</div>
        </aside>
      )}

      {/* ------------------------------------------------ tools and preview */}
      {/* A size container: the picture fits its width (TagFrame fit). */}
      <div className={cx('@container min-w-0 space-y-3', PINNED)} {...dropTarget}>
        <div ref={toolRow} className="@container flex gap-1.5 sm:gap-2 lg:mx-auto lg:max-w-3xl">
          {/* Tighter on a phone, so seven tools and Undo fit 320 px with room for a thumb. Words where the row has room. */}
          <Segmented size="sm" label="Tool" value={tool} onChange={chooseTool}
                     className="min-w-0 flex-1 !gap-0.5 !p-0.5 sm:!gap-1 sm:!p-1" itemClassName="!h-9 !px-1 sm:!h-8 sm:!px-2"
                     options={TOOLS.map((t) => ({ value: t.value, icon: t.icon, title: t.name,
                       label: <span className="hidden @min-[37rem]:inline">{t.label}</span> }))} />
          <Button size="sm" icon={faRotateLeft} className="!h-auto shrink-0 !px-2.5 sm:!px-3" disabled={!canUndo || applying} onClick={undo}
                  aria-label="Undo the last change" title="Undo the last change">
            <span className="hidden @min-[37rem]:inline">Undo</span>
          </Button>
        </div>

        <div ref={frameBox} id={frameId} className="scroll-mt-20">
        <TagFrame fit panel={panel} orientation={orientation} busy={busy} className={cx(dragging && 'ring-4 ring-accent/40')}>
          <div ref={wrap} tabIndex={0} onKeyDown={onKey} role="application" aria-label="The design" aria-describedby={keysHelp}
               aria-busy={applying || undefined}
               onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onClick={onClick}
               className="absolute inset-0 -outline-offset-2"
               style={{ touchAction: 'none', cursor: tool === 'text' ? 'text' : drawing ? 'crosshair' : kinds.length ? 'grab' : 'default' }}>
            <canvas ref={canvas} className="absolute inset-0 h-full w-full [image-rendering:pixelated]" />
            <canvas ref={overlay} className="pointer-events-none absolute inset-0 h-full w-full [image-rendering:pixelated]" />
            {/* Selection and live markers: DOM, so they never end up in the picture. Blue, which no ink is
                (index.css .birb-sel); an image's inside its edges, or round the screen when it covers it all. */}
            {selImg && selRect && (selImg.frame
              ? <div className={cx('birb-sel birb-sel-in', selImg.frame.round && 'birb-sel-round')}
                     style={{ left: `${(selImg.frame.x / DW) * 100}%`, top: `${(selImg.frame.y / DH) * 100}%`,
                              width: `${(selImg.frame.w / DW) * 100}%`, height: `${(selImg.frame.h / DH) * 100}%` }} />
              : selCovers
              ? <div className="birb-sel birb-sel-in inset-0" />
              : <div className="birb-sel birb-sel-in"
                     style={{ left: `${(selRect.cx / DW) * 100}%`, top: `${(selRect.cy / DH) * 100}%`,
                              width: `${(selRect.w / DW) * 100}%`, height: `${(selRect.h / DH) * 100}%`,
                              transform: `translate(-50%, -50%) rotate(${selImg.t.rotate}deg)` }} />
            )}
            {selQrAt && (
              <div className="birb-sel"
                   style={{ left: `${(selQrAt.x / DW) * 100}%`, top: `${(selQrAt.y / DH) * 100}%`,
                            width: `${(selQrAt.side / DW) * 100}%`, height: `${(selQrAt.side / DH) * 100}%` }} />
            )}
            {selIcon && selIconBox && (
              <div className="birb-sel"
                   style={{ left: `${(selIcon.x / DW) * 100}%`, top: `${(selIcon.y / DH) * 100}%`,
                            width: `${(selIconBox.w / DW) * 100}%`, height: `${(selIconBox.h / DH) * 100}%` }} />
            )}
            {boxes.map((b) => {
              const { w, h } = boxSize(b, liveW)
              const on = b.id === selId
              return (
                <div key={b.id} className={cx('pointer-events-none absolute',
                  on ? 'birb-sel' : isLive(b) ? 'outline-1 outline-dashed outline-accent/60' : '')}
                     style={{ left: `${(b.x / DW) * 100}%`, top: `${(b.y / DH) * 100}%`, width: `${(w / DW) * 100}%`, height: `${(h / DH) * 100}%` }}>
                  {isLive(b) && (
                    <span className="absolute -top-4 left-0 bg-accent px-1 font-mono text-[8px] font-bold leading-[14px] text-card">LIVE</span>
                  )}
                </div>
              )
            })}
          </div>
          {/* An empty tag says how to start. Beside the picture, not in it, so its taps never draw. */}
          {empty && moving && !applying && (
            <div className="@container pointer-events-none absolute inset-0 grid place-items-center p-4">
              {/* Two by two on a wide tag, whose window is short, Templates across the foot. A tall one on a phone on its side is too narrow for the words. */}
              <div className={cx('pointer-events-auto gap-2', DW > DH ? 'grid grid-cols-2 [&>button]:!px-2 [&>button]:whitespace-nowrap [&>button:last-child]:col-span-2' : 'flex flex-col')}>
                <Button size="sm" variant="primary" icon={faCloudArrowUp} onClick={() => addInput.current?.click()}><span className={EMPTY_WORD}>Add images</span></Button>
                <Button size="sm" icon={faFont} onClick={() => addBox('Hello', false)}><span className={EMPTY_WORD}>Add text</span></Button>
                <Button size="sm" icon={faQrcode} onClick={() => addQr(QR_START)}><span className={EMPTY_WORD}>Add QR code</span></Button>
                <Button size="sm" icon={faIcons} onClick={showIconPicker}><span className={EMPTY_WORD}>Add icon</span></Button>
                <Button size="sm" icon={faSwatchbook} onClick={onShowTemplates}><span className={EMPTY_WORD}>Templates</span></Button>
              </div>
            </div>
          )}
          {applying && (
            <div className="absolute inset-0 grid place-items-center bg-white/70">
              <span className="font-mono text-[11px] uppercase tracking-wider text-[#6b665c]">Opening…</span>
            </div>
          )}
        </TagFrame>
        </div>
        <p id={keysHelp} className="sr-only">{KEYS_HELP}</p>
        <div className="flex items-center gap-1 pl-1 lg:mx-auto lg:max-w-3xl">
          {/* Gives way (cut short) on a narrow phone, so the buttons always fit. */}
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] uppercase tracking-wider text-muted">{DW}×{DH} · 4 inks · {ms.toFixed(0)} ms</span>
          {/* Tips are in a bubble at the bottom right; with them off, this brings them back. */}
          {TIPS_ENABLED && !tipsOn && (
            <Button size="sm" variant="ghost" icon={faLightbulb} className="!px-2 !text-[12px]" onClick={() => setTipsOn(true)}>Show tips</Button>
          )}
          {/* Last in the row, so asking for the second tap grows it to the left and the first tap's spot is still on it.
              Undo brings it all back, so a second tap is enough of a check. */}
          <ConfirmButton size="sm" variant="ghost" icon={faTrashCan} className="!px-2 !text-[12px]" disabled={blank || applying}
                         confirmLabel="Tap again to clear" title="Empty the editor for a new design (Undo brings it back)" onConfirm={clearDesign}>
            Clear
          </ConfirmButton>
        </div>
        {/* Right under the picture on every screen: on a phone, sending is one short scroll from the tag. */}
        <div ref={actionsBox} className="space-y-3 lg:mx-auto lg:max-w-3xl">{sendButtons}</div>
      </div>

      {/* --------------------------------------------------------- controls */}
      <div className="min-w-0 space-y-4">
        {!narrow && banners}
        {/* Settings for what's selected, or else for the tool; on a computer, the icon picker adding one.
            Nothing while nothing's selected: the picture's own settings come instead. */}
        <div ref={settingsBox} id={settingsId} className={cx('space-y-4 empty:hidden', !narrow && 'scroll-mt-(--pane-top)')} style={clearOfBars}>
          {picking && !narrow ? (
            <Card dense title="Add icon" icon={faIcons}
                  action={<Button size="sm" variant="ghost" icon={faXmark} onClick={closePicker}>Cancel</Button>}>
              <IconPicker id={pickerId} revealId={settingsId} onPick={addIcon} onClose={closePicker} />
            </Card>
          ) : sel || selImg || selQr || selIcon || selDraw || drawing ? (
            <Card dense
                  title={sel ? (isLive(sel) ? 'Live value' : 'Text') : selImg ? 'Image' : selQr ? 'QR code' : selIcon ? 'Icon' : drawing ? toolDef.name : drawingName(selDraw!)}
                  icon={sel ? faFont : selImg ? faImage : selQr ? faQrcode : selIcon ? faIcons : drawing ? toolDef.icon : faPen}
                  action={(sel || selImg || selQr || selIcon || !drawing) && <Button size="sm" variant="ghost" icon={faCheck} onClick={(e) => done(e.detail === 0)}>Done</Button>}>
              {sel ? (
                <div className="space-y-3">
                  <Field label={isLive(sel) ? 'Text · {tokens} are filled in by the tag' : 'Text'}>
                    <Textarea ref={textArea} rows={isLive(sel) ? 1 : 2} value={sel.text}
                              onChange={(e) => patchBox(sel.id, { text: isLive(sel) ? e.target.value.replace(/\n/g, ' ') : e.target.value })} />
                  </Field>
                  <div className="flex flex-wrap gap-1">
                    {TOKENS.map((tk) => (
                      <button key={tk.key} type="button" title={tk.label}
                              onClick={() => patchBox(sel.id, { text: `${sel.text}{${tk.key}}` })}
                              className="rounded-[2px] border border-line bg-card px-1.5 py-0.5 font-mono text-[11px] text-muted transition hover:border-ink hover:bg-ink hover:text-paper">
                        {`{${tk.key}}`}
                      </button>
                    ))}
                    <button type="button" onClick={() => patchBox(sel.id, { text: `${sel.text}°` })}
                            className="rounded-[2px] border border-line bg-card px-1.5 py-0.5 font-mono text-[11px] text-muted transition hover:border-ink hover:bg-ink hover:text-paper">°</button>
                  </div>
                  {cover.onCode.has(sel.id) && (
                    <Hint tone="warn">This covers part of a QR code or its light margin, so the code may not scan: move one of them.</Hint>
                  )}

                  {isLive(sel) ? (
                    <>
                      <div className="flex items-start gap-2 text-[12px]">
                        <Badge tone="accent">Live</Badge>
                        <span className="text-muted">Drawn by the tag in its own pixel font, and redrawn on its schedule.</span>
                      </div>
                      {selBad.length > 0 && (
                        <Hint tone="warn">The tag's font can't draw {selBad.map((c) => `“${c}”`).join(', ')} — shown as a space.</Hint>
                      )}
                      <Field label="Pixel size" value={`${sel.scale}× · ${7 * sel.scale} px tall`}>
                        <Slider min={1} max={8} value={sel.scale} onChange={(e) => patchBox(sel.id, { scale: Number(e.target.value) })} />
                      </Field>
                      <Field group label="Line up inside the box">
                        <Segmented size="sm" value={String(sel.align) as '0' | '1' | '2'} onChange={(v) => patchBox(sel.id, { align: Number(v) as 0 | 1 | 2 })}
                                   options={[{ value: '0', label: 'Left', icon: faAlignLeft }, { value: '1', label: 'Centre', icon: faAlignCenter },
                                     { value: '2', label: 'Right', icon: faAlignRight }]} />
                      </Field>
                    </>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 gap-3">
                        <Field group labelId={fontLabel} label="Font">
                          <FontSelect value={sel.font} bold={sel.bold} labelledBy={fontLabel} onChange={(font) => {
                            // A pixel font is sharp only at multiples of its grid: snap to one.
                            const g = fontGrid(font)
                            patchBox(sel.id, { font, ...(g ? { size: Math.max(g, Math.round(sel.size / g) * g) } : {}) })
                          }} />
                        </Field>
                        {fontFor(sel.font)?.bold === false ? (
                          <Field label="Weight"><p className="flex h-8 items-center text-[12px] text-muted">One weight only</p></Field>
                        ) : (
                          <Field group label="Weight">
                            <Segmented size="sm" value={sel.bold ? 'b' : 'r'} onChange={(v) => patchBox(sel.id, { bold: v === 'b' })}
                                       options={[{ value: 'r', label: 'Regular' }, { value: 'b', label: 'Bold' }]} />
                          </Field>
                        )}
                      </div>
                      <Field label="Size" value={`${sel.size} px${fontGrid(sel.font) ? ` · pixel font, steps of ${fontGrid(sel.font)}` : ''}`}>
                        <Slider min={fontGrid(sel.font) || 10} max={140} step={fontGrid(sel.font) || 1} value={sel.size}
                                onChange={(e) => patchBox(sel.id, { size: Number(e.target.value) })} />
                      </Field>
                    </>
                  )}

                  <Field group label="Text colour"><Swatches value={sel.ink} onChange={(v) => patchBox(sel.id, { ink: v })} options={INK_OPTS} /></Field>
                  <Field group label="Behind the text">
                    <Swatches value={sel.fill ?? 'none'} onChange={(v) => patchBox(sel.id, { fill: v === 'none' ? null : v })} options={FILL_OPTS} />
                  </Field>
                  {/* An outline keeps text readable over a busy photo. The tag's own font, for live values, has none. */}
                  <fieldset disabled={isLive(sel)} className="min-w-0 space-y-3 disabled:opacity-45">
                    <Field group label="Outline" value={!isLive(sel) && sel.outline ? `${sel.outlineW} px` : undefined}>
                      <Swatches value={isLive(sel) ? 'none' : sel.outline ?? 'none'} options={OUTLINE_OPTS}
                                onChange={(v) => setOutline(sel, { outline: v === 'none' ? null : v })} />
                    </Field>
                    {!isLive(sel) && sel.outline && (
                      <Field label="Outline width" value={`${sel.outlineW} px`}>
                        <Slider min={OUTLINE_W[0]} max={OUTLINE_W[1]} value={sel.outlineW}
                                aria-valuetext={`${sel.outlineW} pixels`} onChange={(e) => setOutline(sel, { outlineW: Number(e.target.value) })} />
                      </Field>
                    )}
                  </fieldset>
                  {isLive(sel) && <Hint className="!-mt-2">No outline for a live value: the tag draws it in its own pixel font, which hasn't got one.</Hint>}
                  {/* Off the edges too, as far as dragging goes: some of it always stays on. */}
                  <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
                    <Field label="Across (px)">
                      <Input type="number" min={selRange?.x[0]} max={selRange?.x[1]} value={Math.round(sel.x)}
                             onChange={(e) => patchBox(sel.id, { x: keepTextOn(Number(e.target.value) || 0, sel.y, selSize!.w, selSize!.h, DW, DH).x })} />
                    </Field>
                    <Field label="Down (px)">
                      <Input type="number" min={selRange?.y[0]} max={selRange?.y[1]} value={Math.round(sel.y)}
                             onChange={(e) => patchBox(sel.id, { y: keepTextOn(sel.x, Number(e.target.value) || 0, selSize!.w, selSize!.h, DW, DH).y })} />
                    </Field>
                    <Button icon={faTrashCan} variant="danger" onClick={() => removeBox(sel.id)} aria-label="Delete this text" />
                  </div>
                </div>
              ) : selImg ? (
                <div className="space-y-3">
                  <p className="flex min-w-0 items-baseline gap-2 text-[13px]">
                    <span className="min-w-0 truncate font-medium" title={selImg.name}>{selImg.name}</span>
                    <span className="shrink-0 font-mono text-[11px] text-muted">{stackPlace(selAt)}</span>
                  </p>
                  {selImg.blank ? (
                    <Button id={addPhotoId} variant="primary" block icon={faImage} className="scroll-mb-24"
                            onClick={() => { replacing.current = selImg.id; replaceInput.current?.click() }}>Add photo</Button>
                  ) : (
                    <>
                      <Field label="Zoom" value={`${Math.round(selImg.t.zoom * 100)}%`}>
                        <Slider min={Math.log2(zoomLeast(selImg))} max={Math.log2(ZOOM_MAX)} step={0.01} value={Math.log2(selImg.t.zoom)}
                                aria-valuetext={`${Math.round(selImg.t.zoom * 100)}%`}
                                onChange={(e) => {
                                  const zoom = 2 ** Number(e.target.value)
                                  placeImage(selImg.id, (l) => zoomAbout(l.t, zoom / l.t.zoom, ...zoomPivot(l), DW, DH, zoomLeast(l)))
                                }} />
                      </Field>
                      <Field label="Turn" value={`${Math.round(selImg.t.rotate)}°`}>
                        <Slider min={-180} max={180} step={1} value={Math.round(selImg.t.rotate)} aria-valuetext={`${Math.round(selImg.t.rotate)} degrees`}
                                onChange={(e) => { const rotate = Number(e.target.value); placeImage(selImg.id, (l) => ({ ...l.t, rotate })) }} />
                      </Field>
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" icon={faRotateLeft} onClick={() => turnImage(selImg.id, -90)}>90° left</Button>
                        <Button size="sm" icon={faRotateRight} onClick={() => turnImage(selImg.id, 90)}>90° right</Button>
                        <Button size="sm" icon={faExpand} onClick={() => sizeImage(selImg.id, 'fill')} title={selImg.frame ? 'Cover the frame' : 'Cover the whole screen'}>Fill</Button>
                        <Button size="sm" icon={faCompress} onClick={() => sizeImage(selImg.id, 'fit')} title={selImg.frame ? 'Fit inside the frame' : 'Show all of the image'}>Fit all</Button>
                        <Button size="sm" icon={faCrosshairs} disabled={selImg.t.x === selCentre?.x && selImg.t.y === selCentre.y} title={selImg.frame ? 'Centre on the frame' : undefined}
                                onClick={() => placeImage(selImg.id, (l) => ({ ...l.t, ...centreOf(l) }))}>Centre</Button>
                        <Button size="sm" variant="ghost" icon={faRotateLeft} disabled={sameFit(selImg.t, resetOf(selImg))}
                                title={`Upright, centred and covering the ${selImg.frame ? 'frame' : 'screen'}`}
                                onClick={() => placeImage(selImg.id, resetOf)}>Reset</Button>
                      </div>
                    </>
                  )}
                  <div className="space-y-3">
                    <Field group label="Frame">
                      <Segmented size="sm" value={!selImg.frame ? 'none' : selImg.frame.round ? 'round' : 'square'} onChange={(v) => setFrame(selImg.id, v)}
                                 options={[{ value: 'none', label: 'None' }, { value: 'square', label: 'Square' }, { value: 'round', label: 'Round' }]} />
                    </Field>
                    {selImg.frame && (
                      <>
                        <Field label="Frame size" value={`${selImg.frame.w} px`}>
                          <Slider min={selSides![0]} max={selSides![1]} step={2} value={selImg.frame.w} aria-valuetext={`${selImg.frame.w} pixels`}
                                  onChange={(e) => sizeFrame(selImg.id, Number(e.target.value))} />
                        </Field>
                        <Field group label="Drag moves">
                          <Segmented size="sm" value={framing ? 'frame' : 'picture'} onChange={(v) => setDragsFrame(v === 'frame')}
                                     options={[{ value: 'picture', label: 'Picture' }, { value: 'frame', label: 'Frame' }]} />
                        </Field>
                      </>
                    )}
                  </div>
                  {!selImg.blank && (
                    <div className="space-y-1.5">
                      <Field group label="Overlay">
                        <Segmented size="sm" value={selImg.blend ?? 'normal'} onChange={(v) => setBlend(selImg.id, v === 'white' ? v : undefined)}
                                   options={[{ value: 'normal', label: 'Normal' }, { value: 'white', label: 'See-through' }]} />
                      </Field>
                      <Hint>White lets what's under it show.</Hint>
                    </div>
                  )}
                  {cover.onCode.has(selImg.id) && (
                    <Hint tone="warn">This covers part of a QR code or its light margin, so the code may not scan: move one of them.</Hint>
                  )}
                  <div className="flex flex-wrap gap-2 border-t border-dashed border-line pt-4">
                    <Button size="sm" icon={faArrowUp} disabled={selAt === baked.length - 1} onClick={() => restack(selImg.id, 1)}>Bring forward</Button>
                    <Button size="sm" icon={faArrowDown} disabled={selAt === 0} onClick={() => restack(selImg.id, -1)}>Send back</Button>
                    {!selImg.blank && <Button size="sm" icon={faArrowRightArrowLeft} onClick={() => { replacing.current = selImg.id; replaceInput.current?.click() }}>Replace</Button>}
                    <Button size="sm" variant="danger" icon={faTrashCan} onClick={() => removeImage(selImg.id)}>Remove</Button>
                  </div>
                </div>
              ) : selQr && qrShown && selQrAt ? (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <Field label="Link or text"
                           value={<span className={cx(qrBytes > QR_MAX_BYTES && 'text-accent')}>{qrBytes} / {QR_MAX_BYTES} bytes</span>}>
                      <Textarea ref={textArea} rows={2} value={qrShown.text} spellCheck={false} autoCapitalize="off" autoCorrect="off"
                                aria-invalid={qrErr ? true : undefined} aria-describedby={qrErrId}
                                onChange={(e) => setQrCode(selQr, { text: e.target.value })} />
                    </Field>
                    {/* Always there, so a screen reader hears a problem as it appears. */}
                    <div id={qrErrId} aria-live="polite">
                      {qrErr && <Hint tone="err">{qrErr} Until then, the code keeps what it held before.</Hint>}
                    </div>
                    {(qrNeedsScheme || (tagLink && qrShown.text !== tagLink)) && (
                      <div className="flex flex-wrap items-center gap-2">
                        {/* Each goes once used: pressed by key, the cursor carries on in the box; a tap leaves it, not to raise a phone's keyboard. */}
                        {qrNeedsScheme && (
                          <Button size="sm" icon={faLink} onClick={(e) => { setQrCode(selQr, { text: `https://${qrShown.text.trim()}` }); if (!e.detail) textArea.current?.focus() }}>
                            Add https://
                          </Button>
                        )}
                        {tagLink && qrShown.text !== tagLink && (
                          <Button size="sm" icon={faLink} onClick={(e) => { setQrCode(selQr, { text: tagLink }); if (!e.detail) textArea.current?.focus() }}>Use this tag's link</Button>
                        )}
                      </div>
                    )}
                  </div>
                  {qrOver.length > 0 && (
                    <Hint tone="warn">
                      {qrOver.join(' and ').replace(/^./, (c) => c.toUpperCase())} {qrOver.length > 1 ? 'cover' : 'covers'} part
                      of this code or its margin, so it may not scan: move one of them.
                    </Hint>
                  )}
                  <div className="space-y-1.5">
                    <Field group label="Error correction" value={qrLevel.name}>
                      <Segmented size="sm" value={qrShown.ecc} onChange={(v) => setQrCode(selQr, { ecc: v })}
                                 options={QR_LEVELS.map((l) => ({
                                   value: l.ecc, title: `${l.name}: still scans with about ${l.damage}% of it damaged`,
                                   label: <span>{l.ecc} <span className="font-mono text-[10px] font-medium">{l.damage}%</span></span>,
                                 }))} />
                    </Field>
                    <Hint>The % is how much of the code can be damaged or covered and still scan. L (low) holds the most; H (high) survives the most, but makes a bigger code.</Hint>
                  </div>
                  <div className="space-y-1.5">
                    <Field label="Module size" value={`${selQrAt.scale} px · ${(selQrAt.scale * mmPerPx(panel)).toFixed(2)} mm`}>
                      <Slider min={1} max={selQrAt.maxScale} value={selQrAt.scale} disabled={selQrAt.maxScale < 2}
                              aria-valuetext={`${selQrAt.scale} pixels, ${(selQrAt.scale * mmPerPx(panel)).toFixed(2)} millimetres a module`}
                              onChange={(e) => patchQr(selQr.id, { scale: Number(e.target.value) })} />
                    </Field>
                    <Hint>
                      {selQrAt.side} × {selQrAt.side} px with its margin, {Math.round(selQrAt.side * mmPerPx(panel))} mm across ·
                      version {selQrAt.version}, {selQrAt.modules.length} × {selQrAt.modules.length} modules.
                    </Hint>
                    {selQrAt.scale < selQr.scale && (
                      <Hint>
                        Drawn at {selQrAt.scale} px for now, the most that fits: it goes back to {selQr.scale} px when the text,
                        level, margin or orientation leave room.
                      </Hint>
                    )}
                    {selQrAt.scale < 3 && (
                      <Hint tone="warn">
                        Under 3 px a module, it may be hard to scan on this screen.
                        {selQrAt.maxScale < 3 && ' It only fits this small: shorten the text, or choose a lower level or margin, for bigger modules.'}
                      </Hint>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <Field group label="Margin" value={`${selQr.margin} module${selQr.margin === 1 ? '' : 's'}`}>
                      <Segmented size="sm" value={String(selQr.margin)}
                                 onChange={(v) => patchQr(selQr.id, { margin: Number(v) })}
                                 options={Array.from({ length: QR_MARGIN[1] - QR_MARGIN[0] + 1 }, (_, i) => {
                                   const m = String(QR_MARGIN[0] + i)
                                   return { value: m, label: m }
                                 })} />
                    </Field>
                    {selQr.margin === 1 && <Hint tone="warn">Over a dark picture, some phones may miss it.</Hint>}
                  </div>
                  <div className="space-y-1.5">
                    <div className="grid grid-cols-2 gap-3">
                      <Field group label="Dark"><Swatches value={selQr.dark} onChange={(v) => patchQr(selQr.id, { dark: v })} options={QR_DARK_OPTS} /></Field>
                      <Field group label="Light"><Swatches value={selQr.light} onChange={(v) => patchQr(selQr.id, { light: v })} options={QR_LIGHT_OPTS} /></Field>
                    </div>
                    {(selQr.dark !== 'black' || selQr.light !== 'white') && (
                      <Hint tone="warn">Red or yellow lowers the contrast, and some phones may not read it: black on white scans best.</Hint>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2 border-t border-dashed border-line pt-4">
                    <Button size="sm" icon={faCrosshairs} disabled={selQrAt.x === qrCentre.x && selQrAt.y === qrCentre.y}
                            onClick={() => patchQr(selQr.id, qrCentre)}>Centre</Button>
                    <Button size="sm" variant="danger" icon={faTrashCan} onClick={() => removeQr(selQr.id)}>Delete</Button>
                  </div>
                  <Hint>It goes on in whole pixels of exact inks.</Hint>
                </div>
              ) : selIcon && selIconBox ? (
                <div className="space-y-3">
                  <p className="flex min-w-0 items-center gap-2 text-[13px]">
                    <IconShape icon={selIcon} className="h-5 w-5 shrink-0" />
                    <span className="min-w-0 truncate font-medium">{selIcon.name}</span>
                    <span className="shrink-0 font-mono text-[11px] text-muted">{ICON_SET_LABELS[selIcon.set]}</span>
                  </p>
                  <Field label="Size" value={`${selIcon.size} px`}>
                    <Slider min={ICON_SIZE[0]} max={iconMax} value={selIcon.size} aria-valuetext={`${selIcon.size} pixels`}
                            onChange={(e) => patchIcon(selIcon.id, { size: Number(e.target.value) })} />
                  </Field>
                  <Field group label="Colour"><Swatches value={selIcon.ink} onChange={(v) => patchIcon(selIcon.id, { ink: v })} options={INK_OPTS} /></Field>
                  {cover.onCode.has(selIcon.id) && (
                    <Hint tone="warn">This covers part of a QR code or its light margin, so the code may not scan: move one of them.</Hint>
                  )}
                  <div id={changeRowId} className={cx('space-y-3 scroll-mb-4', !narrow && 'scroll-mt-(--pane-top)')} style={clearOfBars}>
                    <div className="flex flex-wrap gap-2 border-t border-dashed border-line pt-4">
                      <Button id={changeBtnId} size="sm" icon={faArrowRightArrowLeft} aria-expanded={changing === selIcon.id}
                              aria-controls={changing === selIcon.id ? changePickerId : undefined}
                              onClick={() => setChanging((c) => (c === selIcon.id ? null : selIcon.id))}>Change icon</Button>
                      <Button size="sm" icon={faCrosshairs} disabled={selIcon.x === iconCentre.x && selIcon.y === iconCentre.y}
                              onClick={() => patchIcon(selIcon.id, iconCentre)}>Centre</Button>
                      <Button size="sm" variant="danger" icon={faTrashCan} onClick={() => removeIcon(selIcon.id)}>Delete</Button>
                    </div>
                    {changing === selIcon.id && (
                      <IconPicker id={changePickerId} revealId={narrow && shortScreen ? undefined : changeRowId} style={clearOfBars} current={iconKey(selIcon)}
                                  onClose={() => {
                                    setChanging(null)
                                    requestAnimationFrame(() => { document.getElementById(changeBtnId)?.focus({ preventScroll: true }); bringIn(document.getElementById(changeRowId)) })
                                  }}
                                  onPick={({ set, name, w, h, path }) => patchIcon(selIcon.id, { set, name, w, h, path })} />
                    )}
                  </div>
                </div>
              ) : selDraw && !drawing ? (
                <div className="space-y-3">
                  {cover.onCode.has(selDraw) && (
                    <Hint tone="warn">This covers part of a QR code or its light margin, so the code may not scan: move one of them.</Hint>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[11px] text-muted">{lines(drawingLines(selDraw))}</span>
                    <Button size="sm" variant="danger" icon={faTrashCan} onClick={() => removeDrawing(selDraw)}>Delete</Button>
                  </div>
                  <Hint>Pick a drawing tool and new lines go on this layer.</Hint>
                </div>
              ) : (
                <div className="space-y-3">
                  <Field group label="Colour"><Swatches value={ink} onChange={setInk} options={INK_OPTS} /></Field>
                  {tool !== 'fillRect' && (
                    <Field label="Line width" value={penW}>
                      <Slider min={1} max={24} value={penW} onChange={(e) => setPenW(Number(e.target.value))} />
                    </Field>
                  )}
                  <Button size="sm" variant="ghost" icon={faTrashCan} onClick={clearDrawing} disabled={!strokes.length}>Clear drawing</Button>
                  <Hint>{selDraw ? 'New lines go on the selected layer.' : 'Drawing goes on in the exact inks.'}</Hint>
                </div>
              )}
            </Card>
          ) : null}
          {!(picking && !narrow) && selImg && (
            <Card dense title="Look" icon={faSliders}>
              <div className="space-y-4">{profiles}{dithering}{colours}{imageLook}</div>
            </Card>
          )}
          {!(picking && !narrow) && sel && isLive(sel) && liveCard}
        </div>

        {/* On a phone, the layers (and adding) come after the settings; on a computer they're in the left column. */}
        {narrow && layersCard}

        {/* ---------------------------------------------------- picture */}
        {pictureShown && <Card dense id={pictureId} title="Picture" icon={faImages} className={cx(!narrow && 'scroll-mt-(--pane-top)')} style={clearOfBars}>
          {/* A size container: Look's two lists go side by side where the column has room. */}
          <div className="@container space-y-4">
            <div className="space-y-1.5">
              <Field group label="Background"><Swatches value={bg} onChange={setBg} options={INK_OPTS} /></Field>
            </div>

            {/* The palette sets the preview's colours for every design; the rest is for images. */}
            <section aria-labelledby={lookLabel} className="space-y-4 border-t border-dashed border-line pt-4">
              <h3 id={lookLabel} className="flex items-center gap-2 font-display text-[15px] font-bold">
                <Icon icon={faSliders} className="text-[13px]" /> Look
              </h3>
              {hasImages && profiles}
              <div className={cx('grid gap-4', hasImages && '@min-[20rem]:grid-cols-2')}>
                {hasImages && dithering}
                {colours}
              </div>
              {hasImages ? imageLook : (
                <Hint>Colours sets how the preview shows the tag's four inks. Add an image for dithering, brightness and colour boost.</Hint>
              )}
            </section>
          </div>
        </Card>}

        {/* ------------------------------------------------------- live */}
        {/* Also while what's selected is something else and the live layout is wrong: it says why Save to slot is off. */}
        {(pictureShown || (!!layoutError && !(picking && !narrow) && !(sel && isLive(sel)))) && liveCard}
        {narrow && <div className="space-y-3">{fileTools}</div>}
      </div>
    </div>

      {/* On a phone, once the picture is scrolled away: a small copy of it under the header, kept up to date.
          Not while the reconnect bar is up: that sits there then. */}
      {narrow && frameAway && !reconnectBar && (
        <div className={cx('fixed inset-x-0 z-20 flex items-center justify-center gap-3 border-b border-line bg-paper/90 px-4 py-2',
          'backdrop-blur-xl animate-[birb-in_0.15s_ease-out] transition-[top] duration-200 motion-reduce:transition-none',
          barsAway ? 'top-0' : 'top-16')}>
          <button type="button" title="Back to the picture" onClick={() => scrollToId(frameId)}
                  className="rounded-[3px] border-2 border-ink bg-white shadow-hard">
            <canvas ref={miniRef} role="img" aria-label="The picture, small: tap to go back to it"
                    className="block w-auto [image-rendering:pixelated]" style={{ aspectRatio: `${DW} / ${DH}`, height: miniTall }} />
          </button>
          <Button variant="accent" icon={faFloppyDisk} className="!h-auto shrink-0 flex-col !gap-1 !px-3 !py-2.5 !text-[12px]"
                  disabled={applying || (hasLive && (!blob || !caps.known))} onClick={() => onSaveToSlot(fromSlot)}>Save to slot</Button>
        </div>
      )}

      {/* Fixed at the bottom right. Here, not in the sticky column beside the
          picture: that's a stacking context of its own, and the controls
          would draw over it. */}
      {tipsOn && tip && (
        <TipBubble id={tip.id} text={tip.text} more={tip.more} onHide={hideTips}
                   avoid={() => [toolRow.current, wrap.current?.parentElement, actionsBox.current, settingsBox.current]} />
      )}

      {/* The Templates tab: its own place in the page (App's), but the editor's, as a template goes into it. */}
      {templatesHost && createPortal(
        <TemplatePicker open={!!templatesShown} panel={panel} orientation={orientation}
                        palette={adjust.palette} unit={unit} disabled={applying || !draftRead} onPick={applyTemplate} unlocked={pinIn} run={runMine}
                        design={empty && bg === START.bg ? null : {
                          name: fileBase(),
                          photos: framed.map((l, i) => ({ id: l.id, name: framed.some((o) => o !== l && o.name === l.name) ? `${l.name} ${i + 1}` : l.name, thumb: <Thumb bitmap={l.bitmap} /> })),
                          pictures: layers.filter((l) => !l.blank).map((l) => l.id),
                          picture: <canvas ref={shotRef} aria-hidden className="block h-full w-full" />,
                        }} designId={docGen.current} onMake={makeTemplate} onUse={openTemplate} />,
        templatesHost,
      )}
    </div>
  )
}
