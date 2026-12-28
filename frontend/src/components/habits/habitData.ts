import { useConfirm } from '../../design/ui';
import { useRequest } from '../../data/useRequest';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import type { Habit, HabitLog, HabitTodayItem } from '../../services/api';

/** A tab switch inside the hub reuses the list for this long instead of refetching it (writes still refresh it). */
const STALE_MS = 10_000;

/** Active habits. One shared cache entry for the whole hub, the Board tab and the goal form. */
export const useHabits = () => useRequest<Habit[]>(['habits'], () => endpoints.habits.list(), { staleTime: STALE_MS });

/**
 * The backend's `include_archived` returns EVERY habit, active ones too: only the archived rows belong in
 * the Archived tab.
 */
export const useArchivedHabits = () =>
  useRequest<Habit[]>(['habits', 'archived'], () => endpoints.habits.list(true).then((all) => all.filter((h) => h.is_archived)));

/** Which habits are already logged today (key shared with the Overview card). */
export const useHabitsToday = () => useRequest<HabitTodayItem[]>(['habits', 'today'], () => endpoints.habits.today(), { staleTime: STALE_MS });

export const isBad = (h: Pick<Habit, 'habit_type'>): boolean => h.habit_type === 'bad';

/** Every write the Today, Logs and Archived tabs make; each confirms before it destroys and says what happened. */
export function useHabitActions() {
  const confirm = useConfirm();
  const refresh = [['habits']];

  const logToday = useMutation(({ habit }: { habit: Habit }) => endpoints.habits.logToday(habit.id), {
    invalidate: refresh,
    // Safe to show at once (FRONTEND_ARCHITECTURE 6.5): one idempotent record, rolled back if the server refuses.
    optimistic: {
      key: ['habits', 'today'],
      update: (prev: HabitTodayItem[], { habit }: { habit: Habit }) => prev.map((i) => (i.id === habit.id ? { ...i, log_today: true } : i)),
    },
    success: (_log, { habit }) => (isBad(habit) ? `Logged a slip for ${habit.name}` : `Logged ${habit.name} for today`),
    error: "Couldn't log the habit",
    undo: (log: HabitLog) => endpoints.habits.deleteLog(log.id),
  });

  const create = useMutation(
    (d: { name: string; description: string | null; frequency: string }) =>
      endpoints.habits.create({ name: d.name, description: d.description, frequency: d.frequency, user_id: 1 }),
    { invalidate: refresh, success: (h) => `Created habit “${h.name}”`, error: "Couldn't create the habit" },
  );

  const archiveMutation = useMutation((habit: Habit) => endpoints.habits.archive(habit.id), {
    invalidate: refresh,
    success: (_r, habit) => `Archived “${habit.name}”`,
    error: "Couldn't archive the habit",
    undo: (_r, habit) => endpoints.habits.unarchive(habit.id),
  });

  const restoreMutation = useMutation((habit: Habit) => endpoints.habits.unarchive(habit.id), {
    invalidate: refresh,
    success: (_r, habit) => `Restored “${habit.name}” to your active habits`,
    error: "Couldn't restore the habit",
    undo: (_r, habit) => endpoints.habits.archive(habit.id),
  });

  const removeMutation = useMutation((habit: Habit) => endpoints.habits.delete(habit.id), {
    invalidate: refresh,
    success: (_r, habit) => `Deleted “${habit.name}”`,
    error: "Couldn't delete the habit",
  });

  const archive = async (habit: Habit) => {
    const ok = await confirm({
      title: `Archive “${habit.name}”?`,
      message: 'It leaves your daily list but keeps its history. You can restore it from the Archived tab.',
      confirmLabel: 'Archive',
    });
    return ok ? archiveMutation.mutate(habit) : null;
  };

  const restore = async (habit: Habit) => {
    const ok = await confirm({
      title: `Restore “${habit.name}”?`,
      message: 'It returns to your daily list with its streak and history.',
      confirmLabel: 'Restore',
    });
    return ok ? restoreMutation.mutate(habit) : null;
  };

  const remove = async (habit: Habit) => {
    const ok = await confirm({
      title: `Delete “${habit.name}”?`,
      message: 'This permanently deletes the habit and all of its logs. This cannot be undone.',
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    return ok ? removeMutation.mutate(habit) : null;
  };

  return {
    logToday,
    create,
    archive,
    restore,
    remove,
    busy: logToday.isPending || archiveMutation.isPending || restoreMutation.isPending || removeMutation.isPending,
  };
}
