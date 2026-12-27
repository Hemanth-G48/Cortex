import type { ContextType, ReactElement } from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ProfileContext from '../context/ProfileContext';
import { Page } from '../app/Page';
import { HUB_BY_ID } from '../app/routeMeta';

export interface RenderInHubOptions {
  /** Hub id from app/nav.ts, e.g. `habits`. */
  hub: string;
  /** Tab id; omitted for a hub root. */
  tab?: string;
  view?: string;
  /** Profile `is_admin` (default false). */
  admin?: boolean;
  /** Extra query string, e.g. `q=foo`. */
  query?: string;
}

/**
 * Render header-less tab content the way a hub does: inside `Page` (so `usePageActions` has a header
 * to fill), at the tab's URL, with a profile. A migrated tab loses its own `PageHeader`; its test
 * renders it with this helper instead of rendering a whole page.
 */
export function renderInHub(ui: ReactElement, { hub, tab, view, admin = false, query }: RenderInHubOptions) {
  const h = HUB_BY_ID[hub];
  if (!h) throw new Error(`Unknown hub "${hub}"`);
  const params = new URLSearchParams(query ?? '');
  if (tab) params.set('tab', tab);
  if (view) params.set('view', view);
  const qs = params.toString();
  const profile = { profile: { id: 1, is_admin: admin }, loading: false, refresh: async () => {} } as unknown as ContextType<typeof ProfileContext>;
  return render(
    <ProfileContext.Provider value={profile}>
      <MemoryRouter initialEntries={[`${h.path}${qs ? `?${qs}` : ''}`]}>
        <Page title={h.label}>{ui}</Page>
      </MemoryRouter>
    </ProfileContext.Provider>,
  );
}
