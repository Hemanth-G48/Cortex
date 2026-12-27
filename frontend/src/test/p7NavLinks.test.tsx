import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ContextType } from 'react';
import { NavLinks } from '../components/widgets/NavLinks';
import ProfileContext from '../context/ProfileContext';
import { routePaths } from '../app/routes/table';

// Routes that are not nav targets, placed by their parent (INFORMATION_ARCHITECTURE.md §3.1).
// '/kb' is the legacy redirect (IA §5, R4).
const PLACED_ROUTES = new Set([
  '/habits/archive',
  '/habits/:habitId/report',
  '/courses/:id',
  '/courses/:courseId/domain/:domainId',
  '/subjects/:id',
  '/subjects/profiles/:id',
  '/units/:id',
  '/book-gaps/:bookId',
  '/complete-profile',
  '/kb',
  '/dashboard', // C1: redirect for URLs the backend search emits (no sidebar link)
  '/curriculum', // C1: same
  '/design-system', // Stage B dev reference for the design layer: deliberately not in the navigation
]);

const renderNav = (initialPath = '/', isAdmin = true) => {
  const value = {
    profile: { is_admin: isAdmin },
    loading: false,
    refresh: async () => {},
  } as unknown as ContextType<typeof ProfileContext>;
  return render(
    <ProfileContext.Provider value={value}>
      <MemoryRouter initialEntries={[initialPath]}>
        <NavLinks />
      </MemoryRouter>
    </ProfileContext.Provider>,
  );
};

interface NavEntry {
  href: string;
  label: string;
  icon: string;
  group: string;
  active: boolean;
}

const readNav = (container: HTMLElement): NavEntry[] =>
  Array.from(container.querySelectorAll<HTMLAnchorElement>('.nav-group a.sidebar-link')).map((a) => {
    const group = a.closest('.nav-group')?.querySelector('.nav-group-label')?.textContent ?? '';
    const icon = a.querySelector('span')?.textContent ?? '';
    const label = (a.textContent ?? '').slice(icon.length).trim();
    return {
      href: a.getAttribute('href') ?? '',
      label,
      icon,
      group,
      active: a.classList.contains('active'),
    };
  });

// C1: the route list moved from App.tsx source text to the app route table (app/routes).
const appRoutePaths = (): string[] => routePaths();

describe('NavLinks information architecture', () => {
  it('p7_nav_every_route_is_listed_or_placed', () => {
    const { container } = renderNav();
    const navHrefs = new Set(readNav(container).map((e) => e.href));
    const routes = appRoutePaths();

    expect(routes.length).toBeGreaterThan(60);
    const unplaced = routes.filter((p) => !navHrefs.has(p) && !PLACED_ROUTES.has(p));
    expect(unplaced).toEqual([]);
  });

  it('p7_nav_labels_are_unique', () => {
    const { container } = renderNav();
    const labels = readNav(container).map((e) => e.label);
    expect(labels.length).toBeGreaterThan(60);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('p7_nav_icons_are_unique_per_group', () => {
    const { container } = renderNav();
    const entries = readNav(container);
    const groups = new Map<string, string[]>();
    for (const e of entries) groups.set(e.group, [...(groups.get(e.group) ?? []), e.icon]);
    for (const [group, icons] of groups) {
      expect(new Set(icons).size, `duplicate icon in group ${group}`).toBe(icons.length);
    }
  });

  it('uses the seven IA groups plus the owner-only Admin group', () => {
    const { container } = renderNav();
    const groupNames = Array.from(container.querySelectorAll('.nav-group-label')).map((n) => n.textContent);
    expect(groupNames).toEqual([
      'Overview',
      'Learning',
      'Productivity',
      'Knowledge',
      'Projects',
      'Life',
      'Settings',
      'Admin',
    ]);
  });

  it('hides the Admin group from non-owner users', () => {
    const { container } = renderNav('/', false);
    const groupNames = Array.from(container.querySelectorAll('.nav-group-label')).map((n) => n.textContent);
    expect(groupNames).not.toContain('Admin');
  });

  it('Dashboard link is active only on the root route', () => {
    const { container } = renderNav('/today');
    const dashboard = readNav(container).find((e) => e.href === '/');
    expect(dashboard?.active).toBe(false);
  });
});
