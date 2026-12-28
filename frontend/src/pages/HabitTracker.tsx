import { useMemo, useState } from 'react';
import { Button, SectionHeader, Skeleton, StatCard } from '../design/ui';
import { Plus } from '../design/icons';
import { usePageActions } from '../app/pageContext';
import { PageState } from '../app/PageState';
import { useRequest } from '../data/useRequest';
import { endpoints } from '../services/api';
import type { Habit } from '../services/api';
import { HabitFormDialog } from '../components/habits/HabitFormDialog';
import { HabitRow } from '../components/habits/HabitRow';
import { useHabitActions, useHabits, useHabitsToday } from '../components/habits/habitData';
import '../components/habits/habits.css';

/** Same key as the Overview card: one request when both are used in a session. */
const TODAY_OVERVIEW_KEY = ['today', 'overview'] as const;

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2);

const TodaySkeleton = () => (
  <div className="hb-page" aria-busy="true">
    <span role="status" className="ds-sr-only">Loading habits…</span>
    <div className="hb-stats">{[0, 1, 2, 3].map((i) => <StatCard key={i} label="" value="" loading />)}</div>
    <div className="hb-panel hb-skeleton-rows">{[0, 1, 2].map((i) => <Skeleton key={i} height="2.5rem" />)}</div>
  </div>
);

/**
 * Today tab: the daily list. Unlogged habits first, then what is done; the habits that line up with today's
 * Second Brain focus come first within each group, then by streak. Header-less ("New Habit" is in the hub header).
 */
export const HabitTracker = () => {
  const habits = useHabits();
  const today = useHabitsToday();
  const overview = useRequest(TODAY_OVERVIEW_KEY, () => endpoints.kb.today.overview());
  const actions = useHabitActions();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Habit | null>(null);

  const openNew = () => setCreating(true);
  usePageActions(<Button variant="primary" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={openNew}>New Habit</Button>);

  const loggedToday = useMemo(() => new Set((today.data ?? []).filter((i) => i.log_today).map((i) => i.id)), [today.data]);

  // Today's focus comes from the live next-action engine (GET /api/kb/today -> morning.next_actions).
  const focusTerms = useMemo(() => {
    const terms = new Set<string>();
    for (const action of overview.data?.morning?.next_actions ?? []) words(action.topic_name).forEach((t) => terms.add(t));
    return terms;
  }, [overview.data]);
  const boost = (h: Habit) => words(h.name).filter((t) => focusTerms.has(t)).length;

  return (
    <div className="hb-page">
      <PageState
        request={habits}
        what="habits"
        skeleton={<TodaySkeleton />}
        empty={{
          title: 'No habits yet',
          description: 'Create your first habit to start building streaks.',
          action: <Button variant="primary" onClick={openNew}>New Habit</Button>,
        }}
      >
        {(list) => {
          const sorted = [...list].sort((a, b) => boost(b) - boost(a) || b.current_streak - a.current_streak);
          const todo = sorted.filter((h) => !loggedToday.has(h.id));
          const done = sorted.filter((h) => loggedToday.has(h.id));
          const topStreak = Math.max(0, ...list.map((h) => h.longest_streak));
          const row = (h: Habit) => (
            <HabitRow
              key={h.id}
              habit={h}
              done={loggedToday.has(h.id)}
              inFocus={boost(h) > 0}
              busy={actions.busy}
              onLog={(habit) => void actions.logToday.mutate({ habit })}
              onEdit={(habit) => setEditing(habit)}
              onArchive={(habit) => void actions.archive(habit)}
              onDelete={(habit) => void actions.remove(habit)}
            />
          );
          return (
            <>
              <div className="hb-stats">
                <StatCard label="Active habits" value={list.length} />
                <StatCard label="Done today" value={`${done.length} of ${list.length}`} />
                <StatCard label="Total streaks" value={list.reduce((s, h) => s + h.current_streak, 0)} hint="Days, all habits" />
                <StatCard label="Top streak" value={`${topStreak}d`} hint="Longest run so far" />
              </div>

              {today.status === 'error' && (
                <p role="status" className="hb-note">
                  Couldn&apos;t check which habits you already logged today, so the buttons below may be out of date.{' '}
                  <button type="button" className="app-link-button" onClick={today.reload}>Retry</button>
                </p>
              )}

              {todo.length > 0 && (
                <section className="hb-panel hb-panel-flush" aria-label="To do today">
                  <SectionHeader level={2} title={`To do today (${todo.length})`} className="hb-section-head" />
                  <ul className="hb-list">{todo.map(row)}</ul>
                </section>
              )}
              {todo.length === 0 && (
                <p role="status" className="hb-panel hb-allclear">All habits are logged for today. Nice work.</p>
              )}
              {done.length > 0 && (
                <section className="hb-panel hb-panel-flush" aria-label="Done today">
                  <SectionHeader level={2} title={`Done today (${done.length})`} className="hb-section-head" />
                  <ul className="hb-list">{done.map(row)}</ul>
                </section>
              )}
            </>
          );
        }}
      </PageState>

      {creating && <HabitFormDialog create={actions.create} update={actions.update} onClose={() => setCreating(false)} />}
      {editing && <HabitFormDialog key={editing.id} create={actions.create} update={actions.update} habit={editing} onClose={() => setEditing(null)} />}
    </div>
  );
};
