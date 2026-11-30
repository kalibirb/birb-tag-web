/**
 * The Icon picker's catalogue (lib/icons.ts, made by tools/icon-catalogue.ts):
 * every icon a design can hold, found by its name and its aliases.
 * node --experimental-strip-types src/lib/icons.test.ts
 */
import { readFileSync } from 'node:fs'
import * as solid from '@fortawesome/free-solid-svg-icons'
import * as regular from '@fortawesome/free-regular-svg-icons'
import * as brands from '@fortawesome/free-brands-svg-icons'
import { faPaw } from '@fortawesome/free-solid-svg-icons/faPaw'
import {
  CATALOGUE_CHUNK, CATALOGUE_ID, CATALOGUE_SETS, PART_MAX, catalogueChunk, catalogueGroup, catalogueIcons, catalogueParts, catalogueText, iconCatalogue,
} from '../../tools/icon-catalogue.ts'
import { ICON_SETS, isIconDrawing, type IconSet } from './compose.ts'
import { ICON_SET_LABELS, ICON_STARTERS, iconDrawing, iconKey, parseIconSet, searchIcons, startersFirst, type CatalogueIcon } from './icons.ts'

/** isIconDrawing as a plain yes or no: what fails it is no drawing at all, to the types. */
const drawable = (d: object): boolean => isIconDrawing(d)

let fail = 0
const check = (label: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) fail++
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`)
  if (!ok) console.log(`         got ${JSON.stringify(got)}  want ${JSON.stringify(want)}`)
}

console.log('The catalogue')
check('the same three sets as a design names', CATALOGUE_SETS, ICON_SETS)
check('each with a label for the filter', ICON_SETS.map((s) => ICON_SET_LABELS[s]), ['Solid', 'Regular', 'Brands'])
/** Each set as the picker gets it: through its module's text. */
const sets = new Map<IconSet, CatalogueIcon[]>()
for (const set of ICON_SETS) {
  const made = await catalogueIcons(set), text = catalogueText(made), parsed = parseIconSet(set, text)
  sets.set(set, parsed)
  const pkg = { solid, regular, brands }[set] as Record<string, unknown>
  const names = new Set(Object.values(pkg).flatMap((v) => (v && typeof v === 'object' && 'iconName' in v && 'icon' in v ? [String(v.iconName)] : [])))
  check(`${set}: every icon the package has, each once`, [parsed.length, new Set(parsed.map((i) => i.name)).size], [names.size, names.size])
  check(`${set}: every one a design can hold, by the same rule as a file's`, made.filter((i) => !drawable({ set, ...i })).map((i) => i.name), [])
  check(`${set}: nothing lost through the module's text`, parsed.map((i) => [i.name, i.aliases, i.w, i.h, i.path]), made.map((i) => [i.name, i.aliases, i.w, i.h, i.path]))
  check(`${set}: in name order`, parsed.map((i) => i.name), [...parsed.map((i) => i.name)].sort())
}
const all = ICON_SETS.flatMap((s) => sets.get(s)!)
const count = (s: IconSet) => sets.get(s)!.length
check('over 2,000 in all: solid over 1,000, regular over 100, brands over 500',
  [all.length > 2000, count('solid') > 1000, count('regular') > 100, count('brands') > 500], [true, true, true, true])
console.log(`         (${count('solid')} solid, ${count('regular')} regular, ${count('brands')} brands: ${all.length})`)
check('the longest drawing is well under what a file may hold', Math.max(...all.map((i) => i.path.length)) < 10_000, true)
check('aliases are names, never code points', all.every((i) => i.aliases.every((a) => /^[a-z0-9-]+$/.test(a))), true)
const paw = sets.get('solid')!.find((i) => i.name === 'paw')!
check('an icon imported in code is drawn the same as the catalogue has it', iconDrawing(faPaw), { set: paw.set, name: paw.name, w: paw.w, h: paw.h, path: paw.path })
check('...regular and brands too', [iconDrawing(regular.faBell).set, iconDrawing(brands.faGithub).set], ['regular', 'brands'])
check('...and one of another set is refused', (() => { try { iconDrawing({ ...faPaw, prefix: 'fad' }); return 'drawn' } catch { return 'refused' } })(), 'refused')
check('a key for each: set and name', [iconKey(paw), new Set(all.map(iconKey)).size], ['solid/paw', all.length])
check('a bad line in a module is left out, not drawn', parseIconSet('solid', `paw||512|512|${paw.path}\nbad||512|512|<script>\nx||0|512|M0 0\n\n`).map((i) => i.name), ['paw'])
check('a name the module text can\'t hold is a build error', (() => { try { catalogueText([{ ...paw, name: 'a|b' }]); return 'made' } catch { return 'error' } })(), 'error')

console.log('Search')
const names = (l: CatalogueIcon[], n = 5) => l.slice(0, n).map(iconKey)
check('its own name first', names(searchIcons(all, 'paw'), 1), ['solid/paw'])
check('an alias finds it: volume-mute is volume-xmark', names(searchIcons(all, 'volume mute'), 1), ['solid/volume-xmark'])
check('...and "mute" alone, near the top', names(searchIcons(all, 'mute'), 3).includes('solid/volume-xmark'), true)
check('words as typed: low vision', names(searchIcons(all, '  Low  Vision '), 1), ['solid/eye-low-vision'])
check('a word in the name: xmark', searchIcons(all, 'xmark').slice(0, 20).some((i) => i.name === 'volume-xmark'), true)
check('words in any order', searchIcons(all, 'xmark volume').map(iconKey).includes('solid/volume-xmark'), true)
check('one set only', [searchIcons(all, 'bell', 'regular').every((i) => i.set === 'regular'), names(searchIcons(all, 'bell', 'regular'), 1)], [true, ['regular/bell']])
check('the same name in two sets: solid first', names(searchIcons(all, 'bell'), 2), ['solid/bell', 'regular/bell'])
check('brands by name', names(searchIcons(all, 'github', 'brands'), 1), ['brands/github'])
check('nothing typed: the whole set, in order', [searchIcons(all, '', 'brands').length, searchIcons(all, '   ').length], [count('brands'), all.length])
check('nothing found: none', searchIcons(all, 'zzqqxx'), [])
check('the list given is left as it was', all.length, ICON_SETS.reduce((n, s) => n + count(s), 0))

console.log('Nothing typed')
const first = startersFirst(all)
check('every starter is in solid, each once', [ICON_STARTERS.filter((n) => !sets.get('solid')!.some((i) => i.name === n)), new Set(ICON_STARTERS).size],
  [[], ICON_STARTERS.length])
check('the starters first, in their order, then the rest as they were', [names(first, 3), first.slice(ICON_STARTERS.length).map(iconKey)],
  [['solid/heart', 'solid/star', 'solid/paw'], all.filter((i) => i.set !== 'solid' || !(ICON_STARTERS as readonly string[]).includes(i.name)).map(iconKey)])
check('...every icon still there, each once', [first.length, new Set(first.map(iconKey)).size], [all.length, all.length])
check('one that isn\'t there is left out; a set without them is as it was', [startersFirst(all.filter((i) => iconKey(i) !== 'solid/heart')).length === all.length - 1,
  names(startersFirst(sets.get('brands')!)), names(sets.get('brands')!)], [true, names(sets.get('brands')!), names(sets.get('brands')!)])

console.log('The build')
check('a chunk of its own per set, by a name the precache leaves out', ICON_SETS.map((s) => catalogueGroup(`\0${CATALOGUE_ID}${s}`)), ICON_SETS.map((s) => catalogueChunk(s)))
check('...and each part its own, the first too: the parts import nothing, so keep their names', ['solid/0', 'solid/1', 'brands/2'].map((p) => catalogueGroup(`\0${CATALOGUE_ID}${p}`)),
  ['icon-catalogue-solid-0', 'icon-catalogue-solid-1', 'icon-catalogue-brands-2'])
check('...and nothing else', [catalogueGroup(`${CATALOGUE_ID}solid`), catalogueGroup('\0virtual:other/solid'), catalogueGroup(`\0${CATALOGUE_ID}solid/x`),
  catalogueGroup('/x/node_modules/@fortawesome/free-solid-svg-icons/index.mjs')], [null, null, null, null])
check('the precache pattern: those chunks, and no others', [
  'assets/icon-catalogue-solid-AbCd_-12.js', 'assets/icon-catalogue-solid-0-AbCd_-12.js', 'assets/icon-catalogue-solid-1-AbCd_-12.js', 'assets/icon-catalogue-brands-12345678.js',
  'assets/index-AbCd_-12.js', 'assets/icons-AbCd_-12.js', 'assets/icon-catalogue-solid-AbCd_-12.css', 'assets/Create-AbCd_-12.js',
].map((f) => CATALOGUE_CHUNK.test(f)), [true, true, true, true, false, false, false, false])
check('parts: whole lines, in order, each at most the most, which join to the text again',
  [catalogueParts('a\nbb\nccc\ndddd', 6), catalogueParts('a\nbb', 6), catalogueParts('toolongline\nb', 4), catalogueParts('')],
  [['a\nbb', 'ccc', 'dddd'], ['a\nbb'], ['toolongline', 'b'], ['']])
const plugin = iconCatalogue()
const resolve = plugin.resolveId as (id: string) => string | null, load = plugin.load as (id: string) => Promise<string | null>
check('the plugin resolves the three and their parts, and only those',
  [resolve(`${CATALOGUE_ID}solid`), resolve(`${CATALOGUE_ID}solid/1`), resolve(`${CATALOGUE_ID}pro`), resolve(`${CATALOGUE_ID}solid/../x`), resolve('react')],
  [`\0${CATALOGUE_ID}solid`, `\0${CATALOGUE_ID}solid/1`, null, null, null])
for (const set of ICON_SETS) {
  const parts = catalogueParts(catalogueText(await catalogueIcons(set)))
  const own = (await load(`\0${CATALOGUE_ID}${set}`))!, loaded = await Promise.all(parts.map((_, i) => load(`\0${CATALOGUE_ID}${set}/${i}`)))
  check(`${set}: in ${parts.length} part${parts.length > 1 ? 's' : ''}, each under the most (so no chunk is over Vite's 500 kB warning)`,
    [parts.every((p) => p.length <= PART_MAX), parts.join('\n').length > PART_MAX === parts.length > 1], [true, true])
  // Dynamically, each a chunk of its own: imported statically, the bundler puts them back in one.
  check(`${set}: its module imports its parts, in order, when called, and nothing else`,
    [[...own.matchAll(/\bimport\('([^']+)'\)/g)].map((m) => m[1]), /^export default \(\) => /.test(own), /^\s*import\s/m.test(own)], [parts.map((_, i) => `${CATALOGUE_ID}${set}/${i}`), true, false])
  check(`${set}: each part a module of one string, importing nothing`, loaded.map((m) => /^export default "[^\n]*"\n$/.test(m!)), parts.map(() => true))
  check(`${set}: and together, the set`, parseIconSet(set, loaded.map((m) => JSON.parse(m!.slice('export default '.length))).join('\n')).length, count(set))
  check(`${set}: no part past the last`, await load(`\0${CATALOGUE_ID}${set}/${parts.length}`), null)
}
// The app never takes a whole package: a template's icons come one module each, and the catalogue by its own modules.
const src = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8')
check('lib/icons.ts imports no icon package', /from '@fortawesome\/free-/.test(src('./icons.ts')), false)
check('lib/templates.ts imports its icons one module each', [...src('./templates.ts').matchAll(/from '(@fortawesome\/free-[^']+)'/g)].map((m) => /\/fa[A-Z]\w*$/.test(m[1])), [true, true, true])

console.log(fail ? `\n${fail} FAILURE(S)` : '\nALL TESTS PASSED')
process.exit(fail ? 1 : 0)
