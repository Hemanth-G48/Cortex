import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// Habits hub (D3): every tab is header-less content under the hub's Page (one h1, "New Habit" in its header).
const panels = definePanels([
  { id: 'today', load: named(() => import('../HabitTracker'), 'HabitTracker'), legacy: false },
  { id: 'gamified', load: named(() => import('../GamifiedHabitTracker'), 'GamifiedHabitTracker'), legacy: false },
  { id: 'logs', load: named(() => import('../HabitLogs'), 'HabitLogs'), legacy: false },
  { id: 'reports', load: named(() => import('../HabitReport'), 'HabitReport'), legacy: false },
  { id: 'archived', load: named(() => import('../ArchiveHabits'), 'ArchiveHabits'), legacy: false },
]);

export const HabitsHub = () => <Hub id="habits" panels={panels} />;
