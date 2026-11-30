/**
 * The tag a tag's link names. Its QR code and NFC boot link open
 * https://birbtag.com/#<name> (https://birb.best/tag/#<name> on older
 * firmware, read here too): its default name (BirBTag + the six hex digits of
 * its chip id) or a name its owner chose.
 */
import { tagIdFrom, tagNameFor } from './bootscreen.ts'
import { TAG_NAME_RE, isReservedTagName } from './protocol.ts'

export interface TagLink {
  /** The name to look for in the chooser. */
  name: string
  /** The six-hex id, for a default name (BirBTag0B24D7, OD0B24D7 or the id
   *  alone); null for a name the owner chose, which doesn't carry it. */
  id: string | null
}

/** A whole link, either address (www. too): its '#' part. */
const LINK_RE = /^https?:\/\/(?:www\.)?(?:birbtag\.com|birb\.best\/tag)\/?(?:index\.html)?(#.*)$/i

/** The tag in a link's '#' part ("#BirBTag0B24D7", "#Kitchen") or a whole
 *  link, or null when it names none a tag could have. */
export function tagLinkFrom(hash: string | null | undefined): TagLink | null {
  let s = (hash ?? '').trim()
  if (/^https?:/i.test(s)) {
    const m = LINK_RE.exec(s)
    if (!m) return null
    s = m[1]
  }
  s = s.replace(/^#/, '')
  try { s = decodeURIComponent(s) } catch { return null }
  const id = tagIdFrom(s)
  if (id) return { name: tagNameFor(id), id }
  // A chosen name is checked as the tag checks it; OTA, BirBTag… and the
  // other names the tag keeps for itself can't be one.
  if (!TAG_NAME_RE.test(s) || isReservedTagName(s)) return null
  return { name: s, id: null }
}
