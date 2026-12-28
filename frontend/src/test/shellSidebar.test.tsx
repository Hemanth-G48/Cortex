import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ContextType } from 'react';
import { Sidebar } from '../components/layout/Sidebar';
import { HUB_ICONS } from '../components/layout/navIcons';
import ProfileContext from '../context/ProfileContext';
import { HUBS, REDIRECTS, SECTIONS } from '../app/nav';
import { activeHub } from '../app/routeMeta';
import { resetSidebarState } from '../hooks/useSidebar';
import { routePaths } from '../app/routes/table';

// Ported from p7NavLinks (old sidebar): every route reachable, unique labels/icons, the group list, the
// Overview link active only on the root. The Admin group became the admin-only tabs of Settings.
const PLACED = /^\/(habits\/|courses\/|subjects\/|units\/|book-gaps\/|complete-profile|kb$|dashboard|curriculum|design-system)/;

const renderNav = (path = '/', isAdmin = true) => {
  const value = { profile: { is_admin: isAdmin }, loading: false, refresh: async () => {} } as unknown as ContextType<typeof ProfileContext>;
  return render(
    <ProfileContext.Provider value={value}>
      <MemoryRouter initialEntries={[path]}><Sidebar /></MemoryRouter>
    </ProfileContext.Provider>,
  );
};
const links = (c: HTMLElement) => Array.from(c.querySelectorAll<HTMLAnchorElement>('a.shell-sb-link'));

afterEach(() => { localStorage.clear(); resetSidebarState(); });

describe('Sidebar', () => {
  it('lists every hub exactly once, in the seven nav sections', () => {
    const { container } = renderNav();
    expect(links(container).map((a) => a.getAttribute('href'))).toEqual(SECTIONS.flatMap((s) => s.hubs.map((id) => HUBS.find((h) => h.id === id)!.path)));
    expect(Array.from(container.querySelectorAll('.shell-sb-head')).map((b) => b.textContent)).toEqual(SECTIONS.map((s) => s.label));
    expect(SECTIONS).toHaveLength(7);
  });

  it('every route is a hub link or placed under one', () => {
    const { container } = renderNav();
    const hrefs = new Set(links(container).map((a) => a.getAttribute('href')));
    const unplaced = routePaths().filter((p) => !hrefs.has(p) && !PLACED.test(p) && !HUBS.some((h) => h.path === p) && !REDIRECTS.some((r) => r.from === p)); // legacy URLs: routes.redirects.test
    expect(unplaced).toEqual([]);
  });

  it('has unique labels and a unique icon per hub', () => {
    const labels = HUBS.map((h) => h.label);
    expect(new Set(labels).size).toBe(labels.length);
    for (const h of HUBS) expect(HUB_ICONS[h.id], `icon for ${h.id}`).toBeDefined();
    expect(new Set(HUBS.map((h) => HUB_ICONS[h.id])).size).toBe(HUBS.length);
  });

  it('marks the current hub with aria-current, and Overview only on the root', () => {
    const { container, unmount } = renderNav('/today');
    expect(links(container).filter((a) => a.getAttribute('aria-current')).map((a) => a.textContent)).toEqual(['My Day']);
    unmount();
    const root = renderNav('/');
    expect(links(root.container).find((a) => a.getAttribute('aria-current') === 'page')?.textContent).toBe('Overview');
  });

  it('keeps a detail page under its hub', () => {
    expect(activeHub('/courses/12')).toMatchObject({ hub: { id: 'courses' }, exact: false });
    expect(activeHub('/courses')).toMatchObject({ hub: { id: 'courses' }, exact: true });
    expect(activeHub('/nowhere')).toBeNull();
    const { container } = renderNav('/subjects/4');
    expect(links(container).find((a) => a.getAttribute('aria-current') === 'true')?.textContent).toBe('Subjects');
  });

  it('folds a section and remembers it', () => {
    const { container } = renderNav();
    const head = screen.getByRole('button', { name: 'Academics' });
    expect(head).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(head);
    expect(head).toHaveAttribute('aria-expanded', 'false');
    expect(links(container).some((a) => a.textContent === 'Courses')).toBe(false);
    expect(JSON.parse(localStorage.getItem('cortex.sidebar') ?? '{}').closed).toEqual(['academics']);
  });

  it('is one Tab stop (the active hub) and arrow keys move between items', () => {
    const { container } = renderNav('/tasks');
    const stops = Array.from(container.querySelectorAll<HTMLElement>('[data-nav-id]')).filter((e) => e.tabIndex === 0);
    expect(stops).toHaveLength(1);
    expect(stops[0].textContent).toBe('Tasks');
    stops[0].focus();
    fireEvent.keyDown(stops[0], { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toBe('Projects');
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement?.textContent).toBe('Settings');
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(document.activeElement?.textContent).toBe('Workspace');
  });

  it('collapses to a rail: labels stay for screen readers, groups become separators', () => {
    localStorage.setItem('cortex.sidebar', JSON.stringify({ collapsed: true, closed: [] }));
    resetSidebarState();
    const { container } = renderNav();
    expect(screen.getByTestId('sidebar')).toHaveAttribute('data-collapsed', 'true');
    expect(container.querySelectorAll('.shell-sb-head')).toHaveLength(0);
    expect(screen.getByRole('link', { name: 'Tasks' })).toBeInTheDocument();
    expect(container.querySelector('.shell-sb-label')).toBeNull();
  });
});
