import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// H3: every tab is header-less content under the hub Page (title + per-tab actions).
const panels = definePanels([
  { id: 'overview', load: named(() => import('../QuestCentreDashboard'), 'QuestCentreDashboard'), legacy: false },
  { id: 'quests', load: named(() => import('../Quests'), 'Quests'), legacy: false },
  { id: 'missions', load: named(() => import('../Missions'), 'Missions'), legacy: false },
  { id: 'rewards', load: named(() => import('../Rewards'), 'Rewards'), legacy: false },
  { id: 'character', load: named(() => import('../Character'), 'Character'), legacy: false },
  { id: 'leaderboard', load: named(() => import('../Leaderboard'), 'Leaderboard'), legacy: false },
  { id: 'weekly', load: named(() => import('../RPGDashboard'), 'RPGDashboard'), legacy: false },
]);

export const QuestCentreHub = () => <Hub id="quest-centre" panels={panels} />;
