import { lazy, Suspense, useEffect, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { Sidebar } from '../components/layout/Sidebar';
import { TopBar } from '../components/layout/TopBar';
import { OfflineBanner } from '../components/layout/OfflineBanner';
import { on } from '../data/events';
import { AIChat } from '../components/AIChat';
import { ErrorBoundary } from '../components/shared/ErrorBoundary';
import { PageLoader } from '../components/shared/PageLoader';
import { CrashFallback } from '../components/shared/CrashFallback';
import { CommandPalette } from '../components/layout/CommandPalette';
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts';
import type { CaptureKind } from '../components/QuickCapture';
import { isChunkLoadError } from '../utils/chunkErrors';
import { ONBOARDING_PATH } from './nav';
import { AppRoutes } from './routes';
import { useRouteMeta } from './useRouteMeta';

// The two dialogs load the first time they are opened (design forms, Tabs and the key map stay out of the first load).
const QuickCapture = lazy(() => import('../components/QuickCapture').then((m) => ({ default: m.QuickCapture })));
const ShortcutModal = lazy(() => import('../components/ShortcutModal').then((m) => ({ default: m.ShortcutModal })));
// Background helpers nothing paints on first load: the install prompt and the reminder clock load right after it.
const InstallBanner = lazy(() => import('../components/InstallBanner').then((m) => ({ default: m.InstallBanner })));
const CalendarRuntime = lazy(() => import('../deeptutor/calendar/reminders/CalendarRuntime').then((m) => ({ default: m.CalendarRuntime })));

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

/** Sidebar, top bar, page column and the global overlays (palette, quick capture, shortcut help). */
export function AppShell() {
  const [shortcutOpen, setShortcutOpen] = useState(false);
  const [capture, setCapture] = useState<{ open: boolean; kind?: CaptureKind }>({ open: false });
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const announcement = useRouteMeta();
  // First-run enrolment is one focused page: no sidebar, top bar or floating chrome (CR-H1-2).
  const bare = pathname === ONBOARDING_PATH;

  // Keys, the top bar, the palette and the menus all reach these overlays through the typed event bus.
  useKeyboardShortcuts();
  useEffect(() => on('shell:shortcuts', () => setShortcutOpen(true)), []);
  useEffect(() => on('shell:capture', (d) => setCapture({ open: true, kind: d?.kind })), []);

  return (
    <div className={bare ? 'app-shell is-bare' : 'app-shell'}>
      <a className="skip-link" href="#main-content">Skip to content</a>
      {!bare && <Sidebar />}
      <div className="shell-col">
        {!bare && <TopBar />}
        {!bare && <OfflineBanner />}
        <main id="main-content" tabIndex={-1} className="main-content shell-main">
          <ErrorBoundary resetKey={`${pathname}?${params.get('tab') ?? ''}`} fallback={routeCrashFallback}>
            <Suspense fallback={<PageLoader />}>
              <AppRoutes />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
      <div role="status" aria-live="polite" className="ds-sr-only" data-testid="route-announcer">{announcement}</div>
      {!bare && <AIChat />}
      {!bare && <CommandPalette />}
      <Suspense fallback={null}>
        {capture.open && <QuickCapture open kind={capture.kind} onClose={() => setCapture({ open: false })} />}
        {shortcutOpen && <ShortcutModal open onClose={() => setShortcutOpen(false)} />}
        {!bare && <InstallBanner />}
        <CalendarRuntime />
      </Suspense>
    </div>
  );
}
