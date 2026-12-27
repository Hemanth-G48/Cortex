import { useCallback, useEffect, useState } from 'react';
import { endpoints, type IntelRecommendationItem } from '../services/api';
import { useSource } from './useDashboardData';

// Phase 8 (P8-08) intelligence reads. Each list has ONE hook: Today, the Dashboard
// summary, NextUpCard and Phase10Panel all read the recommendation list through
// useRecommendations, so the surfaces cannot disagree (R5).
// Fetchers go through Promise.resolve so a missing endpoint becomes an error state,
// never a synchronous throw.

const DOMAIN_ROUTE: Record<string, string> = {
  read: '/knowledge-base',
  deadline: '/assignments',
  workload: '/assignments',
  project: '/vault',
};

/** Where Accept/Start takes the user. Study-type items open the practice page for their topic. */
export const routeForRecommendation = (item: IntelRecommendationItem): string => {
  if (item.domain === 'study' || item.domain === 'revisit' || item.domain === 'practice') {
    const m = /topic:(\d+)/.exec(item.id);
    return m ? `/practice?topic=${m[1]}` : '/practice';
  }
  return DOMAIN_ROUTE[item.domain] ?? '/today';
};

export const fetchRecommendations = (limit: number) =>
  Promise.resolve().then(() => endpoints.intel.recommendations(limit).then((r) => r.items));

export const fetchRisk = () => Promise.resolve().then(() => endpoints.intel.risk());

export const errorMessage = (e: unknown, fallback: string) =>
  e instanceof Error && e.message ? e.message : fallback;

/** HTTP status from the API client's "API <status>: …" message, or null. */
export const httpStatus = (e: unknown): number | null => {
  const m = e instanceof Error ? /^API (\d{3})/.exec(e.message) : null;
  return m ? Number(m[1]) : null;
};

export interface DismissedRecommendation {
  id: string;
  title: string;
}

const fetchDismissed = () =>
  Promise.resolve().then(() => endpoints.intel.recommendationsDismissed()).then((r) => r.items);

export function useRecommendations(limit = 5) {
  const src = useSource(() => fetchRecommendations(limit));
  const dismissedSrc = useSource(fetchDismissed);
  const { reload } = src;
  const reloadDismissed = dismissedSrc.reload;
  // This page's own dismiss/restore, shown at once. The server list (persisted, so it survives a
  // reload) replaces both once it lands; `restored` hides a restored item until then.
  const [dismissed, setDismissed] = useState<DismissedRecommendation[]>([]);
  const [restored, setRestored] = useState<string[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setDismissed([]);
    setRestored([]);
  }, [dismissedSrc.data]);

  // Persisted server-side. Dismissed items are hidden from the list, so the restore control
  // lists them from GET /kb/recommendations/dismissed and works after a reload.
  const dismiss = useCallback(async (item: IntelRecommendationItem) => {
    setActionError(null);
    try {
      await endpoints.intel.recommendationDismiss(item.id);
      setDismissed((d) => [{ id: item.id, title: item.title }, ...d.filter((x) => x.id !== item.id)]);
      setRestored((r) => r.filter((x) => x !== item.id));
      reload();
      reloadDismissed();
    } catch (e) {
      setActionError(`Could not dismiss “${item.title}”. ${errorMessage(e, 'Try again.')}`);
    }
  }, [reload, reloadDismissed]);

  const restore = useCallback(async (id: string) => {
    setActionError(null);
    try {
      await endpoints.intel.recommendationRestore(id);
      setDismissed((d) => d.filter((x) => x.id !== id));
      setRestored((r) => [...r.filter((x) => x !== id), id]);
      reload();
      reloadDismissed();
    } catch (e) {
      setActionError(`Could not restore this recommendation. ${errorMessage(e, 'Try again.')}`);
    }
  }, [reload, reloadDismissed]);

  const serverDismissed = (dismissedSrc.data ?? [])
    .filter((d) => !restored.includes(d.id))
    .map((d) => ({ id: d.id, title: d.title }));
  const shownDismissed = [...dismissed, ...serverDismissed.filter((s) => !dismissed.some((d) => d.id === s.id))];

  return { ...src, dismiss, restore, dismissed: shownDismissed, actionError, setActionError };
}

export function useRisk() {
  return useSource(fetchRisk);
}
