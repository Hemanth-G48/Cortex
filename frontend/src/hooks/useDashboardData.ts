import { endpoints } from '../services/api';

// The hook moved to data/useSource (a thin wrapper over useRequest); re-exported so the Dashboard,
// Today sections and useIntel keep importing it from here until D1 migrates them.
export { useSource, type Source, type SourceStatus } from '../data/useSource';
import { useSource } from '../data/useSource';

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
