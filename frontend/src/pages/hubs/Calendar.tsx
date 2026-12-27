import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// D4: the calendar is header-less content under the hub's Page (title + "New task" / "New event" actions).
const panels = definePanels([
  { id: 'main', load: named(() => import('../CalendarScreen'), 'CalendarScreen'), legacy: false },
]);

export const CalendarHub = () => <Hub id="calendar" panels={panels} />;
