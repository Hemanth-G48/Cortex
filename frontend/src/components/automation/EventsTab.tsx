import { DeadLetters } from './DeadLetters';
import { EventRules } from './EventRules';
import './automationCentre.css';

/** Events tab (P9-G): dead letters first (the actionable retry), then the event rules and their last dispatch. */
export function EventsTab() {
  return (
    <div className="ac-stack">
      <DeadLetters />
      <EventRules />
    </div>
  );
}
