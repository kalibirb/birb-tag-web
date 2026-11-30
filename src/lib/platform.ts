/**
 * Which device the page is on, where it matters: an iPhone or iPad has no
 * Web Bluetooth in Safari, and every other browser there is Safari
 * underneath, so only a stand-in app like Bluefy can connect -- and its
 * chooser can't take a manufacturerData filter (transport.ts mfrFilters).
 */

/** What isIOS() reads from navigator; the tests pass their own. */
export interface NavLike { userAgent?: string; platform?: string; maxTouchPoints?: number }

/** An iPhone, iPad or iPod: by the user agent, or a "Mac" with a touch
 *  screen -- an iPad asking for the desktop site (iPadOS's default), which
 *  calls itself a Mac. A Mac has no touch screen (maxTouchPoints 0). */
export function isIOS(nav: NavLike | undefined = globalThis.navigator): boolean {
  if (!nav) return false
  return /iP(hone|ad|od)/.test(nav.userAgent ?? '')
    || (nav.platform === 'MacIntel' && (nav.maxTouchPoints ?? 0) > 1)
}

/** What to call it: an iPad's desktop-site "Mac" is an iPad too. */
export function iosDevice(nav: NavLike | undefined = globalThis.navigator): 'iPhone' | 'iPad' | null {
  if (!nav || !isIOS(nav)) return null
  return /iP(hone|od)/.test(nav.userAgent ?? '') ? 'iPhone' : 'iPad'
}

/** Bluefy, the free browser with Web Bluetooth on an iPhone or iPad. */
export const BLUEFY_APP_STORE = 'https://apps.apple.com/app/id1492822055'

/** The link to open in Bluefy: this page's address, its #tag included, so a
 *  visitor from a tag's QR code or NFC lands on that tag there too. `drop`:
 *  query flags to leave out (a dev build's ?ios, which would only show the
 *  Bluefy popup again). */
export function bluefyLink(href: string, drop: readonly string[] = []): string {
  let u: URL
  try { u = new URL(href) } catch { return href }
  for (const k of drop) if (u.searchParams.has(k)) u.searchParams.delete(k)
  if (u.hash === '') u.hash = ''          // a bare '#' names nothing: drop it
  return u.href
}
