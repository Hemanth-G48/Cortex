import { useRequest, type UseRequestResult } from '../../data/useRequest';
import { endpoints, moodApi } from '../../services/api';
import type { EisenhowerMatrix, JournalEntry, LifeArea, MoodEntry, SleepLog } from '../../services/api';

/** A tab switch inside the hub reuses a list for this long instead of refetching it (writes still refresh it). */
const STALE_MS = 10_000;

export const EMPTY_MATRIX: EisenhowerMatrix = {
  urgent_important: [],
  important_not_urgent: [],
  urgent_not_important: [],
  not_important: [],
};

/** Cache keys shared with the other hubs (Tasks, Goals, Quest Centre) so one write refreshes every screen. */
export const useLifeAreas = () => useRequest<LifeArea[]>(['life-areas'], () => endpoints.lifeAreas.list(), { staleTime: STALE_MS });
export const useGoals = () => useRequest(['goals'], () => endpoints.goals.list(), { staleTime: STALE_MS });
export const useTasks = () => useRequest(['tasks'], () => endpoints.tasks.list(), { staleTime: STALE_MS });
export const useReminders = () => useRequest(['reminders'], () => endpoints.reminders.list(), { staleTime: STALE_MS });
export const useEventsToday = () => useRequest(['events', 'today'], () => endpoints.events.today(), { staleTime: STALE_MS });
export const useMatrix = () => useRequest(['eisenhower'], () => endpoints.eisenhower.matrix(), { staleTime: STALE_MS });
export const useLifeSummary = () => useRequest(['life-planner', 'summary'], () => endpoints.lifePlanner.summary());
export const useDailyLogStats = () => useRequest(['daily-logs', 'stats'], () => endpoints.dailyLogs.stats());
export const useWeeklyReview = () => useRequest(['kb', 'weekly-review', 'overview'], () => endpoints.kb.weeklyReview.overview(), { staleTime: STALE_MS });

/** Journal entries newest first (the API returns them in insertion order). */
export const useJournal = () =>
  useRequest<JournalEntry[]>(['journal'], () =>
    endpoints.journal.list().then((rows) => [...rows].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)),
  );

/** Mood chips follow the user's own mood distribution; a failure just keeps the defaults. */
export const useMoodAnalytics = () => useRequest(['mood', 'analytics'], () => moodApi.analytics(), { staleTime: 60_000 });

/** Recent mood check-ins, newest first (the API orders them by logged_at desc). */
export const useMoodEntries = () => useRequest<MoodEntry[]>(['mood', 'list'], () => moodApi.list(20), { staleTime: STALE_MS });

export const useSleepSummary = () => useRequest(['sleep', 'summary'], () => endpoints.sleep.summary());
export const useSleepLogs = () => useRequest<SleepLog[]>(['sleep', 'logs'], () => endpoints.sleep.list());

/** Mood labels the journal knows; an unknown mood from the server falls back to its own name. */
export const MOOD_EMOJI: Record<string, string> = {
  happy: '😊', neutral: '😐', sad: '😔', anxious: '😰', excited: '🎉',
  focused: '🎯', relaxed: '😌', stressed: '😰',
};
export const DEFAULT_MOODS = ['happy', 'neutral', 'sad', 'anxious', 'excited'] as const;

type Joined<T> = Pick<UseRequestResult<T>, 'data' | 'error' | 'status' | 'isFetching' | 'reload'>;

/** Two requests that one card needs, as one `PageState` request: loading until both land, error if either fails. */
export function combine<A, B>(a: Joined<A>, b: Joined<B>): Joined<[A, B]> {
  const status = a.status === 'error' || b.status === 'error' ? 'error' : a.status === 'loading' || b.status === 'loading' ? 'loading' : 'ready';
  return {
    data: a.data !== undefined && b.data !== undefined ? [a.data, b.data] : undefined,
    error: a.error ?? b.error,
    status,
    isFetching: a.isFetching || b.isFetching,
    reload: () => { a.reload(); b.reload(); },
  };
}

export const QUALITY_LABEL: Record<number, string> = { 1: 'Poor', 2: 'Fair', 3: 'Okay', 4: 'Good', 5: 'Great' };
/** Hours between a bedtime and the next wake time, both HH:MM; sleeping past midnight counts as the next day. */
export const sleepHours = (bedtime: string, wake: string): number => {
  const mins = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  const diff = mins(wake) - mins(bedtime);
  return (diff <= 0 ? diff + 24 * 60 : diff) / 60;
};
