import { isKnownState, stateLabel } from './stateLabels';
import '../dashboard/dash.css';

/**
 * Six-state learner label with its reason sentence (P6-09, P6-12, P6-INT-2).
 *
 * The reason comes from the engine as a fixed template, so it is shown as
 * text, not as a score. Renders nothing for a missing or unknown state, so an
 * older backend shows no label rather than a wrong one.
 */
export const StateLabel = ({ state, reason }: { state?: string | null; reason?: string | null }) => {
  if (!isKnownState(state)) return null;
  return (
    <span className="state-label md-state" data-state={state}>
      <span className="md-state-name">{stateLabel(state)}</span>
      {reason && <span className="md-state-reason">{reason}</span>}
    </span>
  );
};
