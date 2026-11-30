/** Small helpers the sim panel's parts share (SimPanel, SimAdvanced, SimFull). */
import { useEffect, useState } from 'react'

export const pad2 = (n: number) => String(n).padStart(2, '0')
export const fmtWait = (ms: number) => { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${pad2(s % 60)}` }

/** A wait of minutes or days, in words: "23 h 59 min", "4:05". */
export const fmtLong = (ms: number) => {
  const m = Math.ceil(ms / 60_000)
  return m < 60 ? fmtWait(ms) : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`
}

/** Wall time, refreshed on an interval: the tag's clock runs without telling anyone. */
export function useNow(ms: number): number {
  const [t, setT] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setT(Date.now()), ms)
    return () => clearInterval(id)
  }, [ms])
  return t
}

/** A part of the panel: what it shows of the tag, and a line to say under it. */
export interface PartProps {
  part: string
  tag: import('./tag.ts').SimTag
  v: import('./tag.ts').SimView
  say: (msg: string | null) => void
}
