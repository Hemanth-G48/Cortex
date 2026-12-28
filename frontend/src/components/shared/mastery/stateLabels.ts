import type { KbLearnerState } from '../../../services/api/types/kb';

/** Display names of the six learner states (P6-12). Kept apart from StateLabel.tsx so that file exports only components. */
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

export const isKnownState = (state?: string | null): state is KbLearnerState => !!state && state in LABELS;
