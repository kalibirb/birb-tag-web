/** Run a tag action with toast feedback. `fn` may resolve to a message, shown
 *  in place of `label`; a throw shows the error, or goes to `opts.onError`. */
export type Run = (label: string, fn: () => Promise<string | void>, opts?: RunOpts) => Promise<void>
export interface RunOpts { onError?: (text: string) => void }
export type Say = (kind: 'ok' | 'err', text: string) => void
export type Tab = 'create' | 'slots' | 'met' | 'tag' | 'templates' | 'settings'

/** Which way up, as it stands with the tag:
 *  saved     the tag keeps this one
 *  default   the tag keeps none yet: rot 0, the screen's own way up, and nothing written
 *  saving    being written now, or about to be (again)
 *  waiting   written once the tag allows it: `why`
 *  failed    the tries ran out; Try again
 *  browser   firmware that can't keep it: this browser only
 *  unknown   the tag hasn't said yet (no INFO) */
export type OrientSync =
  | { state: 'saved' | 'default' | 'saving' | 'browser' | 'unknown' }
  | { state: 'waiting'; why: 'locked' | 'pin' | 'busy' }
  | { state: 'failed'; error: string }
