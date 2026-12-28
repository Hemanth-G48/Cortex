import { Suspense } from 'react';
import { useSearchParams } from 'react-router-dom';
import { EmptyState, ErrorState, LoadingState, TabPanel, Tabs } from '../design/ui';
import { PageLoader } from '../components/shared/PageLoader';
import { ErrorBoundary } from '../components/shared/ErrorBoundary';
import { CrashFallback } from '../components/shared/CrashFallback';
import { useProfile } from '../hooks/useProfile';
import { Page } from './Page';
import { HUB_BY_ID } from './routeMeta';
import type { Panel } from './hubPanels';

export function Hub({ id, panels }: { id: string; panels: Panel[] }) {
  const hub = HUB_BY_ID[id];
  const { profile, loading, error, refresh } = useProfile();
  const [params, setParams] = useSearchParams();

  if (!hub) throw new Error(`Unknown hub "${id}" (add it to app/nav.ts)`);

  // A hub without tabs renders its single panel; a tabbed hub renders the tabs that have a panel.
  const visible = hub.tabs.filter((t) => !t.planned && panels.some((p) => p.id === t.id));
  const requested = params.get('tab');
  const adminBlocked = !!requested && hub.tabs.find((t) => t.id === requested)?.adminOnly && !profile?.is_admin;
  const tab = visible.find((t) => t.id === requested && (!t.adminOnly || profile?.is_admin)) ?? visible.find((t) => !t.adminOnly) ?? visible[0];
  const panel = hub.tabs.length === 0 ? panels[0] : panels.find((p) => p.id === tab?.id);
  if (!panel) throw new Error(`Hub "${id}" has no panel for its default tab`);

  const view = params.get('view');
  const Content = (view && panel.ViewComponents[view]) || panel.Component;
  // Section boundary: a crash in one tab leaves the hub header and tab strip usable.
  const body = (
    <ErrorBoundary
      resetKey={`${id}:${tab?.id ?? 'main'}:${view ?? ''}`}
      fallback={(error, reset) => (
        <div className="page-section" data-testid="hub-panel-error-boundary">
          <CrashFallback title="This section failed to render." error={error} onRetry={reset} />
        </div>
      )}
    >
      <Suspense fallback={<PageLoader />}>
        {panel.wrap ? panel.wrap(<Content />) : <Content />}
      </Suspense>
    </ErrorBoundary>
  );

  if (hub.tabs.length === 0) {
    return panel.legacy ? body : <Page title={hub.label}>{body}</Page>;
  }

  if (adminBlocked) {
    if (loading) return <Page title={hub.label}><LoadingState /></Page>;
    // 403/404 means the profile says this is not the owner account: keep the empty state.
    // Any other failure (5xx, network) cannot prove admin access, so show the error + Retry.
    const unavailable = error && (error.status === 403 || error.status === 404);
    return (
      <Page title={hub.label}>
        {error && !unavailable ? (
          <ErrorState
            title="Couldn't check admin access"
            message={error.userMessage}
            onRetry={() => void refresh()}
            retrying={loading}
          />
        ) : (
          <EmptyState title="Not available" description="This section is only available to the owner account." />
        )}
      </Page>
    );
  }

  const items = visible.filter((t) => !t.adminOnly || profile?.is_admin).map((t) => ({ id: t.id, label: t.label }));
  const strip = (
    <Tabs items={items} value={tab.id} onChange={(next) => setParams({ tab: next })} label={`${hub.label} sections`} className="app-hub-tabs">
      <TabPanel id={tab.id} className={`app-hub-panel${panel.legacy ? ' is-legacy' : ''}`}>{body}</TabPanel>
    </Tabs>
  );
  return <Page title={hub.label} legacy={panel.legacy}>{strip}</Page>;
}
