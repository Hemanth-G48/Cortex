import { useRequest } from '../../data/useRequest';
import { useMutation } from '../../data/useMutation';
import { useConfirm } from '../../design/ui';
import { endpoints } from '../../services/api';
import type { Goal } from '../../services/api';

/** Editable goal fields (everything the form and the progress stepper can change). */
export type GoalInput = Pick<Goal, 'title' | 'quarter' | 'year' | 'habit_id' | 'target_date' | 'progress_percentage'>;

/** Goals and habits for the Goals and Plan tabs: both tabs read the same cached requests (one fetch each). */
export function useGoalsData() {
  const goals = useRequest(['goals'], () => endpoints.goals.list());
  // The habit picker only needs names; a failed load leaves the picker with "No habit".
  const habits = useRequest(['habits'], () => endpoints.habits.list());
  return { goals, habits: habits.data ?? [] };
}

/**
 * One set of goal mutations shared by the Goals and Plan tabs, so both tabs behave the same.
 * The goals API replaces the whole goal on PUT: every update is `{ ...fresh, ...change }` on a freshly
 * fetched copy, never the page snapshot (partial-PUT guard, Phase 7 G-12), so no field is lost.
 */
export function useGoalActions() {
  const confirm = useConfirm();

  const updateFresh = async (id: number, change: Partial<Goal>) => {
    const fresh = (await endpoints.goals.list()).find((g) => g.id === id);
    if (!fresh) throw new Error('That goal no longer exists.');
    return endpoints.goals.update(id, { ...fresh, ...change });
  };

  const save = useMutation(
    ({ id, input }: { id: number | null; input: GoalInput }) =>
      id == null ? endpoints.goals.create({ title: input.title, quarter: input.quarter, year: input.year, habit_id: input.habit_id, target_date: input.target_date, progress_percentage: input.progress_percentage, is_completed: false }) : updateFresh(id, input),
    { invalidate: [['goals']], success: (_r, v) => (v.id == null ? 'Goal created' : 'Goal updated'), error: "Couldn't save the goal" },
  );

  const complete = useMutation(
    async (g: Goal) => {
      const done = await endpoints.goals.complete(g.id);
      // Defect #52: completing a goal is also written into the vault day note (Reflections).
      // Best-effort: a vault without a reachable daily-life folder still completes the goal.
      endpoints.kb.reflections.create({ content: `Goal achieved: ${g.title}`, kind: 'goal' }).catch(() => {});
      return done;
    },
    { invalidate: [['goals']], success: (_r, g) => `Goal complete: ${g.title}`, error: "Couldn't complete the goal" },
  );

  const reopen = useMutation((g: Goal) => updateFresh(g.id, { is_completed: false }), {
    invalidate: [['goals']], success: (_r, g) => `Reopened: ${g.title}`, error: "Couldn't reopen the goal",
  });

  const setProgress = useMutation(
    ({ goal, pct }: { goal: Goal; pct: number }) => updateFresh(goal.id, { progress_percentage: Math.max(0, Math.min(100, Math.round(pct))) }),
    { invalidate: [['goals']], error: "Couldn't update progress" },
  );

  const del = useMutation((g: Goal) => endpoints.goals.delete(g.id), {
    invalidate: [['goals']], success: 'Goal deleted', error: "Couldn't delete the goal",
  });

  /** Ask first, then delete. Resolves true when the goal was deleted. */
  const remove = async (g: Goal): Promise<boolean> => {
    const ok = await confirm({ title: `Delete “${g.title}”?`, message: 'This permanently removes the goal. It cannot be undone.', confirmLabel: 'Delete', tone: 'danger' });
    if (!ok) return false;
    return (await del.mutate(g)).ok;
  };

  return { save, complete, reopen, setProgress, remove, busy: complete.isPending || reopen.isPending || setProgress.isPending || del.isPending };
}
