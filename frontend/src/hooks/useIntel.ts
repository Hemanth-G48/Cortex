import { useCallback, useState } from 'react';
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

export function useRecommendations(limit = 5) {
  const src = useSource(() => fetchRecommendations(limit));
  const { reload } = src;
  const [dismissed, setDismissed] = useState<DismissedRecommendation[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);

  // Persisted server-side. The list endpoint hides dismissed items, so the restore
  // control is kept for this page session only (the API has no dismissed-list route).
  const dismiss = useCallback(async (item: IntelRecommendationItem) => {
    setActionError(null);
    try {
      await endpoints.intel.recommendationDismiss(item.id);
      setDismissed((d) => [{ id: item.id, title: item.title }, ...d.filter((x) => x.id !== item.id)]);
      reload();
    } catch (e) {
      setActionError(`Could not dismiss “${item.title}”. ${errorMessage(e, 'Try again.')}`);
    }
  }, [reload]);

  const restore = useCallback(async (id: string) => {
    setActionError(null);
    try {
      await endpoints.intel.recommendationRestore(id);
      setDismissed((d) => d.filter((x) => x.id !== id));
      reload();
    } catch (e) {
      setActionError(`Could not restore this recommendation. ${errorMessage(e, 'Try again.')}`);
    }
  }, [reload]);

  return { ...src, dismiss, restore, dismissed, actionError, setActionError };
}

export function useRisk() {
  return useSource(fetchRisk);
}
