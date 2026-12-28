import { lazy, type ComponentType } from 'react';
import { DETAIL_ROUTES, HUBS, ONBOARDING_PATH, REDIRECTS } from '../nav';
import { RedirectToTab } from '../RedirectToTab';
import type { AppRoute } from './types';

// Module-scope lazy on purpose: a lazy created inside a component body breaks Suspense.
const page = <K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) =>
  lazy(() => load().then((m) => ({ default: m[name] })));

const hubs: Record<string, ReturnType<typeof page>> = {
  overview: page(() => import('../../pages/hubs/Overview'), 'OverviewHub'),
  'my-day': page(() => import('../../pages/hubs/MyDay'), 'MyDayHub'),
  life: page(() => import('../../pages/hubs/Life'), 'LifeHub'),
  courses: page(() => import('../../pages/hubs/Courses'), 'CoursesHub'),
  subjects: page(() => import('../../pages/hubs/Subjects'), 'SubjectsHub'),
  assignments: page(() => import('../../pages/hubs/Assignments'), 'AssignmentsHub'),
  exams: page(() => import('../../pages/hubs/Exams'), 'ExamsHub'),
  'study-planner': page(() => import('../../pages/hubs/StudyPlanner'), 'StudyPlannerHub'),
  tasks: page(() => import('../../pages/hubs/Tasks'), 'TasksHub'),
  projects: page(() => import('../../pages/hubs/Projects'), 'ProjectsHub'),
  calendar: page(() => import('../../pages/hubs/Calendar'), 'CalendarHub'),
  goals: page(() => import('../../pages/hubs/Goals'), 'GoalsHub'),
  habits: page(() => import('../../pages/hubs/Habits'), 'HabitsHub'),
  'quest-centre': page(() => import('../../pages/hubs/QuestCentre'), 'QuestCentreHub'),
  'second-brain': page(() => import('../../pages/hubs/SecondBrain'), 'SecondBrainHub'),
  tutor: page(() => import('../../pages/hubs/Tutor'), 'TutorHub'),
  practice: page(() => import('../../pages/hubs/Practice'), 'PracticeHub'),
  insights: page(() => import('../../pages/hubs/Insights'), 'InsightsHub'),
  automation: page(() => import('../../pages/hubs/Automation'), 'AutomationHub'),
  'automation-centre': page(() => import('../../pages/hubs/AutomationCentre'), 'AutomationCentreHub'),
  settings: page(() => import('../../pages/hubs/Settings'), 'SettingsHub'),
};

const details: Record<string, ReturnType<typeof page>> = {
  '/courses/:id': page(() => import('../../pages/CourseDetail'), 'CourseDetail'),
  '/courses/:courseId/domain/:domainId': page(() => import('../../pages/DomainDetail'), 'DomainDetail'),
  '/habits/:habitId/report': page(() => import('../../pages/HabitReport'), 'HabitReport'),
  '/book-gaps/:bookId': page(() => import('../../pages/BookGapReader'), 'BookGapReader'),
  '/subjects/profiles/:id': page(() => import('../../pages/SubjectWorkspace'), 'SubjectWorkspace'),
  '/subjects/:id': page(() => import('../../pages/Subject'), 'Subject'),
  '/units/:id': page(() => import('../../pages/Unit'), 'Unit'),
};

const CompleteProfile = page(() => import('../../pages/CompleteProfile'), 'CompleteProfile');
// Dev reference for the design layer (Stage B): not in the navigation.
const DesignSystem = page(() => import('../../pages/DesignSystem'), 'DesignSystem');

/** Hub roots, detail routes, onboarding, dev reference and every legacy redirect. */
export const coreRoutes: AppRoute[] = [
  ...HUBS.map((h) => {
    const Hub = hubs[h.id];
    if (!Hub) throw new Error(`No hub component for "${h.id}"`);
    return { path: h.path, element: <Hub /> };
  }),
  ...DETAIL_ROUTES.map((d) => {
    const Detail = details[d.path];
    if (!Detail) throw new Error(`No page for detail route ${d.path}`);
    return { path: d.path, element: <Detail /> };
  }),
  { path: ONBOARDING_PATH, element: <CompleteProfile /> },
  { path: '/design-system', element: <DesignSystem /> },
  ...REDIRECTS.map((r) => ({ path: r.from, element: <RedirectToTab to={r.to} /> })),
];
