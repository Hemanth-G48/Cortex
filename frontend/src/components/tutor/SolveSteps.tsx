import type { SolveStep } from '../../services/api';
import { Badge } from '../../design/ui';

// GAP-08: the plan a Deep Solve turn worked through, one line per step.
export function SolveSteps({ steps }: { steps: SolveStep[] }) {
  if (!steps.length) return null;
  return (
    <ol aria-label="Solve steps" className="tut-steps">
      {steps.map((s, i) => (
        <li key={i} className="tut-step">
          <strong className="tut-step-goal">{s.goal}</strong>
          {s.status === 'done' && s.result && <div className="tut-step-result">{s.result}</div>}
          {s.status === 'failed' && (
            <div className="tut-step-result">
              <Badge tone="warning">Not solved</Badge> This step could not be worked out.
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}
