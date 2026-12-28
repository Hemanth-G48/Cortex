import { useState } from 'react';
import { Button, Skeleton } from '../design/ui';
import { PageState } from '../app/PageState';
import { useMutation } from '../data/useMutation';
import { endpoints } from '../services/api';
import type { Expense } from '../services/api';
import { FITNESS_KEYS, groupExercises, useFitnessHubData } from '../hooks/useFitnessHubData';
import {
  FhStats, FhQuickActions, FhWeightGoal, FhPRTracker, FhMembership, FhDietPlan, FhCreateModal, FhWeeklySplit,
  FhHabitHeatmaps, FhMuscleGroupGrid, FhExpenseCards, FhExerciseTabs,
} from '../components/fitnesshub';
import type { FhQuickActionKind } from '../components/fitnesshub/FhQuickActions';
import { FitnessViewSwitch } from '../components/fitnesshub/FitnessViewSwitch';
import '../components/fitnesshub/fitnessHub.css';

// Every write invalidates the ['fitness'] cache prefix itself, so the dashboard refetches without the callbacks doing it too.
const noop = () => undefined;

const DashboardSkeleton = () => (
  <div className="fh-layout" aria-busy="true">
    <div className="fh-rail">{[0, 1, 2].map((i) => <Skeleton key={i} height="8rem" />)}</div>
    <div className="fh-main">{[0, 1, 2].map((i) => <Skeleton key={i} height="12rem" />)}</div>
  </div>
);

/**
 * Dashboard view of the Fitness tab (header-less): the summary strip, a rail of weight goal / PRs / diet / membership
 * and five sections (weekly split, habit tracking, muscle groups, expenses, exercises). Only the summary gates the
 * page; a failed workouts / expenses / exercises lookup shows a notice with Retry while everything else stays usable.
 */
export const FitnessHubDashboard = () => {
  const { summary, workouts, expenses, exercises, board, vaultNotes, secondaryErrors, retrySecondary } = useFitnessHubData();
  const [modalKind, setModalKind] = useState<FhQuickActionKind | null>(null);

  const deleteExpense = useMutation((e: Expense) => endpoints.fitnessHub.deleteExpense(e.id), {
    invalidate: FITNESS_KEYS,
    success: (_r, e) => `Deleted “${e.title}”`,
    error: "Couldn't delete the expense",
    undo: (_r, e) => endpoints.fitnessHub.createExpense({ title: e.title, cost: e.cost, category: e.category, date: e.date }),
  });

  return (
    <div className="fh-page">
      <FitnessViewSwitch view="dashboard" />
      <PageState request={summary} isEmpty={() => false} what="the fitness dashboard" skeleton={<DashboardSkeleton />}>
        {(data) => {
          const list = workouts.data ?? [];
          const totalCalories = list.reduce((s, w) => s + (w.calories ?? 0), 0);
          const notes = vaultNotes.data ?? [];
          const groups = data.muscle_groups;
          const allExercises = exercises.data ?? [];
          return (
            <>
              <FhStats
                workoutCount={list.length}
                totalCalories={totalCalories}
                activePlans={data.diet_plans.filter((p) => p.is_active).length}
                level={board.data?.characters.level ?? null}
                totalXp={board.data?.characters.total_xp ?? null}
              />
              {secondaryErrors.length > 0 && (
                <div className="fh-notice" role="alert">
                  <span>Some widgets failed to load: {secondaryErrors.join(', ')}.</span>
                  <Button size="sm" variant="secondary" onClick={retrySecondary}>Retry</Button>
                </div>
              )}
              <div className="fh-layout">
                <aside className="fh-rail" aria-label="Fitness quick facts">
                  <FhQuickActions onCreate={setModalKind} />
                  <FhWeightGoal weightGoal={data.weight_goal} onEdit={() => setModalKind('weight-goal')} vaultNotes={notes.filter((n) => n.kind === 'weight')} />
                  <FhPRTracker records={data.pr_tracker} vaultNotes={notes.filter((n) => n.kind === 'pr')} />
                  <FhDietPlan plans={data.diet_plans} vaultNotes={notes.filter((n) => n.kind === 'diet')} />
                  <FhMembership membership={data.membership} />
                </aside>
                <div className="fh-main">
                  <FhWeeklySplit week1={data.weekly_split?.[1] ?? []} week2={data.weekly_split?.[2] ?? []} workouts={list} onWorkoutLogged={noop} />
                  <FhHabitHeatmaps habits={data.spec_habits} onChanged={noop} />
                  <FhMuscleGroupGrid groups={groups} exerciseByGroup={groupExercises(groups, allExercises)} />
                  <FhExpenseCards
                    expenses={expenses.data ?? []}
                    summary={data.expenses_summary}
                    onDelete={async (e) => { await deleteExpense.mutate(e); }}
                  />
                  <FhExerciseTabs groups={groups} allExercises={allExercises} exerciseByGroup={groupExercises(groups, allExercises)} />
                </div>
              </div>
            </>
          );
        }}
      </PageState>
      {modalKind && (
        <FhCreateModal kind={modalKind} muscleGroups={summary.data?.muscle_groups ?? []} onClose={() => setModalKind(null)} onCreated={noop} />
      )}
    </div>
  );
};
