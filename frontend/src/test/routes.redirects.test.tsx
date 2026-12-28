import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, matchRoutes, useLocation } from 'react-router-dom';
import type { ContextType } from 'react';
import { Sidebar } from '../components/layout/Sidebar';
import { buildCommands } from '../app/commands';
import ProfileContext from '../context/ProfileContext';
import { NotFound } from '../app/NotFound';
import { RedirectToTab } from '../app/RedirectToTab';
import { mergeTarget } from '../app/redirects';
import { appRoutes } from '../app/routes/table';
import { DETAIL_ROUTES, HUBS, REDIRECTS } from '../app/nav';
import { LEGACY_ROUTES } from './fixtures/legacyRoutes';

// The walk: every old URL (71 routes + 61 sidebar links + the two backend-emitted paths) must still
// land somewhere that exists. Old paths are a fixture frozen from integration-p8, not derived from nav.ts.
const redirectRoutes = REDIRECTS.map((r) => ({ path: r.from, element: <RedirectToTab to={r.to} /> }));

const Probe = () => {
  const l = useLocation();
  return <div data-testid="at">{`${l.pathname}${l.search}${l.hash}`}</div>;
};

const walk = (from: string) => {
  const { unmount } = render(
    <MemoryRouter initialEntries={[from]}>
      <Routes>
        {redirectRoutes.map((r) => <Route key={r.path} path={r.path} element={r.element} />)}
        <Route path="*" element={<Probe />} />
      </Routes>
    </MemoryRouter>,
  );
  const at = screen.getByTestId('at').textContent as string;
  unmount();
  return at;
};

const sample = (path: string) => path.replace(/:[A-Za-z]+/g, '7');
const registered = (pathname: string) => !!matchRoutes(appRoutes.map((r) => ({ path: r.path })), pathname);

describe('routes: old URLs keep working', () => {
  it('the baseline has 71 routes', () => {
    expect(LEGACY_ROUTES).toHaveLength(71);
    expect(new Set(LEGACY_ROUTES).size).toBe(71);
  });

  it.each([...LEGACY_ROUTES])('route %s is registered or redirects to a registered hub tab', (path) => {
    const concrete = sample(path);
    const redirect = REDIRECTS.find((r) => r.from === path);
    if (!redirect) {
      expect(registered(concrete), `${path} has no route`).toBe(true);
      return;
    }
    const finalLocation = walk(concrete);
    const [pathname, query = ''] = finalLocation.split('?');
    expect(registered(pathname), `${path} -> ${finalLocation}: target is not a route`).toBe(true);
    // no chain: the target is a hub root, not another legacy path
    expect(REDIRECTS.some((r) => r.from === pathname), `${path} chains through ${pathname}`).toBe(false);
    const hub = HUBS.find((h) => h.path === pathname);
    expect(hub, `${path} -> ${pathname} is not a hub root`).toBeDefined();
    const params = new URLSearchParams(query);
    if (!params.has('tab')) return; // a hub root (/kb -> /knowledge-base)
    const tab = hub!.tabs.find((t) => t.id === params.get('tab'));
    expect(tab, `${path} -> unknown tab ${params.get('tab')}`).toBeDefined();
    if (params.get('view')) expect(tab!.views?.some((v) => v.id === params.get('view'))).toBe(true);
  });

  it('all 71 baseline routes are accounted for: 20 hub roots + 41 tab redirects + 7 details + 2 existing redirects + onboarding', () => {
    const hubRoots = LEGACY_ROUTES.filter((p) => HUBS.some((h) => h.path === p));
    const details = LEGACY_ROUTES.filter((p) => DETAIL_ROUTES.some((d) => d.path === p));
    const redirected = LEGACY_ROUTES.filter((p) => REDIRECTS.some((r) => r.from === p));
    expect(hubRoots).toHaveLength(20);
    expect(details).toHaveLength(7);
    expect(redirected).toHaveLength(43);
    expect(hubRoots.length + details.length + redirected.length + 1).toBe(71); // + /complete-profile
  });

  // The old sidebar listed 61 pages; the new one lists the 20 hubs and the palette reaches every tab. Every URL
  // either of them can produce must land on a registered route (the 61 old paths are walked above).
  it('every sidebar hub link and every palette command resolves', () => {
    const profile = { profile: { is_admin: true }, loading: false, refresh: async () => {} } as unknown as ContextType<typeof ProfileContext>;
    const { container, unmount } = render(
      <ProfileContext.Provider value={profile}>
        <MemoryRouter><Sidebar /></MemoryRouter>
      </ProfileContext.Provider>,
    );
    const hrefs = Array.from(container.querySelectorAll<HTMLAnchorElement>('a.shell-sb-link')).map((a) => a.getAttribute('href') ?? '');
    unmount();
    expect(hrefs).toHaveLength(HUBS.length);
    const palette = buildCommands({ isAdmin: true, dev: true })
      .filter((c) => c.id.startsWith('go:'))
      .map((c) => c.hint ?? '');
    expect(palette.length).toBeGreaterThan(HUBS.length);
    for (const href of [...hrefs, ...palette]) {
      const pathname = href.split('?')[0];
      expect(registered(pathname), `link ${href} leads nowhere`).toBe(true);
      const hub = HUBS.find((h) => h.path === pathname);
      const tab = new URLSearchParams(href.split('?')[1] ?? '').get('tab');
      if (hub && tab) expect(hub.tabs.some((t) => t.id === tab), `${href}: unknown tab`).toBe(true);
    }
  });

  it('keeps the search string and hash through a redirect', () => {
    expect(walk('/vault-search?q=foo#top')).toBe('/knowledge-base?tab=search&q=foo#top');
    expect(walk('/book-gaps?q=x')).toBe('/knowledge-base?tab=reading&view=gaps&q=x');
  });

  it('the target tab wins over an incoming ?tab=', () => {
    expect(mergeTarget('/habits?tab=logs', '?tab=gamified&x=1', '')).toBe('/habits?tab=logs&x=1');
  });

  it('redirects the backend-emitted paths', () => {
    expect(walk('/dashboard')).toBe('/');
    expect(walk('/curriculum')).toBe('/subjects?tab=catalogue');
  });

  it('sends /habits/archive straight to the final tab (no chain)', () => {
    expect(walk('/habits/archive')).toBe('/habits?tab=archived');
    expect(walk('/archive-habits')).toBe('/habits?tab=archived');
  });

  it('renders a real 404 with a way home for an unknown path', () => {
    render(<MemoryRouter initialEntries={['/nope/never']}><NotFound /></MemoryRouter>);
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to Overview' })).toHaveAttribute('href', '/');
    expect(screen.getByText('/nope/never')).toBeInTheDocument();
  });

  it('registers no path twice', () => {
    const paths = appRoutes.map((r) => r.path);
    expect(new Set(paths).size).toBe(paths.length);
  });
});
