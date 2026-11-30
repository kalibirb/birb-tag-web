import { useCallback } from 'react'
import { usePref } from './usePref.ts'

/** Off for now: false hides the tip bubbles, the editor's Show tips button
 *  and the Tips card in Tools. */
export const TIPS_ENABLED: boolean = false

/** Shared by the tip's × (components/Tips.tsx) and the switch in Tools. */
export const TIPS_PREF = 'birb.tips'

/** On until turned off, and never while TIPS_ENABLED is false. */
export function useTips(): [boolean, (on: boolean) => void] {
  const [v, setV] = usePref<'on' | 'off'>(TIPS_PREF, 'on')
  const set = useCallback((on: boolean) => setV(on ? 'on' : 'off'), [setV])
  return [TIPS_ENABLED && v !== 'off', set]
}
