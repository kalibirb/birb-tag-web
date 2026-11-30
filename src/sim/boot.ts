/**
 * The firmware's boot screen, drawn into a panel-native frame the way
 * render_boot_screen() does, from the same source (lib/bootscreen.ts), on any
 * panel. Text in the tag's own 5x7 font (lib/tagfont.ts, from which the
 * firmware's birb_font.h is generated).
 */
import { encode } from 'uqr'
import { INK, type Panel } from '../lib/panel.ts'
import { ADVANCE, GLYPH_H, GLYPH_W, glyphFor } from '../lib/tagfont.ts'
import {
  BOOT_QR_ECC, BOOT_QR_VERSION, STEALTH_LINES, WORDMARK_H, WORDMARK_W, bootLayout, bootUrl, markInk, wordmarkInk,
  type BootInk,
} from '../lib/bootscreen.ts'
import { parseVersion } from '../lib/fwmanifest.ts'

/** Blank frame for a panel: every pixel white, i.e. 0x55 bytes on both. */
export function whiteFrame(panel: Panel): Uint8Array {
  const w = panel.wire[INK.WHITE]
  return new Uint8Array(panel.frameBytes).fill(w * 0x55)
}

/** One native pixel of `panel` in an ink (0 black, 1 white, 2 yellow, 3 red),
 *  as the panel takes it: render_boot_screen swaps 2 and 3 for a panel that
 *  wants them the other way round. */
function put(panel: Panel, frame: Uint8Array, x: number, y: number, ink: BootInk) {
  if (x < 0 || y < 0 || x >= panel.nativeWidth || y >= panel.nativeHeight) return
  const i = y * panel.rowBytes + (x >> 2), sh = 6 - 2 * (x & 3)
  frame[i] = (frame[i] & ~(0b11 << sh)) | (panel.wire[ink] << sh)
}

function block(panel: Panel, frame: Uint8Array, x: number, y: number, s: number, ink: BootInk) {
  for (let dy = 0; dy < s; dy++) for (let dx = 0; dx < s; dx++) put(panel, frame, x + dx, y + dy, ink)
}

function text(panel: Panel, frame: Uint8Array, s: string, x0: number, y0: number, scale: number) {
  let x = x0
  for (const ch of s) {
    const g = glyphFor(ch.charCodeAt(0))
    for (let gy = 0; gy < GLYPH_H; gy++) for (let gx = 0; gx < GLYPH_W; gx++) {
      if (g[gy][gx] === '#') block(panel, frame, x + gx * scale, y0 + gy * scale, scale, 0)
    }
    x += ADVANCE * scale
  }
}

/**
 * The firmware's mask choice, ported from getPenaltyScore() in the tag's
 * qr/qrcode.c rule for rule (its run, block, finder-like and balance terms,
 * scored on the finished grid). uqr scores masks differently, so without this
 * about one tag in five would show a different -- equally valid -- pattern.
 */
function penalty(m: boolean[][]): number {
  const n = m.length, at = (x: number, y: number) => m[y][x]
  let r = 0
  for (let y = 0; y < n; y++) {
    let c = at(0, y)
    for (let x = 1, run = 1; x < n; x++) {
      if (at(x, y) !== c) { c = at(x, y); run = 1 } else if (++run === 5) r += 3; else if (run > 5) r++
    }
  }
  for (let x = 0; x < n; x++) {
    let c = at(x, 0)
    for (let y = 1, run = 1; y < n; y++) {
      if (at(x, y) !== c) { c = at(x, y); run = 1 } else if (++run === 5) r += 3; else if (run > 5) r++
    }
  }
  let black = 0
  for (let y = 0; y < n; y++) {
    let row = 0, col = 0
    for (let x = 0; x < n; x++) {
      const c = at(x, y)
      if (x > 0 && y > 0 && c === at(x - 1, y - 1) && c === at(x, y - 1) && c === at(x - 1, y)) r += 3
      row = ((row << 1) & 0x7ff) | (c ? 1 : 0)
      col = ((col << 1) & 0x7ff) | (at(y, x) ? 1 : 0)
      if (x >= 10) {
        if (row === 0x05d || row === 0x5d0) r += 40
        if (col === 0x05d || col === 0x5d0) r += 40
      }
      if (c) black++
    }
  }
  const total = n * n
  for (let k = 0; black * 20 < (9 - k) * total || black * 20 > (11 + k) * total; k++) r += 10
  return r
}

/** The link the firmware on this line ("FW 0.46.0") draws for `name`
 *  (bootUrl); a line that isn't one: the current firmware's. */
export const bootUrlFor = (name: string, fwLine: string) => bootUrl(name, parseVersion(fwLine.replace(/^FW\s+/, '')))

/** The QR's modules for a link: version 3, ECC M and the mask the firmware picks. */
export function bootQr(url: string): boolean[][] {
  let best: boolean[][] | null = null, min = Infinity
  for (let mask = 0; mask < 8; mask++) {
    const m = encode(url, {
      ecc: BOOT_QR_ECC, minVersion: BOOT_QR_VERSION, maxVersion: BOOT_QR_VERSION, border: 0, maskPattern: mask,
    }).data
    const p = penalty(m)
    if (p < min) { min = p; best = m }            // ties keep the lower mask, as qrcode.c's '<' does
  }
  return best!
}

/** The boot screen on `panel`, laid out for its size. The QR code's link is
 *  the one the firmware named by `fw` draws (bootUrlFor). `stealth`: no PIN
 *  and no QR code (none is made, as birb_boot_init makes none), the warning
 *  in their place. */
export function renderBootScreen(panel: Panel, o: { name: string; fw: string; pin: string | null; stealth?: boolean }): Uint8Array {
  const f = whiteFrame(panel)
  const pin = o.pin ?? 'NO PIN'
  const qr = o.stealth ? [] : bootQr(bootUrlFor(o.name, o.fw))
  const L = bootLayout(panel.nativeWidth, panel.nativeHeight, { id: o.name.length, fw: o.fw.length, pin: pin.length }, qr.length, !!o.stealth)
  const px = (x: number, y: number, ink: BootInk) => put(panel, f, x, y, ink)
  const sq = (x: number, y: number, s: number, ink: BootInk) => block(panel, f, x, y, s, ink)

  if (L.mark) {
    for (let y = 0; y < 12; y++) for (let x = 0; x < 12; x++) {
      sq(L.mark.x + x * L.mark.scale, L.mark.y + y * L.mark.scale, L.mark.scale, markInk(x, y))
    }
  }
  if (L.wordmark) {
    for (let y = 0; y < WORDMARK_H; y++) for (let x = 0; x < WORDMARK_W; x++) {
      const ink = wordmarkInk(x, y)
      if (ink !== null) px(L.wordmark.x + x, L.wordmark.y + y, ink)
    }
  }
  text(panel, f, o.name, L.id.x, L.id.y, L.id.scale)
  text(panel, f, o.fw, L.fw.x, L.fw.y, L.fw.scale)
  if (!o.stealth) text(panel, f, pin, L.pin.x, L.pin.y, L.pin.scale)
  L.warn.forEach((p, k) => text(panel, f, STEALTH_LINES[k], p.x, p.y, p.scale))     // empty on the normal screen
  for (let y = 0; y < qr.length; y++) for (let x = 0; x < qr.length; x++) {
    if (qr[y][x]) sq(L.qr.x + x * L.qr.module, L.qr.y + y * L.qr.module, L.qr.module, 0)
  }
  return f
}
