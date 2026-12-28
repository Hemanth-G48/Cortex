import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './app/App'
import { ToastProvider } from './components/shared/Toast'
import { ConfirmProvider } from './design/ui/ConfirmProvider'
import { initTheme } from './design/theme'

initTheme()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      <ConfirmProvider>
        <App />
      </ConfirmProvider>
    </ToastProvider>
  </StrictMode>,
)

// PWA (adapted from Shiori-v1): register the service worker in production for
// offline shell + asset caching. Skipped in dev so hot-reload is never cached.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* non-fatal — the app still works without a service worker */
    });
  });
}
