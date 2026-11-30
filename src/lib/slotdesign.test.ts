/**
 * The kept designs' rules (lib/slotdesign.ts): the bounds and their order, a
 * record replaced in place, malformed records, and a design offered only on
 * the frame it was saved with. IndexedDB itself is for the browser.
 * node --experimental-strip-types src/lib/slotdesign.test.ts
 */
import {
  DESIGNS_BYTES, DESIGNS_KEPT, designTag, designTags, keepDesign, keptDesigns, offersDesign, placeDesign, readDesign, strayTexts, textBytes, type DesignKey, type DesignRow,
} from './slotdesign.ts'

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}

const MB = 2 ** 20
const row = (tag: string, slot: number, n: number, size = 1, crc = 7): DesignRow => ({ key: [tag, slot], value: { crc, n, size } })
/** `count` records, oldest first, n 1 up. */
const many = (count: number, size = 1) => Array.from({ length: count }, (_, i) => row(`t${i >> 4}`, i & 15, i + 1, size))
const NEW: DesignKey = ['new', 0]

console.log('1. The order')
check('the first takes 1', placeDesign([], NEW, 5, false, 10), { kept: { crc: 5, live: false, n: 1, size: 10 }, gone: [] })
check('the next takes the one after the highest, wherever that is', placeDesign([row('a', 0, 9), row('b', 1, 2)], NEW, 5, false, 10).kept.n, 10)

console.log('2. By count')
check('one short of the bound: none go', placeDesign(many(DESIGNS_KEPT - 1), NEW, 5, false, 1).gone, [])
check('at the bound: the oldest goes', placeDesign(many(DESIGNS_KEPT), NEW, 5, false, 1).gone, [['t0', 0]])
check('over it (an older build, say): the oldest go, down to the bound', placeDesign(many(DESIGNS_KEPT + 2), NEW, 5, false, 1).gone, [['t0', 2], ['t0', 1], ['t0', 0]])
check('the order decides, not the place in the list', placeDesign([...many(DESIGNS_KEPT).reverse()], NEW, 5, false, 1).gone, [['t0', 0]])

console.log('3. By size')
check('256 MB exactly: nothing goes', placeDesign([row('a', 0, 1, 128 * MB), row('b', 0, 2, 112 * MB)], NEW, 5, false, 16 * MB).gone, [])
check('a byte over: the oldest goes', placeDesign([row('a', 0, 1, 128 * MB), row('b', 0, 2, 112 * MB)], NEW, 5, false, 16 * MB + 1).gone, [['a', 0]])
check('as many as it takes, never one newer than one that stays', placeDesign(
  [row('a', 0, 1, 100 * MB), row('b', 0, 2, 100 * MB), row('c', 0, 3, 100 * MB)], NEW, 5, false, DESIGNS_BYTES - 150 * MB).gone, [['b', 0], ['a', 0]])
check('the newest stays, whatever its size', placeDesign([row('a', 0, 1)], NEW, 5, false, DESIGNS_BYTES + 1), { kept: { crc: 5, live: false, n: 2, size: DESIGNS_BYTES + 1 }, gone: [['a', 0]] })

console.log('4. Replaced in place')
const was = [row('a', 0, 1, 100 * MB), row('a', 1, 2, 100 * MB), row('a', 2, 3, 100 * MB)]
check('its own size no longer counts', placeDesign(was, ['a', 1], 5, false, 50 * MB), { kept: { crc: 5, live: false, n: 4, size: 50 * MB }, gone: [] })
check('at the bound, nothing else goes for it', placeDesign(many(DESIGNS_KEPT), ['t0', 0], 5, false, 1).gone, [])
check('another tag or slot isn\'t it', placeDesign([row('a', 1, 1)], ['b', 1], 5, false, 1).kept.n, 2)
check('nor is the same tag\'s next slot', placeDesign([row('a', 1, 1)], ['a', 2], 5, false, 1).kept.n, 2)

console.log('5. Malformed records')
const odd: DesignRow[] = [null, undefined, 3, 'x', {}, { crc: 1, n: 2 }, { crc: '1', n: 2, size: 3 }, { crc: 1, n: 1.5, size: 3 }, { crc: 1, n: 2, size: NaN }].map((value, i) => ({ key: ['odd', i], value }))
check('every one goes, and none counts', placeDesign([...odd, row('a', 0, 4)], NEW, 5, false, 1), { kept: { crc: 5, live: false, n: 5, size: 1 }, gone: odd.map((r) => r.key) })
check('one under its own key is just replaced', placeDesign([{ key: NEW, value: 'junk' }], NEW, 5, false, 1), { kept: { crc: 5, live: false, n: 1, size: 1 }, gone: [] })

console.log('6. Offered on the frame it was saved with')
const kept = { 2: { crc: 0xabcd, live: false, n: 1, size: 9 } }
const slot = (s: number, used: boolean, crc32: number, live = false) => ({ slot: s, used, crc32, live })
check('the same CRC', offersDesign(kept, slot(2, true, 0xabcd)), true)
check('another picture there', offersDesign(kept, slot(2, true, 0xabce)), false)
check('the slot empty, its CRC as it was', offersDesign(kept, slot(2, false, 0xabcd)), false)
check('a slot with none kept', offersDesign(kept, slot(3, true, 0xabcd)), false)
check('a CRC of 0 is one like any other', offersDesign({ 0: { crc: 0, live: false, n: 1, size: 1 } }, slot(0, true, 0)), true)
const liveKept = { 2: { crc: 0xabcd, live: true, n: 1, size: 9 } }
check('stored with live text, and it still has it', offersDesign(liveKept, slot(2, true, 0xabcd, true)), true)
check('the same frame stored without it', offersDesign(liveKept, slot(2, true, 0xabcd)), false)
check('the same frame stored with live text it never had', offersDesign(kept, slot(2, true, 0xabcd, true)), false)
check('kept as it was stored', placeDesign([], NEW, 5, true, 1).kept.live, true)

console.log('7. Whose')
check('the chip id first', designTag('A1B2C3', 'dev'), 'id.A1B2C3')
check('else the device', designTag(null, 'dev'), 'dev.dev')
check('neither', designTag(null, undefined), null)
check('both keys, chip first', designTags('A1B2C3', 'dev'), ['id.A1B2C3', 'dev.dev'])
check('only the device, read before its chip id', designTags(null, 'dev'), ['dev.dev'])
check('no key at all', designTags(undefined, null), [])

console.log('8. What a text takes to store')
check('a byte a character', textBytes('Bird é ÿ'), 8)
check('one above U+00FF: two for all of them', textBytes('Bird \u0100'), 12)
check('one outside the first plane', textBytes('Bird 🐦'), 14)
check('none', textBytes(''), 0)
check('so a design with one counts for more against the bound', placeDesign([row('a', 0, 1, DESIGNS_BYTES - 10)], NEW, 5, false, textBytes('Bird 🐦')).gone, [['a', 0]])

console.log('9. Text with no record')
check('goes', strayTexts([['a', 0], ['a', 1], ['b', 0]], [['a', 1]]), [['a', 0], ['b', 0]])
check('none: nothing goes', strayTexts([['a', 0]], [['a', 0]]), [])
check('a record with no text isn\'t this', strayTexts([], [['a', 0]]), [])

console.log('10. No IndexedDB')
check('keeps nothing', await keepDesign('a', 0, 1, 'x', false), false)
check('lists nothing', await keptDesigns('a'), {})
check('reads nothing', await readDesign('a', 0, 1), null)

console.log('11. A browser that never answers')
;(globalThis as { indexedDB?: unknown }).indexedDB = { open: () => ({}) }
check('lists nothing, and doesn\'t wait for ever', await keptDesigns('a'), {})
check('keeps nothing', await keepDesign('a', 0, 1, 'x', false), false)
check('reads nothing', await readDesign('a', 0, 1), null)

if (fail) { console.log(`\n${fail} FAILED`); process.exit(1) }
console.log('\nall passed')
