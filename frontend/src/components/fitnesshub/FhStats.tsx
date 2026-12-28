import { StatCard } from '../../design/ui';

interface FhStatsProps {
  workoutCount: number;
  totalCalories: number;
  activePlans: number;
  /** Shared XP wallet from the Quest Centre board (defect #87). */
  level?: number | null;
  totalXp?: number | null;
}

/** Fitness dashboard summary strip: workouts, calories, active diet plans and the shared XP level. */
export const FhStats = ({ workoutCount, totalCalories, activePlans, level, totalXp }: FhStatsProps) => (
  <div className="fh-stats">
    <StatCard label="Workouts" value={workoutCount} />
    <StatCard label="Calories burned" value={totalCalories.toLocaleString()} />
    <StatCard label="Active diet plans" value={activePlans} />
    {totalXp != null && <StatCard label={`Level ${level ?? 1}`} value={`${totalXp.toLocaleString()} XP`} hint="Shared with Quest Centre" />}
  </div>
);
