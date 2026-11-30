import { createElement, lazy, type ComponentType, type LazyExoticComponent } from 'react'

/**
 * A chunk's import(), shared; a failure is forgotten so the next call tries
 * again. Chrome and Firefox keep a failed import() for good, so a retry asks
 * for the failed file under a query of its own: a new module to the browser,
 * the same file to the server.
 */
export function chunk<T>(load: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | null = null
  let failed: string | null = null
  let tries = 0
  return () => {
    p ??= (failed ? import(/* @vite-ignore */ `${failed}?retry=${++tries}`) as Promise<T> : load()).catch((e: unknown) => {
      p = null
      failed ??= failedUrl(e)
      throw e
    })
    return p
  }
}

/** The file a failed import() names (Chrome, Firefox), if it's this site's. */
function failedUrl(e: unknown): string | null {
  const m = /(https?:\/\/[^\s'"]+\.js)\b/.exec(e instanceof Error ? e.message : '')
  try { return m && new URL(m[1]).origin === location.origin ? m[1] : null } catch { return null }
}

/** How to start afresh each lazy component whose chunk failed. */
const failed = new Set<() => void>()

/**
 * lazy() that can try again: React keeps a failed lazy() for good. It stays
 * failed, so the error reaches its boundary, until retryChunks(). `load` goes
 * through chunk().
 */
export function lazyRetry<P extends object>(load: () => Promise<{ default: ComponentType<P> }>): ComponentType<P> {
  let current: LazyExoticComponent<ComponentType<P>>
  const make = () => lazy(() => load().catch((e: unknown) => {
    failed.add(renew)
    throw e
  }))
  const renew = () => { current = make() }
  current = make()
  return function Retrying(props: P) {
    return createElement(current as ComponentType<P>, props)
  }
}

/** Every lazy() whose chunk failed fetches it again when next rendered. */
export function retryChunks() {
  for (const renew of failed) renew()
  failed.clear()
}

/** A chunk that didn't load (offline, or an old release's file gone), as
 *  Chrome, Firefox, Safari and Vite's CSS preload word it. */
export function isChunkError(e: unknown): boolean {
  const m = e instanceof Error ? `${e.name} ${e.message}` : String(e)
  return /dynamically imported module|module script failed|preload CSS|ChunkLoadError|Loading chunk/i.test(m)
}
