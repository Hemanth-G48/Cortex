import type { KbLearnerState } from '../../services/api/types/kb';

/**
 * Six-state learner label with its reason sentence (P6-09, P6-12, P6-INT-2).
 *
 * The reason comes from the engine as a fixed template, so it is shown as
 * text, not as a score. Renders nothing for a missing or unknown state, so an
 * older backend shows no label rather than a wrong one.
 */
const LABELS: Record<KbLearnerState, string> = {
  not_assessed: 'Not assessed',
  insufficient_evidence: 'Insufficient evidence',
  learning: 'Learning',
  developing: 'Developing',
  proficient: 'Proficient',
  strong: 'Strong',
};

/** The state's display name, or null for a missing or unknown state. */
export const stateLabel = (state?: string | null): string | null =>
  state && state in LABELS ? LABELS[state as KbLearnerState] : null;

export const StateLabel = ({ state, reason }: { state?: string | null; reason?: string | null }) => {
  if (!state || !(state in LABELS)) return null;
  return (
    <span className="state-label" data-state={state} style={{ display: 'inline-flex', flexDirection: 'column' }}>
      <span style={{ fontSize: '0.7rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
        {LABELS[state as KbLearnerState]}
      </span>
      {reason && <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>{reason}</span>}
    </span>
  );
};
