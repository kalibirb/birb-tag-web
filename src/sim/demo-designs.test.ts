/**
 * public/demo: the demo tag's designs (sim/demo.ts), <screen>-<n>.json, the
 * same slots on every screen. The demo quietly puts a drawn picture in a slot
 * whose design can't be had, so a broken file would go unnoticed.
 *   node --experimental-strip-types src/sim/demo-designs.test.ts
 */
import { readdirSync, readFileSync } from 'node:fs'
import { parseDesign } from '../lib/designfile.ts'
import { DEFAULT_ORIENTATION, PANELS, displaySize } from '../lib/panel.ts'

let fail = 0
const check = (label: string, ok: boolean) => { if (!ok) fail++; console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`) }

const DIR = new URL('../../public/demo/', import.meta.url)
const files = readdirSync(DIR).filter((f) => !f.startsWith('.')).sort()
const slots = [1, 2, 3, 4, 5].filter((n) => files.includes(`${PANELS[0].key}-${n}.json`))
check('the same slots (1-5) on every screen, nothing else', slots.length > 0
  && JSON.stringify(files) === JSON.stringify(PANELS.flatMap((p) => slots.map((n) => `${p.key}-${n}.json`)).sort()))

for (const f of files) {
  const panel = PANELS.find((p) => f.startsWith(`${p.key}-`))!
  const { width: W, height: H } = displaySize(DEFAULT_ORIENTATION, panel)
  let r: ReturnType<typeof parseDesign> | null = null
  try { r = parseDesign(readFileSync(new URL(f, DIR), 'utf8')) } catch (e) { console.log(`    ${(e as Error).message}`) }
  check(`${f}: opens with no warnings`, !!r && r.warnings.length === 0)
  if (!r) continue
  const d = r.doc
  check(`${f}: for the ${panel.key}", the tag's own way up`, d.panel === panel.key && d.orientation === DEFAULT_ORIENTATION)
  check(`${f}: no live text (the tag would redraw it)`, !d.boxes.some((b) => /\{\w+\}/.test(b.text)))
  check(`${f}: text, QR codes and frames start on the screen`,
    d.boxes.every((b) => b.x >= 0 && b.x < W && b.y > -10 && b.y < H)
    && d.qrs.every((q) => q.x >= 0 && q.y >= 0 && q.x < W && q.y < H)
    && d.images.every((im) => !im.frame || (im.frame.x >= 0 && im.frame.y >= 0 && im.frame.x + im.frame.w <= W && im.frame.y + im.frame.h <= H)))
}

console.log(fail ? `\n${fail} FAILED` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
