import { useCallback, useEffect, useRef, useState } from 'react';
import { endpoints } from '../services/api';

export type SourceStatus = 'loading' | 'ok' | 'error';

export interface Source<T> {
  data: T | null;
  status: SourceStatus;
  reload: () => void;
}

/** One request with its own status, so a failure is never read as "empty". */
export function useSource<T>(fetcher: () => Promise<T>): Source<T> {
  const [state, setState] = useState<{ data: T | null; status: SourceStatus }>({ data: null, status: 'loading' });
  const fetchRef = useRef(fetcher);
  fetchRef.current = fetcher;
  const seq = useRef(0);

  const reload = useCallback(() => {
    const mine = ++seq.current;
    setState((s) => ({ data: s.data, status: 'loading' }));
    fetchRef.current().then(
      (data) => { if (mine === seq.current) setState({ data, status: 'ok' }); },
      () => { if (mine === seq.current) setState({ data: null, status: 'error' }); },
    );
  }, []);

  useEffect(() => {
    reload();
    return () => { seq.current += 1; }; // ignore a response that lands after unmount
  }, [reload]);

  return { data: state.data, status: state.status, reload };
}

/**
 * Every request the dashboard makes, persisted endpoints only (no AI call).
 * The Today overview supplies due reviews, the next study action, today's
 * schedule and today's focus minutes, so the schedule and recommendation
 * are not requested separately.
 */
export const useDashboardData = () => ({
  tasks: useSource(() => endpoints.tasks.list()),
  assignments: useSource(() => endpoints.assignments.list()),
  exams: useSource(() => endpoints.exams.list()),
  today: useSource(() => endpoints.kb.today.overview()),
  weekly: useSource(() => endpoints.kb.weeklyReview.overview()),
  summary: useSource(() => endpoints.analytics.summary()),
  habits: useSource(() => endpoints.habits.today()),
  // Phase 8 summary card (P8-08): the same recommendation and risk reads Today uses, one request each.
  recommendations: useSource(() => Promise.resolve().then(() => endpoints.intel.recommendations(3).then((r) => r.items))),
  risk: useSource(() => Promise.resolve().then(() => endpoints.intel.risk())),
});
