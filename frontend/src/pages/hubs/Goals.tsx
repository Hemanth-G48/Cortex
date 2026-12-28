import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// Both tabs are header-less (D2): the hub header carries "New goal".
const panels = definePanels([
  { id: 'goals', load: named(() => import('../Goals'), 'Goals'), legacy: false },
  { id: 'plan', load: named(() => import('../GoalsSetting'), 'GoalsSetting'), legacy: false },
]);

export const GoalsHub = () => <Hub id="goals" panels={panels} />;
