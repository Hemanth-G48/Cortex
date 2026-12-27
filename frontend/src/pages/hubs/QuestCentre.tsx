import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// Hub stub (C1): every tab renders its existing page, so each old URL works from day one.
// Owner H3 replaces a panel with its migrated, header-less component and clears `legacy`.
const panels = definePanels([
  { id: 'overview', load: named(() => import('../QuestCentreDashboard'), 'QuestCentreDashboard') },
  { id: 'quests', load: named(() => import('../Quests'), 'Quests') },
  { id: 'missions', load: named(() => import('../Missions'), 'Missions') },
  { id: 'rewards', load: named(() => import('../Rewards'), 'Rewards') },
  { id: 'character', load: named(() => import('../Character'), 'Character') },
  { id: 'leaderboard', load: named(() => import('../Leaderboard'), 'Leaderboard') },
  { id: 'weekly', load: named(() => import('../RPGDashboard'), 'RPGDashboard') },
]);

export const QuestCentreHub = () => <Hub id="quest-centre" panels={panels} />;
