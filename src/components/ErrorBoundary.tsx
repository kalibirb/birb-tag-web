import { Component, type ReactNode } from 'react'
import { faRotateLeft, faRotateRight, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { Button, Card, Hint } from './ui.tsx'
import { isChunkError, retryChunks } from './lazyRetry.ts'

/** The file a chunk error names, without lazyRetry's ?retry=N; null if none (Safari). */
const chunkFile = (e: Error) => /https?:\/\/[^\s'"?#]+\.js/.exec(e.message)?.[0] ?? null

/**
 * Keeps a failure inside one pane: without it React unmounts the whole page,
 * which also drops the Bluetooth link. "Start again" remounts the pane fresh,
 * fetching a failed chunk again (lazyRetry.ts). A chunk that didn't load
 * offers Reload too; once Try again failed on the same file, Reload only, as
 * the browser keeps that import failed until then. `root`: the last stop
 * around the whole app (main.tsx), with Reload only.
 */
export class ErrorBoundary extends Component<{ name: string; root?: boolean; children: ReactNode },
  { error: Error | null; key: number; retried: string | null }> {
  state = { error: null as Error | null, key: 0, retried: null as string | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error) {
    console.error(`${this.props.name} failed:`, error)
  }

  render() {
    const { error, key, retried } = this.state
    if (!error) return <div key={key}>{this.props.children}</div>
    const chunk = isChunkError(error)
    const file = chunk ? chunkFile(error) : null
    const stuck = !!file && file === retried
    const reload = <Button variant={chunk || this.props.root ? 'primary' : 'soft'} icon={faRotateRight} onClick={() => location.reload()}>Reload</Button>
    const card = (
      <Card eyebrow={this.props.name} title={chunk ? "Couldn't load this part" : 'Something went wrong here'} icon={faTriangleExclamation} tone="alert">
        <Hint tone="err" className="-mt-2 mb-4 break-words">
          {stuck ? 'Reload to finish loading.' : chunk ? 'Check the connection.' : error.message || String(error)}
        </Hint>
        <div className="flex flex-wrap gap-2">
          {!this.props.root && !stuck && (
            <Button icon={faRotateLeft} onClick={() => { retryChunks(); this.setState((s) => ({ error: null, key: s.key + 1, retried: file })) }}>
              {chunk ? 'Try again' : 'Start again'}
            </Button>
          )}
          {(chunk || this.props.root) && reload}
        </div>
      </Card>
    )
    return this.props.root ? <main className="mx-auto max-w-md px-4 py-10">{card}</main> : card
  }
}
