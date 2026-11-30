/**
 * Ready-made designs to start from. A template is a set of slots in fractions
 * of the screen, one set for wide screens and one for tall, and layoutTemplate
 * fits each piece to its slot on the screen at hand and hands back an ordinary
 * design's parts, so everything takes it as it takes a design made by hand.
 *
 * Text is placed by its letters, not its box: on the short screens the boxes
 * have to overlap, and only what's drawn matters. `Measure` asks the browser
 * (compose.ts canvasMeasure) or, in the tests, a fixture, so fonts must be
 * loaded before laying out, or it's the fallback that gets fitted.
 *
 * The positions fit the placeholder text, on the screen it was tapped on, and
 * nothing lays it out again, so what's to be changed starts at the left of its
 * slot and grows into room.
 *
 * A photo slot is only a frame here (the editor fills it, lib/photoslot.ts),
 * stacked under the rest, bands too, so nothing may lie over it. An icon slot
 * is an ordinary icon, stacked over bands, under text.
 *
 * `panels`: made for those screens only (templatesFor); layoutTemplate lays
 * any out on any screen. A temperature is written in °F (TEMP) and laid out in
 * the unit asked for.
 *
 * No DOM: runs in Node tests.
 */
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
/* Each from its own module, not the package's index: what's taken from the
 * index goes into the icon chunk every page loads first (lib/passicons.ts). */
import { faEyeLowVision } from '@fortawesome/free-solid-svg-icons/faEyeLowVision'
import { faPaw } from '@fortawesome/free-solid-svg-icons/faPaw'
import { faVolumeXmark } from '@fortawesome/free-solid-svg-icons/faVolumeXmark'
import {
  ICON_SIZE, QR_DEFAULTS, QR_SCALE, boxSize, iconBox, newIcon, newQr, newTextBox, placeQr,
  type IconItem, type InkName, type Measure, type QrItem, type Rect, type Stroke, type TextBox,
} from './compose.ts'
import { iconDrawing } from './icons.ts'
import { LIVE } from './live.ts'
import type { PanelKey, Size } from './panel.ts'
import type { PhotoFrame } from './photofit.ts'

/** A slot's x, y, width and height, each a fraction of the screen's. */
type Frac = readonly [x: number, y: number, w: number, h: number]
/** Where a piece sits along a side of its slot: the left or top by default. */
type Side = 'start' | 'middle' | 'end'

/** A part of a line of several sizes: `rel` of the biggest, which is 1. 'cap'
 *  lines up with the top of the biggest's capitals, 'low' sits near its baseline. */
interface Run { text: string; rel: number; bold: boolean; sit: 'cap' | 'low'; ink?: InkName }

type Slot = { at: Frac; align?: Side; valign?: Side } & (
  /** Text, as big as fits up to `max`, on `fill` if any. A fill is the whole
   *  box, so filled text fits by its box and the rest by its letters. */
  | { kind: 'text'; text: string; max: number; bold?: boolean; ink?: InkName; fill?: InkName; noDescender?: boolean }
  /** Several sizes on one line, side by side, as big as fits. */
  | { kind: 'runs'; runs: Run[] }
  /** A QR code, whole modules, as big as fits (LINK_MODULES), holding `text` or else TEMPLATE_QR. */
  | { kind: 'qr'; text?: string }
  /** A solid band of ink. */
  | { kind: 'band'; ink: InkName }
  /** A live value, as big as fits up to scale `max`. */
  | { kind: 'live'; text: string; max: number; ink: InkName }
  /** A picture's window: a square, or round a circle, of the slot's short side, or
   *  `whole`, all of it. Until one's added, `figure` on `field` (lib/photoslot.ts). */
  | { kind: 'photo'; round?: boolean; whole?: boolean; field: InkName; figure: InkName }
  /** A Font Awesome icon in one ink, as big as fits keeping its shape. */
  | { kind: 'icon'; icon: IconDefinition; ink: InkName }
)

/** The headings the list is offered under, in order. */
export const TEMPLATE_GROUPS = ['Price labels', 'Price lists', 'Name tags', 'Con', 'Signs', 'Info', 'Live', 'Pets', 'More'] as const

export interface Template {
  id: string
  label: string
  group: (typeof TEMPLATE_GROUPS)[number]
  background: InkName
  /** How often its live values redraw, minutes. */
  periodMin: number
  /** The screens it's made for: left out, every one. */
  panels?: readonly PanelKey[]
  wide: Slot[]
  tall: Slot[]
}

/** A template's window for a picture, and how its placeholder looks. */
export interface TemplatePhoto { frame: PhotoFrame; field: InkName; figure: InkName }

/** What a template puts in the editor: a design's own fields, in the usual stacking order, and at most one photo slot. */
export interface TemplateDesign {
  background: InkName
  strokes: Stroke[]
  boxes: TextBox[]
  qrs: QrItem[]
  icons: IconItem[]
  periodMin: number
  photo: TemplatePhoto | null
}

/** What a template's code holds, unless its slot says otherwise. */
export const TEMPLATE_QR = 'https://birbtag.com'
/** The modules across a code for a link up to 42 bytes long, as a tag's own is
 *  (version 3 at level M). Codes are sized for one: the link is the first thing
 *  changed, and a code that grows then must stay clear of what's beside it. A
 *  slot's own text is no longer, so its code fills that room and no more. */
const LINK_MODULES = 29

/** The smallest and biggest text the editor makes. */
const TEXT_SIZE = [10, 140] as const
/** How far above the big number's baseline a 'low' run's baseline sits, in its size. */
const LOW_RAISE = 0.07

const PRICE: Run[] = [
  { text: '$', rel: 0.45, bold: true, sit: 'low' },
  { text: '67', rel: 1, bold: true, sit: 'cap' },
  { text: '.00', rel: 0.46, bold: false, sit: 'cap' },
]
const PRICE_ON_RED = PRICE.map((r) => ({ ...r, ink: 'white' as const }))
/** Whole dollars. */
const WHOLE_PRICE = PRICE.slice(0, 2)
/** The price with another number in it. */
const priceOf = (n: string): Run[] => PRICE.map((r) => (r.rel === 1 ? { ...r, text: n } : r))
const SALE = { kind: 'text', text: 'SALE', max: 56, bold: true, ink: 'white', fill: 'red' } as const
const NAME = { kind: 'text', text: 'Name', bold: true } as const
/** Joins the network its words show: changed with them. */
const WIFI_QR = { kind: 'qr', text: 'WIFI:T:WPA;S:Network name;P:password;;' } as const
/** A temperature as written here, and as it's laid out in °C: as wide, as either number is at most 5 characters. */
const TEMP = { F: '{tempF}°F', C: '{tempC}°C' } as const
/** The °F/°C setting. */
export type Unit = 'C' | 'F'

/** In the order they're offered. Each uses Display, the one font that's always there offline. */
export const TEMPLATES: readonly Template[] = [
  {
    id: 'price-tag', label: 'Price tag', group: 'Price labels', background: 'yellow', periodMin: 0,
    wide: [
      { ...NAME, at: [0.02, 0.05, 0.62, 0.25], max: 72 },
      { kind: 'text', text: '1 piece', at: [0.03, 0.29, 0.6, 0.14], max: 32 },
      { kind: 'runs', runs: PRICE, at: [0.03, 0.46, 0.6, 0.31] },
      { kind: 'text', text: 'Without card $621.00', at: [0.03, 0.83, 0.6, 0.12], max: 22, noDescender: true },
      { ...SALE, at: [0.655, 0.7, 0.335, 0.28], align: 'middle', valign: 'end' },
      { kind: 'qr', at: [0.655, 0.03, 0.335, 0.665], align: 'middle' },
    ],
    tall: [
      { ...NAME, at: [0.05, 0.015, 0.9, 0.125], max: 72 },
      { kind: 'text', text: '1 piece', at: [0.05, 0.14, 0.9, 0.065], max: 32 },
      { kind: 'runs', runs: PRICE, at: [0.05, 0.215, 0.9, 0.165] },
      { kind: 'text', text: 'Without card $621.00', at: [0.05, 0.395, 0.9, 0.05], max: 22, noDescender: true },
      { ...SALE, at: [0.05, 0.465, 0.9, 0.115], align: 'middle' },
      { kind: 'qr', at: [0.05, 0.59, 0.9, 0.395], align: 'middle', valign: 'middle' },
    ],
  },
  {
    id: 'photo-price', label: 'Photo price', group: 'Price labels', background: 'yellow', periodMin: 0,
    wide: [
      { ...NAME, at: [0.02, 0.05, 0.62, 0.25], max: 72 },
      { kind: 'text', text: '1 piece', at: [0.03, 0.29, 0.6, 0.14], max: 32 },
      { kind: 'runs', runs: PRICE, at: [0.03, 0.46, 0.6, 0.31] },
      { kind: 'text', text: 'Without card $621.00', at: [0.03, 0.83, 0.6, 0.12], max: 22, noDescender: true },
      { ...SALE, at: [0.655, 0.7, 0.335, 0.28], align: 'middle', valign: 'end' },
      { kind: 'photo', round: true, field: 'white', figure: 'black', at: [0.655, 0.03, 0.335, 0.665], align: 'middle', valign: 'middle' },
    ],
    tall: [
      { ...NAME, at: [0.05, 0.015, 0.9, 0.125], max: 72 },
      { kind: 'text', text: '1 piece', at: [0.05, 0.14, 0.9, 0.065], max: 32 },
      { kind: 'runs', runs: PRICE, at: [0.05, 0.215, 0.9, 0.165] },
      { kind: 'text', text: 'Without card $621.00', at: [0.05, 0.395, 0.9, 0.05], max: 22, noDescender: true },
      { ...SALE, at: [0.05, 0.465, 0.9, 0.115], align: 'middle' },
      { kind: 'photo', round: true, field: 'white', figure: 'black', at: [0.05, 0.59, 0.9, 0.395], align: 'middle', valign: 'middle' },
    ],
  },
  {
    id: 'shelf-label', label: 'Shelf label', group: 'Price labels', background: 'white', periodMin: 0,
    wide: [
      { kind: 'band', ink: 'red', at: [0, 0, 1, 0.18] },
      { kind: 'text', text: 'SPECIAL', max: 44, bold: true, ink: 'white', at: [0.03, 0.03, 0.6, 0.12], noDescender: true, valign: 'middle' },
      { kind: 'photo', field: 'yellow', figure: 'black', at: [0.02, 0.215, 0.36, 0.755], valign: 'middle' },
      { ...NAME, at: [0.4, 0.22, 0.58, 0.26], max: 72, valign: 'end' },
      { kind: 'runs', runs: PRICE, at: [0.4, 0.51, 0.58, 0.32], valign: 'middle' },
      { kind: 'text', text: 'Without card $621.00', at: [0.4, 0.86, 0.58, 0.1], max: 22, noDescender: true },
    ],
    tall: [
      { kind: 'band', ink: 'red', at: [0, 0, 1, 0.1] },
      { kind: 'text', text: 'SPECIAL', max: 56, bold: true, ink: 'white', at: [0.05, 0.02, 0.9, 0.06], noDescender: true, align: 'middle', valign: 'middle' },
      { kind: 'photo', field: 'yellow', figure: 'black', at: [0.08, 0.12, 0.84, 0.42], align: 'middle', valign: 'middle' },
      { ...NAME, at: [0.05, 0.57, 0.9, 0.11], max: 56 },
      { kind: 'runs', runs: PRICE, at: [0.05, 0.7, 0.9, 0.17] },
      { kind: 'text', text: 'Without card $621.00', at: [0.05, 0.9, 0.9, 0.06], max: 20, noDescender: true },
    ],
  },
  {
    id: 'was-now', label: 'Was / now', group: 'Price labels', background: 'red', periodMin: 0,
    wide: [
      { kind: 'photo', round: true, field: 'white', figure: 'black', at: [0.02, 0.06, 0.37, 0.88], valign: 'middle' },
      { ...NAME, ink: 'white', at: [0.41, 0.06, 0.57, 0.26], max: 72, valign: 'end' },
      { kind: 'text', text: 'Was $621.00', ink: 'white', at: [0.41, 0.35, 0.35, 0.11], max: 30, noDescender: true, valign: 'middle' },
      { kind: 'text', text: 'NOW', max: 32, bold: true, ink: 'black', fill: 'yellow', at: [0.78, 0.33, 0.2, 0.16], valign: 'middle' },
      { kind: 'runs', runs: PRICE_ON_RED, at: [0.41, 0.52, 0.57, 0.44] },
    ],
    tall: [
      { kind: 'photo', round: true, field: 'white', figure: 'black', at: [0.08, 0.03, 0.84, 0.4], align: 'middle', valign: 'middle' },
      { ...NAME, ink: 'white', at: [0.05, 0.46, 0.9, 0.11], max: 56 },
      { kind: 'text', text: 'Was $621.00', ink: 'white', at: [0.05, 0.58, 0.9, 0.05], max: 24, noDescender: true },
      { kind: 'text', text: 'NOW', max: 32, bold: true, ink: 'black', fill: 'yellow', at: [0.05, 0.66, 0.9, 0.09] },
      { kind: 'runs', runs: PRICE_ON_RED, at: [0.05, 0.78, 0.9, 0.18] },
    ],
  },
  {
    id: 'deli-label', label: 'Deli label', group: 'Price labels', background: 'white', periodMin: 0,
    wide: [
      { kind: 'band', ink: 'black', at: [0, 0, 1, 0.18] },
      { kind: 'text', text: 'FRESH TODAY', max: 36, bold: true, ink: 'white', at: [0.03, 0.03, 0.9, 0.12], noDescender: true, valign: 'middle' },
      { kind: 'photo', round: true, field: 'yellow', figure: 'black', at: [0.02, 0.22, 0.3, 0.74], valign: 'middle' },
      { ...NAME, at: [0.335, 0.22, 0.345, 0.25], max: 48, valign: 'end' },
      { kind: 'runs', runs: PRICE, at: [0.335, 0.52, 0.345, 0.3], valign: 'middle' },
      { kind: 'text', text: '1 piece', at: [0.335, 0.84, 0.345, 0.11], max: 24 },
      { kind: 'qr', at: [0.685, 0.2, 0.31, 0.78], align: 'middle', valign: 'middle' },
    ],
    tall: [
      { kind: 'band', ink: 'black', at: [0, 0, 1, 0.08] },
      { kind: 'text', text: 'FRESH TODAY', max: 36, bold: true, ink: 'white', at: [0.05, 0.015, 0.9, 0.05], noDescender: true, align: 'middle', valign: 'middle' },
      { ...NAME, at: [0.05, 0.097, 0.9, 0.08], max: 48 },
      { kind: 'runs', runs: PRICE, at: [0.05, 0.185, 0.9, 0.125] },
      { kind: 'photo', round: true, field: 'yellow', figure: 'black', at: [0.05, 0.37, 0.9, 0.31], align: 'middle', valign: 'middle' },
      { kind: 'qr', at: [0.05, 0.685, 0.9, 0.315], align: 'middle', valign: 'middle' },
    ],
  },
  {
    id: 'big-price', label: 'Big price', group: 'Price labels', background: 'yellow', periodMin: 0,
    wide: [
      { ...NAME, at: [0.04, 0.04, 0.62, 0.24], max: 72 },
      { kind: 'text', text: 'each', at: [0.7, 0.04, 0.27, 0.175], max: 40, valign: 'end', noDescender: true },
      { kind: 'runs', runs: WHOLE_PRICE, at: [0.04, 0.33, 0.62, 0.62], valign: 'middle' },
    ],
    tall: [
      { ...NAME, at: [0.06, 0.03, 0.88, 0.12], max: 56 },
      { kind: 'runs', runs: WHOLE_PRICE, at: [0.06, 0.2, 0.88, 0.5], valign: 'middle' },
      { kind: 'band', ink: 'black', at: [0, 0.78, 1, 0.22] },
      { kind: 'text', text: 'each', ink: 'yellow', at: [0.06, 0.82, 0.88, 0.14], max: 56, noDescender: true, valign: 'middle' },
    ],
  },
  {
    id: 'unit-price', label: 'Unit price', group: 'Price labels', background: 'white', periodMin: 0,
    wide: [
      { kind: 'band', ink: 'black', at: [0.66, 0, 0.34, 1] },
      { ...NAME, at: [0.03, 0.04, 0.6, 0.24], max: 64 },
      { kind: 'text', text: '500 g', at: [0.03, 0.3, 0.6, 0.12], max: 28 },
      { kind: 'runs', runs: PRICE, at: [0.03, 0.47, 0.48, 0.47], valign: 'middle' },
      { kind: 'text', text: 'Per 100 g', ink: 'white', at: [0.7, 0.3, 0.27, 0.14], max: 26, valign: 'end' },
      { kind: 'text', text: '$13.40', max: 48, bold: true, ink: 'yellow', at: [0.7, 0.5, 0.27, 0.3], noDescender: true },
    ],
    tall: [
      { kind: 'band', ink: 'black', at: [0, 0.76, 1, 0.24] },
      { ...NAME, at: [0.05, 0.03, 0.9, 0.12], max: 64 },
      { kind: 'text', text: '500 g', at: [0.05, 0.16, 0.9, 0.06], max: 28 },
      // No taller: on the 4.2" a price in the hundreds would no longer fit.
      { kind: 'runs', runs: PRICE, at: [0.05, 0.38, 0.9, 0.2], valign: 'middle' },
      { kind: 'text', text: 'Per 100 g', ink: 'white', at: [0.05, 0.79, 0.9, 0.06], max: 26 },
      { kind: 'text', text: '$13.40', max: 40, bold: true, ink: 'yellow', at: [0.05, 0.87, 0.9, 0.1], noDescender: true },
    ],
  },
  {
    id: 'bundle', label: 'Bundle', group: 'Price labels', background: 'white', periodMin: 0,
    wide: [
      { ...NAME, at: [0.04, 0.04, 0.92, 0.26], max: 72 },
      { kind: 'text', text: '$4 each', at: [0.04, 0.32, 0.92, 0.14], max: 36, noDescender: true },
      { kind: 'band', ink: 'black', at: [0, 0.52, 1, 0.48] },
      { kind: 'text', text: '3 for $10', max: 110, bold: true, ink: 'yellow', at: [0.04, 0.595, 0.92, 0.33], noDescender: true, valign: 'middle' },
    ],
    tall: [
      { ...NAME, at: [0.06, 0.03, 0.88, 0.12], max: 56 },
      { kind: 'text', text: '$4 each', at: [0.06, 0.2, 0.88, 0.1], max: 36, noDescender: true, valign: 'middle' },
      { kind: 'band', ink: 'black', at: [0, 0.36, 1, 0.64] },
      { kind: 'text', text: '3 for', max: 96, bold: true, ink: 'yellow', at: [0.06, 0.42, 0.88, 0.17], noDescender: true, valign: 'end' },
      { kind: 'text', text: '$10', max: 140, bold: true, ink: 'yellow', at: [0.06, 0.63, 0.88, 0.3], noDescender: true, valign: 'middle' },
    ],
  },
  {
    id: 'percent-off', label: 'Percent off', group: 'Price labels', background: 'black', periodMin: 0,
    wide: [
      { ...NAME, ink: 'white', at: [0.03, 0.04, 0.94, 0.22], max: 64 },
      { kind: 'text', text: '30%', max: 140, bold: true, ink: 'yellow', at: [0.03, 0.27, 0.62, 0.66], noDescender: true, valign: 'middle' },
      { kind: 'text', text: 'OFF', max: 72, bold: true, ink: 'white', at: [0.68, 0.27, 0.29, 0.66], noDescender: true, valign: 'middle' },
    ],
    tall: [
      // 30% at the foot of its slot and OFF at the top of its own: the pair sits centred under the name.
      { ...NAME, ink: 'white', at: [0.05, 0.03, 0.9, 0.12], max: 64 },
      { kind: 'text', text: '30%', max: 140, bold: true, ink: 'yellow', at: [0.04, 0.19, 0.92, 0.36], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'OFF', max: 140, bold: true, ink: 'white', at: [0.04, 0.59, 0.85, 0.36], noDescender: true },
    ],
  },
  {
    id: 'scan-to-pay', label: 'Scan to pay', group: 'Price labels', background: 'white', periodMin: 0,
    wide: [
      { ...NAME, at: [0.04, 0.05, 0.5, 0.24], max: 72 },
      { kind: 'runs', runs: PRICE, at: [0.04, 0.36, 0.4, 0.3] },
      { kind: 'text', text: 'Scan to pay', max: 36, bold: true, ink: 'black', fill: 'yellow', at: [0.04, 0.72, 0.5, 0.24], valign: 'end' },
      { kind: 'qr', at: [0.56, 0.03, 0.42, 0.94], align: 'middle', valign: 'middle' },
    ],
    tall: [
      { ...NAME, at: [0.06, 0.02, 0.88, 0.11], max: 56 },
      { kind: 'runs', runs: PRICE, at: [0.06, 0.15, 0.7, 0.14] },
      { kind: 'qr', at: [0.04, 0.35, 0.92, 0.49], align: 'middle', valign: 'middle' },
      { kind: 'text', text: 'Scan to pay', max: 40, bold: true, ink: 'black', fill: 'yellow', at: [0.06, 0.86, 0.88, 0.11], align: 'middle', valign: 'middle' },
    ],
  },
  {
    // For the long, narrow screens: on the 4.2" it's lopsided. Size tag too.
    id: 'shelf-edge', label: 'Shelf edge', group: 'Price labels', background: 'white', periodMin: 0, panels: ['2.6', '2.9'],
    wide: [
      { ...NAME, at: [0.03, 0.05, 0.94, 0.25], max: 48 },
      { kind: 'band', ink: 'yellow', at: [0.38, 0.38, 0.62, 0.62] },
      { kind: 'text', text: '1 piece', at: [0.03, 0.6, 0.32, 0.315], max: 26, valign: 'end' },
      { kind: 'runs', runs: PRICE, at: [0.41, 0.47, 0.46, 0.44], valign: 'middle' },
    ],
    tall: [
      { ...NAME, at: [0.06, 0.03, 0.88, 0.16], max: 64 },
      { kind: 'text', text: '1 piece', at: [0.06, 0.2, 0.88, 0.09], max: 32 },
      { kind: 'band', ink: 'yellow', at: [0, 0.5, 1, 0.5] },
      { kind: 'runs', runs: PRICE, at: [0.06, 0.54, 0.88, 0.42], valign: 'middle' },
    ],
  },
  {
    // M is no bigger than XXL can be, the widest of the usual sizes.
    id: 'size-tag', label: 'Size tag', group: 'Price labels', background: 'white', periodMin: 0, panels: ['2.6', '2.9'],
    wide: [
      { kind: 'band', ink: 'black', at: [0, 0, 0.4, 1] },
      { kind: 'text', text: 'Size', ink: 'white', at: [0.04, 0.07, 0.32, 0.12], max: 24, noDescender: true },
      { kind: 'text', text: 'M', max: 60, bold: true, ink: 'white', at: [0.04, 0.27, 0.32, 0.64], noDescender: true, valign: 'middle' },
      { ...NAME, at: [0.44, 0.07, 0.53, 0.24], max: 48 },
      { kind: 'runs', runs: PRICE, at: [0.44, 0.42, 0.41, 0.36] },
      { kind: 'text', text: '1 piece', at: [0.44, 0.84, 0.53, 0.12], max: 22 },
    ],
    tall: [
      { kind: 'band', ink: 'black', at: [0, 0, 1, 0.42] },
      { kind: 'text', text: 'Size', ink: 'white', at: [0.07, 0.035, 0.5, 0.06], max: 24, noDescender: true },
      { kind: 'text', text: 'M', max: 72, bold: true, ink: 'white', at: [0.07, 0.12, 0.86, 0.26], noDescender: true, valign: 'middle' },
      { ...NAME, at: [0.07, 0.47, 0.86, 0.12], max: 48 },
      { kind: 'runs', runs: PRICE, at: [0.07, 0.63, 0.7, 0.16] },
      { kind: 'text', text: '1 piece', at: [0.07, 0.86, 0.86, 0.08], max: 22 },
    ],
  },
  {
    id: 'two-items', label: 'Two items', group: 'Price labels', background: 'white', periodMin: 0, panels: ['4.2'],
    wide: [
      { ...NAME, at: [0.03, 0.056, 0.44, 0.1792], max: 48 },
      { kind: 'text', text: '1 piece', at: [0.03, 0.3248, 0.44, 0.112], max: 26 },
      { ...NAME, at: [0.53, 0.056, 0.44, 0.1792], max: 48 },
      { kind: 'text', text: '1 piece', at: [0.53, 0.3248, 0.44, 0.112], max: 26 },
      { kind: 'band', ink: 'yellow', at: [0, 0.56, 1, 0.44] },
      { kind: 'band', ink: 'black', at: [0.4965, 0.06, 0.0075, 0.94] },
      { kind: 'runs', runs: PRICE, at: [0.03, 0.6216, 0.35, 0.3168], valign: 'middle' },
      { kind: 'runs', runs: PRICE, at: [0.53, 0.6216, 0.35, 0.3168], valign: 'middle' },
    ],
    tall: [
      { ...NAME, at: [0.06, 0.027, 0.88, 0.0864], max: 48 },
      { kind: 'text', text: '1 piece', at: [0.06, 0.135, 0.88, 0.054], max: 26 },
      { kind: 'band', ink: 'yellow', at: [0, 0.27, 1, 0.23] },
      { kind: 'runs', runs: PRICE, at: [0.06, 0.3022, 0.7, 0.1656], valign: 'middle' },
      { ...NAME, at: [0.06, 0.527, 0.88, 0.0864], max: 48 },
      { kind: 'text', text: '1 piece', at: [0.06, 0.635, 0.88, 0.054], max: 26 },
      { kind: 'band', ink: 'yellow', at: [0, 0.77, 1, 0.23] },
      { kind: 'runs', runs: PRICE, at: [0.06, 0.8022, 0.7, 0.1656], valign: 'middle' },
    ],
  },
  {
    // Its code and photo want the room: on a smaller screen the code's modules are under 3 px.
    id: 'product-card', label: 'Product card', group: 'Price labels', background: 'white', periodMin: 0, panels: ['4.2'],
    wide: [
      { kind: 'photo', round: true, field: 'yellow', figure: 'black', at: [0.03, 0.04, 0.36, 0.52], valign: 'middle' },
      { ...NAME, at: [0.43, 0.06, 0.54, 0.18], max: 48 },
      { kind: 'text', text: '1 piece', at: [0.43, 0.29, 0.54, 0.09], max: 24 },
      { kind: 'text', text: '@handle', at: [0.43, 0.39, 0.54, 0.09], max: 24 },
      { kind: 'band', ink: 'black', at: [0.03, 0.6, 0.94, 0.01] },
      { kind: 'runs', runs: PRICE, at: [0.04, 0.67, 0.5, 0.27], valign: 'middle' },
      { kind: 'qr', at: [0.69, 0.615, 0.3, 0.385], align: 'middle', valign: 'middle' },
    ],
    tall: [
      { kind: 'photo', round: true, field: 'yellow', figure: 'black', at: [0.04, 0.03, 0.48, 0.34], valign: 'middle' },
      { kind: 'qr', at: [0.55, 0.03, 0.43, 0.34], align: 'middle', valign: 'middle' },
      { ...NAME, at: [0.05, 0.4, 0.9, 0.11], max: 48 },
      { kind: 'text', text: '1 piece', at: [0.05, 0.53, 0.9, 0.06], max: 24 },
      { kind: 'text', text: '@handle', at: [0.05, 0.6, 0.9, 0.06], max: 24 },
      { kind: 'band', ink: 'black', at: [0.05, 0.69, 0.9, 0.0075] },
      { kind: 'runs', runs: PRICE, at: [0.05, 0.73, 0.7, 0.23], valign: 'middle' },
    ],
  },
  {
    id: 'sizes', label: 'Sizes', group: 'Price lists', background: 'white', periodMin: 0,
    wide: [
      // Each price leaves room for a second digit before the next.
      { ...NAME, at: [0.04, 0.04, 0.92, 0.25], max: 72 },
      { kind: 'band', ink: 'yellow', at: [0, 0.34, 1, 0.19] },
      { kind: 'text', text: 'Small', at: [0.04, 0.36, 0.28, 0.15], max: 27, valign: 'middle' },
      { kind: 'runs', runs: priceOf('4'), at: [0.04, 0.56, 0.22, 0.41], valign: 'middle' },
      { kind: 'text', text: 'Medium', at: [0.36, 0.36, 0.28, 0.15], max: 27, valign: 'middle' },
      { kind: 'runs', runs: priceOf('5'), at: [0.36, 0.56, 0.22, 0.41], valign: 'middle' },
      { kind: 'text', text: 'Large', at: [0.68, 0.36, 0.28, 0.15], max: 27, valign: 'middle' },
      { kind: 'runs', runs: priceOf('6'), at: [0.68, 0.56, 0.22, 0.41], valign: 'middle' },
    ],
    tall: [
      { ...NAME, at: [0.06, 0.02, 0.88, 0.11], max: 56 },
      { kind: 'band', ink: 'yellow', at: [0, 0.155, 1, 0.085] },
      { kind: 'text', text: 'Small', at: [0.06, 0.165, 0.88, 0.065], max: 30, valign: 'middle' },
      { kind: 'runs', runs: priceOf('4'), at: [0.06, 0.265, 0.6, 0.14], valign: 'middle' },
      { kind: 'band', ink: 'yellow', at: [0, 0.435, 1, 0.085] },
      { kind: 'text', text: 'Medium', at: [0.06, 0.445, 0.88, 0.065], max: 30, valign: 'middle' },
      { kind: 'runs', runs: priceOf('5'), at: [0.06, 0.545, 0.6, 0.14], valign: 'middle' },
      { kind: 'band', ink: 'yellow', at: [0, 0.715, 1, 0.085] },
      { kind: 'text', text: 'Large', at: [0.06, 0.725, 0.88, 0.065], max: 30, valign: 'middle' },
      { kind: 'runs', runs: priceOf('6'), at: [0.06, 0.825, 0.6, 0.14], valign: 'middle' },
    ],
  },
  {
    id: 'commissions', label: 'Commissions', group: 'Price lists', background: 'white', periodMin: 0,
    wide: [
      { kind: 'band', ink: 'black', at: [0, 0, 1, 0.235] },
      { kind: 'text', text: 'COMMISSIONS', max: 44, bold: true, ink: 'white', at: [0.04, 0.04, 0.6, 0.155], noDescender: true, valign: 'middle' },
      { kind: 'text', text: 'OPEN', max: 32, bold: true, ink: 'black', fill: 'yellow', at: [0.7, 0.03, 0.27, 0.18], valign: 'middle' },
      { kind: 'text', text: 'Headshot', at: [0.04, 0.29, 0.55, 0.155], max: 32, noDescender: true, valign: 'end' },
      { kind: 'text', text: '$30', max: 44, bold: true, at: [0.62, 0.29, 0.34, 0.155], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Half body', at: [0.04, 0.53, 0.55, 0.155], max: 32, noDescender: true, valign: 'end' },
      { kind: 'text', text: '$50', max: 44, bold: true, at: [0.62, 0.53, 0.34, 0.155], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Full body', at: [0.04, 0.77, 0.55, 0.155], max: 32, noDescender: true, valign: 'end' },
      { kind: 'text', text: '$80', max: 44, bold: true, at: [0.62, 0.77, 0.34, 0.155], noDescender: true, valign: 'end' },
    ],
    tall: [
      { kind: 'band', ink: 'black', at: [0, 0, 1, 0.1] },
      { kind: 'text', text: 'COMMISSIONS', max: 36, bold: true, ink: 'white', at: [0.06, 0.02, 0.88, 0.06], noDescender: true, valign: 'middle' },
      { kind: 'text', text: 'OPEN', max: 28, bold: true, ink: 'black', fill: 'yellow', at: [0.06, 0.12, 0.5, 0.095] },
      { kind: 'text', text: 'Headshot', at: [0.06, 0.265, 0.88, 0.06], max: 30 },
      { kind: 'text', text: '$30', max: 72, bold: true, at: [0.06, 0.34, 0.88, 0.12], noDescender: true },
      { kind: 'text', text: 'Half body', at: [0.06, 0.505, 0.88, 0.06], max: 30 },
      { kind: 'text', text: '$50', max: 72, bold: true, at: [0.06, 0.58, 0.88, 0.12], noDescender: true },
      { kind: 'text', text: 'Full body', at: [0.06, 0.745, 0.88, 0.06], max: 30 },
      { kind: 'text', text: '$80', max: 72, bold: true, at: [0.06, 0.82, 0.88, 0.12], noDescender: true },
    ],
  },
  {
    // Five rows want the room: on a smaller screen they're cramped.
    id: 'menu', label: 'Menu', group: 'Price lists', background: 'white', periodMin: 0, panels: ['4.2'],
    wide: [
      { kind: 'band', ink: 'black', at: [0, 0, 1, 0.17] },
      { kind: 'text', text: 'MENU', max: 40, bold: true, ink: 'white', at: [0.04, 0.03, 0.6, 0.11], noDescender: true, valign: 'middle' },
      { kind: 'text', text: 'Item', at: [0.04, 0.22, 0.6, 0.12], max: 32, noDescender: true, valign: 'end' },
      { kind: 'text', text: '$3.00', max: 32, bold: true, at: [0.7, 0.22, 0.27, 0.12], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Item', at: [0.04, 0.375, 0.6, 0.12], max: 32, noDescender: true, valign: 'end' },
      { kind: 'text', text: '$4.00', max: 32, bold: true, at: [0.7, 0.375, 0.27, 0.12], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Item', at: [0.04, 0.53, 0.6, 0.12], max: 32, noDescender: true, valign: 'end' },
      { kind: 'text', text: '$5.00', max: 32, bold: true, at: [0.7, 0.53, 0.27, 0.12], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Item', at: [0.04, 0.685, 0.6, 0.12], max: 32, noDescender: true, valign: 'end' },
      { kind: 'text', text: '$6.00', max: 32, bold: true, at: [0.7, 0.685, 0.27, 0.12], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Item', at: [0.04, 0.84, 0.6, 0.12], max: 32, noDescender: true, valign: 'end' },
      { kind: 'text', text: '$7.00', max: 32, bold: true, at: [0.7, 0.84, 0.27, 0.12], noDescender: true, valign: 'end' },
    ],
    tall: [
      { kind: 'band', ink: 'black', at: [0, 0, 1, 0.13] },
      { kind: 'text', text: 'MENU', max: 40, bold: true, ink: 'white', at: [0.05, 0.025, 0.9, 0.08], noDescender: true, valign: 'middle' },
      { kind: 'text', text: 'Item', at: [0.05, 0.17, 0.6, 0.12], max: 32, noDescender: true, valign: 'end' },
      { kind: 'text', text: '$3.00', max: 30, bold: true, at: [0.66, 0.17, 0.3, 0.12], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Item', at: [0.05, 0.335, 0.6, 0.12], max: 32, noDescender: true, valign: 'end' },
      { kind: 'text', text: '$4.00', max: 30, bold: true, at: [0.66, 0.335, 0.3, 0.12], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Item', at: [0.05, 0.5, 0.6, 0.12], max: 32, noDescender: true, valign: 'end' },
      { kind: 'text', text: '$5.00', max: 30, bold: true, at: [0.66, 0.5, 0.3, 0.12], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Item', at: [0.05, 0.665, 0.6, 0.12], max: 32, noDescender: true, valign: 'end' },
      { kind: 'text', text: '$6.00', max: 30, bold: true, at: [0.66, 0.665, 0.3, 0.12], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Item', at: [0.05, 0.83, 0.6, 0.12], max: 32, noDescender: true, valign: 'end' },
      { kind: 'text', text: '$7.00', max: 30, bold: true, at: [0.66, 0.83, 0.3, 0.12], noDescender: true, valign: 'end' },
    ],
  },
  {
    id: 'name-badge', label: 'Name badge', group: 'Name tags', background: 'white', periodMin: 0,
    wide: [
      { kind: 'band', ink: 'red', at: [0, 0, 1, 0.29] },
      { kind: 'text', text: 'HELLO', max: 56, bold: true, ink: 'white', at: [0.03, 0.05, 0.34, 0.18], noDescender: true, valign: 'middle' },
      { kind: 'text', text: 'my name is', max: 28, ink: 'white', at: [0.39, 0.08, 0.55, 0.14], valign: 'middle' },
      { ...NAME, at: [0.03, 0.36, 0.6, 0.42], max: 96 },
      { kind: 'text', text: '@handle', at: [0.03, 0.8, 0.6, 0.15], max: 28 },
      { kind: 'qr', at: [0.64, 0.31, 0.345, 0.67], align: 'middle', valign: 'middle' },
    ],
    tall: [
      { kind: 'band', ink: 'red', at: [0, 0, 1, 0.17] },
      { kind: 'text', text: 'HELLO', max: 72, bold: true, ink: 'white', at: [0.05, 0.02, 0.9, 0.09], noDescender: true },
      { kind: 'text', text: 'my name is', max: 28, ink: 'white', at: [0.05, 0.115, 0.9, 0.045] },
      { ...NAME, at: [0.05, 0.2, 0.9, 0.14], max: 96 },
      { kind: 'text', text: '@handle', at: [0.05, 0.35, 0.9, 0.06], max: 28 },
      { kind: 'qr', at: [0.05, 0.43, 0.9, 0.54], align: 'middle', valign: 'middle' },
    ],
  },
  {
    id: 'photo-badge', label: 'Photo badge', group: 'Name tags', background: 'white', periodMin: 0,
    wide: [
      { kind: 'photo', whole: true, field: 'yellow', figure: 'black', at: [0, 0, 0.5, 1] },
      { ...NAME, at: [0.53, 0.08, 0.45, 0.38], max: 72, valign: 'end' },
      { kind: 'text', text: '@handle', at: [0.53, 0.48, 0.45, 0.17], max: 32 },
      { kind: 'band', ink: 'red', at: [0.5, 0.76, 0.5, 0.24] },
      { kind: 'text', text: 'Event name', max: 32, bold: true, ink: 'white', at: [0.53, 0.8, 0.45, 0.16], valign: 'middle' },
    ],
    tall: [
      { kind: 'photo', whole: true, field: 'yellow', figure: 'black', at: [0, 0, 1, 0.5] },
      { ...NAME, at: [0.05, 0.545, 0.9, 0.14], max: 72 },
      { kind: 'text', text: '@handle', at: [0.05, 0.695, 0.9, 0.08], max: 32 },
      { kind: 'band', ink: 'red', at: [0, 0.85, 1, 0.15] },
      { kind: 'text', text: 'Event name', max: 32, bold: true, ink: 'white', at: [0.05, 0.875, 0.9, 0.1], valign: 'middle' },
    ],
  },
  {
    id: 'staff-tag', label: 'Staff tag', group: 'Name tags', background: 'black', periodMin: 0,
    wide: [
      { ...NAME, ink: 'white', at: [0.05, 0.08, 0.9, 0.42], max: 112, valign: 'end' },
      { kind: 'text', text: 'Role', ink: 'yellow', at: [0.05, 0.52, 0.9, 0.17], max: 36 },
      { kind: 'band', ink: 'yellow', at: [0, 0.74, 1, 0.26] },
      { kind: 'text', text: 'Ask me anything', max: 36, bold: true, ink: 'black', at: [0.05, 0.78, 0.9, 0.18], align: 'middle', valign: 'middle' },
    ],
    tall: [
      { ...NAME, ink: 'white', at: [0.05, 0.26, 0.9, 0.2], max: 96, valign: 'end' },
      { kind: 'text', text: 'Role', ink: 'yellow', at: [0.05, 0.48, 0.9, 0.08], max: 36 },
      { kind: 'band', ink: 'yellow', at: [0, 0.885, 1, 0.115] },
      { kind: 'text', text: 'Ask me anything', max: 36, bold: true, ink: 'black', at: [0.05, 0.905, 0.9, 0.075], align: 'middle', valign: 'middle' },
    ],
  },
  {
    id: 'hugs-photos', label: 'Hugs / Photos', group: 'Con', background: 'white', periodMin: 0,
    wide: [
      { kind: 'text', text: 'Hugs', max: 140, bold: true, at: [0.05, 0.08, 0.225, 0.34], valign: 'middle' },
      { kind: 'text', text: 'Photos', max: 140, bold: true, at: [0.05, 0.58, 0.3, 0.34], valign: 'middle' },
      { kind: 'band', ink: 'black', at: [0, 0.49, 1, 0.02] },
      { kind: 'text', text: 'Ask first', max: 140, bold: true, fill: 'yellow', at: [0.4, 0.08, 0.457, 0.34], valign: 'middle' },
      { kind: 'text', text: 'Go ahead', max: 140, bold: true, fill: 'yellow', at: [0.4, 0.58, 0.558, 0.34], valign: 'middle' },
    ],
    tall: [
      { kind: 'text', text: 'Hugs', max: 28, bold: true, at: [0.07, 0.1, 0.86, 0.1], valign: 'end' },
      { kind: 'text', text: 'Ask first', max: 140, bold: true, fill: 'yellow', at: [0.07, 0.23, 0.702, 0.2] },
      { kind: 'band', ink: 'black', at: [0, 0.495, 1, 0.01] },
      { kind: 'text', text: 'Photos', max: 28, bold: true, at: [0.07, 0.6, 0.86, 0.1], valign: 'end' },
      { kind: 'text', text: 'Go ahead', max: 140, bold: true, fill: 'yellow', at: [0.07, 0.73, 0.857, 0.2] },
    ],
  },
  {
    id: 'boops', label: 'Boops', group: 'Con', background: 'black', periodMin: 0,
    wide: [
      { kind: 'icon', icon: faPaw, ink: 'yellow', at: [0.04, 0.14, 0.34, 0.72], align: 'middle', valign: 'middle' },
      { kind: 'text', text: 'Boops', max: 140, bold: true, ink: 'white', at: [0.43, 0.1, 0.305, 0.36], valign: 'middle' },
      { kind: 'text', text: 'Yes please', max: 140, bold: true, fill: 'yellow', at: [0.43, 0.56, 0.549, 0.34], valign: 'middle' },
    ],
    tall: [
      { kind: 'icon', icon: faPaw, ink: 'yellow', at: [0.18, 0.07, 0.64, 0.42], align: 'middle', valign: 'middle' },
      { kind: 'text', text: 'Boops', max: 140, bold: true, ink: 'white', at: [0.07, 0.58, 0.537, 0.13] },
      { kind: 'text', text: 'Yes please', max: 140, bold: true, fill: 'yellow', at: [0.07, 0.73, 0.867, 0.16] },
    ],
  },
  {
    id: 'pronouns', label: 'Pronouns', group: 'Con', background: 'black', periodMin: 0,
    wide: [
      { kind: 'text', text: 'Pronouns', max: 32, bold: true, fill: 'yellow', at: [0.05, 0.07, 0.6, 0.24] },
      { kind: 'text', text: 'they / them', max: 140, bold: true, ink: 'white', at: [0.05, 0.38, 0.9, 0.56], valign: 'middle' },
    ],
    tall: [
      { kind: 'text', text: 'Pronouns', max: 32, bold: true, fill: 'yellow', at: [0.07, 0.05, 0.86, 0.1] },
      { kind: 'text', text: 'they', max: 140, bold: true, ink: 'white', at: [0.07, 0.4, 0.724, 0.2] },
      { kind: 'text', text: 'them', max: 140, bold: true, ink: 'white', at: [0.07, 0.635, 0.848, 0.2] },
    ],
  },
  {
    // A battery of bands, drawn full: typing Running low doesn't empty it.
    id: 'social-battery', label: 'Social battery', group: 'Con', background: 'white', periodMin: 0,
    wide: [
      { kind: 'text', text: 'Social battery', max: 140, bold: true, at: [0.05, 0.06, 0.482, 0.15] },
      { kind: 'band', ink: 'black', at: [0.05, 0.28, 0.79, 0.033] },
      { kind: 'band', ink: 'black', at: [0.05, 0.647, 0.79, 0.033] },
      { kind: 'band', ink: 'black', at: [0.05, 0.313, 0.017, 0.335] },
      { kind: 'band', ink: 'black', at: [0.823, 0.313, 0.017, 0.335] },
      { kind: 'band', ink: 'black', at: [0.84, 0.38, 0.035, 0.2] },
      { kind: 'band', ink: 'yellow', at: [0.081, 0.34, 0.172, 0.28] },
      { kind: 'band', ink: 'yellow', at: [0.266, 0.34, 0.172, 0.28] },
      { kind: 'band', ink: 'yellow', at: [0.452, 0.34, 0.172, 0.28] },
      { kind: 'band', ink: 'yellow', at: [0.638, 0.34, 0.172, 0.28] },
      { kind: 'text', text: 'Charged', max: 140, bold: true, at: [0.05, 0.74, 0.466, 0.21] },
    ],
    tall: [
      { kind: 'text', text: 'Social battery', max: 140, bold: true, at: [0.06, 0.035, 0.873, 0.075] },
      { kind: 'band', ink: 'black', at: [0.38, 0.17, 0.24, 0.035] },
      { kind: 'band', ink: 'black', at: [0.22, 0.205, 0.56, 0.017] },
      { kind: 'band', ink: 'black', at: [0.22, 0.718, 0.56, 0.017] },
      { kind: 'band', ink: 'black', at: [0.22, 0.222, 0.033, 0.497] },
      { kind: 'band', ink: 'black', at: [0.747, 0.222, 0.033, 0.497] },
      { kind: 'band', ink: 'yellow', at: [0.28, 0.236, 0.44, 0.107] },
      { kind: 'band', ink: 'yellow', at: [0.28, 0.356, 0.44, 0.107] },
      { kind: 'band', ink: 'yellow', at: [0.28, 0.477, 0.44, 0.107] },
      { kind: 'band', ink: 'yellow', at: [0.28, 0.598, 0.44, 0.107] },
      { kind: 'text', text: 'Charged', max: 140, bold: true, at: [0.06, 0.79, 0.675, 0.17] },
    ],
  },
  {
    // Confetti of bands.
    id: 'first-con', label: 'First con', group: 'Con', background: 'yellow', periodMin: 0,
    wide: [
      { kind: 'band', ink: 'black', at: [0.044, 0.054, 0.028, 0.054] },
      { kind: 'band', ink: 'red', at: [0.128, 0.13, 0.044, 0.043] },
      { kind: 'band', ink: 'black', at: [0.222, 0.043, 0.022, 0.087] },
      { kind: 'band', ink: 'black', at: [0.306, 0.12, 0.033, 0.065] },
      { kind: 'band', ink: 'black', at: [0.406, 0.054, 0.044, 0.043] },
      { kind: 'band', ink: 'red', at: [0.5, 0.13, 0.022, 0.087] },
      { kind: 'band', ink: 'black', at: [0.578, 0.043, 0.033, 0.065] },
      { kind: 'band', ink: 'black', at: [0.672, 0.12, 0.044, 0.043] },
      { kind: 'band', ink: 'black', at: [0.772, 0.043, 0.022, 0.087] },
      { kind: 'band', ink: 'red', at: [0.844, 0.12, 0.033, 0.065] },
      { kind: 'band', ink: 'black', at: [0.933, 0.043, 0.028, 0.054] },
      { kind: 'text', text: 'My first con!', max: 140, bold: true, at: [0.05, 0.26, 0.847, 0.36], valign: 'middle' },
      { kind: 'band', ink: 'black', at: [0, 0.7, 1, 0.3] },
      { kind: 'text', text: 'Say hi!', max: 140, bold: true, ink: 'yellow', at: [0.05, 0.75, 0.323, 0.2], valign: 'middle' },
    ],
    tall: [
      { kind: 'band', ink: 'black', at: [0.065, 0.028, 0.054, 0.028] },
      { kind: 'band', ink: 'red', at: [0.217, 0.067, 0.087, 0.022] },
      { kind: 'band', ink: 'black', at: [0.391, 0.022, 0.043, 0.044] },
      { kind: 'band', ink: 'black', at: [0.543, 0.061, 0.065, 0.033] },
      { kind: 'band', ink: 'red', at: [0.707, 0.022, 0.087, 0.022] },
      { kind: 'band', ink: 'black', at: [0.87, 0.061, 0.054, 0.028] },
      { kind: 'text', text: 'My', max: 140, bold: true, at: [0.07, 0.14, 0.592, 0.2] },
      { kind: 'text', text: 'first', max: 140, bold: true, at: [0.07, 0.358, 0.715, 0.15], noDescender: true },
      { kind: 'text', text: 'con!', max: 140, bold: true, at: [0.07, 0.541, 0.743, 0.15], noDescender: true },
      { kind: 'band', ink: 'black', at: [0, 0.77, 1, 0.23] },
      { kind: 'text', text: 'Say hi!', max: 140, bold: true, ink: 'yellow', at: [0.07, 0.81, 0.599, 0.15], valign: 'middle' },
    ],
  },
  {
    id: 'character-card', label: 'Character card', group: 'Con', background: 'yellow', periodMin: 0,
    wide: [
      { kind: 'photo', whole: true, field: 'white', figure: 'black', at: [0.041, 0.082, 0.39, 0.6295] },
      { kind: 'band', ink: 'black', at: [0.03, 0.06, 0.43, 0.022] },
      { kind: 'band', ink: 'black', at: [0.03, 0.7115, 0.43, 0.0285] },
      { kind: 'band', ink: 'black', at: [0.03, 0.082, 0.011, 0.6295] },
      { kind: 'band', ink: 'black', at: [0.431, 0.082, 0.029, 0.6295] },
      { ...NAME, at: [0.5, 0.06, 0.3041, 0.3], max: 72, valign: 'end' },
      { kind: 'text', text: 'Fox', max: 32, bold: true, ink: 'yellow', fill: 'black', at: [0.5, 0.45, 0.2, 0.22] },
      { kind: 'band', ink: 'black', at: [0, 0.8, 1, 0.2] },
      { kind: 'text', text: 'Suit by @maker', ink: 'yellow', at: [0.05, 0.83, 0.5, 0.14], max: 30, valign: 'middle' },
    ],
    tall: [
      { kind: 'photo', whole: true, field: 'white', figure: 'black', at: [0.082, 0.041, 0.836, 0.4445] },
      { kind: 'band', ink: 'black', at: [0.06, 0.03, 0.88, 0.011] },
      { kind: 'band', ink: 'black', at: [0.06, 0.4855, 0.88, 0.0145] },
      { kind: 'band', ink: 'black', at: [0.06, 0.041, 0.022, 0.4445] },
      { kind: 'band', ink: 'black', at: [0.918, 0.041, 0.022, 0.4445] },
      { ...NAME, at: [0.06, 0.53, 0.5729, 0.11], max: 64 },
      { kind: 'text', text: 'Fox', max: 36, bold: true, ink: 'yellow', fill: 'black', at: [0.06, 0.665, 0.4, 0.09] },
      { kind: 'band', ink: 'black', at: [0, 0.78, 1, 0.22] },
      { kind: 'text', text: 'Suit by', ink: 'yellow', at: [0.06, 0.805, 0.88, 0.055], max: 24 },
      { kind: 'text', text: '@maker', ink: 'white', at: [0.06, 0.875, 0.46, 0.09], max: 40 },
    ],
  },
  {
    // The words alone, by the mute icon: bold and black on yellow, to read from across a hall.
    // Each word's slot as wide as the word, so the two come out one size.
    id: 'silent-suiter', label: 'Silent suiter', group: 'Con', background: 'yellow', periodMin: 0,
    wide: [
      { kind: 'icon', icon: faVolumeXmark, ink: 'black', at: [0.04, 0.12, 0.38, 0.76], align: 'middle', valign: 'middle' },
      { kind: 'text', text: 'Silent', max: 140, bold: true, at: [0.47, 0.12, 0.5, 0.34], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'suiter', max: 140, bold: true, at: [0.47, 0.54, 0.49, 0.34], noDescender: true },
    ],
    tall: [
      { kind: 'icon', icon: faVolumeXmark, ink: 'black', at: [0.1, 0.06, 0.8, 0.4], align: 'middle', valign: 'middle' },
      { kind: 'text', text: 'Silent', max: 140, bold: true, at: [0.07, 0.52, 0.86, 0.17], noDescender: true, align: 'middle', valign: 'end' },
      { kind: 'text', text: 'suiter', max: 140, bold: true, at: [0.08, 0.73, 0.84, 0.17], noDescender: true, align: 'middle' },
    ],
  },
  {
    id: 'cant-see', label: "Can't see well", group: 'Con', background: 'white', periodMin: 0,
    wide: [
      { kind: 'icon', icon: faEyeLowVision, ink: 'black', at: [0.04, 0.08, 0.31, 0.55], align: 'middle', valign: 'middle' },
      { kind: 'text', text: "I can't", max: 140, bold: true, at: [0.39, 0.08, 0.3611, 0.25], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'see well', max: 140, bold: true, at: [0.39, 0.38, 0.4861, 0.25], noDescender: true },
      { kind: 'band', ink: 'yellow', at: [0, 0.7, 1, 0.3] },
      { kind: 'text', text: 'Say hi from the front', max: 40, bold: true, at: [0.05, 0.75, 0.9, 0.2], valign: 'middle' },
    ],
    tall: [
      { kind: 'icon', icon: faEyeLowVision, ink: 'black', at: [0.1, 0.04, 0.8, 0.23], align: 'middle', valign: 'middle' },
      { kind: 'text', text: "I can't", max: 140, bold: true, at: [0.07, 0.31, 0.5598, 0.1], noDescender: true },
      { kind: 'text', text: 'see well', max: 140, bold: true, at: [0.07, 0.43, 0.7554, 0.1], noDescender: true },
      { kind: 'band', ink: 'yellow', at: [0, 0.62, 1, 0.38] },
      { kind: 'text', text: 'Say hi from', max: 140, bold: true, at: [0.07, 0.67, 0.8804, 0.1] },
      { kind: 'text', text: 'the front', max: 140, bold: true, at: [0.07, 0.8, 0.663, 0.1] },
    ],
  },
  {
    // A sign's other side (CLOSED) goes on another slot, the button flipping to it. Upright, OPEN is sized so CLOSED fits.
    id: 'open-closed', label: 'Open / Closed', group: 'Signs', background: 'black', periodMin: 0,
    wide: [
      { kind: 'band', ink: 'yellow', at: [0.2, 0, 0.012, 0.16] },
      { kind: 'band', ink: 'yellow', at: [0.788, 0, 0.012, 0.16] },
      { kind: 'band', ink: 'yellow', at: [0.025, 0.16, 0.95, 0.8] },
      { kind: 'text', text: 'OPEN', max: 140, bold: true, at: [0.07, 0.22, 0.574, 0.4], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Come in', at: [0.07, 0.68, 0.86, 0.2], max: 40 },
    ],
    tall: [
      { kind: 'band', ink: 'yellow', at: [0.25, 0, 0.02, 0.24] },
      { kind: 'band', ink: 'yellow', at: [0.73, 0, 0.02, 0.24] },
      { kind: 'band', ink: 'yellow', at: [0.04, 0.24, 0.92, 0.27] },
      { kind: 'text', text: 'OPEN', max: 140, bold: true, at: [0.085, 0.28, 0.554, 0.19], noDescender: true, valign: 'middle' },
      { kind: 'band', ink: 'yellow', at: [0.25, 0.51, 0.02, 0.1] },
      { kind: 'band', ink: 'yellow', at: [0.73, 0.51, 0.02, 0.1] },
      { kind: 'band', ink: 'yellow', at: [0.04, 0.61, 0.92, 0.23] },
      { kind: 'text', text: 'Come in', at: [0.085, 0.65, 0.586, 0.13], max: 40, valign: 'middle' },
    ],
  },
  {
    id: 'back-soon', label: 'Back soon', group: 'Signs', background: 'white', periodMin: 0,
    wide: [
      { kind: 'text', text: 'Back soon', max: 140, bold: true, at: [0.05, 0.08, 0.9, 0.5], noDescender: true, valign: 'middle' },
      { kind: 'band', ink: 'black', at: [0, 0.66, 1, 0.34] },
      { kind: 'text', text: 'Back at 3:00', max: 48, bold: true, ink: 'yellow', at: [0.05, 0.71, 0.9, 0.24], valign: 'middle' },
    ],
    tall: [
      { kind: 'text', text: 'Back', max: 140, bold: true, at: [0.07, 0.08, 0.86, 0.16], noDescender: true },
      { kind: 'text', text: 'soon', max: 140, bold: true, at: [0.07, 0.27, 0.822, 0.16], noDescender: true },
      { kind: 'band', ink: 'black', at: [0, 0.62, 1, 0.38] },
      { kind: 'text', text: 'Back at', ink: 'yellow', at: [0.07, 0.67, 0.86, 0.08], max: 30 },
      { kind: 'text', text: '3:00', max: 140, bold: true, ink: 'yellow', at: [0.07, 0.78, 0.537, 0.16], noDescender: true, valign: 'middle' },
    ],
  },
  {
    id: 'busy-free', label: 'Busy / Free', group: 'Signs', background: 'yellow', periodMin: 0,
    wide: [
      { kind: 'band', ink: 'black', at: [0, 0, 0.03, 1] },
      { kind: 'band', ink: 'black', at: [0.03, 0.72, 0.97, 0.28] },
      { kind: 'text', text: 'Busy', max: 140, bold: true, ink: 'black', at: [0.08, 0.06, 0.704, 0.6], valign: 'middle' },
      { kind: 'text', text: 'In a meeting', max: 40, bold: true, ink: 'yellow', at: [0.08, 0.76, 0.88, 0.2], valign: 'middle' },
    ],
    tall: [
      { kind: 'band', ink: 'black', at: [0, 0, 0.05, 1] },
      { kind: 'band', ink: 'black', at: [0.05, 0.8, 0.95, 0.2] },
      { kind: 'text', text: 'Busy', max: 140, bold: true, ink: 'black', at: [0.12, 0.1, 0.664, 0.6], valign: 'middle' },
      { kind: 'text', text: 'In a meeting', max: 40, bold: true, ink: 'yellow', at: [0.12, 0.84, 0.798, 0.12], valign: 'middle' },
    ],
  },
  {
    id: 'do-not-disturb', label: 'Do not disturb', group: 'Signs', background: 'white', periodMin: 0,
    wide: [
      { kind: 'band', ink: 'red', at: [0, 0, 1, 0.66] },
      { kind: 'text', text: 'DO NOT', max: 90, bold: true, ink: 'white', at: [0.05, 0.07, 0.9, 0.24], noDescender: true },
      { kind: 'text', text: 'DISTURB', max: 90, bold: true, ink: 'white', at: [0.05, 0.36, 0.9, 0.24], noDescender: true },
      { kind: 'text', text: 'Sleeping', at: [0.05, 0.73, 0.9, 0.2], max: 40 },
    ],
    tall: [
      { kind: 'band', ink: 'red', at: [0, 0, 1, 0.76] },
      { kind: 'band', ink: 'white', at: [0.32, 0.04, 0.36, 0.05] },
      { kind: 'text', text: 'DO NOT', max: 140, bold: true, ink: 'white', at: [0.104, 0.29, 0.792, 0.12], noDescender: true, align: 'middle', valign: 'end' },
      { kind: 'text', text: 'DISTURB', max: 140, bold: true, ink: 'white', at: [0.07, 0.45, 0.86, 0.12], noDescender: true, align: 'middle' },
      { kind: 'text', text: 'Sleeping', at: [0.07, 0.81, 0.634, 0.12], max: 40, valign: 'middle' },
    ],
  },
  {
    id: 'table-number', label: 'Table number', group: 'Signs', background: 'yellow', periodMin: 0,
    wide: [
      { kind: 'band', ink: 'black', at: [0, 0, 0.38, 1] },
      { kind: 'text', text: 'TABLE', max: 140, bold: true, ink: 'yellow', at: [0.05, 0.1, 0.29, 0.8], noDescender: true, valign: 'middle' },
      { kind: 'text', text: '42', max: 140, bold: true, at: [0.43, 0.06, 0.371, 0.6], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Artist alley', at: [0.43, 0.74, 0.462, 0.2], max: 30 },
    ],
    tall: [
      { kind: 'band', ink: 'black', at: [0, 0, 1, 0.2] },
      { kind: 'text', text: 'TABLE', max: 140, bold: true, ink: 'yellow', at: [0.06, 0.04, 0.88, 0.12], noDescender: true, valign: 'middle' },
      { kind: 'text', text: '42', max: 140, bold: true, at: [0.06, 0.26, 0.615, 0.48], noDescender: true, valign: 'middle' },
      { kind: 'band', ink: 'black', at: [0, 0.8, 1, 0.2] },
      { kind: 'text', text: 'Artist alley', ink: 'white', at: [0.06, 0.84, 0.767, 0.12], max: 30, valign: 'middle' },
    ],
  },
  {
    id: 'now-serving', label: 'Now serving', group: 'Signs', background: 'black', periodMin: 0,
    wide: [
      { kind: 'text', text: 'NOW', max: 140, bold: true, ink: 'white', at: [0.05, 0.2, 0.167, 0.28], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'SERVING', max: 140, bold: true, ink: 'white', at: [0.05, 0.52, 0.3, 0.28], noDescender: true },
      { kind: 'band', ink: 'yellow', at: [0.38, 0.12, 0.012, 0.76] },
      { kind: 'text', text: '17', max: 140, bold: true, ink: 'yellow', at: [0.42, 0.08, 0.289, 0.84], noDescender: true, valign: 'middle' },
    ],
    tall: [
      { kind: 'band', ink: 'yellow', at: [0, 0, 1, 0.25] },
      { kind: 'text', text: 'NOW', max: 140, bold: true, at: [0.07, 0.035, 0.48, 0.08], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'SERVING', max: 140, bold: true, at: [0.07, 0.135, 0.86, 0.08], noDescender: true },
      { kind: 'text', text: '17', max: 140, bold: true, ink: 'yellow', at: [0.07, 0.31, 0.46, 0.58], noDescender: true, valign: 'middle' },
      { kind: 'band', ink: 'yellow', at: [0, 0.95, 1, 0.05] },
    ],
  },
  {
    id: 'wifi', label: 'Wi-Fi', group: 'Info', background: 'white', periodMin: 0,
    wide: [
      { kind: 'band', ink: 'black', at: [0.6, 0, 0.4, 1] },
      { ...WIFI_QR, at: [0.615, 0.03, 0.37, 0.94], align: 'middle', valign: 'middle' },
      { kind: 'text', text: 'Wi-Fi', max: 72, bold: true, at: [0.04, 0.05, 0.52, 0.27], noDescender: true },
      { kind: 'text', text: 'Network', at: [0.04, 0.4, 0.52, 0.085], max: 18, noDescender: true },
      { kind: 'text', text: 'Network name', max: 40, bold: true, at: [0.04, 0.505, 0.351, 0.14] },
      { kind: 'text', text: 'Password', at: [0.04, 0.68, 0.52, 0.085], max: 18, noDescender: true },
      { kind: 'text', text: 'password', max: 40, bold: true, at: [0.04, 0.785, 0.231, 0.14] },
    ],
    tall: [
      { kind: 'band', ink: 'black', at: [0, 0, 1, 0.62] },
      { kind: 'text', text: 'Wi-Fi', max: 72, bold: true, ink: 'white', at: [0.06, 0.02, 0.88, 0.095], noDescender: true },
      // No higher: on the 4.2" a code a size bigger (over 24 letters of network and password) or at margin 4 would reach Wi-Fi.
      // Both, or over 44 letters, still do: the editor warns.
      { ...WIFI_QR, at: [0.06, 0.175, 0.88, 0.445], align: 'middle', valign: 'middle' },
      // A label no bigger than what it's for: on the narrow screens that's held small, to take 20 letters.
      { kind: 'text', text: 'Network', at: [0.05, 0.655, 0.9, 0.035], max: 13, noDescender: true },
      { kind: 'text', text: 'Network name', max: 26, bold: true, at: [0.05, 0.7, 0.582, 0.065] },
      { kind: 'text', text: 'Password', at: [0.05, 0.8, 0.9, 0.035], max: 13, noDescender: true },
      { kind: 'text', text: 'password', max: 26, bold: true, at: [0.05, 0.845, 0.388, 0.065] },
    ],
  },
  {
    id: 'if-found', label: 'If found', group: 'Info', background: 'white', periodMin: 0,
    wide: [
      { kind: 'text', text: 'IF FOUND', max: 48, bold: true, ink: 'white', fill: 'red', at: [0.04, 0.06, 0.54, 0.3] },
      { kind: 'text', text: 'please return to', at: [0.04, 0.45, 0.54, 0.13], max: 28 },
      { kind: 'text', text: '@handle', max: 48, bold: true, at: [0.04, 0.62, 0.272, 0.3] },
      { kind: 'qr', at: [0.6, 0.04, 0.38, 0.92], align: 'middle', valign: 'middle' },
    ],
    tall: [
      { kind: 'band', ink: 'red', at: [0, 0, 1, 0.13] },
      { kind: 'text', text: 'IF FOUND', max: 56, bold: true, ink: 'white', at: [0.06, 0.02, 0.88, 0.09], noDescender: true, valign: 'middle' },
      { kind: 'qr', at: [0.06, 0.15, 0.88, 0.47], align: 'middle', valign: 'middle' },
      // No bigger than the handle, which is held small on the narrow screens.
      { kind: 'text', text: 'please return to', at: [0.06, 0.7, 0.88, 0.06], max: 18 },
      { kind: 'text', text: '@handle', max: 48, bold: true, at: [0.06, 0.775, 0.443, 0.1] },
    ],
  },
  {
    // For the long, narrow screens: the 4.2" has Schedule.
    id: 'up-next', label: 'Up next', group: 'Info', background: 'white', periodMin: 0, panels: ['2.6', '2.9'],
    wide: [
      { kind: 'band', ink: 'black', at: [0, 0, 1, 0.26] },
      { kind: 'text', text: 'UP NEXT', max: 40, bold: true, ink: 'yellow', at: [0.04, 0.04, 0.6, 0.18], noDescender: true, valign: 'middle' },
      { kind: 'text', text: 'Event', max: 48, bold: true, at: [0.04, 0.29, 0.36, 0.35], valign: 'middle' },
      { kind: 'band', ink: 'yellow', at: [0, 0.68, 1, 0.32] },
      { kind: 'text', text: '3:00 PM', max: 32, bold: true, at: [0.04, 0.72, 0.42, 0.24], valign: 'middle' },
      { kind: 'text', text: 'Room B', at: [0.5, 0.72, 0.46, 0.24], max: 30, valign: 'middle' },
    ],
    tall: [
      { kind: 'band', ink: 'black', at: [0, 0, 1, 0.14] },
      { kind: 'text', text: 'UP NEXT', max: 40, bold: true, ink: 'yellow', at: [0.06, 0.025, 0.88, 0.09], noDescender: true, valign: 'middle' },
      { kind: 'text', text: 'Event', max: 48, bold: true, at: [0.06, 0.19, 0.4, 0.17], valign: 'middle' },
      { kind: 'band', ink: 'yellow', at: [0, 0.42, 1, 0.26] },
      { kind: 'text', text: '3:00 PM', max: 48, bold: true, at: [0.06, 0.46, 0.801, 0.18], noDescender: true, valign: 'middle' },
      // No bigger than the event, which is held small to take 12 letters.
      { kind: 'text', text: 'Room B', at: [0.06, 0.74, 0.613, 0.16], max: 26, valign: 'middle' },
    ],
  },
  {
    // Five rows want the room: the smaller screens have Up next.
    id: 'schedule', label: 'Schedule', group: 'Info', background: 'white', periodMin: 0, panels: ['4.2'],
    wide: [
      { kind: 'band', ink: 'black', at: [0, 0, 1, 0.17] },
      { kind: 'text', text: 'SCHEDULE', max: 40, bold: true, ink: 'white', at: [0.04, 0.03, 0.6, 0.11], noDescender: true, valign: 'middle' },
      { kind: 'band', ink: 'yellow', at: [0, 0.17, 0.34, 0.83] },
      { kind: 'text', text: '10:00', max: 28, bold: true, at: [0.04, 0.22, 0.27, 0.12], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Event', at: [0.39, 0.22, 0.57, 0.12], max: 30, noDescender: true, valign: 'end' },
      { kind: 'text', text: '11:30', max: 28, bold: true, at: [0.04, 0.375, 0.27, 0.12], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Event', at: [0.39, 0.375, 0.57, 0.12], max: 30, noDescender: true, valign: 'end' },
      { kind: 'text', text: '1:00', max: 28, bold: true, at: [0.04, 0.53, 0.27, 0.12], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Event', at: [0.39, 0.53, 0.57, 0.12], max: 30, noDescender: true, valign: 'end' },
      { kind: 'text', text: '2:30', max: 28, bold: true, at: [0.04, 0.685, 0.27, 0.12], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Event', at: [0.39, 0.685, 0.57, 0.12], max: 30, noDescender: true, valign: 'end' },
      { kind: 'text', text: '4:00', max: 28, bold: true, at: [0.04, 0.84, 0.27, 0.12], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Event', at: [0.39, 0.84, 0.57, 0.12], max: 30, noDescender: true, valign: 'end' },
    ],
    tall: [
      { kind: 'band', ink: 'black', at: [0, 0, 1, 0.13] },
      { kind: 'text', text: 'SCHEDULE', max: 40, bold: true, ink: 'white', at: [0.05, 0.025, 0.9, 0.08], noDescender: true, valign: 'middle' },
      { kind: 'band', ink: 'yellow', at: [0, 0.13, 0.38, 0.87] },
      { kind: 'text', text: '10:00', max: 23, bold: true, at: [0.05, 0.17, 0.31, 0.12], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Event', at: [0.43, 0.17, 0.53, 0.12], max: 25, noDescender: true, valign: 'end' },
      { kind: 'text', text: '11:30', max: 23, bold: true, at: [0.05, 0.335, 0.31, 0.12], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Event', at: [0.43, 0.335, 0.53, 0.12], max: 25, noDescender: true, valign: 'end' },
      { kind: 'text', text: '1:00', max: 23, bold: true, at: [0.05, 0.5, 0.31, 0.12], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Event', at: [0.43, 0.5, 0.53, 0.12], max: 25, noDescender: true, valign: 'end' },
      { kind: 'text', text: '2:30', max: 23, bold: true, at: [0.05, 0.665, 0.31, 0.12], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Event', at: [0.43, 0.665, 0.53, 0.12], max: 25, noDescender: true, valign: 'end' },
      { kind: 'text', text: '4:00', max: 23, bold: true, at: [0.05, 0.83, 0.31, 0.12], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Event', at: [0.43, 0.83, 0.53, 0.12], max: 25, noDescender: true, valign: 'end' },
    ],
  },
  {
    id: 'storage-label', label: 'Storage label', group: 'Info', background: 'white', periodMin: 0,
    wide: [
      { kind: 'band', ink: 'black', at: [0, 0, 1, 0.035] },
      { kind: 'band', ink: 'black', at: [0, 0.965, 1, 0.035] },
      { kind: 'band', ink: 'black', at: [0, 0, 0.017, 1] },
      { kind: 'band', ink: 'black', at: [0.983, 0, 0.017, 1] },
      { kind: 'band', ink: 'yellow', at: [0.017, 0.68, 0.966, 0.285] },
      { kind: 'text', text: 'Winter clothes', max: 72, bold: true, at: [0.06, 0.08, 0.8, 0.54], valign: 'middle' },
      { kind: 'text', text: 'Packed Nov 12', at: [0.06, 0.72, 0.823, 0.2], max: 32, valign: 'middle' },
    ],
    tall: [
      { kind: 'band', ink: 'black', at: [0, 0, 1, 0.017] },
      { kind: 'band', ink: 'black', at: [0, 0.983, 1, 0.017] },
      { kind: 'band', ink: 'black', at: [0, 0, 0.035, 1] },
      { kind: 'band', ink: 'black', at: [0.965, 0, 0.035, 1] },
      { kind: 'band', ink: 'yellow', at: [0.035, 0.6, 0.93, 0.383] },
      { kind: 'text', text: 'Winter', max: 72, bold: true, at: [0.09, 0.08, 0.52, 0.22], valign: 'end' },
      { kind: 'text', text: 'clothes', max: 72, bold: true, at: [0.09, 0.335, 0.58, 0.22] },
      { kind: 'text', text: 'Packed', at: [0.09, 0.65, 0.82, 0.1], max: 24, valign: 'end' },
      { kind: 'text', text: 'Nov 12', max: 32, bold: true, at: [0.09, 0.78, 0.82, 0.15], valign: 'middle' },
    ],
  },
  {
    // Refreshes hourly, but only the date is on it, so the tag paints about once a day.
    id: 'calendar', label: 'Calendar', group: 'Live', background: 'white', periodMin: 60,
    wide: [
      { kind: 'band', ink: 'red', at: [0, 0, 0.42, 1] },
      { kind: 'live', text: '{monthName}', max: 4, ink: 'white', at: [0.02, 0.1, 0.38, 0.28], align: 'middle', valign: 'middle' },
      { kind: 'live', text: '{day}', max: 8, ink: 'white', at: [0.02, 0.42, 0.38, 0.5], align: 'middle', valign: 'middle' },
      { kind: 'live', text: '{weekday}', max: 6, ink: 'black', at: [0.46, 0.16, 0.5, 0.42], align: 'middle', valign: 'middle' },
      { kind: 'live', text: '{year}', max: 3, ink: 'black', at: [0.46, 0.62, 0.5, 0.22], align: 'middle', valign: 'middle' },
    ],
    tall: [
      { kind: 'band', ink: 'red', at: [0, 0, 1, 0.2] },
      { kind: 'live', text: '{monthName} {year}', max: 6, ink: 'white', at: [0.05, 0.03, 0.9, 0.14], align: 'middle', valign: 'middle' },
      { kind: 'live', text: '{day}', max: 8, ink: 'black', at: [0.05, 0.28, 0.9, 0.3], align: 'middle', valign: 'middle' },
      { kind: 'live', text: '{weekday}', max: 6, ink: 'black', at: [0.05, 0.64, 0.9, 0.2], align: 'middle', valign: 'middle' },
    ],
  },
  {
    // Refreshes hourly: the temperature's on it too.
    id: 'today', label: 'Today', group: 'Live', background: 'white', periodMin: 60,
    wide: [
      { kind: 'band', ink: 'black', at: [0, 0, 1, 0.46] },
      { kind: 'live', text: '{weekday}', max: 6, ink: 'yellow', at: [0.04, 0.04, 0.3, 0.38], valign: 'middle' },
      // The month and the day a box each, about as far apart as the weekday is from them (one box spaces them wider
      // on the 2.66"). A day of one digit stays by its month.
      { kind: 'live', text: '{monthName}', max: 6, ink: 'white', at: [0.397, 0.04, 0.3, 0.38], align: 'middle', valign: 'middle' },
      { kind: 'live', text: '{day}', max: 6, ink: 'white', at: [0.789, 0.04, 0.2, 0.38], valign: 'middle' },
      { kind: 'live', text: TEMP.F, max: 7, ink: 'black', at: [0.03, 0.5, 0.94, 0.46], align: 'middle', valign: 'middle' },
    ],
    tall: [
      { kind: 'band', ink: 'black', at: [0, 0, 1, 0.62] },
      { kind: 'live', text: '{weekday}', max: 8, ink: 'yellow', at: [0.05, 0.04, 0.9, 0.17], align: 'middle', valign: 'middle' },
      { kind: 'live', text: '{monthName}', max: 8, ink: 'white', at: [0.05, 0.23, 0.9, 0.17], align: 'middle', valign: 'middle' },
      { kind: 'live', text: '{day}', max: 8, ink: 'white', at: [0.05, 0.42, 0.9, 0.17], align: 'middle', valign: 'middle' },
      { kind: 'live', text: TEMP.F, max: 8, ink: 'black', at: [0.01, 0.68, 0.98, 0.26], align: 'middle', valign: 'middle' },
    ],
  },
  {
    // Upright, a thermometer of bands fills the room the reading leaves: a picture, not a gauge.
    id: 'thermometer', label: 'Thermometer', group: 'Live', background: 'yellow', periodMin: 30,
    wide: [
      { kind: 'text', text: 'Inside', max: 48, bold: true, ink: 'black', at: [0.05, 0.06, 0.444, 0.26], valign: 'middle' },
      { kind: 'live', text: TEMP.F, max: 8, ink: 'black', at: [0.03, 0.36, 0.94, 0.58], align: 'middle', valign: 'middle' },
    ],
    tall: [
      { kind: 'text', text: 'Inside', max: 48, bold: true, ink: 'black', at: [0.06, 0.02, 0.434, 0.1], valign: 'middle' },
      { kind: 'live', text: TEMP.F, max: 8, ink: 'black', at: [0.01, 0.15, 0.98, 0.125], align: 'middle', valign: 'middle' },
      { kind: 'band', ink: 'black', at: [0.43, 0.31, 0.14, 0.41] },
      { kind: 'band', ink: 'black', at: [0.33, 0.72, 0.34, 0.15] },
      { kind: 'band', ink: 'black', at: [0.37, 0.69, 0.26, 0.21] },
      { kind: 'band', ink: 'red', at: [0.47, 0.45, 0.06, 0.3] },
      { kind: 'band', ink: 'red', at: [0.39, 0.73, 0.22, 0.13] },
    ],
  },
  {
    id: 'fed', label: 'Fed?', group: 'Pets', background: 'white', periodMin: 0,
    wide: [
      { kind: 'text', text: 'Is Name fed?', max: 42, bold: true, at: [0.04, 0.04, 0.92, 0.22] },
      { kind: 'band', ink: 'black', at: [0, 0.3, 1, 0.5] },
      { kind: 'text', text: 'YES', max: 140, bold: true, ink: 'yellow', at: [0.04, 0.35, 0.92, 0.4], noDescender: true, align: 'middle', valign: 'middle' },
      { kind: 'band', ink: 'yellow', at: [0, 0.8, 1, 0.2] },
      { kind: 'text', text: 'Ignore the begging', at: [0.04, 0.83, 0.92, 0.14], max: 26, align: 'middle', valign: 'middle' },
    ],
    tall: [
      { kind: 'text', text: 'Is Name', max: 40, bold: true, at: [0.06, 0.025, 0.88, 0.1] },
      { kind: 'text', text: 'fed?', max: 40, bold: true, at: [0.06, 0.13, 0.88, 0.1] },
      { kind: 'band', ink: 'black', at: [0, 0.27, 1, 0.57] },
      { kind: 'text', text: 'YES', max: 140, bold: true, ink: 'yellow', at: [0.04, 0.32, 0.92, 0.47], noDescender: true, align: 'middle', valign: 'middle' },
      { kind: 'band', ink: 'yellow', at: [0, 0.84, 1, 0.16] },
      { kind: 'text', text: 'Ignore the begging', at: [0.06, 0.865, 0.88, 0.11], max: 26, align: 'middle', valign: 'middle' },
    ],
  },
  {
    id: 'cat-inside', label: 'Cat inside', group: 'Pets', background: 'black', periodMin: 0,
    wide: [
      { kind: 'text', text: 'CAT', max: 140, bold: true, ink: 'yellow', at: [0.04, 0.06, 0.455, 0.3], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'Flight risk', ink: 'white', at: [0.65, 0.12, 0.32, 0.16], max: 21, valign: 'end' },
      { kind: 'text', text: 'INSIDE', max: 140, bold: true, ink: 'white', at: [0.04, 0.4, 0.75, 0.3], noDescender: true },
      { kind: 'band', ink: 'yellow', at: [0, 0.76, 1, 0.24] },
      { kind: 'text', text: 'Shut the door', max: 30, bold: true, ink: 'black', at: [0.04, 0.8, 0.92, 0.16], align: 'middle', valign: 'middle' },
    ],
    tall: [
      { kind: 'text', text: 'CAT', max: 140, bold: true, ink: 'yellow', at: [0.06, 0.1, 0.66, 0.22], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'INSIDE', max: 140, bold: true, ink: 'white', at: [0.06, 0.37, 0.88, 0.14], noDescender: true },
      { kind: 'text', text: 'Flight risk', ink: 'white', at: [0.06, 0.6, 0.88, 0.07], max: 26 },
      { kind: 'band', ink: 'yellow', at: [0, 0.77, 1, 0.23] },
      { kind: 'text', text: 'Shut the door', max: 30, bold: true, ink: 'black', at: [0.06, 0.82, 0.88, 0.13], align: 'middle', valign: 'middle' },
    ],
  },
  {
    id: 'pet-profile', label: 'Pet profile', group: 'Pets', background: 'black', periodMin: 0,
    wide: [
      { kind: 'photo', round: true, field: 'yellow', figure: 'white', at: [0.02, 0.05, 0.36, 0.9], valign: 'middle' },
      { ...NAME, ink: 'white', at: [0.41, 0.06, 0.48, 0.3], max: 72, valign: 'end' },
      { kind: 'text', text: 'Loves', max: 24, bold: true, ink: 'yellow', at: [0.41, 0.48, 0.2, 0.16] },
      { kind: 'text', text: 'naps', ink: 'white', at: [0.63, 0.48, 0.34, 0.16], max: 24 },
      { kind: 'text', text: 'Hates', max: 24, bold: true, ink: 'yellow', at: [0.41, 0.72, 0.2, 0.16] },
      { kind: 'text', text: 'baths', ink: 'white', at: [0.63, 0.72, 0.34, 0.16], max: 24 },
    ],
    tall: [
      { kind: 'photo', round: true, field: 'yellow', figure: 'white', at: [0.06, 0.02, 0.88, 0.38], align: 'middle', valign: 'middle' },
      { ...NAME, ink: 'white', at: [0.06, 0.44, 0.88, 0.12], max: 64 },
      { kind: 'text', text: 'Loves', max: 20, bold: true, ink: 'yellow', at: [0.06, 0.61, 0.88, 0.05] },
      { kind: 'text', text: 'naps', ink: 'white', at: [0.06, 0.665, 0.88, 0.07], max: 28 },
      { kind: 'text', text: 'Hates', max: 20, bold: true, ink: 'yellow', at: [0.06, 0.79, 0.88, 0.05] },
      { kind: 'text', text: 'baths', ink: 'white', at: [0.06, 0.845, 0.88, 0.07], max: 28 },
    ],
  },
  {
    id: 'scan-me', label: 'Scan me', group: 'More', background: 'black', periodMin: 0,
    wide: [
      { ...NAME, ink: 'white', at: [0.5, 0.1, 0.47, 0.38], max: 72 },
      { kind: 'text', text: '@handle', ink: 'white', at: [0.5, 0.5, 0.47, 0.17], max: 32 },
      { kind: 'text', text: 'Scan me', max: 44, bold: true, ink: 'black', fill: 'yellow', at: [0.5, 0.71, 0.47, 0.25], valign: 'end' },
      { kind: 'qr', at: [0.02, 0.03, 0.45, 0.94], align: 'middle', valign: 'middle' },
    ],
    tall: [
      { ...NAME, ink: 'white', at: [0.06, 0.03, 0.88, 0.14], max: 72 },
      { kind: 'text', text: '@handle', ink: 'white', at: [0.06, 0.17, 0.88, 0.06], max: 32 },
      { kind: 'text', text: 'Scan me', max: 44, bold: true, ink: 'black', fill: 'yellow', at: [0.06, 0.84, 0.88, 0.13], align: 'middle', valign: 'middle' },
      { kind: 'qr', at: [0.04, 0.25, 0.92, 0.57], align: 'middle', valign: 'middle' },
    ],
  },
  {
    id: 'photo-card', label: 'Photo card', group: 'More', background: 'white', periodMin: 0,
    wide: [
      { kind: 'photo', whole: true, field: 'yellow', figure: 'black', at: [0.03, 0.06, 0.5, 0.88] },
      { kind: 'text', text: 'Best', max: 140, bold: true, at: [0.565, 0.06, 0.1894, 0.4], noDescender: true, valign: 'end' },
      { kind: 'text', text: 'friends', max: 140, bold: true, at: [0.565, 0.54, 0.3075, 0.4], noDescender: true },
    ],
    tall: [
      { kind: 'photo', whole: true, field: 'yellow', figure: 'black', at: [0.06, 0.03, 0.88, 0.75] },
      { kind: 'text', text: 'Caption', max: 40, bold: true, at: [0.06, 0.82, 0.504, 0.13], valign: 'middle' },
    ],
  },
]

/** What's offered on this screen, in order: those made for it and those for every screen. */
export const templatesFor = (panel: PanelKey): Template[] => TEMPLATES.filter((t) => !t.panels || t.panels.includes(panel))

/** It shows a temperature: the unit it's laid out in changes it. */
export const showsTemp = (t: Template) => [...t.wide, ...t.tall].some((s) => s.kind === 'live' && s.text.includes(TEMP.F))

/** A piece `size` long at this place along a slot `room` long from `lo`. */
const along = (lo: number, room: number, size: number, side: Side = 'start') =>
  side === 'end' ? lo + room - size : side === 'middle' ? lo + (room - size) / 2 : lo

/** The biggest of `from` down to `to` that `fits`, or else `to`. */
function biggest(from: number, to: number, fits: (n: number) => boolean): number {
  for (let n = from; n > to; n--) if (fits(n)) return n
  return to
}

function fitText(s: Extract<Slot, { kind: 'text' }>, r: Rect, size: Size, measure: Measure): TextBox {
  const box = newTextBox(size, s.text, { bold: !!s.bold, ink: s.ink ?? 'black', fill: s.fill ?? null })
  /** How much room it takes in its slot, across and down. */
  const taken = (b: TextBox) => {
    const m = measure(b)
    return s.fill ? { w: m.w, h: m.h } : { w: m.w - 2 * m.pad, h: (s.noDescender ? m.baseline : m.descent) - m.capTop }
  }
  const sized = { ...box, size: biggest(Math.min(s.max, TEXT_SIZE[1]), TEXT_SIZE[0], (n) => {
    const t = taken({ ...box, size: n })
    return t.w <= r.w && t.h <= r.h
  }) }
  const m = measure(sized), t = taken(sized)
  const x = along(r.x, r.w, t.w, s.align), y = along(r.y, r.h, t.h, s.valign)
  return { ...sized, x: Math.round(s.fill ? x : x - m.pad), y: Math.round(s.fill ? y : y - m.capTop) }
}

function fitRuns(s: Extract<Slot, { kind: 'runs' }>, r: Rect, size: Size, measure: Measure): TextBox[] {
  const at = (n: number) => s.runs.map((run) => {
    const box = newTextBox(size, run.text, { bold: run.bold, size: Math.max(TEXT_SIZE[0], Math.round(run.rel * n)), ink: run.ink ?? 'black' })
    return { run, box, m: measure(box) }
  })
  const big = (parts: ReturnType<typeof at>) => parts.find((p) => p.run.rel === 1)!.m
  const n = biggest(TEXT_SIZE[1], TEXT_SIZE[0], (k) => {
    const parts = at(k), m = big(parts)
    return m.baseline - m.capTop <= r.h && parts.reduce((w, p) => w + p.m.w - 2 * p.m.pad, 0) <= r.w
  })
  const parts = at(n), cap = along(r.y, r.h, big(parts).baseline - big(parts).capTop, s.valign), baseline = cap - big(parts).capTop + big(parts).baseline
  let x = along(r.x, r.w, parts.reduce((w, p) => w + p.m.w - 2 * p.m.pad, 0), s.align)
  return parts.map(({ run, box, m }) => {
    const y = run.sit === 'low' ? baseline - LOW_RAISE * n - m.baseline : cap - m.capTop
    const placed = { ...box, x: Math.round(x - m.pad), y: Math.round(y) }
    x += m.w - 2 * m.pad
    return placed
  })
}

function fitQrCode(s: Extract<Slot, { kind: 'qr' }>, r: Rect, size: Size, margin: number): QrItem {
  const q = { ...newQr(size, s.text ?? TEMPLATE_QR), margin }
  const modules = placeQr(q, size.width, size.height)!.modules.length
  const room = Math.max(modules, LINK_MODULES) + 2 * margin
  const scale = Math.max(QR_SCALE[0], Math.min(QR_SCALE[1], Math.floor(Math.min(r.w, r.h) / room)))
  const side = (modules + 2 * margin) * scale
  return { ...q, scale, x: Math.round(along(r.x, r.w, side, s.align)), y: Math.round(along(r.y, r.h, side, s.valign)) }
}

function fitLive(s: Extract<Slot, { kind: 'live' }>, r: Rect, size: Size, unit: Unit): TextBox {
  const text = unit === 'C' ? s.text.replaceAll(TEMP.F, TEMP.C) : s.text
  const box = newTextBox(size, text, { ink: s.ink, align: s.align === 'middle' ? 1 : s.align === 'end' ? 2 : 0 })
  const sized = { ...box, scale: biggest(Math.min(s.max, LIVE.maxScale), 1, (n) => {
    const b = boxSize({ ...box, scale: n })
    return b.w <= r.w && b.h <= r.h
  }) }
  const { w, h } = boxSize(sized)
  return { ...sized, x: Math.round(along(r.x, r.w, w, s.align)), y: Math.round(along(r.y, r.h, h, s.valign)) }
}

/** As big as fits in its slot, its shape kept, in whole px; placed in the slot as its sides say. */
function fitIconSlot(s: Extract<Slot, { kind: 'icon' }>, r: Rect, size: Size): IconItem {
  const d = iconDrawing(s.icon), long = Math.max(d.w, d.h)
  const side = Math.max(ICON_SIZE[0], Math.min(ICON_SIZE[1], Math.floor(Math.min((r.w * long) / d.w, (r.h * long) / d.h))))
  const box = iconBox({ ...d, size: side })
  return newIcon(size, d, { size: side, ink: s.ink, x: Math.round(along(r.x, r.w, box.w, s.align)), y: Math.round(along(r.y, r.h, box.h, s.valign)) })
}

function fitPhoto(s: Extract<Slot, { kind: 'photo' }>, r: Rect): TemplatePhoto {
  // An even side, so its middle is a whole pixel and the Frame size slider lands on it.
  const side = 2 * Math.floor(Math.min(r.w, r.h) / 2)
  const [x, y] = [Math.round(s.whole ? r.x : along(r.x, r.w, side, s.align)), Math.round(s.whole ? r.y : along(r.y, r.h, side, s.valign))]
  // All of the slot ends where a band beside it does.
  const frame = s.whole ? { x, y, w: Math.round(r.x + r.w) - x, h: Math.round(r.y + r.h) - y } : { x, y, w: side, h: side }
  return { frame: { round: !!s.round, ...frame }, field: s.field, figure: s.figure }
}

/**
 * A template fitted to a screen this size, the way it's turned now (a template
 * never turns the tag): wide or tall by its shape. Every text, icon and QR code
 * is a new one, with ids of its own. `margin` is for the tests: what's offered is
 * the default. `unit` is the °F/°C setting's: a temperature is shown in it.
 */
export function layoutTemplate(t: Template, size: Size, measure: Measure, margin: number = QR_DEFAULTS.margin, unit: Unit = 'F'): TemplateDesign {
  const { width: W, height: H } = size
  const d: TemplateDesign = { background: t.background, strokes: [], boxes: [], qrs: [], icons: [], periodMin: t.periodMin, photo: null }
  for (const s of H > W ? t.tall : t.wide) {
    const r = { x: s.at[0] * W, y: s.at[1] * H, w: s.at[2] * W, h: s.at[3] * H }
    if (s.kind === 'text') d.boxes.push(fitText(s, r, size, measure))
    else if (s.kind === 'runs') d.boxes.push(...fitRuns(s, r, size, measure))
    else if (s.kind === 'qr') d.qrs.push(fitQrCode(s, r, size, margin))
    else if (s.kind === 'live') d.boxes.push(fitLive(s, r, size, unit))
    else if (s.kind === 'photo') d.photo = fitPhoto(s, r)
    else if (s.kind === 'icon') d.icons.push(fitIconSlot(s, r, size))
    else {
      const x0 = Math.round(r.x), y0 = Math.round(r.y)
      d.strokes.push({ tool: 'fillRect', ink: s.ink, w: 1, pts: [[x0, y0], [Math.round(r.x + r.w), Math.round(r.y + r.h)]] })
    }
  }
  return d
}
