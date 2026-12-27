import { useState } from 'react';
import { Badge, Button, LoadingState, Skeleton, StatCard } from '../design/ui';
import { Plus } from '../design/icons';
import { usePageActions } from '../app/pageContext';
import { PageState } from '../app/PageState';
import type { Goal } from '../services/api';
import { GoalBar, GoalStatusBadge } from '../components/goals/GoalBar';
import { GoalFormDialog } from '../components/goals/GoalFormDialog';
import { useGoalActions, useGoalsData } from '../components/goals/goalActions';
import '../components/taskmanager/tasks.css';

const GoalsSkeleton = () => (
  <div className="tk-page" aria-busy="true">
    <LoadingState label="Loading goals…" compact />
    <div className="tk-stats">{[0, 1, 2].map((i) => <StatCard key={i} label="" value="" loading />)}</div>
    <div className="pj-grid">{[0, 1, 2].map((i) => <div key={i} className="tk-panel tk-skeleton-rows"><Skeleton height="1.25rem" width="60%" /><Skeleton height="0.5rem" /></div>)}</div>
  </div>
);

/** Goals tab: track progress. Header-less ("New goal" lives in the hub header). */
export const Goals = () => {
  const { goals, habits } = useGoalsData();
  const actions = useGoalActions();
  const [dialog, setDialog] = useState<{ goal: Goal | null } | null>(null);

  const openNew = () => setDialog({ goal: null });
  usePageActions(<Button variant="primary" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={openNew}>New goal</Button>);

  const habitName = (g: Goal) => (g.habit_id == null ? null : habits.find((h) => h.id === g.habit_id)?.name ?? 'Linked habit');

  const card = (g: Goal) => {
    const habit = habitName(g);
    return (
      <li key={g.id} className={`tk-panel gl-card${g.is_completed ? ' is-done' : ''}`}>
        <div className="pj-card-head">
          <h2 className="ds-title-card gl-title">{g.title}</h2>
          <GoalStatusBadge goal={g} />
        </div>
        <p className="tk-muted gl-meta">
          {g.quarter} {g.year}
          {g.target_date ? ` · Due ${g.target_date}` : ''}
          {habit ? ` · Habit: ${habit}` : ''}
        </p>
        <GoalBar goal={g} />
        <div className="gl-actions">
          {!g.is_completed && (
            <span className="gl-stepper" role="group" aria-label={`Adjust progress for ${g.title}`}>
              <Button variant="secondary" size="sm" aria-label={`Decrease progress for ${g.title}`} disabled={actions.busy || g.progress_percentage <= 0} onClick={() => void actions.setProgress.mutate({ goal: g, pct: g.progress_percentage - 10 })}>−10%</Button>
              <Button variant="secondary" size="sm" aria-label={`Increase progress for ${g.title}`} disabled={actions.busy || g.progress_percentage >= 100} onClick={() => void actions.setProgress.mutate({ goal: g, pct: g.progress_percentage + 10 })}>+10%</Button>
            </span>
          )}
          {g.is_completed ? (
            <Button variant="ghost" size="sm" aria-label={`Reopen ${g.title}`} disabled={actions.busy} onClick={() => void actions.reopen.mutate(g)}>Reopen</Button>
          ) : (
            <Button variant="primary" size="sm" aria-label={`Mark ${g.title} complete`} disabled={actions.busy} onClick={() => void actions.complete.mutate(g)}>Mark complete</Button>
          )}
          <Button variant="ghost" size="sm" aria-label={`Edit goal ${g.title}`} onClick={() => setDialog({ goal: g })}>Edit</Button>
          <Button variant="ghost" size="sm" aria-label={`Delete goal ${g.title}`} onClick={() => void actions.remove(g)}>Delete</Button>
        </div>
      </li>
    );
  };

  return (
    <div className="tk-page">
      <PageState
        request={goals}
        what="goals"
        skeleton={<GoalsSkeleton />}
        empty={{
          title: 'No goals yet',
          description: 'Set a quarterly goal to track what matters.',
          action: <Button variant="primary" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={openNew}>+ New Goal</Button>,
        }}
      >
        {(all) => {
          const active = all.filter((g) => !g.is_completed);
          const done = all.filter((g) => g.is_completed);
          return (
            <>
              <div className="tk-stats">
                <StatCard label="Total goals" value={all.length} />
                <StatCard label="In progress" value={active.length} />
                <StatCard label="Completed" value={done.length} />
              </div>

              {active.length === 0 ? (
                <p className="tk-panel tk-empty-filter tk-muted" role="status">Every goal is complete. Add a new one to keep going.</p>
              ) : (
                <ul className="pj-grid" aria-label="Active goals">{active.map(card)}</ul>
              )}

              {done.length > 0 && (
                <details className="tk-panel gl-done">
                  <summary>Completed goals <Badge tone="neutral">{done.length}</Badge></summary>
                  <ul className="pj-grid" aria-label="Completed goals">{done.map(card)}</ul>
                </details>
              )}
            </>
          );
        }}
      </PageState>

      {dialog && <GoalFormDialog goal={dialog.goal} habits={habits} save={actions.save} onClose={() => setDialog(null)} />}
    </div>
  );
};
