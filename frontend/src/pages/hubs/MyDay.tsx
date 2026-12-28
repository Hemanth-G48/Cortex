import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// D1: the three tabs are header-less content inside the hub's Page (title "My Day"; actions come through
// usePageActions), so `legacy` is off. The focus timer keeps its state in localStorage (usePomodoro), so a
// tab switch never loses a running session.
const panels = definePanels([
  { id: 'day', load: named(() => import('../Today'), 'Today'), legacy: false },
  { id: 'week', load: named(() => import('../WeeklyReview'), 'WeeklyReview'), legacy: false },
  { id: 'focus', load: named(() => import('../Pomodoro'), 'Pomodoro'), legacy: false },
]);

export const MyDayHub = () => <Hub id="my-day" panels={panels} />;
