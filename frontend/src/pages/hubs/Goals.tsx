import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// Hub stub (C1): every tab renders its existing page, so each old URL works from day one.
// Owner D2 replaces a panel with its migrated, header-less component and clears `legacy`.
const panels = definePanels([
  { id: 'goals', load: named(() => import('../Goals'), 'Goals') },
  { id: 'plan', load: named(() => import('../GoalsSetting'), 'GoalsSetting') },
]);

export const GoalsHub = () => <Hub id="goals" panels={panels} />;
