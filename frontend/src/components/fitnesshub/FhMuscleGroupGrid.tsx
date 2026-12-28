import { useState } from 'react';
import { Badge, EmptyState, SectionHeader } from '../../design/ui';
import { MuscleDiagram } from './MuscleDiagram';
import type { Exercise, MuscleGroupOverview } from '../../services/api';

interface Props {
  groups: MuscleGroupOverview[];
  /** Exercises by muscle group id (already loaded: expanding a card needs no request). */
  exerciseByGroup: Record<number, Exercise[]>;
}

/** Muscle groups: one button card per group; expanding shows that group's exercises. */
export const FhMuscleGroupGrid = ({ groups, exerciseByGroup }: Props) => {
  const [expanded, setExpanded] = useState<number | null>(null);

  if (groups.length === 0) {
    return (
      <section className="fh-row" id="muscles" aria-label="Muscle groups">
        <SectionHeader title="Muscle groups" level={2} />
        <EmptyState compact title="No muscle groups" description="Add a muscle group from Quick actions to browse exercises by target area." />
      </section>
    );
  }

  return (
    <section className="fh-row" id="muscles" aria-label="Muscle groups">
      <SectionHeader title="Muscle groups" description="Select a group to see its exercises." level={2} />
      <ul className="fh-muscle-grid">
        {groups.map((g) => {
          const open = expanded === g.id;
          const list = exerciseByGroup[g.id] ?? [];
          return (
            <li key={g.id} className={`fh-muscle-card ${g.body_part.toLowerCase()}${open ? ' is-open' : ''}`}>
              <button type="button" className="fh-muscle-toggle" aria-expanded={open} onClick={() => setExpanded(open ? null : g.id)}>
                <span className="fh-muscle-svg-wrap" aria-hidden="true"><MuscleDiagram muscle={g.name} /></span>
                <span className="fh-muscle-name">{g.name}</span>
                <span className="fh-muscle-meta">
                  <Badge tone={g.body_part === 'Lower' ? 'success' : 'info'} icon={false}>{g.body_part}</Badge>
                  <span>Total Exercises: {g.exercise_count}</span>
                </span>
              </button>
              {open && (
                <div className="fh-muscle-expanded">
                  {list.length === 0 ? (
                    <p className="fh-muted">No exercises yet.</p>
                  ) : (
                    <ul className="fh-expand-list">
                      {list.map((ex) => (
                        <li key={ex.id}><span>{ex.name}</span><span className="fh-muted ds-tabular">{ex.sets}×{ex.reps} @ {ex.weight}kg</span></li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
};
