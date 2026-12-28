import { matchPath } from 'react-router-dom';
import { DETAIL_ROUTES, HUBS, ONBOARDING_PATH, type NavHub } from './nav';

export const PRODUCT = 'Cortex';

export const HUB_BY_ID: Record<string, NavHub> = Object.fromEntries(HUBS.map((h) => [h.id, h]));
const HUB_BY_PATH: Record<string, NavHub> = Object.fromEntries(HUBS.map((h) => [h.path, h]));

/** First tab id of a hub that is not planned (what renders with no `?tab=`). */
export const defaultTabId = (hub: NavHub): string | undefined => hub.tabs.find((t) => !t.planned)?.id;

/** Title parts for a location, most specific first: `['Logs', 'Habits']`. Empty for unknown paths. */
export function titleParts(pathname: string, search: string): string[] {
  const hub = HUB_BY_PATH[pathname];
  if (hub) {
    const tabId = new URLSearchParams(search).get('tab');
    const tab = hub.tabs.find((t) => t.id === tabId && !t.planned) ?? hub.tabs.find((t) => !t.planned);
    return tab && tab.label !== hub.label ? [tab.label, hub.label] : [hub.label];
  }
  for (const d of DETAIL_ROUTES) {
    if (matchPath({ path: d.path, end: true }, pathname)) return [d.label, HUB_BY_ID[d.hub]?.label ?? ''].filter(Boolean);
  }
  if (pathname === ONBOARDING_PATH) return ['Complete your profile'];
  if (pathname === '/design-system') return ['Design system'];
  return ['Page not found'];
}

export const documentTitle = (parts: string[]): string => [...parts, PRODUCT].join(' · ');

/** The sidebar entry a location belongs to: a hub root (`exact`) or one of its detail pages (`/courses/3`). */
export function activeHub(pathname: string): { hub: NavHub; exact: boolean } | null {
  const hub = HUB_BY_PATH[pathname];
  if (hub) return { hub, exact: true };
  for (const d of DETAIL_ROUTES) {
    if (matchPath({ path: d.path, end: true }, pathname)) {
      const parent = HUB_BY_ID[d.hub];
      return parent ? { hub: parent, exact: false } : null;
    }
  }
  return null;
}
