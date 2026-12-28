import { describe, it, expect } from 'vitest';
import { DETAIL_ROUTES, HUBS, REDIRECTS, SECTIONS } from '../app/nav';
import { appRoutes, composeRoutes, packageRoutes } from '../app/routes/table';

describe('nav map', () => {
  it('has 7 sections and 21 hubs, each hub in exactly one section', () => {
    expect(SECTIONS).toHaveLength(7);
    // 20 from nav-map.json plus P9-G's /automation Automation Centre hub (decision 12).
    expect(HUBS).toHaveLength(21);
    const placed = SECTIONS.flatMap((s) => s.hubs);
    expect(placed.sort()).toEqual(HUBS.map((h) => h.id).sort());
    for (const h of HUBS) expect(SECTIONS.find((s) => s.id === h.section)?.hubs).toContain(h.id);
  });

  it('every hub path and detail route is a registered route', () => {
    const paths = new Set(appRoutes.map((r) => r.path));
    for (const h of HUBS) expect(paths.has(h.path), h.path).toBe(true);
    for (const d of DETAIL_ROUTES) expect(paths.has(d.path), d.path).toBe(true);
  });

  it('every route belongs to a hub, a detail, a redirect, or is onboarding/dev', () => {
    const known = new Set([
      ...HUBS.map((h) => h.path),
      ...DETAIL_ROUTES.map((d) => d.path),
      ...REDIRECTS.map((r) => r.from),
      '/complete-profile',
      '/design-system',
    ]);
    for (const r of appRoutes) expect(known.has(r.path), `${r.path} has no section`).toBe(true);
  });

  it('has 64 tabs and views (at most 4 still planned), unique tab ids per hub, and 45 redirects', () => {
    // nav-map.json says 57 in its prose; its own tab lists add up to 59 (up to 4 were planned at C1; each building package clears its own flag).
    // P9-G adds the Automation Centre hub's 5 tabs (workflows, approvals, runs, events, audit): 59 + 5 = 64.
    let n = 0;
    let planned = 0;
    for (const h of HUBS) {
      expect(new Set(h.tabs.map((t) => t.id)).size).toBe(h.tabs.length);
      n += h.tabs.length + h.tabs.reduce((a, t) => a + (t.views?.length ?? 0), 0);
      planned += h.tabs.filter((t) => t.planned).length;
    }
    expect(n).toBe(64);
    // A building package clears `planned` for its tabs (H1 cleared settings ai and appearance), so this only ever goes down.
    expect(planned).toBeLessThanOrEqual(4);
    expect(REDIRECTS).toHaveLength(45);
  });

  it('every legacy path of a tab or view redirects to exactly that tab', () => {
    for (const h of HUBS) {
      for (const t of h.tabs) {
        for (const p of t.legacyPaths) {
          const to = REDIRECTS.find((r) => r.from === p)?.to ?? '';
          expect(to.startsWith(`${h.path}?tab=${t.id}`), `${p} -> ${to}`).toBe(true);
          expect(to.includes('view=')).toBe(false);
        }
        for (const v of t.views ?? []) {
          for (const p of v.legacyPaths) {
            expect(REDIRECTS.find((r) => r.from === p)?.to, p).toBe(`${h.path}?tab=${t.id}&view=${v.id}`);
          }
        }
      }
    }
  });

  it('redirects have unique sources and never chain', () => {
    const from = new Set(REDIRECTS.map((r) => r.from));
    expect(from.size).toBe(REDIRECTS.length);
    for (const r of REDIRECTS) expect(from.has(r.to.split('?')[0]), `${r.from} chains`).toBe(false);
  });

  it('package route files exist for all 17 packages and ship empty', () => {
    expect(Object.keys(packageRoutes).sort()).toEqual('d1 d2 d3 d4 e1 e2 e3 e4 f1 f2 f3 g1 g2 g3 h1 h2 h3'.split(' '));
    for (const list of Object.values(packageRoutes)) expect(list).toEqual([]);
  });

  it('a package may override a core route but two packages may not claim one path', () => {
    const core = [{ path: '/a', element: 'core' }, { path: '/b', element: 'core' }];
    expect(composeRoutes(core as never, { x: [{ path: '/a', element: 'x' }] as never }).find((r) => r.path === '/a')?.element).toBe('x');
    expect(() => composeRoutes(core as never, { x: [{ path: '/a', element: 'x' }] as never, y: [{ path: '/a', element: 'y' }] as never })).toThrow(/both/);
  });
});
