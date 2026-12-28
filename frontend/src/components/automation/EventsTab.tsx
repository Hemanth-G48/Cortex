import { DeadLetters } from './DeadLetters';
import { EventRules } from './EventRules';
import './automationCentre.css';

/** Events tab (P9-G): event rules with their last dispatch, then the dead-letter list with manual retry. */
export function EventsTab() {
  return (
    <div className="ac-stack">
      <EventRules />
      <DeadLetters />
    </div>
  );
}
