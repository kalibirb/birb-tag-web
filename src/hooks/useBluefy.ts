import { useSyncExternalStore } from 'react'
import { isIOS } from '../lib/platform.ts'

/**
 * On an iPhone or iPad only Bluefy can connect (lib/platform.ts): whether
 * this is one, and the Bluefy pop-up's shared open state.
 */

/** Dev builds: ?ios=1 shows a computer the iPhone's way. The literal
 *  import.meta.env test leaves it out of a release build. */
const FORCE_IOS = import.meta.env.DEV && typeof location !== 'undefined'
  && new URLSearchParams(location.search).get('ios') === '1'

/** Query flags the link Bluefy is to open leaves out (lib/platform.ts bluefyLink). */
export const DEV_FLAGS: readonly string[] = import.meta.env.DEV ? ['ios'] : []

/** No Web Bluetooth here, so no tag can connect. */
export const noBluetooth = (): boolean => FORCE_IOS || (typeof navigator !== 'undefined' && !('bluetooth' in navigator))

/** An iPhone or iPad without Web Bluetooth (any browser but Bluefy): connecting means Bluefy. */
export const needsBluefy = (): boolean => noBluetooth() && (FORCE_IOS || isIOS())

/** An iPhone or iPad, Bluefy too. */
export const onIOS = (): boolean => FORCE_IOS || isIOS()

let open = false
const subs = new Set<() => void>()
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }
const setOpen = (v: boolean) => {
  if (open === v) return
  open = v
  for (const f of subs) f()
}
export const openBluefy = () => setOpen(true)
export const closeBluefy = () => setOpen(false)

export function useBluefyOpen(): boolean {
  return useSyncExternalStore(subscribe, () => open, () => false)
}

/** Closed once, it doesn't open by itself again this session. */
const CLOSED_KEY = 'birb.bluefyClosed'
export function bluefyClosedBefore(): boolean {
  try { return sessionStorage.getItem(CLOSED_KEY) === '1' } catch { return false }
}
export function rememberBluefyClosed(): void {
  try { sessionStorage.setItem(CLOSED_KEY, '1') } catch { /* private browsing, storage off: it may open again */ }
}
