import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// Hub stub (C1): every tab renders its existing page, so each old URL works from day one.
// Owner E1 replaces a panel with its migrated, header-less component and clears `legacy`.
const panels = definePanels([
  { id: 'courses', load: named(() => import('../Courses'), 'Courses') },
  { id: 'timetable', load: named(() => import('../Schedule'), 'Schedule') },
  { id: 'grades', load: named(() => import('../Grades'), 'Grades') },
]);

export const CoursesHub = () => <Hub id="courses" panels={panels} />;
