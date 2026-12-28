import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// D2: the Tasks panel is header-less content under the hub's Page (title + "New task" action).
const panels = definePanels([
  { id: 'main', load: named(() => import('../Tasks'), 'Tasks'), legacy: false },
]);

export const TasksHub = () => <Hub id="tasks" panels={panels} />;
