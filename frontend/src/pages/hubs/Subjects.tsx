import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// Hub stub (C1): every tab renders its existing page, so each old URL works from day one.
// Owner E2 replaces a panel with its migrated, header-less component and clears `legacy`.
const panels = definePanels([
  { id: 'subjects', load: named(() => import('../Subjects'), 'Subjects') },
  { id: 'catalogue', load: named(() => import('../Browse'), 'Browse') },
  { id: 'import', load: named(() => import('../SyllabusImport'), 'SyllabusImport') },
]);

export const SubjectsHub = () => <Hub id="subjects" panels={panels} />;
