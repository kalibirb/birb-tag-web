import { useCallback, useSyncExternalStore } from 'react'

/** Below Tailwind's lg (64rem): a phone or a narrow window, where the editor is one column. Its
 *  exact opposite (as Tailwind writes max-lg), so the two agree at any width and font size. */
export const NARROW = 'not all and (min-width: 64rem)'

/** Whether a CSS media query matches, kept up to date. False where there is no matchMedia. */
export function useMedia(query: string): boolean {
  const subscribe = useCallback((changed: () => void) => {
    if (typeof matchMedia !== 'function') return () => {}
    const m = matchMedia(query)
    m.addEventListener('change', changed)
    return () => m.removeEventListener('change', changed)
  }, [query])
  return useSyncExternalStore(subscribe, () => typeof matchMedia === 'function' && matchMedia(query).matches, () => false)
}
