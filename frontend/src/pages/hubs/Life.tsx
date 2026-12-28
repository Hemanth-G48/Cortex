import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// H2: every tab is header-less content under the hub Page (title + per-tab actions via usePageActions).
const panels = definePanels([
  { id: 'planner', load: named(() => import('../LifePlannerDashboard'), 'LifePlannerDashboard'), legacy: false },
  { id: 'areas', load: named(() => import('../LifeAreas'), 'LifeAreas'), legacy: false },
  { id: 'journal', load: named(() => import('../Journal'), 'Journal'), legacy: false },
  { id: 'sleep', load: named(() => import('../SleepScreen'), 'SleepScreen'), legacy: false },
  {
    id: 'fitness',
    load: named(() => import('../FitnessHubDashboard'), 'FitnessHubDashboard'),
    views: { workouts: named(() => import('../Fitness'), 'Fitness') },
    legacy: false,
  },
]);

export const LifeHub = () => <Hub id="life" panels={panels} />;
