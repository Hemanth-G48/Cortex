import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// D2: both tabs are header-less content under the hub's Page (the Board tab was /vault).
const panels = definePanels([
  { id: 'projects', load: named(() => import('../Projects'), 'Projects'), legacy: false },
  { id: 'board', load: named(() => import('../VaultDashboard'), 'VaultDashboard'), legacy: false },
]);

export const ProjectsHub = () => <Hub id="projects" panels={panels} />;
