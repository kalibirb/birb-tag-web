/**
 * What this browser keeps per tag in localStorage (which way up it's mounted,
 * a choice of that not on the tag yet, and which screen it has), in one place
 * so a factory reset forgets all of it.
 *
 * Kept by the tag's chip id: the owner chooses the name and two tags may share
 * one, so a name can't say whose data it is. The id comes from INFO rev 6, a
 * default name, or what this browser remembered for the tag's address. A name
 * is used only while no id can be known; what was kept under one moves to the
 * id once it is (adoptTagData).
 */
import { legacyTagName, tagIdFrom, tagNameFor } from './bootscreen.ts'
import { nameMemos } from './transport.ts'

/** Which way up a tag is mounted, by name: older pages' key, and the fallback
 *  for a tag with no id. */
export const orientKey = (name: string) => `birb.orient.${name}`
/** A choice of orientation not on the tag yet, by name. */
export const unsavedKey = (name: string) => `${orientKey(name)}.unsaved`
/** The same two by chip id. A name can't contain a '.', so these never meet a
 *  name's keys. */
export const orientIdKey = (chipId: string) => `birb.orient.id.${chipId}`
export const unsavedIdKey = (chipId: string) => `${orientIdKey(chipId)}.unsaved`
/** Which screen it has (panel.ts PanelKey, and '!' after it when it takes red
 *  and yellow swapped), by name and by chip id, so the editor is the tag's
 *  size before its INFO is in. */
export const panelKey = (name: string) => `birb.panel.${name}`
export const panelIdKey = (chipId: string) => `birb.panel.id.${chipId}`

/** What is kept per tag: which way up, a choice not on the tag yet, and its screen. */
export type TagDatum = 'orient' | 'unsaved' | 'panel'
const KINDS: TagDatum[] = ['orient', 'unsaved', 'panel']
const byName = (name: string, k: TagDatum) => (k === 'orient' ? orientKey(name) : k === 'unsaved' ? unsavedKey(name) : panelKey(name))
const byId = (chipId: string, k: TagDatum) => (k === 'orient' ? orientIdKey(chipId) : k === 'unsaved' ? unsavedIdKey(chipId) : panelIdKey(chipId))

/** A tag, as far as this page knows it: its name, and its chip id if known. */
export interface TagRef { name: string | null; chipId?: string | null }

/** The id a tag's data is kept under: its chip id, or the one its default
 *  name carries (the tag keeps BirBTag…, OD + six hex digits and six hex
 *  digits alone for itself, so no chosen name looks like one). */
export const tagKeyId = (t: TagRef): string | null => t.chipId ?? tagIdFrom(t.name)

/** Where one thing kept for this tag lives: by its id when that can be known,
 *  else by its name; null for a tag with neither. */
export function tagDataKey(t: TagRef, k: TagDatum): string | null {
  const id = tagKeyId(t)
  return id ? byId(id, k) : t.name ? byName(t.name, k) : null
}

export function readTagData(t: TagRef, k: TagDatum): string | null {
  const key = tagDataKey(t, k)
  if (!key) return null
  try { return localStorage.getItem(key) } catch { return null }
}

/** Keep `v` for this tag, or forget it (null). */
export function writeTagData(t: TagRef, k: TagDatum, v: string | null): void {
  const key = tagDataKey(t, k)
  if (!key) return
  try {
    if (v === null) localStorage.removeItem(key)
    else localStorage.setItem(key, v)
  } catch { /* private window, blocked storage */ }
}

/** The names a tag's data may have been kept under: the name given, its
 *  default BirBTag + id (from `chipId`, or from the name itself when it is a
 *  default one) and its legacy OD + id name. */
export function tagDataNames(name: string | null, chipId?: string | null): string[] {
  const out = new Set<string>()
  const add = (n: string | null) => {
    if (!n) return
    out.add(n)
    const old = legacyTagName(n)
    if (old) out.add(old)
  }
  add(name)
  const id = chipId ?? tagIdFrom(name)
  if (id) add(tagNameFor(id))
  return [...out]
}

/**
 * The tag's chip id is known: what was kept for it by name moves to the id.
 * From its default names, which only it can have, and from `names` when every
 * tag this browser has met by that name is this one. A name another tag has
 * had too is dropped rather than guessed: nothing kept for one tag is ever
 * written to another. What the id already holds stays, as the newest.
 */
export function adoptTagData(chipId: string, names: (string | null | undefined)[]): void {
  const own = tagDataNames(null, chipId)
  const chosen = [...new Set(names)].filter((n): n is string => !!n && !own.includes(n) && !tagIdFrom(n))
  const met = nameMemos()
  const onlyThis = (n: string) => met.every((m) => m.name !== n || m.chipId === chipId)
  // The name it goes by now first: its data is the newest kept by name.
  const sources = [...chosen.filter(onlyThis), ...own]
  for (const k of KINDS) {
    try {
      const dest = byId(chipId, k)
      let v = localStorage.getItem(dest)
      for (const n of sources) v ??= localStorage.getItem(byName(n, k))
      if (v !== null) localStorage.setItem(dest, v)
      for (const n of [...chosen, ...own]) localStorage.removeItem(byName(n, k))
    } catch { /* private window, blocked storage */ }
  }
}

/** Forget everything kept for this tag: by its chip id, and under its current
 *  name, its default name and its legacy OD name. */
export function forgetTagData(name: string | null, chipId?: string | null): void {
  const ids = new Set([chipId ?? null, tagIdFrom(name)].filter((i): i is string => !!i))
  const keys = [
    ...[...ids].flatMap((id) => KINDS.map((k) => byId(id, k))),
    ...tagDataNames(name, chipId).flatMap((n) => KINDS.map((k) => byName(n, k))),
  ]
  for (const key of keys) {
    try { localStorage.removeItem(key) } catch { /* private window, blocked storage */ }
  }
}
