import { endpoints } from '../services/api';
import { useRequest, type UseRequestResult } from '../data/useRequest';
import type { Key } from '../data/cache';
import type { Source, SourceStatus } from '../data/useSource';

// `useSource` still lives in data/useSource (C's wrapper); other packages import the type from here.
export { useSource, type Source, type SourceStatus } from '../data/useSource';

/** Adapter from a `useRequest` result to the `Source` shape the cards read (a failure is never "empty"). */
export const sourceOf = <T>(req: UseRequestResult<T>): Source<T> => {
  const status: SourceStatus = req.isFetching ? 'loading' : req.error && req.data === undefined ? 'error' : req.data !== undefined ? 'ok' : 'loading';
  return { data: req.data ?? null, status, reload: req.reload };
};

/**
 * One keyed read with the `Source` shape. The key is shared: Overview, My Day and the cards inside
 * them join the same in-flight request instead of each issuing their own (the "tasks x2" class of bug).
 */
export const useKeyedSource = <T>(key: Key, fetcher: () => Promise<T>): Source<T> =>
  sourceOf(useRequest<T>(key, () => fetcher()));

/**
 * Every request the Overview makes, persisted endpoints only (no AI call).
 * The My Day overview supplies due reviews, the next study action, today's
 * schedule and today's focus minutes, so the schedule and recommendation
 * are not requested separately. Keys are shared with the My Day cards.
 */
export const useDashboardData = () => ({
  tasks: useKeyedSource(['tasks'], () => endpoints.tasks.list()),
  assignments: useKeyedSource(['assignments'], () => endpoints.assignments.list()),
  exams: useKeyedSource(['exams'], () => endpoints.exams.list()),
  today: useKeyedSource(['today', 'overview'], () => endpoints.kb.today.overview()),
  weekly: useKeyedSource(['weekly-review'], () => endpoints.kb.weeklyReview.overview()),
  summary: useKeyedSource(['analytics', 'summary'], () => endpoints.analytics.summary()),
  habits: useKeyedSource(['habits', 'today'], () => endpoints.habits.today()),
  // The same recommendation and risk reads My Day uses (R5: one source per list).
  recommendations: useKeyedSource(['recommendations', 3], () => Promise.resolve().then(() => endpoints.intel.recommendations(3).then((r) => r.items))),
  risk: useKeyedSource(['risk'], () => Promise.resolve().then(() => endpoints.intel.risk())),
});
