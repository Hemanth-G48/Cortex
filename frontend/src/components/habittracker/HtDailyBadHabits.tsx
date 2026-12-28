import { useMemo, useState } from 'react';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import { HT_REFRESH } from '../../hooks/useHabitTrackerData';
import { HtBadHabitCard } from './HtBadHabitCard';
import { HtHabitRowShell } from './HtHabitRowShell';
import type { Habit, HabitCalendarDay, HabitTodayItem } from '../../services/api';

interface Props {
  habits: Habit[];
  todayItems: HabitTodayItem[];
  /** This week's bad-habit logs (Overview tab). */
  overviewDays: HabitCalendarDay[];
  /** Every bad-habit log, for the real "caught" tally. Undefined until loaded (the habit's cached counter shows meanwhile). */
  allDays?: HabitCalendarDay[];
  onChanged?: () => void;
  onCreate: () => void;
}

/** Daily bad habits: an accountability row. Admit the slip, take the -XP hit; the most-caught habit comes first. */
export const HtDailyBadHabits = ({ habits, todayItems, overviewDays, allDays, onChanged, onCreate }: Props) => {
  const [busy, setBusy] = useState<number | null>(null);
  const log = useMutation((h: Habit) => endpoints.habits.logHabit(h.id), {
    invalidate: HT_REFRESH,
    success: (l, h) => `Logged a slip for ${h.name} (${l.xp_change} XP)`,
    error: "Couldn't log the habit",
    undo: (l) => endpoints.habits.deleteLog(l.id),
  });

  // Defect #48: days caught come from the real log rows (one all-time request), not the counter on the habit.
  const caught = useMemo(() => {
    if (!allDays) return null;
    const m = new Map<number, number>();
    for (const l of allDays.flatMap((d) => d.logs)) if (l.completed) m.set(l.habit_id, (m.get(l.habit_id) ?? 0) + 1);
    return m;
  }, [allDays]);
  const caughtOf = (h: Habit) => (caught ? (caught.get(h.id) ?? 0) : h.days_caught);

  const loggedToday = useMemo(() => new Set(todayItems.filter((i) => i.log_today).map((i) => i.id)), [todayItems]);
  const sorted = [...habits].sort((a, b) => caughtOf(b) - caughtOf(a));

  const admit = async (habit: Habit) => {
    if (busy === habit.id) return;
    setBusy(habit.id);
    const res = await log.mutate(habit);
    setBusy(null);
    if (res.ok) onChanged?.();
  };

  const overview = useMemo(() => {
    const logs = overviewDays.flatMap((d) => d.logs);
    const byName = new Map<string, number>();
    for (const l of logs) byName.set(l.habit_name, (byName.get(l.habit_name) ?? 0) + 1);
    const worst = [...byName.entries()].sort((a, b) => b[1] - a[1])[0];
    return [
      { label: 'Caught This Week', value: logs.length },
      { label: 'XP Lost', value: `−${logs.reduce((s, l) => s + Math.abs(Math.min(l.xp_change, 0)), 0)}` },
      { label: 'Worst Offender', value: worst ? `${worst[0]} (${worst[1]}x)` : '—' },
      { label: 'Today', value: todayItems.some((i) => i.log_today && i.habit_type === 'bad') ? 'Slipped' : 'Clean' },
    ];
  }, [overviewDays, todayItems]);

  return (
    <HtHabitRowShell
      title="Daily Bad Habits"
      tabsLabel="Filter bad habits"
      total={habits.length}
      doneToday={sorted.filter((h) => loggedToday.has(h.id)).length}
      cards={(onlyToday) =>
        (onlyToday ? sorted.filter((h) => loggedToday.has(h.id)) : sorted).map((h) => (
          <HtBadHabitCard key={h.id} habit={h} loggedToday={loggedToday.has(h.id)} busy={busy === h.id} onAdmit={admit} daysCaught={caughtOf(h)} />
        ))
      }
      overview={overview}
      empty={{
        all: { title: 'No bad habits tracked', text: 'Add one to hold yourself accountable.' },
        today: { title: 'Clean today', text: 'No slips admitted today. Keep it up.' },
      }}
      onCreate={onCreate}
      createLabel="New Bad Habit"
    />
  );
};
