import { useState } from 'react';
import { Button, EmptyState, Field, IconButton, Input, SectionHeader } from '../../design/ui';
import { Check } from '../../design/icons';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import { FITNESS_KEYS } from '../../hooks/useFitnessHubData';
import type { SpecHabitHeatmap } from '../../services/api';
import { plural } from '../../utils/insights';

interface Props {
  habits: SpecHabitHeatmap[];
  onChanged: () => void;
}

const WEEKDAY_ORDER = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Intensity level 1-4 for a heat cell (the cell title and the card's "days completed" text say the same in words). */
function intensity(count: number, completed: boolean): number {
  if (!completed) return 0;
  if (count === 1) return 1;
  if (count === 2) return 2;
  if (count <= 4) return 3;
  return 4;
}

/** Habit tracking heatmaps: the four spec habits as 7x7 grids with an editable goal and "Mark as completed". */
export const FhHabitHeatmaps = ({ habits, onChanged }: Props) => {
  const [editingGoal, setEditingGoal] = useState<number | null>(null);
  const [goalDraft, setGoalDraft] = useState('');

  const saveGoal = useMutation(({ id, goal }: { id: number; goal: string }) => endpoints.habits.setGoal(id, goal), {
    invalidate: [...FITNESS_KEYS, ['habits']],
    success: 'Goal updated',
    error: "Couldn't update the goal",
  });
  const markComplete = useMutation((id: number) => endpoints.habits.logToday(id), {
    invalidate: [...FITNESS_KEYS, ['habits']],
    success: 'Marked as completed',
    error: "Couldn't log today",
  });

  if (habits.length === 0) {
    return (
      <section className="fh-row" id="habits" aria-label="Habit tracking">
        <SectionHeader title="Habit tracking" level={2} />
        <EmptyState compact title="No tracking habits" description="Seed the four spec habits (Workout, 3000 Kcal, 4L water, Supplements) to see heatmaps." />
      </section>
    );
  }

  return (
    <section className="fh-row" id="habits" aria-label="Habit tracking">
      <SectionHeader title="Habit tracking" description="The last 49 days for each habit." level={2} />
      <ul className="fh-heat-grid">
        {habits.map((h) => {
          // Weak spots: weekday columns (Mon-Sun) whose fill % is lowest.
          const columnFill = WEEKDAY_ORDER.map((_, col) => {
            let filled = 0;
            let total = 0;
            h.heatmap_7x7.forEach((cell, i) => { if (i % 7 === col) { total += 1; if (cell.completed) filled += 1; } });
            return { col, pct: total ? filled / total : 0 };
          });
          const minFill = Math.min(...columnFill.map((c) => c.pct));
          const weak = columnFill.filter((c) => c.pct === minFill && c.pct < 0.5);
          const weakLabels = weak.length > 0 ? weak.map((c) => WEEKDAY_ORDER[c.col]).join(', ') : null;
          const marking = markComplete.isPending;

          return (
            <li key={h.id} className="fh-heat-card">
              <div className="fh-heat-head">
                <h3 className="fh-heat-name">{h.name}</h3>
                <span className="fh-heat-percent ds-tabular">{h.percent}%</span>
              </div>
              {editingGoal === h.id ? (
                <form
                  className="fh-goal-edit"
                  onSubmit={(e) => { e.preventDefault(); void saveGoal.mutate({ id: h.id, goal: goalDraft.trim() }).then((r) => { if (r.ok) { setEditingGoal(null); onChanged(); } }); }}
                >
                  <Field label={`Goal for ${h.name}`} hideLabel>
                    <Input value={goalDraft} onChange={(e) => setGoalDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setEditingGoal(null); }} autoFocus />
                  </Field>
                  <IconButton type="submit" size="sm" variant="secondary" aria-label={`Save goal for ${h.name}`} loading={saveGoal.isPending}><Check size={14} /></IconButton>
                </form>
              ) : (
                <div className="fh-heat-goal">
                  <span>{h.goal ?? 'No goal set'}</span>
                  <Button size="sm" variant="ghost" aria-label={`Edit goal for ${h.name}`} onClick={() => { setEditingGoal(h.id); setGoalDraft(h.goal ?? ''); }}>Edit</Button>
                </div>
              )}
              <p className="fh-muted"><strong>{h.days_completed}</strong> {h.days_completed === 1 ? 'day' : 'days'} completed</p>
              <div className="fh-heat-cells" role="img" aria-label={`${h.name}: ${plural(h.days_completed, 'day')} completed in the last 49 days`}>
                {h.heatmap_7x7.map((cell) => (
                  <div key={cell.date} className={`fh-heat-cell filled-${intensity(cell.count, cell.completed)}`} title={`${cell.date}${cell.completed ? ': done' : ''}`} />
                ))}
              </div>
              {weakLabels && <p className="fh-weak">Weak spot: {weakLabels}</p>}
              <Button
                size="sm"
                variant="secondary"
                disabled={marking}
                onClick={() => void markComplete.mutate(h.id).then((r) => { if (r.ok) onChanged(); })}
              >
                ✓ Mark as completed
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
};
