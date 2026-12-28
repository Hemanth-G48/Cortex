import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { Link, MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { DETAIL_ROUTES, HUBS, ONBOARDING_PATH } from '../app/nav';
import { HUB_BY_ID, documentTitle, titleParts } from '../app/routeMeta';
import { useRouteMeta } from '../app/useRouteMeta';
import { Page } from '../app/Page';

const concrete = (path: string) => path.replace(/:[A-Za-z]+/g, '1');

describe('route titles (S-28): every hub tab, view and detail route has a nav-derived title', () => {
  it('hub roots and every implemented tab resolve to their label · hub · Cortex title', () => {
    for (const hub of HUBS) {
      const root = documentTitle(titleParts(hub.path, ''));
      expect(root).toContain(hub.label);
      expect(root.endsWith(' · Cortex'), root).toBe(true);
      for (const tab of hub.tabs) {
        if (tab.planned) continue;
        const expected = tab.label === hub.label ? hub.label : `${tab.label} · ${hub.label}`;
        expect(documentTitle(titleParts(hub.path, `?tab=${tab.id}`)), `${hub.id}?tab=${tab.id}`).toBe(`${expected} · Cortex`);
        for (const view of tab.views ?? []) {
          expect(documentTitle(titleParts(hub.path, `?tab=${tab.id}&view=${view.id}`)), `${hub.id}?tab=${tab.id}&view=${view.id}`).toBe(`${expected} · Cortex`);
        }
      }
    }
  });

  it('every detail route uses its label · parent hub · Cortex title; onboarding, dev and 404 are named', () => {
    for (const d of DETAIL_ROUTES) {
      const expected = documentTitle([d.label, HUB_BY_ID[d.hub]?.label ?? ''].filter(Boolean));
      expect(documentTitle(titleParts(concrete(d.path), '')), d.path).toBe(expected);
    }
    expect(documentTitle(titleParts(ONBOARDING_PATH, ''))).toBe('Complete your profile · Cortex');
    expect(documentTitle(titleParts('/design-system', ''))).toBe('Design system · Cortex');
    expect(documentTitle(titleParts('/definitely-not-a-route', ''))).toBe('Page not found · Cortex');
  });
});

/** Minimal shell: one main with an h1, persistent sidebar chrome outside main, and useRouteMeta. */
let go: (to: string) => void = () => {};

function Shell() {
  const announcement = useRouteMeta();
  const navigate = useNavigate();
  useEffect(() => { go = navigate; });
  return (
    <>
      <nav><Link to="/tasks">Tasks</Link></nav>
      <main id="main-content" tabIndex={-1}>
        <Routes>
          <Route path="/" element={<Page title="Overview"><p>home</p></Page>} />
          <Route path="/tasks" element={<Page title="Tasks"><p>tasks</p></Page>} />
          <Route path="/courses/:id" element={<CourseDetailProbe />} />
        </Routes>
      </main>
      <div role="status" data-testid="live">{announcement}</div>
    </>
  );
}

function CourseDetailProbe() {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setLoaded(true), 20);
    return () => window.clearTimeout(id);
  }, []);
  return (
    <Page title={loaded ? 'Operating Systems' : 'Course'}>
      <p>course body</p>
    </Page>
  );
}

describe('route focus contract (S-01/S-02)', () => {
  it('sidebar link click moves focus to the new page h1 and announces the navigation', async () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <Shell />
      </MemoryRouter>,
    );
    const link = screen.getByRole('link', { name: 'Tasks' });
    link.focus();
    expect(link).toHaveFocus();
    fireEvent.click(link);
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Tasks' })).toHaveFocus());
    expect(screen.getByTestId('live')).toHaveTextContent('Navigated to Tasks');
  });

  it('detail record load keeps focus on the same h1 node created while loading', async () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <Shell />
      </MemoryRouter>,
    );
    act(() => go('/courses/7'));
    const loadingH1 = screen.getByRole('heading', { level: 1, name: 'Course' });
    await waitFor(() => expect(loadingH1).toHaveFocus());
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Operating Systems' })).toBe(loadingH1));
    expect(loadingH1).toHaveFocus();
  });
});
