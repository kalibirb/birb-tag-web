/**
 * Opting out of the event leaderboard (https://birbtag.com/leaderboard/): a
 * tag's owner emails its ID, and the tag stays off the board from then on,
 * with events or none yet.
 *
 * The ID is the tag's public Bluetooth address, most significant byte first
 * with colons (84:2E:14:0B:24:D7), as the beacon's CSV and the Pass log
 * (protocol.ts parseMetEntry) write it; MET_KEY holds it least significant
 * first. Only the Pass tab shows it, to the tag's connected owner; it never
 * goes in a file.
 *
 * Not in lib/leaderboard.ts: a module shared with the leaderboard's page would
 * become a chunk that page preloads (scripts/check-build.mjs refuses that).
 * Its page has the address in its HTML. No DOM here: Node runs the tests.
 */

/** Where an owner asks for a tag to come off the board. */
export const OPT_OUT_EMAIL = 'tag@birbtag.com'
export const OPT_OUT_SUBJECT = 'Leaderboard opt-out'

/** MET_KEY's six address bytes (least significant first) as the tag's ID. */
export function tagIdText(addr: Uint8Array): string {
  if (addr.length !== 6) throw new Error('an address is 6 bytes')
  return Array.from(addr).reverse().map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(':')
}

/** The opt-out email as a mailto: link, its subject and body encoded (line
 *  breaks as CRLF, RFC 6068); the tag's name too when it has one. */
export function optOutMailto(id: string, name: string | null): string {
  const body = ['Please take my tag off the leaderboard.', '', `Tag ID: ${id}`, ...(name ? [`Name: ${name}`] : [])].join('\r\n')
  return `mailto:${OPT_OUT_EMAIL}?subject=${encodeURIComponent(OPT_OUT_SUBJECT)}&body=${encodeURIComponent(body)}`
}
