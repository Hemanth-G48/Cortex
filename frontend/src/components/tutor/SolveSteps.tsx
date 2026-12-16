import type { SolveStep } from '../../services/api';

// GAP-08: the plan a Deep Solve turn worked through, one line per step.
export function SolveSteps({ steps }: { steps: SolveStep[] }) {
  if (!steps.length) return null;
  return (
    <ol
      aria-label="Solve steps"
      style={{ margin: '0.6rem 0 0', paddingLeft: '1.2rem', fontSize: '0.78rem', color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}
    >
      {steps.map((s, i) => (
        <li key={i}>
          <strong style={{ color: 'var(--text-primary)' }}>{s.goal}</strong>
          {s.status === 'done' && s.result && <div style={{ marginTop: '0.15rem' }}>{s.result}</div>}
          {s.status === 'failed' && <div style={{ color: '#f59e0b', marginTop: '0.15rem' }}>This step could not be worked out.</div>}
        </li>
      ))}
    </ol>
  );
}
