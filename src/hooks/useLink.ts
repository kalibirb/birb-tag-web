import { useEffect, useState } from 'react'
import { link, type LinkState } from '../lib/transport.ts'

/** Transport state in React. The BluetoothDevice itself stays out of React
 *  state: it is not serialisable and must survive re-renders. */
export function useLink(): LinkState {
  const [s, setS] = useState<LinkState>(() => link.getState())
  useEffect(() => link.subscribe(setS), [])
  return s
}

/** Seconds this link has been open, for the header's pill (the tag's limits:
 *  App.tsx SESSION_CAP_S / SESSION_CEILING_S). */
export function useSessionSeconds(active: boolean): number {
  const [n, setN] = useState(0)
  useEffect(() => {
    if (!active) { setN(0); return }
    const id = setInterval(() => setN(Math.floor(link.sessionElapsedMs / 1000)), 500)
    return () => clearInterval(id)
  }, [active])
  return n
}
