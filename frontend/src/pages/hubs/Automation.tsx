import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// Hub stub (C1): every tab renders its existing page, so each old URL works from day one.
// Owner G3 replaces a panel with its migrated, header-less component and clears `legacy`.
const panels = definePanels([
  { id: 'health', load: named(() => import('../Workflows'), 'Workflows') },
]);

export const AutomationHub = () => <Hub id="automation" panels={panels} />;
