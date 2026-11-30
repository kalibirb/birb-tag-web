/**
 * The tag's own screen, shown when it boots on a random PIN or after new
 * batteries, and on three presses of the button: the BirB mark and wordmark,
 * the tag's name, firmware and PIN, and a QR code that opens
 * https://birbtag.com/#<name> -- the web app, ready to connect to this tag.
 * In stealth (five presses, Bluetooth off) a short warning replaces the PIN
 * and the QR code (STEALTH_LINES).
 *
 * Always laid out the panel's own way up, its native raster (portrait
 * 184 x 360 on the 2.6", landscape 400 x 300 on the 4.2"): the owner's
 * orientation is for pictures, not this screen. bootLayout() takes any size.
 *
 * Single source. The simulator draws with it (sim/boot.ts);
 * scripts/gen-bootlogo.mjs emits the firmware's birb_logo.h (the two images
 * and the layout numbers) from it; render_boot_screen() in
 * opendisplay_display.cpp follows bootLayout() rule for rule.
 */

/** The tag's default Bluetooth name: BirBTag and the last six hex digits of
 *  its chip id, e.g. BirBTag0B24D7. The owner can choose another (gallery
 *  NAME, live-spec 2.16); the boot screen and its QR link carry
 *  whichever is in effect. */
export const TAG_NAME_PREFIX = 'BirBTag'
/** The longest name the tag takes, in bytes (it is ASCII). The GAP Device
 *  Name holds 16, and so does the QR code: 42 bytes at version 3-M, less the
 *  23 of the longer prefix (LEGACY_BOOT_URL_PREFIX), leaves 19. */
export const TAG_NAME_MAX = 16
export const LEGACY_NAME_PREFIX = 'OD'
export const tagNameFor = (id: string) => `${TAG_NAME_PREFIX}${id}`

/** The six-hex id in a tag name or a tag's link ("#BirBTag0B24D7",
 *  "OD0B24D7", "0b24d7"), or null. */
export function tagIdFrom(s: string | null | undefined): string | null {
  const m = /^#?(?:BirBTag|OD)?([0-9A-F]{6})$/i.exec((s ?? '').trim())
  return m ? m[1].toUpperCase() : null
}

/** The old OD + id name of a BirBTag<id> tag, for what this browser kept
 *  under it; null for any other name. */
export function legacyTagName(name: string): string | null {
  const m = /^BirBTag([0-9A-F]{6})$/.exec(name)
  return m ? `${LEGACY_NAME_PREFIX}${m[1]}` : null
}

/** Where the QR code and the NFC boot link point: the app, with the tag's
 *  name after the '#' (never sent to the server; the app reads it to connect
 *  to that tag). scripts/gen-bootlogo.mjs puts it in the firmware's birb_logo.h. */
export const BOOT_URL_PREFIX = 'https://birbtag.com/#'
/** Where a tag before firmware 0.47 points. Not redirected: such tags should
 *  be updated. */
export const LEGACY_BOOT_URL_PREFIX = 'https://birb.best/tag/#'
/** The link a tag on firmware `fw` draws and writes to its NFC chip; with no
 *  version, the current firmware's. */
export function bootUrl(name: string, fw?: { major: number; minor: number } | null): string {
  const legacy = !!fw && fw.major === 0 && fw.minor < 47
  return `${legacy ? LEGACY_BOOT_URL_PREFIX : BOOT_URL_PREFIX}${name}`
}
/** QR version 3 (29 x 29) at ECC M holds 42 bytes; the URL is 21 + the
 *  name (23 on the legacy prefix), 39 at most. */
export const BOOT_QR_VERSION = 3
export const BOOT_QR_ECC = 'M' as const
/** Quiet zone around the code, in modules. */
export const BOOT_QR_QUIET = 4

/** Panel ink codes: 0 black, 1 white, 2 yellow, 3 red. */
export type BootInk = 0 | 1 | 2 | 3
const INK: Record<string, BootInk> = { k: 0, w: 1, y: 2, r: 3, '.': 0 }

/**
 * The birb mark, 12 x 12, in the panel's four inks: w paper, k ink, r red,
 * y yellow, '.' the ink block behind it. The app's logo (BirbMark in
 * components/icons.tsx) draws from the same rows.
 */
export const BIRB_MARK = [
  '............',
  '............',
  '.....www....',
  '....wkkww...',
  '....wwwkyy..',
  '...wwwwwwyy.',
  '..wwwwwwwy..',
  '.wwrrrwwww..',
  '.wwwrrrwww..',
  '..wwwwwww...',
  '...yy.yy....',
  '............',
]

/**
 * "BirB" and the "Tag" chip as the app's header draws them: Urbanist Variable
 * 900 at 40 px and 800 at 20 px, rendered once in a browser and snapped to
 * the inks (k black, y yellow, '.' white). 117 x 28. The tag can't render a
 * web font, so the firmware gets these pixels.
 */
export const WORDMARK = [
  'kkkkkkkkkkkkkkk.........kkkkk..................kkkkkkkkkkkkkkk..........yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy',
  'kkkkkkkkkkkkkkkk.......kkkkkk..................kkkkkkkkkkkkkkkk.........yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy',
  'kkkkkkkkkkkkkkkkkk.....kkkkkkk.................kkkkkkkkkkkkkkkkkk.......yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy',
  'kkkkkkkkkkkkkkkkkk.....kkkkkkk.................kkkkkkkkkkkkkkkkkk.......yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy',
  'kkkkkkkkkkkkkkkkkkk.....kkkkk..................kkkkkkkkkkkkkkkkkkk......yyyyyykkkkkkkkkkkyyyyyyyyyyyyyyyyyyyyyyyyyyyy',
  'kkkkkkk....kkkkkkkk......kkk...................kkkkkkk....kkkkkkkk......yyyyyykkkkkkkkkkkyyyyyyyyyyyyyyyyyyyyyyyyyyyy',
  'kkkkkkk......kkkkkk............................kkkkkkk......kkkkkk......yyyyyykkkkkkkkkkkyyyyyyyyyyyyyyyyyyyyyyyyyyyy',
  'kkkkkkk......kkkkkk......................kkkkk.kkkkkkk......kkkkkk......yyyyyyyyyykkkyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy',
  'kkkkkkk......kkkkkk....kkkkkkk...kkkkkkkkkkkkk.kkkkkkk......kkkkkk......yyyyyyyyyykkkyyyyyykkkkkkkkkyyykkkkkkkkkyyyyy',
  'kkkkkkk.....kkkkkkk....kkkkkkk...kkkkkkkkkkkkk.kkkkkkk.....kkkkkkk......yyyyyyyyyykkkyyyyykkkkkkkkkkyykkkkkkkkkkyyyyy',
  'kkkkkkkkkkkkkkkkkkk....kkkkkkk...kkkkkkkkkkkk..kkkkkkkkkkkkkkkkkkk......yyyyyyyyyykkkyyyykkkkkykkkkkykkkkkkkkkkkyyyyy',
  'kkkkkkkkkkkkkkkkkk.....kkkkkkk...kkkkkkkkkkkk..kkkkkkkkkkkkkkkkkk.......yyyyyyyyyykkkyyyykkkyyyykkkkykkkyyyykkkkyyyyy',
  'kkkkkkkkkkkkkkkkkk.....kkkkkkk...kkkkkkkkkkkk..kkkkkkkkkkkkkkkkkk.......yyyyyyyyyykkkyyyykkkyyyykkkkykkkyyyykkkkyyyyy',
  'kkkkkkkkkkkkkkkkkkk....kkkkkkk...kkkkkkkkkkk...kkkkkkkkkkkkkkkkkkk......yyyyyyyyyykkkyyyykkkyyyykkkkykkkyyyykkkkyyyyy',
  'kkkkkkkkkkkkkkkkkkkk...kkkkkkk...kkkkkkkk......kkkkkkkkkkkkkkkkkkkk.....yyyyyyyyyykkkyyyykkkyyyykkkkykkkyyyykkkkyyyyy',
  'kkkkkkk....kkkkkkkkk...kkkkkkk...kkkkkkk.......kkkkkkk....kkkkkkkkk.....yyyyyyyyyykkkyyyyykkkkkkkkkkykkkkkkkkkkkyyyyy',
  'kkkkkkk.......kkkkkk...kkkkkkk...kkkkkk........kkkkkkk.......kkkkkk.....yyyyyyyyyykkkyyyyykkkkkkkkkkyykkkkkkkkkkyyyyy',
  'kkkkkkk.......kkkkkkk..kkkkkkk...kkkkkk........kkkkkkk.......kkkkkkk....yyyyyyyyyykkkyyyyyyykkkkkkkkyyykkkkkkkkkyyyyy',
  'kkkkkkk........kkkkkk..kkkkkkk...kkkkkk........kkkkkkk........kkkkkk....yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyykkkyyyyyy',
  'kkkkkkk........kkkkkk..kkkkkkk...kkkkkk........kkkkkkk........kkkkkk....yyyyyyyyyyyyyyyyyyyyyyyyyyyyykkkkyyykkkyyyyyy',
  'kkkkkkk.......kkkkkkk..kkkkkkk...kkkkkk........kkkkkkk.......kkkkkkk....yyyyyyyyyyyyyyyyyyyyyyyyyyyyykkkkkkkkkkyyyyyy',
  'kkkkkkk.......kkkkkkk..kkkkkkk...kkkkkk........kkkkkkk.......kkkkkkk....yyyyyyyyyyyyyyyyyyyyyyyyyyyyyykkkkkkkkyyyyyyy',
  'kkkkkkkkkkkkkkkkkkkk...kkkkkkk...kkkkkk........kkkkkkkkkkkkkkkkkkkk.....yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyykkkkyyyyyyyyy',
  'kkkkkkkkkkkkkkkkkkkk...kkkkkkk...kkkkkk........kkkkkkkkkkkkkkkkkkkk.....yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy',
  'kkkkkkkkkkkkkkkkkkk....kkkkkkk...kkkkkk........kkkkkkkkkkkkkkkkkkk......yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy',
  'kkkkkkkkkkkkkkkkkk.....kkkkkkk...kkkkkk........kkkkkkkkkkkkkkkkkk.......yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy',
  'kkkkkkkkkkkkkkkkk......kkkkkkk...kkkkkk........kkkkkkkkkkkkkkkkk........yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy',
  'kkkkkkkkkkkkkkk........kkkkkkk...kkkkkk........kkkkkkkkkkkkkkk.......................................................',
]
export const WORDMARK_W = WORDMARK[0].length    // 117
export const WORDMARK_H = WORDMARK.length       // 28

/** The mark's ink at (x, y) of its 12 x 12 grid. */
export const markInk = (x: number, y: number): BootInk => INK[BIRB_MARK[y][x]]
/** The wordmark's ink at (x, y), or null where it's see-through (white). */
export const wordmarkInk = (x: number, y: number): BootInk | null => {
  const c = WORDMARK[y][x]
  return c === '.' ? null : INK[c]
}

/** Pixel-font text: 5 x 7 glyphs on a 6-pixel advance. */
export const textWidth = (len: number, scale: number) => (len > 0 ? (len * 6 - 1) * scale : 0)

/** Sizes to try, biggest first; the first that fits the screen is used. */
export const BOOT_LEVELS = [
  { mark: 6, wordmark: true, id: 2, pin: 4, qr: 4 },
  { mark: 5, wordmark: true, id: 2, pin: 3, qr: 4 },
  { mark: 4, wordmark: true, id: 2, pin: 3, qr: 3 },
  { mark: 3, wordmark: false, id: 1, pin: 2, qr: 3 },
  { mark: 2, wordmark: false, id: 1, pin: 2, qr: 2 },
  { mark: 0, wordmark: false, id: 1, pin: 1, qr: 1 },
] as const

export const BOOT_PAD = 10
/** Gaps: under the mark, under the wordmark, between text lines, above the QR's quiet zone. */
export const BOOT_GAP = { mark: 8, wordmark: 12, line: 6, pin: 10, qr: 6 } as const

/**
 * The stealth boot screen's warning, drawn in place of the PIN and the QR
 * code: in stealth the tag sends nothing over Bluetooth, so there is nothing
 * to connect to. One line each, in the tag's font (uppercase, 0x20..0x5A),
 * none longer than a default name (13), so they fit wherever the name does.
 * birb_boot.c keeps the same four strings (k_warn); the host harness checks
 * both draw the same.
 */
export const STEALTH_LINES = ['STEALTH', 'BLUETOOTH OFF', 'PRESS 5 TIMES', 'TO TURN ON'] as const

export interface Placed { x: number; y: number }
export interface BootLayout {
  level: number
  mark: (Placed & { scale: number }) | null
  wordmark: Placed | null
  id: Placed & { scale: number }
  fw: Placed & { scale: number }
  /** scale 0 on the stealth screen: not drawn. */
  pin: Placed & { scale: number }
  /** Top-left of the code's modules (its quiet zone is around them). module
   *  0 on the stealth screen: not drawn. */
  qr: Placed & { module: number }
  /** The stealth screen's STEALTH_LINES, one place each; empty otherwise. */
  warn: (Placed & { scale: number })[]
}

/**
 * A vertical stack, centred: mark, wordmark, name, firmware line, PIN; the QR
 * code at the bottom with its whole quiet zone on the screen. Everything is
 * in whole pixels, so the firmware computes the same numbers.
 *
 * A name too wide for the level's name size drops to the smallest text on its
 * own; the rest of the level stays, and the lines below it move up.
 *
 * `stealth`: no PIN and no QR code (scale and module 0) but STEALTH_LINES at
 * the level's name size, the block centred between the PIN's place and the
 * bottom margin. With no quiet zone to fit, it takes the first level whose
 * widest item fits and whose stack ends inside the bottom margin.
 */
export function bootLayout(W: number, H: number, len: { id: number; fw: number; pin: number }, qrSize: number,
  stealth = false): BootLayout {
  const centre = (w: number) => Math.floor((W - w) / 2)
  const none = { pin: { x: 0, y: 0, scale: 0 }, qr: { x: 0, y: 0, module: 0 } }
  const warnLen = stealth ? Math.max(...STEALTH_LINES.map((t) => t.length)) : 0
  for (let level = 0; level < BOOT_LEVELS.length; level++) {
    const L = BOOT_LEVELS[level]
    const quiet = stealth ? 0 : (qrSize + 2 * BOOT_QR_QUIET) * L.qr
    const idScale = textWidth(len.id, L.id) > W - 2 * BOOT_PAD ? 1 : L.id
    const widest = Math.max(L.mark * 12, L.wordmark ? WORDMARK_W : 0, textWidth(len.id, idScale), textWidth(len.fw, 1),
      stealth ? textWidth(warnLen, L.id) : textWidth(len.pin, L.pin))
    if (widest > W - 2 * BOOT_PAD || quiet > W) continue
    let y = BOOT_PAD
    const mark = L.mark ? { x: centre(L.mark * 12), y, scale: L.mark } : null
    if (mark) y += L.mark * 12 + BOOT_GAP.mark
    const wordmark = L.wordmark ? { x: centre(WORDMARK_W), y } : null
    if (wordmark) y += WORDMARK_H + BOOT_GAP.wordmark
    const id = { x: centre(textWidth(len.id, idScale)), y, scale: idScale }
    y += 7 * idScale + BOOT_GAP.line
    const fw = { x: centre(textWidth(len.fw, 1)), y, scale: 1 }
    y += 7 + BOOT_GAP.pin
    if (stealth) {
      const n = STEALTH_LINES.length, s = L.id
      const room = H - BOOT_PAD - y, block = n * 7 * s + (n - 1) * BOOT_GAP.line
      if (block > room) continue
      y += Math.floor((room - block) / 2)
      const warn = STEALTH_LINES.map((t, k) => ({ x: centre(textWidth(t.length, s)), y: y + k * (7 * s + BOOT_GAP.line), scale: s }))
      return { level, mark, wordmark, id, fw, ...none, warn }
    }
    const pin = { x: centre(textWidth(len.pin, L.pin)), y, scale: L.pin }
    y += 7 * L.pin
    // The quiet zone's bottom edge is the screen's bottom edge.
    const qrTop = H - quiet
    if (y + BOOT_GAP.qr > qrTop) continue
    const code = qrSize * L.qr
    return { level, mark, wordmark, id, fw, pin, qr: { x: centre(code), y: qrTop + BOOT_QR_QUIET * L.qr, module: L.qr }, warn: [] }
  }
  // Nothing fits (a far smaller panel): the smallest, clipped by the drawing.
  const L = BOOT_LEVELS[BOOT_LEVELS.length - 1]
  const base = { level: BOOT_LEVELS.length - 1, mark: null, wordmark: null, id: { x: 0, y: 0, scale: L.id }, fw: { x: 0, y: 8, scale: 1 } }
  return stealth
    ? { ...base, ...none, warn: STEALTH_LINES.map((_, k) => ({ x: 0, y: 16 + 8 * k, scale: 1 })) }
    : { ...base, pin: { x: 0, y: 16, scale: L.pin }, qr: { x: 0, y: 26, module: L.qr }, warn: [] }
}
