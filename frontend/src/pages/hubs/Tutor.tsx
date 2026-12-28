import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// The one panel is migrated, header-less content (F3); the hub's Page renders the single h1.
const panels = definePanels([
  { id: 'main', load: named(() => import('../Tutor'), 'Tutor'), legacy: false },
]);

export const TutorHub = () => <Hub id="tutor" panels={panels} />;
