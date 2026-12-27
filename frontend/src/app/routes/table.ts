import { coreRoutes } from './core.routes';
import { routes as d1 } from './d1.routes';
import { routes as d2 } from './d2.routes';
import { routes as d3 } from './d3.routes';
import { routes as d4 } from './d4.routes';
import { routes as e1 } from './e1.routes';
import { routes as e2 } from './e2.routes';
import { routes as e3 } from './e3.routes';
import { routes as e4 } from './e4.routes';
import { routes as f1 } from './f1.routes';
import { routes as f2 } from './f2.routes';
import { routes as f3 } from './f3.routes';
import { routes as g1 } from './g1.routes';
import { routes as g2 } from './g2.routes';
import { routes as g3 } from './g3.routes';
import { routes as h1 } from './h1.routes';
import { routes as h2 } from './h2.routes';
import { routes as h3 } from './h3.routes';
import type { AppRoute } from './types';

export const packageRoutes: Record<string, AppRoute[]> = { d1, d2, d3, d4, e1, e2, e3, e4, f1, f2, f3, g1, g2, g3, h1, h2, h3 };

/**
 * Core routes, then each package's: a package route replaces a core route with the same path,
 * but two packages claiming one path is an error (they must not edit the same thing).
 */
export function composeRoutes(core: AppRoute[], byPackage: Record<string, AppRoute[]>): AppRoute[] {
  const map = new Map(core.map((r) => [r.path, r]));
  const claimed = new Map<string, string>();
  for (const [pkg, list] of Object.entries(byPackage)) {
    for (const r of list) {
      const other = claimed.get(r.path);
      if (other) throw new Error(`Route ${r.path} is declared by both ${other} and ${pkg}`);
      claimed.set(r.path, pkg);
      map.set(r.path, r);
    }
  }
  return [...map.values()];
}

export const appRoutes = composeRoutes(coreRoutes, packageRoutes);

/** Every registered path (the `*` 404 excluded). */
export const routePaths = (): string[] => appRoutes.map((r) => r.path);

