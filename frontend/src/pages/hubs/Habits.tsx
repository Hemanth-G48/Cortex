import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// Hub stub (C1): every tab renders its existing page, so each old URL works from day one.
// Owner D3 replaces a panel with its migrated, header-less component and clears `legacy`.
const panels = definePanels([
  { id: 'today', load: named(() => import('../HabitTracker'), 'HabitTracker') },
  { id: 'gamified', load: named(() => import('../GamifiedHabitTracker'), 'GamifiedHabitTracker') },
  { id: 'logs', load: named(() => import('../HabitLogs'), 'HabitLogs') },
  { id: 'reports', load: named(() => import('../HabitReport'), 'HabitReport') },
  { id: 'archived', load: named(() => import('../ArchiveHabits'), 'ArchiveHabits') },
]);

export const HabitsHub = () => <Hub id="habits" panels={panels} />;
