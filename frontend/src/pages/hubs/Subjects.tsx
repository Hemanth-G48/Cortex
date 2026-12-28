import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// E2: every panel is header-less; the hub's Page renders the single h1 and the header actions.
const panels = definePanels([
  { id: 'subjects', load: named(() => import('../Subjects'), 'Subjects'), legacy: false },
  { id: 'catalogue', load: named(() => import('../Browse'), 'Browse'), legacy: false },
  { id: 'import', load: named(() => import('../SyllabusImport'), 'SyllabusImport'), legacy: false },
]);

export const SubjectsHub = () => <Hub id="subjects" panels={panels} />;
