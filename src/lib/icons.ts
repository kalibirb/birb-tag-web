/**
 * The Icon picker's catalogue: all of Font Awesome Free (solid, regular,
 * brands), searchable by name and alias. Over 2,000 icons (1.4 MB), so each
 * set is a chunk of its own (tools/icon-catalogue.ts), loaded only when the
 * picker asks. Drawing a design never needs it: each icon in one carries its
 * own drawing (compose.ts IconItem).
 *
 * Pure but for the loading, so the tests run it in Node.
 */
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import { ICON_SETS, isIconDrawing, type IconDrawing, type IconSet } from './compose.ts'

/** An icon as the picker lists it: its drawing, and the other names it's found by. */
export interface CatalogueIcon extends IconDrawing { aliases: readonly string[] }

/** What the set filter calls each. */
export const ICON_SET_LABELS: Record<IconSet, string> = { solid: 'Solid', regular: 'Regular', brands: 'Brands' }

/** An icon's set and name as one string: a key for a list, and what's the same icon in two places. */
export const iconKey = (d: Pick<IconDrawing, 'set' | 'name'>) => `${d.set}/${d.name}`

const PREFIX: Record<string, IconSet> = { fas: 'solid', far: 'regular', fab: 'brands' }

/** A Font Awesome icon imported in code (a template's) as a design draws it. Throws for one not of the free sets. */
export function iconDrawing(def: IconDefinition): IconDrawing {
  const [w, h, , , path] = def.icon
  const d = { set: Object.hasOwn(PREFIX, def.prefix) ? PREFIX[def.prefix] : undefined, name: def.iconName, w, h, path: Array.isArray(path) ? path.join(' ') : path }
  if (!isIconDrawing(d)) throw new Error(`Not an icon a design can hold: ${def.prefix} ${def.iconName}`)
  return d
}

/** Parses tools/icon-catalogue.ts catalogueText. A line the editor can't draw is left out. */
export function parseIconSet(set: IconSet, text: string): CatalogueIcon[] {
  const out: CatalogueIcon[] = []
  for (const line of text.split('\n')) {
    const [name, aliases, w, h, path] = line.split('|')
    const icon = { set, name, aliases: aliases ? aliases.split(' ') : [], w: Number(w), h: Number(h), path }
    if (isIconDrawing(icon)) out.push(icon)
  }
  return out
}

const LOADERS: Record<IconSet, () => Promise<string>> = {
  solid: () => import('virtual:birb-icons/solid').then((m) => m.default()),
  regular: () => import('virtual:birb-icons/regular').then((m) => m.default()),
  brands: () => import('virtual:birb-icons/brands').then((m) => m.default()),
}
const loading = new Map<IconSet, Promise<CatalogueIcon[]>>()

/** Loaded once; a failed load (offline, say) is tried again next time. */
export function loadIconSet(set: IconSet): Promise<CatalogueIcon[]> {
  let p = loading.get(set)
  if (!p) {
    p = LOADERS[set]().then((text) => parseIconSet(set, text))
    p.catch(() => loading.delete(set))
    loading.set(set, p)
  }
  return p
}

/** Every set's icons (or these sets'), solid first. */
export async function loadIcons(sets: readonly IconSet[] = ICON_SETS): Promise<CatalogueIcon[]> {
  return (await Promise.all(sets.map(loadIconSet))).flat()
}

/** Solid icons shown first with nothing typed, or the picker would open on the digits.
 *  One a later Font Awesome drops is just left out. */
export const ICON_STARTERS = [
  'heart', 'star', 'paw', 'cat', 'dog', 'crow', 'dove', 'fish', 'dragon', 'ghost', 'skull', 'crown', 'gem', 'bolt', 'fire', 'sun',
  'moon', 'cloud', 'snowflake', 'leaf', 'seedling', 'bug', 'music', 'mug-hot', 'pizza-slice', 'ice-cream', 'cake-candles', 'gift',
  'gamepad', 'rocket', 'wand-magic-sparkles', 'hand-peace', 'face-smile', 'thumbs-up', 'comment', 'wifi', 'envelope', 'location-dot',
  'house', 'camera', 'palette', 'code', 'microchip', 'volume-xmark', 'eye-low-vision', 'ear-deaf', 'hands-asl-interpreting',
  'wheelchair', 'circle-info', 'triangle-exclamation', 'check', 'xmark',
] as const

/** The starters there are, then the rest in order. */
export function startersFirst(icons: readonly CatalogueIcon[]): CatalogueIcon[] {
  const byKey = new Map(icons.map((i) => [iconKey(i), i]))
  const first = ICON_STARTERS.flatMap((n) => byKey.get(`solid/${n}`) ?? [])
  const taken = new Set(first)
  return [...first, ...icons.filter((i) => !taken.has(i))]
}

/** A query as Font Awesome spells names: lower case, its words joined by hyphens. */
const wordsOf = (q: string) => q.toLowerCase().split(/[\s_-]+/).filter(Boolean)

/**
 * How well an icon answers a query, lowest best, or Infinity for not at all:
 * its name the query (0), starting with it (2), a word of it starting with it
 * (4: "xmark" finds volume-xmark), or holding it (6); an alias the same, one
 * worse each ("mute" finds volume-xmark as volume-mute). A query of several
 * words also finds an icon whose names hold each of them, in any order (8).
 */
function rank(icon: CatalogueIcon, q: string, words: readonly string[]): number {
  const names = [icon.name, ...icon.aliases]
  let best = Infinity
  names.forEach((n, i) => {
    const r = n === q ? 0 : n.startsWith(q) ? 2 : `-${n}`.includes(`-${q}`) ? 4 : n.includes(q) ? 6 : Infinity
    best = Math.min(best, r + (i ? 1 : 0))
  })
  if (best === Infinity && words.length > 1 && words.every((w) => names.some((n) => n.includes(w)))) best = 8
  return best
}

/**
 * The icons that answer a query, best first (rank), then shorter names, then
 * by name; all of them, in order, for an empty one. `set` keeps to one set.
 */
export function searchIcons(icons: readonly CatalogueIcon[], query: string, set: IconSet | null = null): CatalogueIcon[] {
  const pool = set ? icons.filter((i) => i.set === set) : [...icons]
  const words = wordsOf(query)
  if (!words.length) return pool
  const q = words.join('-')
  return pool.map((icon) => ({ icon, r: rank(icon, q, words) })).filter((x) => x.r < Infinity)
    .sort((a, b) => a.r - b.r || a.icon.name.length - b.icon.name.length || (a.icon.name < b.icon.name ? -1 : a.icon.name > b.icon.name ? 1 : 0))
    .map((x) => x.icon)
}
