import { createHash } from 'node:crypto'
import {
  BIRB_MARK, BOOT_QR_QUIET, BOOT_URL_PREFIX, LEGACY_BOOT_URL_PREFIX, STEALTH_LINES, TAG_NAME_MAX, WORDMARK, WORDMARK_H, WORDMARK_W,
  bootLayout, bootUrl, legacyTagName, tagIdFrom, tagNameFor, textWidth,
} from './bootscreen.ts'
import { renderBootScreen, bootQr, bootUrlFor } from '../sim/boot.ts'
import { PANEL_26, PANEL_29, PANEL_42, panelFor, unpackPanelNative } from './panel.ts'

const PANEL = PANEL_26

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}

console.log('1. Names and links')
check('name for an id', tagNameFor('0B24D7'), 'BirBTag0B24D7')
check('ids from links and names', ['#BirBTag0B24D7', 'BirBTag0b24d7', '#OD0B24D7', '0b24d7', '#birbtag0B24D7'].map(tagIdFrom),
      ['0B24D7', '0B24D7', '0B24D7', '0B24D7', '0B24D7'])
check('not ids', ['', '#', '#BirBTag0B24D', '#BirBTag0B24D7X', '#XYZ123', null, undefined, '#demo'].map(tagIdFrom),
      [null, null, null, null, null, null, null, null])
check('the name before 0.27, for what this browser kept under it',
      ['BirBTag0B24D7', 'OD0B24D7', 'OTA'].map(legacyTagName), ['OD0B24D7', null, null])
check('the QR link (0.47)', bootUrl('BirBTag0B24D7'), 'https://birbtag.com/#BirBTag0B24D7')
check('...before 0.47: birb.best/tag/; 0.47 and later, and no version: birbtag.com',
      [{ major: 0, minor: 27 }, { major: 0, minor: 46 }, { major: 0, minor: 47 }, { major: 0, minor: 48 }, { major: 1, minor: 0 }, null, undefined]
        .map((v) => bootUrl('Kitchen', v)),
      ['https://birb.best/tag/#Kitchen', 'https://birb.best/tag/#Kitchen', 'https://birbtag.com/#Kitchen', 'https://birbtag.com/#Kitchen',
        'https://birbtag.com/#Kitchen', 'https://birbtag.com/#Kitchen', 'https://birbtag.com/#Kitchen'])
check('...by the screen\'s firmware line', ['FW 0.46.0', 'FW 0.47.0', 'FW 0.47.1', 'NO FW'].map((f) => bootUrlFor('K', f)),
      ['https://birb.best/tag/#K', 'https://birbtag.com/#K', 'https://birbtag.com/#K', 'https://birbtag.com/#K'])
check('the prefixes: 21 and 23 bytes', [BOOT_URL_PREFIX.length, LEGACY_BOOT_URL_PREFIX.length], [21, 23])
check('QR version 3 (29 x 29) holds it', bootQr(bootUrl('BirBTag0B24D7')).length, 29)

console.log('\n2. Artwork')
check('mark is 12 x 12', [BIRB_MARK.length, ...new Set(BIRB_MARK.map((r) => r.length))], [12, 12])
check('wordmark rows all the same width', [WORDMARK_H, ...new Set(WORDMARK.map((r) => r.length))], [28, WORDMARK_W])
check('wordmark only black, yellow and white', /^[ky.]+$/.test(WORDMARK.join('')), true)

console.log('\n3. Layout on the panel (184 x 360, the way it always is)')
const name = 'BirBTag0B24D7', fw = 'FW 0.26.0', pin = '482913'
const L = bootLayout(PANEL.nativeWidth, PANEL.nativeHeight, { id: name.length, fw: fw.length, pin: pin.length }, 29)
check('the biggest sizes fit', L.level, 0)
check('mark, wordmark, lines, QR from the top', [L.mark?.y, L.wordmark?.y, L.id.y, L.fw.y, L.pin.y, L.qr.y], [10, 90, 130, 150, 167, 228])
check('QR: 4 px modules, centred, quiet zone to the bottom edge', [L.qr.module, L.qr.x, L.qr.y + 29 * 4 + BOOT_QR_QUIET * 4], [4, 34, 360])
check('nothing overlaps', L.pin.y + 7 * L.pin.scale <= L.qr.y - BOOT_QR_QUIET * L.qr.module, true)
check('everything inside the side margins', [L.mark!.x, L.wordmark!.x, L.id.x, L.pin.x].every((x) => x >= 10)
  && L.id.x + textWidth(name.length, L.id.scale) <= 174 && L.pin.x + textWidth(pin.length, L.pin.scale) <= 174, true)
const tiny = bootLayout(200, 120, { id: 13, fw: 9, pin: 6 }, 29)
check('a screen too small for everything drops to smaller sizes', tiny.level > 0, true)

console.log('\n4. The screen itself')
const frame = renderBootScreen(PANEL, { name, fw, pin })
const px = unpackPanelNative(frame, 'portrait', PANEL)   // ink per display pixel, portrait = native
const at = (x: number, y: number) => px[y * PANEL.nativeWidth + x]
const m = L.mark!
const markAt = (gx: number, gy: number) => at(m.x + gx * m.scale + 1, m.y + gy * m.scale + 1)
check('mark: black block, white body, black brow, red wing, yellow beak and talons', [markAt(0, 0), markAt(5, 2), markAt(5, 3), markAt(3, 7), markAt(9, 4), markAt(3, 10)], [0, 1, 0, 3, 2, 2])
check('wordmark: black B, yellow chip', [at(L.wordmark!.x + 1, L.wordmark!.y + 1), at(L.wordmark!.x + 100, L.wordmark!.y + 2)], [0, 2])
const q = L.qr
check('QR finder pattern in its corner (dark ring, light gap, dark centre)',
      [at(q.x + 1, q.y + 1), at(q.x + q.module * 1 + 1, q.y + q.module * 1 + 1), at(q.x + q.module * 3 + 1, q.y + q.module * 3 + 1)], [0, 1, 0])
check('quiet zone is white', [at(q.x - 2, q.y + 10), at(q.x + 10, q.y - 2), at(q.x + 29 * 4 + 2, q.y + 10)], [1, 1, 1])
check('only the four inks, mostly white', (() => {
  let white = 0
  for (const v of px) { if (v > 3) return false; if (v === 1) white++ }
  return white / px.length > 0.6
})(), true)

console.log('\n5. Names the owner chose (firmware 0.30, gallery NAME)')
const lay = (id: number) => bootLayout(PANEL.nativeWidth, PANEL.nativeHeight, { id, fw: 9, pin: 6 }, 29)
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
// Frames a host build of firmware 0.29's birb_boot.c drew: a default name's
// screen must not change.
check('a default name draws exactly what 0.29 drew',
      [sha(frame), sha(renderBootScreen(PANEL, { name: 'BirBTag000000', fw: 'FW 0.30.0', pin: null }))],
      ['16225c01b3b8b2f3dc0dcfd0a2354aa57f3a04adafc68d533a833d7dccd10644',
       '0ecb329eb449ae0346405d3f1d6f4c26384218f39431de3b362e020f0baa25c9'])
check('13 characters or fewer: the name at the level\'s size (2)', [1, 7, 12, 13].map((n) => [lay(n).level, lay(n).id.scale]),
      [[0, 2], [0, 2], [0, 2], [0, 2]])
const long = [14, 15, 16].map(lay)
check('14, 15 and 16 characters keep level 0, only the name drops to 1',
      long.map((l) => [l.level, l.mark?.scale, !!l.wordmark, l.id.scale, l.pin.scale, l.qr.module]),
      [[0, 6, true, 1, 4, 4], [0, 6, true, 1, 4, 4], [0, 6, true, 1, 4, 4]])
check('the lines under a small name move up by its lost height; the QR stays put',
      long.map((l) => [l.id.y, l.fw.y, l.pin.y, l.qr.x, l.qr.y]), [[130, 143, 160, 34, 228], [130, 143, 160, 34, 228], [130, 143, 160, 34, 228]])
check('a small name is centred inside the margins', long.map((l, i) => [l.id.x, l.id.x + textWidth(14 + i, 1) <= 174]),
      [[50, true], [47, true], [44, true]])
check('the longest name is 16', TAG_NAME_MAX, 16)
const fits = (url: string) => { try { return bootQr(url).length } catch { return 'throws' } }
check('a 16-character name\'s link still fits QR version 3 (29 x 29), either link',
      [fits(bootUrl('Kitchen-Door-042')), fits(bootUrl('Kitchen-Door-042', { major: 0, minor: 46 }))], [29, 29])
check('22 characters do not fit it (20 before 0.47)',
      [fits(bootUrl('K'.repeat(21))), fits(bootUrl('K'.repeat(22))), fits(bootUrl('K'.repeat(19), { major: 0, minor: 46 })), fits(bootUrl('K'.repeat(20), { major: 0, minor: 46 }))],
      [29, 'throws', 29, 'throws'])
const own = renderBootScreen(PANEL, { name: 'Kitchen-Door-042', fw: 'FW 0.30.0', pin: '482913' })
const ownPx = unpackPanelNative(own, 'portrait', PANEL)
const L16 = lay(16)
check('the small name is drawn in black where its first glyph is (K at scale 1)',
      ownPx[(L16.id.y + 3) * PANEL.nativeWidth + L16.id.x], 0)

console.log('\n6. The stealth screen (firmware 0.32: five presses, Bluetooth off)')
// birb_boot.c has the same strings (k_warn) and layout rules; a host build of
// it drew these screens byte for byte.
check('the warning, word for word as the firmware draws it', [...STEALTH_LINES],
      ['STEALTH', 'BLUETOOTH OFF', 'PRESS 5 TIMES', 'TO TURN ON'])
check('only glyphs the tag font has (0x20..0x5A), none longer than a default name',
      STEALTH_LINES.every((t) => /^[\x20-\x5A]+$/.test(t) && t.length <= 13), true)
const len13 = { id: 13, fw: 9, pin: 6 }
const S = bootLayout(PANEL.nativeWidth, PANEL.nativeHeight, len13, 29, true)
const N = bootLayout(PANEL.nativeWidth, PANEL.nativeHeight, len13, 29)
check('without the flag, the layout is exactly the one before 0.32 (no warning)',
      [JSON.stringify(bootLayout(PANEL.nativeWidth, PANEL.nativeHeight, len13, 29, false)) === JSON.stringify(N), N.warn], [true, []])
check('mark, wordmark, name and firmware line where they always are', [S.level, S.mark, S.wordmark, S.id, S.fw],
      [N.level, N.mark, N.wordmark, N.id, N.fw])
check('no PIN and no QR code (scale and module 0: nothing drawn)', [S.pin.scale, S.qr.module], [0, 0])
check('four lines at the name\'s size, centred, 6 px apart',
      S.warn.map((p) => [p.x, p.y, p.scale]), [[51, 221, 2], [15, 241, 2], [15, 261, 2], [33, 281, 2]])
const top = N.pin.y, bottom = PANEL.nativeHeight - 10, end = S.warn[3].y + 7 * S.warn[3].scale
check('the block sits halfway between the PIN\'s place and the bottom margin', [S.warn[0].y - top, bottom - end], [54, 55])
check('every line inside the side margins',
      S.warn.every((p, k) => p.x >= 10 && p.x + textWidth(STEALTH_LINES[k].length, p.scale) <= 174), true)
const S16 = bootLayout(PANEL.nativeWidth, PANEL.nativeHeight, { id: 16, fw: 9, pin: 6 }, 29, true)
check('a 16-character name: small, and the block moves up with the lines above it',
      [S16.level, S16.id.scale, S16.fw.y, S16.warn.map((p) => p.y)], [0, 1, 143, [218, 238, 258, 278]])
const small = bootLayout(128, 296, len13, 29, true)
check('a smaller panel drops to a smaller level, the lines to scale 1', [small.level, small.warn.map((p) => p.scale)],
      [3, [1, 1, 1, 1]])
const none = bootLayout(40, 40, len13, 29, true)
check('nothing fits: the lines from the top-left, still no PIN or code',
      [none.pin.scale, none.qr.module, none.warn.map((p) => [p.x, p.y, p.scale])],
      [0, 0, [[0, 16, 1], [0, 24, 1], [0, 32, 1], [0, 40, 1]]])

console.log('\n7. The 2.9" screen (firmware 0.34): 168 x 384')
{
  const W9 = PANEL_29.nativeWidth, H9 = PANEL_29.nativeHeight
  const L9 = bootLayout(W9, H9, { id: 13, fw: 9, pin: 6 }, 29)
  check('the biggest sizes still fit: 4 px QR modules, the quiet zone to the bottom edge',
        [L9.level, L9.qr.module, L9.qr.x, L9.qr.y + 29 * 4 + BOOT_QR_QUIET * 4], [0, 4, 26, 384])
  check('a 13-character default name is too wide at 2 (154 of 148 px): it alone drops to 1', [L9.id.scale, L9.pin.scale, L9.mark?.scale], [1, 4, 6])
  check('12 characters keep 2', bootLayout(W9, H9, { id: 12, fw: 9, pin: 6 }, 29).id.scale, 2)
  check('everything inside the side margins', [L9.mark!.x, L9.wordmark!.x, L9.id.x, L9.pin.x].every((x) => x >= 10)
    && L9.id.x + textWidth(13, L9.id.scale) <= W9 - 10 && L9.pin.x + textWidth(6, L9.pin.scale) <= W9 - 10, true)
  const f9 = renderBootScreen(PANEL_29, { name, fw: 'FW 0.34.0', pin })
  check('a 2.9" frame: 16,128 B', f9.length, 16_128)
  const p9 = unpackPanelNative(f9, 'portrait', PANEL_29)
  const at9 = (x: number, y: number) => p9[y * W9 + x]
  const m9 = L9.mark!
  const mark9 = (gx: number, gy: number) => at9(m9.x + gx * m9.scale + 1, m9.y + gy * m9.scale + 1)
  check('the mark in its inks: black, white, red wing, yellow beak', [mark9(0, 0), mark9(5, 2), mark9(3, 7), mark9(9, 4)], [0, 1, 3, 2])
  const q9 = L9.qr
  check('QR finder in its corner, white quiet zone', [at9(q9.x + 1, q9.y + 1), at9(q9.x + 5, q9.y + 5), at9(q9.x - 2, q9.y + 10)], [0, 1, 1])
  // A panel with red and yellow the other way round (INFO ink order 1):
  // render_boot_screen swaps the codes.
  const sw = panelFor(168, 384, true)!
  const fs = renderBootScreen(sw, { name, fw: 'FW 0.34.0', pin })
  check('swapped: the same inks read back through its order, other codes on the wire',
        [JSON.stringify(Array.from(unpackPanelNative(fs, 'portrait', sw))) === JSON.stringify(Array.from(p9)), fs.some((b, i) => b !== f9[i])], [true, true])
  const wingByte = (m9.y + 7 * m9.scale + 1) * PANEL_29.rowBytes + ((m9.x + 3 * m9.scale + 1) >> 2)
  const sh = 6 - 2 * ((m9.x + 3 * m9.scale + 1) & 3)
  check('...the red wing goes as 2 on it, 3 on the usual order', [(fs[wingByte] >> sh) & 3, (f9[wingByte] >> sh) & 3], [2, 3])
  const st9 = bootLayout(W9, H9, { id: 13, fw: 9, pin: 6 }, 29, true)
  // Its lines are 13 characters at the level's name size, 154 px at 2 against
  // 148: levels 0-2 don't fit, so it's level 3's (a smaller mark, no wordmark).
  check('the stealth screen: level 3, a smaller mark, no wordmark, lines at 1',
        [st9.level, st9.mark?.scale, st9.wordmark, st9.warn.map((p) => p.scale), st9.pin.scale, st9.qr.module], [3, 3, null, [1, 1, 1, 1], 0, 0])
}

console.log('\n8. The 4.2" screen (firmware 0.42): 400 x 300, its own way up (landscape)')
{
  const W2 = PANEL_42.nativeWidth, H2 = PANEL_42.nativeHeight
  const L2 = bootLayout(W2, H2, { id: name.length, fw: 9, pin: 6 }, 29)
  // Level 0 and 1 need a 148 px quiet zone under a 195 / 176 px stack: past 300. Level 2: 111 px under 164.
  check('level 2: mark 4, wordmark, name 2, PIN 3, the QR code 87 px in 3 px modules', [L2.level, L2.mark?.scale, !!L2.wordmark, L2.id.scale, L2.pin.scale, L2.qr.module, 29 * L2.qr.module],
        [2, 4, true, 2, 3, 3, 87])
  check('centred on the 400 px width, the quiet zone to the bottom edge', [L2.qr.x, L2.qr.y + 29 * 3 + BOOT_QR_QUIET * 3, L2.mark!.x, L2.wordmark!.x],
        [Math.floor((400 - 87) / 2), 300, Math.floor((400 - 48) / 2), Math.floor((400 - WORDMARK_W) / 2)])
  check('nothing overlaps', L2.pin.y + 7 * L2.pin.scale <= L2.qr.y - BOOT_QR_QUIET * L2.qr.module, true)
  const f2 = renderBootScreen(PANEL_42, { name, fw: 'FW 0.42.0', pin })
  const p2 = unpackPanelNative(f2, 'portrait', PANEL_42)        // rot 0: native, 400 x 300
  const at2 = (x: number, y: number) => p2[y * W2 + x]
  const q2 = L2.qr, m2 = L2.mark!
  check('a 30,000 B frame: mark, QR finder, white quiet zone, mostly white',
        [f2.length, at2(m2.x + 3 * m2.scale + 1, m2.y + 7 * m2.scale + 1), at2(q2.x + 1, q2.y + 1), at2(q2.x + 4, q2.y + 4), at2(q2.x - 2, q2.y + 10),
          Array.from(p2).filter((k) => k === 1).length / p2.length > 0.6],
        [30_000, 3, 0, 1, 1, true])
  const st2 = bootLayout(W2, H2, { id: 13, fw: 9, pin: 6 }, 29, true)
  check('the stealth screen fits too: no PIN, no QR code, four lines', [st2.pin.scale, st2.qr.module, st2.warn.length, st2.warn.every((w) => w.y + 7 * w.scale <= H2 - 10)],
        [0, 0, 4, true])
}

console.log('\n9. Firmware 0.47: the birbtag.com link')
{
  // Frames a host build of firmware 0.47's birb_boot.c draws, and 0.46's: the
  // simulator matches both byte for byte.
  const at = (fw: string) => sha(renderBootScreen(PANEL, { name: 'BirBTag0B24D7', fw, pin: '482913' }))
  check('0.47: its own QR code; 0.46 the old one',
        [at('FW 0.47.0'), at('FW 0.46.0')],
        ['58f86edaf43165c663cc57e4d1a8644e0f64ff3b95b328b417485b47adc644b2',
         'b467a9b96ed4abe5e13d3f9d3402fd6f2b096b06488f85938b60d99add9a45c4'])
  const len = (fw: string, id: number) => bootLayout(PANEL.nativeWidth, PANEL.nativeHeight, { id, fw: fw.length, pin: 6 }, bootQr(bootUrl('K'.repeat(id))).length)
  check('the same version 3 code, so the same layout as 0.46\'s for every name length',
        [1, 7, 13, 14, 16].every((id) => JSON.stringify(len('FW 0.47.0', id)) === JSON.stringify(len('FW 0.46.0', id))), true)
}

console.log(fail ? `\n${fail} FAILURE(S)` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
