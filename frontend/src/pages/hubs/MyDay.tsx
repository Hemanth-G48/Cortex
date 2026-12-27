import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// Hub stub (C1): every tab renders its existing page, so each old URL works from day one.
// Owner D1 replaces a panel with its migrated, header-less component and clears `legacy`.
const panels = definePanels([
  { id: 'day', load: named(() => import('../Today'), 'Today') },
  { id: 'week', load: named(() => import('../WeeklyReview'), 'WeeklyReview') },
  { id: 'focus', load: named(() => import('../Pomodoro'), 'Pomodoro') },
]);

export const MyDayHub = () => <Hub id="my-day" panels={panels} />;
