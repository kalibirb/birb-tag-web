import { useCallback, useSyncExternalStore } from 'react'

/* One shared value per key: every component using the same preference sees a
 * change at once. */
const values = new Map<string, string | null>()
const listeners = new Map<string, Set<() => void>>()

function read(key: string): string | null {
  if (!values.has(key)) {
    let v: string | null = null
    try { v = localStorage.getItem(key) } catch { /* private window, blocked storage */ }
    values.set(key, v)
  }
  return values.get(key) ?? null
}

/** A localStorage-backed preference. Storage can throw (private windows,
 *  blocked site data), so every access is guarded and falls back to the default. */
export function usePref<T extends string>(key: string, fallback: T): [T, (v: T) => void] {
  const subscribe = useCallback((fn: () => void) => {
    let set = listeners.get(key)
    if (!set) { set = new Set(); listeners.set(key, set) }
    set.add(fn)
    return () => { set!.delete(fn) }
  }, [key])
  const v = useSyncExternalStore(subscribe, () => read(key))
  const setV = useCallback((next: T) => {
    values.set(key, next)
    try { localStorage.setItem(key, next) } catch { /* ignore */ }
    listeners.get(key)?.forEach((fn) => fn())
  }, [key])
  return [(v as T | null) ?? fallback, setV]
}

export function readPref(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}
