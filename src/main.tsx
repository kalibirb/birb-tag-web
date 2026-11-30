import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { config as faConfig } from '@fortawesome/fontawesome-svg-core'
import './styles.ts'
import App from './App.tsx'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'
import { startServiceWorker } from './lib/swclient.ts'

/* index.css imports Font Awesome's stylesheet into a cascade layer; stop the
 * library injecting a second, unlayered copy at runtime. */
faConfig.autoAddCss = false

/* The last stop: a failure no pane caught (the front page, the header) shows
 * Reload rather than an empty page. */
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary name="BirB Tag" root>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)

/* The service worker, for instant repeat loads and offline use. A simulator
 * build has none (tools/sw-build.ts swOff). */
if (import.meta.env.PROD) startServiceWorker(import.meta.env.VITE_BIRB_SW === 'off' || import.meta.env.VITE_BIRB_SIM === '1')
