import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// Hub stub (C1): every tab renders its existing page, so each old URL works from day one.
// Owner D4 replaces a panel with its migrated, header-less component and clears `legacy`.
const panels = definePanels([
  { id: 'main', load: named(() => import('../CalendarScreen'), 'CalendarScreen') },
]);

export const CalendarHub = () => <Hub id="calendar" panels={panels} />;
