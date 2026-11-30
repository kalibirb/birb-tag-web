/**
 * When the "New version ready" prompt may show (lib/swclient.ts has the
 * service worker side). A reload drops the Bluetooth link and anything in
 * flight, so only when idle or already lost.
 */
import type { LinkPhase } from './transport.ts'

export interface ReloadGuard {
  phase: LinkPhase
  /** A transfer is running (LinkState.progress). */
  transferring: boolean
  /** The firmware update dialog is open. */
  updating: boolean
  /** A slot is repainting. */
  painting: boolean
}

export function reloadSafe(g: ReloadGuard): boolean {
  return (g.phase === 'idle' || g.phase === 'lost') && !g.transferring && !g.updating && !g.painting
}

export const showUpdatePrompt = (ready: boolean, dismissed: boolean, g: ReloadGuard) => ready && !dismissed && reloadSafe(g)
