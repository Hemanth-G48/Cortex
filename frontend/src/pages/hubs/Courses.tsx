import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// E1: the three tab panels are header-less; the hub's Page renders the one h1 and the header actions.
const panels = definePanels([
  { id: 'courses', load: named(() => import('../Courses'), 'Courses'), legacy: false },
  { id: 'timetable', load: named(() => import('../Schedule'), 'Schedule'), legacy: false },
  { id: 'grades', load: named(() => import('../Grades'), 'Grades'), legacy: false },
]);

export const CoursesHub = () => <Hub id="courses" panels={panels} />;
