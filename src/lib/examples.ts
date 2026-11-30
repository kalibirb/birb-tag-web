/**
 * The front page's example designs: public/examples/index.json, written by
 * `npm run examples` from exampleimages/*.birb. `tag` is the design in the
 * tag's four inks (what the page shows); `color` is it before conversion (not
 * loaded yet). Paths are relative to the app's own folder (Vite's base is './').
 */
export interface Example {
  name: string
  title: string
  orientation: 'portrait' | 'landscape'
  /** The tag picture's size (the display's), when the list says. */
  width: number | null
  height: number | null
  tag: string
  color: string
}

/** Only a file in examples/ is used: the list is ours, but a hand-edited one
 *  shouldn't be able to point the page anywhere else. */
const PATH = /^examples\/[A-Za-z0-9._-]+$/

/** The entries of an index.json that can be shown; anything else is left out. */
export function parseExamples(v: unknown): Example[] {
  if (!Array.isArray(v)) return []
  const out: Example[] = []
  for (const e of v as Record<string, unknown>[]) {
    if (!e || typeof e !== 'object' || typeof e.tag !== 'string' || !PATH.test(e.tag)) continue
    const size = (n: unknown) => (typeof n === 'number' && n > 0 && n < 10_000 ? n : null)
    const width = size(e.width), height = size(e.height)
    out.push({
      name: typeof e.name === 'string' ? e.name : e.tag,
      title: typeof e.title === 'string' ? e.title : '',
      orientation: e.orientation === 'landscape' || (width && height && width > height) ? 'landscape' : 'portrait',
      width, height,
      tag: e.tag,
      color: typeof e.color === 'string' && PATH.test(e.color) ? e.color : e.tag,
    })
  }
  return out
}

/** The list, or none when it can't be had (the page then shows the four inks). */
export async function loadExamples(signal?: AbortSignal): Promise<Example[]> {
  const r = await fetch('examples/index.json', { signal })
  if (!r.ok) return []
  return parseExamples(await r.json())
}

/** A name worth reading out: the files' own "Image1" isn't one. */
export const exampleLabel = (e: Example, i: number, n: number) =>
  e.title && !/^image\s*\d*$/i.test(e.title.trim()) ? `${e.title} (example ${i + 1} of ${n})` : `Example ${i + 1} of ${n}`
