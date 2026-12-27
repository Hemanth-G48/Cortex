import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// E3: the panel is header-less; the hub's Page renders the single h1 and the header actions.
const panels = definePanels([
  { id: 'main', load: named(() => import('../Exams'), 'Exams'), legacy: false },
]);

export const ExamsHub = () => <Hub id="exams" panels={panels} />;
