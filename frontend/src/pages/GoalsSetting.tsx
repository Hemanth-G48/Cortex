import { useMemo, useState } from 'react';
import { Button, LoadingState, Skeleton, StatCard } from '../design/ui';
import { Plus } from '../design/icons';
import { usePageActions } from '../app/pageContext';
import { PageState } from '../app/PageState';
import { useRequest } from '../data/useRequest';
import { endpoints } from '../services/api';
import type { Goal } from '../services/api';
import { GoalBar, GoalStatusBadge } from '../components/goals/GoalBar';
import { GoalFormDialog } from '../components/goals/GoalFormDialog';
import { useGoalActions, useGoalsData } from '../components/goals/goalActions';
import '../components/taskmanager/tasks.css';

const PlanSkeleton = () => (
  <div className="tk-page" aria-busy="true">
    <LoadingState label="Loading goals…" compact />
    <div className="tk-stats">{[0, 1, 2].map((i) => <StatCard key={i} label="" value="" loading />)}</div>
    <div className="tk-panel tk-skeleton-rows"><Skeleton height="1.25rem" width="30%" /><Skeleton height="2.5rem" /><Skeleton height="2.5rem" /></div>
  </div>
);

interface Dialog { goal: Goal | null; title?: string }

/** Plan tab: goals laid out by year and quarter, plus suggestions from the weekly review. */
export const GoalsSetting = () => {
  const { goals, habits } = useGoalsData();
  const actions = useGoalActions();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  // Defect #51: suggestions come from the weekly-review engine. Best-effort: no suggestions on failure.
  const review = useRequest(['kb', 'weekly-review', 'overview'], () => endpoints.kb.weeklyReview.overview().then((wr) => wr.derived_goals.map((g) => g.title)).catch(() => [] as string[]));

  const openNew = () => setDialog({ goal: null });
  usePageActions(<Button variant="primary" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={openNew}>New goal</Button>);

  const habitName = (g: Goal) => (g.habit_id == null ? null : habits.find((h) => h.id === g.habit_id)?.name ?? 'Linked habit');

  const suggestions = useMemo(() => {
    const have = new Set((goals.data ?? []).map((g) => g.title.trim().toLowerCase()));
    return (review.data ?? []).filter((t) => !have.has(t.trim().toLowerCase())).slice(0, 5);
  }, [goals.data, review.data]);

  return (
    <div className="tk-page">
      <PageState
        request={goals}
        what="goals"
        skeleton={<PlanSkeleton />}
        empty={{
          title: 'No goals yet',
          description: 'Create your first goal, then plan it by quarter here.',
          action: <Button variant="primary" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={openNew}>+ New Goal</Button>,
        }}
      >
        {(all) => {
          const groups = new Map<string, Goal[]>();
          [...all]
            .sort((a, b) => b.year - a.year || b.quarter.localeCompare(a.quarter))
            .forEach((g) => groups.set(`${g.quarter} ${g.year}`, [...(groups.get(`${g.quarter} ${g.year}`) ?? []), g]));
          return (
            <>
              <div className="tk-stats">
                <StatCard label="Total goals" value={all.length} />
                <StatCard label="Completed" value={all.filter((g) => g.is_completed).length} />
                <StatCard label="Habit goals" value={all.filter((g) => g.habit_id != null).length} />
              </div>

              {suggestions.length > 0 && (
                <section className="tk-panel gl-suggest" aria-label="Suggestions from weekly review">
                  <h2 className="ds-title-card">Suggested from your weekly review</h2>
                  <ul className="gl-chips">
                    {suggestions.map((t) => (
                      <li key={t}><Button variant="secondary" size="sm" onClick={() => setDialog({ goal: null, title: t })}>+ {t}</Button></li>
                    ))}
                  </ul>
                </section>
              )}

              {[...groups.entries()].map(([label, rows]) => {
                const avg = Math.round(rows.reduce((s, g) => s + g.progress_percentage, 0) / rows.length);
                return (
                  <section key={label} className="tk-panel gl-group" aria-label={label}>
                    <div className="gl-group-head">
                      <h2 className="ds-title-card">{label}</h2>
                      <span className="tk-muted">{rows.length} {rows.length === 1 ? 'goal' : 'goals'} · {avg}% average</span>
                    </div>
                    <ul className="gl-rows">
                      {rows.map((g) => {
                        const habit = habitName(g);
                        return (
                          <li key={g.id} className={`gl-row${g.is_completed ? ' is-done' : ''}`}>
                            <div className="gl-row-main">
                              <span className="gl-row-title">{g.title}</span>
                              <span className="tk-muted gl-meta">
                                {g.target_date ? `Due ${g.target_date}` : 'No target date'}
                                {habit ? ` · Habit: ${habit}` : ''}
                              </span>
                            </div>
                            <span className="gl-row-badge"><GoalStatusBadge goal={g} /></span>
                            <GoalBar goal={g} />
                            <div className="gl-row-actions">
                              <Button variant="ghost" size="sm" aria-label={`Edit goal ${g.title}`} onClick={() => setDialog({ goal: g })}>Edit</Button>
                              <Button variant="ghost" size="sm" aria-label={`Delete goal ${g.title}`} onClick={() => void actions.remove(g)}>Delete</Button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                );
              })}
            </>
          );
        }}
      </PageState>

      {dialog && <GoalFormDialog goal={dialog.goal} initialTitle={dialog.title} habits={habits} save={actions.save} onClose={() => setDialog(null)} />}
    </div>
  );
};
