import { Suspense, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { Sidebar } from '../components/layout/Sidebar';
import { AIChat } from '../components/AIChat';
import { ErrorBoundary } from '../components/shared/ErrorBoundary';
import { PageLoader } from '../components/shared/PageLoader';
import { CrashFallback } from '../components/shared/CrashFallback';
import { CommandPalette } from '../components/kb/CommandPalette';
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts';
import { ShortcutModal } from '../components/ShortcutModal';
import { QuickCapture } from '../components/QuickCapture';
import { InstallBanner } from '../components/InstallBanner';
import { CalendarRuntime } from '../deeptutor/calendar/reminders/CalendarRuntime';
import { isChunkLoadError } from '../utils/chunkErrors';
import { AppRoutes } from './routes';
import { useRouteMeta } from './useRouteMeta';

// Route-level crash fallback: catches a lazy chunk failing to load or a page render error.
// React.lazy caches a rejected import, so Retry reloads for chunk failures and resets otherwise.
const routeCrashFallback = (error: Error, reset: () => void) => (
  <div className="page-section" data-testid="route-error-boundary">
    <CrashFallback
      title="This page failed to render."
      error={error}
      onRetry={() => (isChunkLoadError(error) ? window.location.reload() : reset())}
    />
  </div>
);

/** Sidebar + main + global overlays. The sidebar/top bar redesign is C2; C1 keeps the old chrome. */
export function AppShell() {
  const [shortcutOpen, setShortcutOpen] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const announcement = useRouteMeta();

  // Global keyboard shortcuts: g+letter navigation, Ctrl+K AI chat, Ctrl+Shift+A quick capture, `?` help.
  useKeyboardShortcuts({
    onShortcutHelp: () => setShortcutOpen(true),
    onQuickCapture: () => setCaptureOpen(true),
  });

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">Skip to content</a>
      <Sidebar />
      <main id="main-content" tabIndex={-1} className="main-content">
        <ErrorBoundary resetKey={`${pathname}?${params.get('tab') ?? ''}`} fallback={routeCrashFallback}>
          <Suspense fallback={<PageLoader />}>
            <AppRoutes />
          </Suspense>
        </ErrorBoundary>
      </main>
      <div role="status" aria-live="polite" className="ds-sr-only" data-testid="route-announcer">{announcement}</div>
      <AIChat />
      <CommandPalette />
      <QuickCapture open={captureOpen} onOpenChange={setCaptureOpen} />
      <ShortcutModal open={shortcutOpen} onClose={() => setShortcutOpen(false)} />
      <InstallBanner />
      <CalendarRuntime />
    </div>
  );
}
