import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ContextType } from 'react';
import ProfileContext from '../context/ProfileContext';
import { AppRoutes } from '../app/routes';
import { HUBS } from '../app/nav';

// Every hub tab renders at its URL while the tabs still point at the old pages (C1 stubs): the tab strip
// shows the right selection and a tabpanel mounts, even if the page behind it fails on a bare backend.
const profile = (admin: boolean) =>
  ({ profile: { id: 1, is_admin: admin }, loading: false, refresh: async () => {} }) as unknown as ContextType<typeof ProfileContext>;

const at = (url: string, admin = true) =>
  render(
    <ProfileContext.Provider value={profile(admin)}>
      <MemoryRouter initialEntries={[url]}><AppRoutes /></MemoryRouter>
    </ProfileContext.Provider>,
  );

describe('hubs render every tab', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })));
  });
  afterEach(() => vi.unstubAllGlobals());

  const tabbed = HUBS.filter((h) => h.tabs.length > 0);

  for (const hub of tabbed) {
    const tabs = hub.tabs.filter((t) => !t.planned);
    it.each(tabs.map((t) => [hub.label, t.id, t.label]))('%s › %s renders its tab', async (_h, tabId, label) => {
      at(`${hub.path}?tab=${tabId}`);
      const list = await screen.findByRole('tablist', { name: `${hub.label} sections` }, { timeout: 8000 });
      expect(within(list).getByRole('tab', { selected: true })).toHaveTextContent(label);
      expect(await screen.findByRole('tabpanel')).toBeInTheDocument();
    });
  }

  it('falls back to the first tab for an unknown ?tab=', async () => {
    at('/habits?tab=bogus');
    const list = await screen.findByRole('tablist');
    expect(within(list).getByRole('tab', { selected: true })).toHaveTextContent('Today');
  });

  it('renders the view of a tab (?view=)', async () => {
    at('/life-planner?tab=fitness&view=workouts');
    expect(await screen.findByRole('tabpanel')).toBeInTheDocument();
  });

  it('hides the Curriculum admin tab from a non-admin and shows "Not available" on a direct visit', async () => {
    const first = at('/settings', false);
    const list = await screen.findByRole('tablist');
    expect(within(list).queryByRole('tab', { name: 'Curriculum admin' })).toBeNull();
    first.unmount();
    at('/settings?tab=admin', false);
    expect(await screen.findByText('Not available')).toBeInTheDocument();
  });

  it('shows the admin tab to the owner', async () => {
    at('/settings');
    const list = await screen.findByRole('tablist');
    expect(within(list).getByRole('tab', { name: 'Curriculum admin' })).toBeInTheDocument();
  });

  it('a hub without tabs renders no tab strip', async () => {
    at('/tasks');
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('renders the 404 page for an unknown path', async () => {
    at('/definitely/not/here');
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
  });
});
