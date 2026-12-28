import { useState } from 'react';
import { Badge, EmptyState, SectionHeader, Tabs } from '../../design/ui';
import type { Exercise, MuscleGroupOverview } from '../../services/api';

interface Props {
  groups: MuscleGroupOverview[];
  allExercises: Exercise[];
  exerciseByGroup: Record<number, Exercise[]>;
}

/** Exercises: "By muscle group" or the flat "All exercises" list, each with its sets, reps and weight. */
export const FhExerciseTabs = ({ groups, allExercises, exerciseByGroup }: Props) => {
  const [view, setView] = useState<'by-muscle' | 'all'>('by-muscle');

  return (
    <section className="fh-row" id="exercises" aria-label="Exercises">
      <SectionHeader title="Exercises" level={2} />
      <Tabs
        label="Exercise view"
        value={view}
        onChange={(id) => setView(id as 'by-muscle' | 'all')}
        items={[{ id: 'by-muscle', label: 'By muscle group' }, { id: 'all', label: 'All exercises' }]}
      />
      {view === 'by-muscle' ? (
        groups.length === 0 ? (
          <EmptyState compact title="No muscle groups" description="Add a muscle group to browse exercises by target area." />
        ) : (
          <ul className="fh-exercise-grid">
            {groups.map((g) => {
              const list = exerciseByGroup[g.id] ?? [];
              return (
                <li key={g.id} className="fh-exercise-card">
                  <div className="fh-exercise-head">
                    <h3 className="fh-exercise-name">{g.name}</h3>
                    <Badge tone={g.body_part === 'Lower' ? 'success' : 'info'} icon={false}>{g.body_part}</Badge>
                  </div>
                  {list.length === 0 ? (
                    <p className="fh-muted">No exercises yet.</p>
                  ) : (
                    <ul className="fh-set-list">
                      {list.map((ex) => (
                        <li key={ex.id}>
                          <span className="fh-set-label">{ex.name}</span>
                          <span className="fh-muted ds-tabular">{ex.sets} × {ex.reps} @ {ex.weight}kg</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )
      ) : allExercises.length === 0 ? (
        <EmptyState compact title="No exercises" description="Add exercises from Quick actions to populate this list." />
      ) : (
        <ul className="fh-exercise-grid">
          {allExercises.map((ex) => {
            const group = groups.find((g) => g.id === ex.muscle_group_id);
            return (
              <li key={ex.id} className="fh-exercise-card">
                <div className="fh-exercise-head">
                  <h3 className="fh-exercise-name">{ex.name}</h3>
                  {group && <Badge tone="neutral" icon={false}>{group.name}</Badge>}
                </div>
                <p className="fh-muted ds-tabular">{ex.sets} sets × {ex.reps} reps @ {ex.weight}kg</p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};
