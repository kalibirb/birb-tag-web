/**
 * Saving a file from the page: a save dialog where the browser has one (Chrome
 * and Edge on a computer), else a download. The dialog must be opened straight
 * from the click, so choosing where to save comes first and making the file second.
 */

interface SaveHandle {
  name: string
  createWritable(): Promise<{ write(b: Blob): Promise<void>; close(): Promise<void> }>
}
type ShowSaveFilePicker = (o: {
  suggestedName?: string
  types?: { description: string; accept: Record<string, string[]> }[]
}) => Promise<SaveHandle>

/** Where a file will go: its name, and a way to write it (resolves to the name). */
export interface SaveTarget {
  name: string
  write: (blob: Blob) => Promise<string>
}

/** Resolves to null when the person cancels. Call it from the click, before any other await. */
export async function chooseSaveFile(suggestedName: string, kind: { description: string; mime: string; ext: string }): Promise<SaveTarget | null> {
  const picker = (window as unknown as { showSaveFilePicker?: ShowSaveFilePicker }).showSaveFilePicker
  if (typeof picker === 'function') {
    try {
      // Called on window: a detached call is an Illegal invocation.
      const h = await picker.call(window, { suggestedName, types: [{ description: kind.description, accept: { [kind.mime]: [kind.ext] } }] })
      return {
        name: h.name,
        write: async (blob) => {
          const w = await h.createWritable()
          await w.write(blob)
          await w.close()
          return h.name
        },
      }
    } catch (e) {
      const why = (e as DOMException).name
      if (why === 'AbortError') return null
      // Only "not allowed on this page" (a frame, a policy) falls back to a
      // download; anything else, e.g. a dialog already open, is a real error.
      if (why !== 'SecurityError') throw e
    }
  }
  return {
    name: suggestedName,
    write: async (blob) => { download(blob, suggestedName); return suggestedName },
  }
}

/**
 * Pass a file on: the save dialog where there is one, else the share sheet, or
 * a download. Chrome's canShare says yes to any file and share then refuses
 * most kinds, so the dialog comes first. `read` makes the text, or calls it off
 * with null. Resolves to the saved name, or null (shared or cancelled). Call it
 * from the click, before any other await.
 */
export async function passOnFile(name: string, kind: { description: string; mime: string; ext: string }, read: () => Promise<string | null>): Promise<string | null> {
  const dialog = typeof (window as unknown as { showSaveFilePicker?: ShowSaveFilePicker }).showSaveFilePicker === 'function'
  if (!dialog && navigator.canShare?.({ files: [new File([], name, { type: kind.mime })] })) {
    const text = await read()
    if (text === null) return null
    const file = new File([text], name, { type: kind.mime })
    try {
      await navigator.share({ files: [file] })
      return null
    } catch (e) {
      const why = (e as DOMException).name
      if (why === 'AbortError') return null
      // A browser may offer sharing and still refuse this kind of file: it's a download then.
      if (why !== 'NotAllowedError') throw e
    }
    download(file, name)
    return name
  }
  const target = await chooseSaveFile(name, kind)
  if (!target) return null
  const text = await read()
  return text === null ? null : target.write(new Blob([text], { type: kind.mime }))
}

export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Revoking at once can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
