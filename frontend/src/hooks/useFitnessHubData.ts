import { useRequest } from '../data/useRequest';
import { endpoints } from '../services/api';
import type { Exercise, MuscleGroupOverview } from '../services/api';

/** One vault hit surfaced beside a fitness widget (audit defects #85, #86). */
export interface VaultNote {
  document_id: number;
  title: string;
  snippet: string;
  /** Which fitness surface this note was searched for. */
  kind: 'weight' | 'diet' | 'pr';
}

/** Every Fitness write invalidates this prefix, so the dashboard and the Workouts view stay in step. */
export const FITNESS_KEYS = [['fitness']];

const STALE_MS = 10_000;

const KEYWORD_QUERIES: { kind: VaultNote['kind']; query: string }[] = [
  { kind: 'weight', query: 'weight goal' },
  { kind: 'diet', query: 'diet nutrition meal plan' },
  { kind: 'pr', query: 'personal record PR max lift' },
];

/**
 * Search the vault for the phrases each fitness widget cares about, so the weight-goal / diet-plan / PR cards can
 * merge relevant notes (defects #85, #86). Fails soft: a failed search simply contributes no notes.
 */
const collectVaultNotes = async (): Promise<VaultNote[]> => {
  const results = await Promise.allSettled(KEYWORD_QUERIES.map((k) => endpoints.kb.search.run(k.query, { mode: 'hybrid', page_size: 5 })));
  const notes: VaultNote[] = [];
  const seen = new Set<number>();
  results.forEach((r, i) => {
    if (r.status !== 'fulfilled') return;
    for (const item of r.value.items ?? []) {
      if (seen.has(item.document_id)) continue;
      seen.add(item.document_id);
      notes.push({ document_id: item.document_id, title: item.title, snippet: item.snippet, kind: KEYWORD_QUERIES[i].kind });
    }
  });
  return notes;
};

export const useFitnessSummary = () => useRequest(['fitness', 'summary'], () => endpoints.fitnessHub.summary(), { staleTime: STALE_MS });
export const useWorkouts = () => useRequest(['fitness', 'workouts'], () => endpoints.fitness.workouts(), { staleTime: STALE_MS });
export const useFitnessGoals = () => useRequest(['fitness', 'goals'], () => endpoints.fitness.goals(), { staleTime: STALE_MS });

/**
 * The Fitness dashboard's data: the aggregated summary (every widget reads it), plus the pieces it does not carry.
 * Only the summary gates the page; the rest fail soft into a notice with Retry (`secondaryErrors`).
 */
export function useFitnessHubData() {
  const summary = useFitnessSummary();
  const workouts = useWorkouts();
  const expenses = useRequest(['fitness', 'expenses'], () => endpoints.fitnessHub.expenses(), { staleTime: STALE_MS });
  const exercises = useRequest(['fitness', 'exercises'], () => endpoints.fitnessHub.exercises(), { staleTime: STALE_MS });
  // Shared XP wallet from the Quest Centre board (defect #87): same cache key as the Quest Centre hub.
  const board = useRequest(['quest-centre', 'board'], () => endpoints.questCentre.board(), { staleTime: STALE_MS });
  const vaultNotes = useRequest(['fitness', 'vault-notes'], collectVaultNotes, { staleTime: 60_000 });

  const failed = [
    workouts.status === 'error' && 'workouts',
    expenses.status === 'error' && 'expenses',
    exercises.status === 'error' && 'exercises',
  ].filter((x): x is string => !!x);

  const retry = () => {
    if (workouts.status === 'error') workouts.reload();
    if (expenses.status === 'error') expenses.reload();
    if (exercises.status === 'error') exercises.reload();
  };

  return { summary, workouts, expenses, exercises, board, vaultNotes, secondaryErrors: failed, retrySecondary: retry };
}

/** Exercises grouped by muscle group id, from the flat exercise list. */
export const groupExercises = (groups: MuscleGroupOverview[], all: Exercise[]): Record<number, Exercise[]> => {
  const out: Record<number, Exercise[]> = {};
  for (const g of groups) out[g.id] = all.filter((e) => e.muscle_group_id === g.id);
  return out;
};
