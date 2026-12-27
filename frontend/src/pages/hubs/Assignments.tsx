import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// E3: the panel is header-less; the hub's Page renders the single h1 and the header actions.
const panels = definePanels([
  { id: 'main', load: named(() => import('../Assignments'), 'Assignments'), legacy: false },
]);

export const AssignmentsHub = () => <Hub id="assignments" panels={panels} />;
