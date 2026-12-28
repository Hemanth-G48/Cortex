import { useMemo } from 'react';
import { useRequest, type UseRequestResult } from '../data/useRequest';
import { endpoints } from '../services/api';
import { toIso } from '../utils/vaultDates';
import { useHabitsToday } from '../components/habits/habitData';
import type { Habit, HabitCalendarDay, HabitTodayItem, HabitTrackerStatusWindow, HabitTrackerSummary, ProgressReport } from '../services/api';

/** Mutations on this tab refresh all of these (one place, so a new widget cannot be forgotten). */
export const HT_REFRESH = [['habits'], ['habit-tracker'], ['quest-centre']];

/** Monday-first ISO range covering the current week. */
export const weekRange = (): { start: string; end: string } => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + (d.getDay() === 0 ? -6 : 1 - d.getDay()));
  const end = new Date(d);
  end.setDate(d.getDate() + 6);
  return { start: toIso(d), end: toIso(end) };
};

/** One calendar window. Same key => same single request for the page's feed and the calendar row. */
export const useHabitCalendar = (type: 'good' | 'bad', start: string, end: string) =>
  useRequest<HabitCalendarDay[]>(['habits', 'calendar', type, start, end], () => endpoints.habits.calendar(type, start, end), { staleTime: 10_000 });

export interface HabitTrackerData {
  statusWindow: UseRequestResult<HabitTrackerStatusWindow>;
  summary: UseRequestResult<HabitTrackerSummary>;
  progress: UseRequestResult<ProgressReport>;
  goodHabits: UseRequestResult<Habit[]>;
  badHabits: UseRequestResult<Habit[]>;
  todayItems: UseRequestResult<HabitTodayItem[]>;
  /** Current-week calendars feed the Overview tabs. */
  goodWeek: UseRequestResult<HabitCalendarDay[]>;
  badWeek: UseRequestResult<HabitCalendarDay[]>;
  /** Every bad-habit log ever: one request that replaces one /habits/{id}/logs call per bad habit. */
  badAllTime: UseRequestResult<HabitCalendarDay[]>;
}

const STALE = { staleTime: 10_000 };
const ALL_TIME_START = '2000-01-01';

/**
 * Everything the Gamified tab reads, as independent cached requests: a failing widget shows its own
 * error and the rest keep working. Keys are shared with the Dashboard (`['habits','today']`) and the
 * Quest Centre (`['quest-centre','progress']`), so those never refetch when you switch tab.
 */
export const useHabitTrackerData = (): HabitTrackerData & { failed: string[]; retryFailed: () => void } => {
  const { start, end } = useMemo(weekRange, []);
  const todayIso = toIso(new Date());
  const data: HabitTrackerData = {
    statusWindow: useRequest(['habit-tracker', 'status-window'], () => endpoints.habitTracker.statusWindow(), STALE),
    summary: useRequest(['habit-tracker', 'summary'], () => endpoints.habitTracker.summary(), STALE),
    progress: useRequest(['quest-centre', 'progress'], () => endpoints.questCentre.progress(), STALE),
    goodHabits: useRequest(['habits', 'good'], () => endpoints.habits.good(), STALE),
    badHabits: useRequest(['habits', 'bad'], () => endpoints.habits.bad(), STALE),
    todayItems: useHabitsToday(),
    goodWeek: useHabitCalendar('good', start, end),
    badWeek: useHabitCalendar('bad', start, end),
    badAllTime: useHabitCalendar('bad', ALL_TIME_START, todayIso),
  };
  const labels: [string, Pick<UseRequestResult<unknown>, 'status' | 'data' | 'reload'>][] = [
    ['status window', data.statusWindow], ['summary', data.summary], ['progress', data.progress],
    ['good habits', data.goodHabits], ['bad habits', data.badHabits], ['today', data.todayItems],
  ];
  const failed = labels.filter(([, r]) => r.status === 'error' && r.data === undefined).map(([n]) => n);
  const retryFailed = () => labels.forEach(([, r]) => { if (r.status === 'error') r.reload(); });
  return { ...data, failed, retryFailed };
};
