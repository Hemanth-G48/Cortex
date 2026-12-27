import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// D1: the Overview renders header-less inside the hub's Page (title "Overview"; its actions come through
// usePageActions), so `legacy` is off.
const panels = definePanels([
  { id: 'main', load: named(() => import('../Dashboard'), 'Dashboard'), legacy: false },
]);

export const OverviewHub = () => <Hub id="overview" panels={panels} />;
