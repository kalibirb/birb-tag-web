/**
 * Font Awesome Free's icons for the editor's Icon picker (src/lib/icons.ts):
 * one module per set, `virtual:birb-icons/solid` (and /regular, /brands), made
 * from the installed packages, so nothing of it is in the repo.
 *
 * Not `import('@fortawesome/free-solid-svg-icons')`: the app imports single
 * icons from those packages, and a dynamic import of the whole package can
 * make the bundler put all of it in the chunk every page loads first. A set's
 * module is a function that imports its parts dynamically (statically, the
 * bundler would merge them into one chunk). The set's module has a small
 * chunk of its own, as it imports Vite's preload helper, so the parts import
 * nothing and keep their names, and stay cached, until Font Awesome changes.
 * tools/sw-build.ts keeps them out of the service worker's precache.
 *
 * One icon a line, `name|aliases|width|height|path`: smaller than JSON, and
 * splits faster than it parses. A set bigger than PART_MAX comes in parts of
 * whole lines, so no chunk is over Vite's 500 kB warning.
 */
import type { Plugin } from 'vite'

/** As src/lib/compose.ts ICON_SETS, which can't be imported here (it's DOM code); a test checks they agree. */
export const CATALOGUE_SETS = ['solid', 'regular', 'brands'] as const
export type CatalogueSet = (typeof CATALOGUE_SETS)[number]
const PACKAGES: Record<CatalogueSet, string> = {
  solid: '@fortawesome/free-solid-svg-icons',
  regular: '@fortawesome/free-regular-svg-icons',
  brands: '@fortawesome/free-brands-svg-icons',
}

/** Then the set; a part adds a slash and its number. */
export const CATALOGUE_ID = 'virtual:birb-icons/'
/** The chunk a set's module goes in (part null), and each of its parts', before its hash (vite.config.ts). */
export const catalogueChunk = (set: CatalogueSet, part: number | null = null) => `icon-catalogue-${set}${part === null ? '' : `-${part}`}`
/** Any of those chunks, as a path in the build. */
export const CATALOGUE_CHUNK = /^assets\/icon-catalogue-[a-z]+(?:-\d+)?-[\w-]{8}\.js$/
/** The most text one part holds, in characters: room under 500 kB for a chunk's own few bytes. */
export const PART_MAX = 400_000

export interface CatalogueIcon { name: string; aliases: readonly string[]; w: number; h: number; path: string }

interface Definition { iconName: string; icon: [number, number, (string | number)[], string, string | string[]] }
const isDefinition = (v: unknown): v is Definition => {
  const d = v as Partial<Definition> | null
  return !!d && typeof d === 'object' && typeof d.iconName === 'string' && Array.isArray(d.icon) && d.icon.length === 5
}

/** A set's icons, each once (a package exports an icon under each of its old names too), by name. */
export async function catalogueIcons(set: CatalogueSet): Promise<CatalogueIcon[]> {
  const mod = await import(PACKAGES[set]) as Record<string, unknown>
  const byName = new Map<string, CatalogueIcon>()
  for (const v of Object.values(mod)) {
    if (!isDefinition(v)) continue
    const [w, h, aliases, , path] = v.icon
    // Aliases are old names and code points: only the names are searched.
    byName.set(v.iconName, { name: v.iconName, aliases: aliases.filter((a): a is string => typeof a === 'string'), w, h, path: Array.isArray(path) ? path.join(' ') : path })
  }
  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** A set's icons as its module's text. */
export function catalogueText(icons: readonly CatalogueIcon[]): string {
  for (const i of icons) {
    if ([i.name, ...i.aliases, i.path].some((s) => /[|\n\r]/.test(s)) || i.aliases.some((a) => a.includes(' '))) {
      throw new Error(`icon catalogue: ${i.name} has a character the catalogue uses itself`)
    }
  }
  return icons.map((i) => [i.name, i.aliases.join(' '), i.w, i.h, i.path].join('|')).join('\n')
}

/** Parts of whole lines, each at most `max` long (a longer line alone); joined by line breaks, the text again. */
export function catalogueParts(text: string, max = PART_MAX): string[] {
  const parts: string[] = []
  let part: string[] = [], size = 0
  for (const line of text.split('\n')) {
    if (part.length && size + 1 + line.length > max) { parts.push(part.join('\n')); part = []; size = 0 }
    size += (part.length ? 1 : 0) + line.length
    part.push(line)
  }
  return [...parts, part.join('\n')]
}

/** The set a module id names and the part (null for the set's own module), or null for another module. */
function moduleOf(id: string): { set: CatalogueSet; part: number | null } | null {
  const m = /^virtual:birb-icons\/([a-z]+)(?:\/(\d{1,3}))?$/.exec(id)
  if (!m || !(CATALOGUE_SETS as readonly string[]).includes(m[1])) return null
  return { set: m[1] as CatalogueSet, part: m[2] === undefined ? null : Number(m[2]) }
}

/** For vite.config.ts's chunk groups: a catalogue module's chunk name (catalogueChunk), or null for any other module. */
export const catalogueGroup = (moduleId: string): string | null => {
  const m = moduleId.startsWith('\0') ? moduleOf(moduleId.slice(1)) : null
  return m && catalogueChunk(m.set, m.part)
}

/** The modules, in dev and in builds alike: a set's is a function that imports its parts and joins them. */
export function iconCatalogue(): Plugin {
  const made = new Map<CatalogueSet, Promise<string[]>>()
  const partsOf = (set: CatalogueSet) => {
    if (!made.has(set)) made.set(set, catalogueIcons(set).then((icons) => catalogueParts(catalogueText(icons))))
    return made.get(set)!
  }
  return {
    name: 'birb-icon-catalogue',
    resolveId(id) {
      return moduleOf(id) ? `\0${id}` : null
    },
    async load(id) {
      const m = id.startsWith('\0') ? moduleOf(id.slice(1)) : null
      if (!m) return null
      const parts = await partsOf(m.set)
      if (m.part !== null) return m.part < parts.length ? `export default ${JSON.stringify(parts[m.part])}\n` : null
      const each = parts.map((_, i) => `import('${CATALOGUE_ID}${m.set}/${i}')`).join(', ')
      return `export default () => Promise.all([${each}]).then((ps) => ps.map((p) => p.default).join('\\n'))\n`
    },
  }
}
