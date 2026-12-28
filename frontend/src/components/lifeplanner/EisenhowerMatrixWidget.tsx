import { Badge, Button, SectionHeader, type Tone } from '../../design/ui';
import type { EisenhowerMatrix, EisenhowerTask } from '../../services/api';
import './life.css';

interface EisenhowerMatrixWidgetProps {
  matrix: EisenhowerMatrix;
  onComplete: (task: EisenhowerTask) => void;
}

const QUADRANTS: { key: keyof EisenhowerMatrix; title: string; action: string; tone: Tone }[] = [
  { key: 'urgent_important', title: 'Urgent & important', action: 'Do first', tone: 'danger' },
  { key: 'important_not_urgent', title: 'Important, not urgent', action: 'Schedule', tone: 'info' },
  { key: 'urgent_not_important', title: 'Urgent, not important', action: 'Delegate', tone: 'warning' },
  { key: 'not_important', title: 'Not important, not urgent', action: 'Delete or postpone', tone: 'neutral' },
];

/** 2x2 Eisenhower matrix. Each quadrant names its action in words (the badge colour only reinforces it). */
export const EisenhowerMatrixWidget = ({ matrix, onComplete }: EisenhowerMatrixWidgetProps) => (
  <section aria-label="Eisenhower matrix">
    <SectionHeader title="Eisenhower matrix" description="Open tasks by urgency and importance." level={2} />
    <div className="lf-matrix">
      {QUADRANTS.map((q) => (
        <section key={q.key} className="lf-panel lf-quadrant" aria-label={q.title}>
          <div className="lf-quadrant-head">
            <h3 className="ds-title-card">{q.title}</h3>
            <Badge tone={q.tone}>{q.action}</Badge>
          </div>
          {matrix[q.key].length === 0 ? (
            <p className="lf-muted">Nothing here.</p>
          ) : (
            <ul className="lf-task-list">
              {matrix[q.key].map((t) => (
                <li key={t.id} className="lf-task">
                  <span className="lf-task-title" title={t.subject_tag ?? undefined}>{t.title}</span>
                  <Button size="sm" variant="ghost" aria-label={`Mark done: ${t.title}`} onClick={() => onComplete(t)}>Done</Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  </section>
);
