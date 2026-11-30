/** How many steps Undo keeps. */
export const UNDO_STEPS = 40
/** Pictures kept only so Undo can bring them back: each is up to 16 MB decoded. */
export const UNDO_IMAGES = 4

/** The pictures UNDO_IMAGES counts: a template's placeholder is tiny, so it isn't counted. */
export const countedPictures = <B>(layers: readonly { bitmap: B; source: B; blank?: true }[]): B[] =>
  layers.flatMap((l) => (l.blank ? [] : [l.bitmap, l.source]))

/**
 * The oldest steps dropped until there are UNDO_STEPS, keeping no more than
 * UNDO_IMAGES pictures that `now` hasn't got. The newest step always stays:
 * it's what the next Undo goes back to. So does the last design that Clear or
 * a template put away (`replaced`), as Undo promised to bring it back; only
 * UNDO_STEPS drops it. Put-away designs with no pictures cost nothing and all stay.
 */
export function trimPast<E>(past: E[], now: E, picturesOf: (e: E) => readonly unknown[], replaced: (e: E) => boolean = () => false): E[] {
  const inNow = new Set(picturesOf(now))
  const steps = past.slice(-UNDO_STEPS)
  const kept = steps.findLast((e) => replaced(e) && picturesOf(e).some((b) => !inNow.has(b)))
  const free = new Set([...inNow, ...(kept ? picturesOf(kept) : [])])
  const extra = () => new Set(steps.flatMap(picturesOf).filter((b) => !free.has(b))).size
  for (let i = 0; i < steps.length - 1 && extra() > UNDO_IMAGES;) {
    if (steps[i] === kept || (replaced(steps[i]) && !picturesOf(steps[i]).length)) i++
    else steps.splice(i, 1)
  }
  return steps
}
