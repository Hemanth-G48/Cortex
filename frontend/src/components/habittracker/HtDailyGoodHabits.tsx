import { useMemo, useState } from 'react';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import { HT_REFRESH } from '../../hooks/useHabitTrackerData';
import { HtGoodHabitCard } from './HtGoodHabitCard';
import { HtHabitRowShell } from './HtHabitRowShell';
import type { Habit, HabitCalendarDay, HabitTodayItem } from '../../services/api';

interface Props {
  habits: Habit[];
  todayItems: HabitTodayItem[];
  overviewDays: HabitCalendarDay[];
  onChanged?: () => void;
  onCreate: () => void;
}

/** Daily good habits: cards by streak (best first) with All / Did Today / Overview. */
export const HtDailyGoodHabits = ({ habits, todayItems, overviewDays, onChanged, onCreate }: Props) => {
  const [busy, setBusy] = useState<number | null>(null);
  const log = useMutation((h: Habit) => endpoints.habits.logHabit(h.id), {
    invalidate: HT_REFRESH,
    success: (l, h) => `${h.name} done! +${l.xp_change} XP`,
    error: "Couldn't log the habit",
    undo: (l) => endpoints.habits.deleteLog(l.id),
  });

  const loggedToday = useMemo(() => new Set(todayItems.filter((i) => i.log_today).map((i) => i.id)), [todayItems]);
  const sorted = useMemo(() => [...habits].sort((a, b) => b.current_streak - a.current_streak), [habits]);

  const complete = async (habit: Habit) => {
    if (busy === habit.id) return;
    setBusy(habit.id);
    const res = await log.mutate(habit);
    setBusy(null);
    if (res.ok) onChanged?.();
  };

  // This week's completions + XP + streaks.
  const overview = useMemo(() => {
    const logs = overviewDays.flatMap((d) => d.logs);
    return [
      { label: 'This Week', value: `${logs.length} done` },
      { label: 'XP Earned', value: `+${logs.reduce((s, l) => s + Math.max(l.xp_change, 0), 0)}` },
      { label: 'Best Streak', value: `${habits.reduce((m, h) => Math.max(m, h.current_streak), 0)}d` },
      { label: 'Most Consistent', value: [...habits].sort((a, b) => b.longest_streak - a.longest_streak)[0]?.name ?? '—' },
    ];
  }, [overviewDays, habits]);

  return (
    <HtHabitRowShell
      title="Daily Good Habits"
      tabsLabel="Filter good habits"
      total={habits.length}
      doneToday={sorted.filter((h) => loggedToday.has(h.id)).length}
      cards={(onlyToday) =>
        (onlyToday ? sorted.filter((h) => loggedToday.has(h.id)) : sorted).map((h) => (
          <HtGoodHabitCard key={h.id} habit={h} loggedToday={loggedToday.has(h.id)} busy={busy === h.id} onComplete={complete} />
        ))
      }
      overview={overview}
      empty={{
        all: { title: 'No good habits yet', text: 'Create one to start earning XP.' },
        today: { title: 'Nothing completed today', text: 'Complete a good habit to earn XP.' },
      }}
      onCreate={onCreate}
      createLabel="New Good Habit"
    />
  );
};
