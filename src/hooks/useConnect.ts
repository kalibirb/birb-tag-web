import { useCallback, useState } from 'react'
import { link } from '../lib/transport.ts'
import type { TagLink } from '../lib/taglink.ts'

/**
 * Connecting from the front page: the tag a QR or NFC link named, or any tag.
 * `missed`: the linked tag's chooser was closed or found nothing (a tag asleep,
 * or a QR code from before a rename, which the browser can't match by the
 * name advertised now; the generic chooser can).
 */
export function useConnect(linked: TagLink | null) {
  const [missed, setMissed] = useState(false)
  /** Which kind of connect ran last: the linked tag's, or any tag's. */
  const [via, setVia] = useState<'linked' | 'any' | null>(null)
  const connectLinked = useCallback((t: TagLink) => {
    setMissed(false)
    setVia('linked')
    void link.pick({ name: t.name, id: t.id }).catch((e: unknown) => {
      const err = e as { name?: string; message?: string } | null
      if (err?.name === 'NotFoundError' && !/bootloader/.test(err.message ?? '')) setMissed(true)
    })
  }, [])
  const connectAny = useCallback(() => {
    setMissed(false)
    setVia('any')
    void link.pick().catch(() => { /* the page shows the link's error */ })
  }, [])
  /** The header's and the page's main button: the linked tag when there is one. */
  const connect = useCallback(() => (linked ? connectLinked(linked) : connectAny()), [linked, connectLinked, connectAny])
  return { missed, via, connect, connectLinked, connectAny }
}

export type Connect = ReturnType<typeof useConnect>
