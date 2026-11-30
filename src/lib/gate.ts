/**
 * The page's PIN gate, as one pure function of the link's state: nothing read
 * from the tag shows, and nothing is sent to it, until its owner's PIN is in.
 */
import type { LinkState } from './transport.ts'

/** The reconnect bar's mode (components/Reconnect.tsx ReconnectMode). */
export type GateBar = 'trying' | 'pin' | 'down'

export interface GateInput {
  /** The page is unlocking the tag it just picked again from the chooser, as
   *  a reconnect would: its locked moment is not a request for the PIN. */
  unlocking: boolean
  /** A firmware update's dialog is open: the update unlocks the tag itself. */
  updating: boolean
  /** The tag whose PIN was wanted, as this function last returned it (App
   *  keeps it in state): the gate sticks while the link is down again. */
  gatedTag: string | null
}

export interface Gate {
  /** A link is up (ready or busy). */
  connected: boolean
  /** Up and unlocked on the owner's own PIN. */
  owner: boolean
  /** The work tag's link is up but locked, and nothing is about to unlock it. */
  pinWanted: boolean
  /** What to keep as `gatedTag` for the next call. */
  gatedTag: string | null
  /** The work tag wants its PIN typed: its slots, readings and settings stay
   *  hidden, and its buttons don't reconnect by themselves. */
  gated: boolean
  /** A button that talks to the tag can be used: the owner's link is up, or
   *  it dropped and the action brings it back first. */
  canAct: boolean
  /** The tabs show (the owner, or the work tag while its link is down). */
  app: boolean
  /** The tag's own panes (Slots, Tag Settings) show, rather than "needs its PIN". */
  tagPanes: boolean
  /** The reconnect bar, while there is a work tag and no owner's link. */
  bar: GateBar | null
  /** Which PIN card shows: before any work with a tag, or when it's gated. */
  pinCard: 'unlock' | 'newPin' | null
}

export function linkGate(st: Pick<LinkState, 'phase' | 'unlocked' | 'mustChangePin' | 'tag' | 'reconnecting'>,
                         { unlocking, updating, gatedTag }: GateInput): Gate {
  const connected = st.phase === 'ready' || st.phase === 'busy'
  const owner = connected && st.unlocked && !st.mustChangePin
  const session = st.tag
  const sessionId = session?.id ?? null
  const pinWanted = !!session && connected && !owner && !st.reconnecting && !unlocking && !updating
  // Cleared by the owner's PIN, set when it's wanted, kept otherwise: a drop
  // after the PIN was wanted doesn't show the tag's data again.
  const next = owner ? null : pinWanted ? sessionId : gatedTag
  const gated = !!session && (pinWanted || next === sessionId)
  const locked = connected && !st.unlocked
  const newPin = connected && st.unlocked && st.mustChangePin
  return {
    connected,
    owner,
    pinWanted,
    gatedTag: next,
    gated,
    canAct: owner || (!!session && !gated),
    app: owner || !!session,
    tagPanes: !!session && !gated,
    bar: !session || owner ? null
      : st.reconnecting || unlocking || st.phase === 'connecting' ? 'trying'
        : gated && connected ? 'pin' : 'down',
    pinCard: !session || gated ? (locked ? 'unlock' : newPin ? 'newPin' : null) : null,
  }
}
