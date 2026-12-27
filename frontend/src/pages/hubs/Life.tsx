import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// Hub stub (C1): every tab renders its existing page, so each old URL works from day one.
// Owner H2 replaces a panel with its migrated, header-less component and clears `legacy`.
const panels = definePanels([
  { id: 'planner', load: named(() => import('../LifePlannerDashboard'), 'LifePlannerDashboard') },
  { id: 'areas', load: named(() => import('../LifeAreas'), 'LifeAreas') },
  { id: 'journal', load: named(() => import('../Journal'), 'Journal') },
  { id: 'sleep', load: named(() => import('../SleepScreen'), 'SleepScreen') },
  { id: 'fitness', load: named(() => import('../FitnessHubDashboard'), 'FitnessHubDashboard'), views: { workouts: named(() => import('../Fitness'), 'Fitness') } },
]);

export const LifeHub = () => <Hub id="life" panels={panels} />;
