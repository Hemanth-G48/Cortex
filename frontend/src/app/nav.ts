/**
 * Navigation data: sections, hubs, tabs, detail routes and the legacy redirect table.
 * Curated from `nav-map.json` (FRONTEND_ARCHITECTURE section 5). This file is the single
 * source for titles, redirects and (in C2) the sidebar and the command palette.
 *
 * `planned: true` marks a tab the IA wants but no package has built yet; the hub shows
 * only the tabs it has a panel for. The packages that build them clear the flag.
 */
export interface NavSection { id: string; label: string; hubs: string[] }

export interface HubView { id: string; label: string; legacyPaths: string[] }

export interface HubTab {
  id: string;
  label: string;
  /** Old URLs that now redirect to this tab. */
  legacyPaths: string[];
  /** Sub-views inside the tab (`?view=`); the tab's own panel is the default view. */
  views?: HubView[];
  planned?: boolean;
  /** Visible only when `profile.is_admin`. */
  adminOnly?: boolean;
}

export interface NavHub {
  id: string;
  path: string;
  label: string;
  section: string;
  /** Work package that owns the hub file. */
  owner: string;
  tabs: HubTab[];
}

export interface DetailRoute { path: string; label: string; hub: string; owner: string }

export interface Redirect { from: string; to: string }

export const SECTIONS: NavSection[] = [
  { id: 'workspace', label: 'Workspace', hubs: ['overview', 'my-day', 'life'] },
  { id: 'academics', label: 'Academics', hubs: ['courses', 'subjects', 'assignments', 'exams', 'study-planner'] },
  { id: 'productivity', label: 'Productivity', hubs: ['tasks', 'projects', 'calendar', 'goals', 'habits', 'quest-centre'] },
  { id: 'knowledge', label: 'Knowledge', hubs: ['second-brain'] },
  { id: 'intelligence', label: 'Intelligence', hubs: ['tutor', 'practice', 'insights'] },
  { id: 'automation', label: 'Automation', hubs: ['automation', 'automation-centre'] },
  { id: 'system', label: 'System', hubs: ['settings'] },
];

export const HUBS: NavHub[] = [
  {
    id: 'overview', path: '/', label: 'Overview', section: 'workspace', owner: 'D1',
    tabs: [
    ],
  },
  {
    id: 'my-day', path: '/today', label: 'My Day', section: 'workspace', owner: 'D1',
    tabs: [
      { id: 'day', label: 'Today', legacyPaths: [] },
      { id: 'week', label: 'Week review', legacyPaths: ['/weekly-review'] },
      { id: 'focus', label: 'Focus timer', legacyPaths: ['/pomodoro'] },
    ],
  },
  {
    id: 'life', path: '/life-planner', label: 'Life', section: 'workspace', owner: 'H2',
    tabs: [
      { id: 'planner', label: 'Planner', legacyPaths: [] },
      { id: 'areas', label: 'Life areas', legacyPaths: ['/life-areas'] },
      { id: 'journal', label: 'Journal', legacyPaths: ['/journal'] },
      { id: 'sleep', label: 'Mood & sleep', legacyPaths: ['/sleep'] },
      { id: 'fitness', label: 'Fitness', legacyPaths: ['/fitness-hub'], views: [{ id: 'workouts', label: 'Workouts', legacyPaths: ['/fitness'] }] },
    ],
  },
  {
    id: 'courses', path: '/courses', label: 'Courses', section: 'academics', owner: 'E1',
    tabs: [
      { id: 'courses', label: 'Courses', legacyPaths: [] },
      { id: 'timetable', label: 'Timetable', legacyPaths: ['/schedule'] },
      { id: 'grades', label: 'Grades', legacyPaths: ['/grades'] },
    ],
  },
  {
    id: 'subjects', path: '/subjects', label: 'Subjects', section: 'academics', owner: 'E2',
    tabs: [
      { id: 'subjects', label: 'My subjects', legacyPaths: [] },
      { id: 'catalogue', label: 'Catalogue', legacyPaths: ['/browse'] },
      { id: 'import', label: 'Import syllabus', legacyPaths: ['/import'] },
    ],
  },
  {
    id: 'assignments', path: '/assignments', label: 'Assignments', section: 'academics', owner: 'E3',
    tabs: [
    ],
  },
  {
    id: 'exams', path: '/exams', label: 'Exams', section: 'academics', owner: 'E3',
    tabs: [
    ],
  },
  {
    id: 'study-planner', path: '/study-plans', label: 'Study Planner', section: 'academics', owner: 'E4',
    tabs: [
      { id: 'plans', label: 'Study plans', legacyPaths: [] },
      { id: 'paths', label: 'Learning paths', legacyPaths: ['/learning-planner'] },
    ],
  },
  {
    id: 'tasks', path: '/tasks', label: 'Tasks', section: 'productivity', owner: 'D2',
    tabs: [
    ],
  },
  {
    id: 'projects', path: '/projects', label: 'Projects', section: 'productivity', owner: 'D2',
    tabs: [
      { id: 'projects', label: 'Projects', legacyPaths: [] },
      { id: 'board', label: 'Board', legacyPaths: ['/vault'] },
    ],
  },
  {
    id: 'calendar', path: '/calendar', label: 'Calendar', section: 'productivity', owner: 'D4',
    tabs: [
    ],
  },
  {
    id: 'goals', path: '/goals', label: 'Goals', section: 'productivity', owner: 'D2',
    tabs: [
      { id: 'goals', label: 'Goals', legacyPaths: [] },
      { id: 'plan', label: 'Plan', legacyPaths: ['/goals-setting'] },
    ],
  },
  {
    id: 'habits', path: '/habits', label: 'Habits', section: 'productivity', owner: 'D3',
    tabs: [
      { id: 'today', label: 'Today', legacyPaths: [] },
      { id: 'gamified', label: 'Gamified', legacyPaths: ['/habit-tracker'] },
      { id: 'logs', label: 'Logs', legacyPaths: ['/habit-logs'] },
      { id: 'reports', label: 'Reports', legacyPaths: ['/habit-report'] },
      { id: 'archived', label: 'Archived', legacyPaths: ['/archive-habits', '/habits/archive'] },
    ],
  },
  {
    id: 'quest-centre', path: '/quest-centre', label: 'Quest Centre', section: 'productivity', owner: 'H3',
    tabs: [
      { id: 'overview', label: 'Overview', legacyPaths: [] },
      { id: 'quests', label: 'Quests', legacyPaths: ['/quests'] },
      { id: 'missions', label: 'Missions', legacyPaths: ['/missions'] },
      { id: 'rewards', label: 'Rewards', legacyPaths: ['/rewards'] },
      { id: 'character', label: 'Character', legacyPaths: ['/character'] },
      { id: 'leaderboard', label: 'Leaderboard', legacyPaths: ['/leaderboard'] },
      { id: 'weekly', label: 'Weekly planner', legacyPaths: ['/rpg-dashboard'] },
    ],
  },
  {
    id: 'second-brain', path: '/knowledge-base', label: 'Second Brain', section: 'knowledge', owner: 'F1',
    tabs: [
      { id: 'library', label: 'Library', legacyPaths: [] },
      { id: 'notes', label: 'Notes', legacyPaths: ['/notes'] },
      { id: 'search', label: 'Search', legacyPaths: ['/vault-search'] },
      { id: 'graph', label: 'Graph', legacyPaths: ['/knowledge-graph'] },
      { id: 'writer', label: 'Writer', legacyPaths: ['/writer'] },
      { id: 'reading', label: 'Reading', legacyPaths: ['/reading'], views: [{ id: 'gaps', label: 'Book gaps', legacyPaths: ['/book-gaps'] }] },
    ],
  },
  {
    id: 'tutor', path: '/tutor', label: 'AI Tutor', section: 'intelligence', owner: 'F3',
    tabs: [
    ],
  },
  {
    id: 'practice', path: '/practice', label: 'Practice', section: 'intelligence', owner: 'G2',
    tabs: [
      { id: 'practice', label: 'Question bank', legacyPaths: [] },
      { id: 'mocks', label: 'Mock exams', legacyPaths: ['/mocks'] },
      { id: 'quiz', label: 'Quiz', legacyPaths: ['/quiz'] },
      { id: 'interview', label: 'Interview prep', legacyPaths: ['/interview'] },
      { id: 'flashcards', label: 'Flashcards', legacyPaths: ['/flashcards'] },
      { id: 'review', label: 'Review queue', legacyPaths: ['/flashcard-review'] },
    ],
  },
  {
    id: 'insights', path: '/analytics', label: 'Insights', section: 'intelligence', owner: 'G1',
    tabs: [
      { id: 'analytics', label: 'Analytics', legacyPaths: [] },
      { id: 'health', label: 'Knowledge health', legacyPaths: ['/kb-insights'] },
      { id: 'quality', label: 'Note quality', legacyPaths: ['/quality'] },
      { id: 'gaps', label: 'Gap analysis', legacyPaths: ['/gap-analysis'] },
      { id: 'skills', label: 'Skills', legacyPaths: ['/skills'] },
    ],
  },
  {
    id: 'automation', path: '/workflows', label: 'Automation', section: 'automation', owner: 'G3',
    tabs: [
      { id: 'health', label: 'Data health', legacyPaths: [] },
      { id: 'jobs', label: 'Auto-run jobs', legacyPaths: [] },
      { id: 'agents', label: 'Agent runs', legacyPaths: [] },
    ],
  },
  {
    // Phase 9 P9-G: the Automation Centre is a new route and nav entry (decision 12); the /workflows hub above is unchanged.
    id: 'automation-centre', path: '/automation', label: 'Automation Centre', section: 'automation', owner: 'P9-G',
    tabs: [
      { id: 'workflows', label: 'Workflows', legacyPaths: [] },
      { id: 'approvals', label: 'Approvals', legacyPaths: [] },
      { id: 'runs', label: 'Runs', legacyPaths: [] },
      { id: 'events', label: 'Events', legacyPaths: [] },
      { id: 'audit', label: 'Audit', legacyPaths: [] },
    ],
  },
  {
    id: 'settings', path: '/settings', label: 'Settings', section: 'system', owner: 'H1',
    tabs: [
      { id: 'general', label: 'General', legacyPaths: [] },
      { id: 'ai', label: 'AI providers', legacyPaths: [] },
      { id: 'appearance', label: 'Appearance', legacyPaths: [] },
      { id: 'data', label: 'Data', legacyPaths: ['/vault-database'] },
      { id: 'admin', label: 'Curriculum admin', legacyPaths: ['/admin'], adminOnly: true },
    ],
  },
];

/** Routes that keep their own URL: detail pages. `hub` is the sidebar entry that stays highlighted. */
export const DETAIL_ROUTES: DetailRoute[] = [
  { path: '/courses/:id', label: 'Course', hub: 'courses', owner: 'E1' },
  { path: '/courses/:courseId/domain/:domainId', label: 'Domain', hub: 'courses', owner: 'E1' },
  { path: '/habits/:habitId/report', label: 'Habit report', hub: 'habits', owner: 'D3' },
  { path: '/book-gaps/:bookId', label: 'Book gaps', hub: 'second-brain', owner: 'F2' },
  { path: '/subjects/profiles/:id', label: 'Syllabus profile', hub: 'subjects', owner: 'E2' },
  { path: '/subjects/:id', label: 'Subject', hub: 'subjects', owner: 'E2' },
  { path: '/units/:id', label: 'Unit', hub: 'subjects', owner: 'E2' },
];

/** Onboarding route: outside the hubs (H1). */
export const ONBOARDING_PATH = '/complete-profile';

/** Old URL -> hub tab. Targets are final (no chains); the redirect keeps `?q=`, other params and the hash. */
export const REDIRECTS: Redirect[] = [
  { from: '/weekly-review', to: '/today?tab=week' },
  { from: '/learning-planner', to: '/study-plans?tab=paths' },
  { from: '/schedule', to: '/courses?tab=timetable' },
  { from: '/grades', to: '/courses?tab=grades' },
  { from: '/flashcards', to: '/practice?tab=flashcards' },
  { from: '/quiz', to: '/practice?tab=quiz' },
  { from: '/import', to: '/subjects?tab=import' },
  { from: '/notes', to: '/knowledge-base?tab=notes' },
  { from: '/pomodoro', to: '/today?tab=focus' },
  { from: '/fitness', to: '/life-planner?tab=fitness&view=workouts' },
  { from: '/journal', to: '/life-planner?tab=journal' },
  { from: '/quests', to: '/quest-centre?tab=quests' },
  { from: '/life-areas', to: '/life-planner?tab=areas' },
  { from: '/character', to: '/quest-centre?tab=character' },
  { from: '/rewards', to: '/quest-centre?tab=rewards' },
  { from: '/missions', to: '/quest-centre?tab=missions' },
  { from: '/rpg-dashboard', to: '/quest-centre?tab=weekly' },
  { from: '/vault', to: '/projects?tab=board' },
  { from: '/vault-database', to: '/settings?tab=data' },
  { from: '/sleep', to: '/life-planner?tab=sleep' },
  { from: '/habits/archive', to: '/habits?tab=archived' },
  { from: '/goals-setting', to: '/goals?tab=plan' },
  { from: '/habit-logs', to: '/habits?tab=logs' },
  { from: '/habit-report', to: '/habits?tab=reports' },
  { from: '/archive-habits', to: '/habits?tab=archived' },
  { from: '/habit-tracker', to: '/habits?tab=gamified' },
  { from: '/fitness-hub', to: '/life-planner?tab=fitness' },
  { from: '/reading', to: '/knowledge-base?tab=reading' },
  { from: '/book-gaps', to: '/knowledge-base?tab=reading&view=gaps' },
  { from: '/kb', to: '/knowledge-base' },
  { from: '/writer', to: '/knowledge-base?tab=writer' },
  { from: '/knowledge-graph', to: '/knowledge-base?tab=graph' },
  { from: '/vault-search', to: '/knowledge-base?tab=search' },
  { from: '/kb-insights', to: '/analytics?tab=health' },
  { from: '/gap-analysis', to: '/analytics?tab=gaps' },
  { from: '/mocks', to: '/practice?tab=mocks' },
  { from: '/interview', to: '/practice?tab=interview' },
  { from: '/skills', to: '/analytics?tab=skills' },
  { from: '/flashcard-review', to: '/practice?tab=review' },
  { from: '/leaderboard', to: '/quest-centre?tab=leaderboard' },
  { from: '/quality', to: '/analytics?tab=quality' },
  { from: '/browse', to: '/subjects?tab=catalogue' },
  { from: '/admin', to: '/settings?tab=admin' },
  { from: '/dashboard', to: '/' }, // emitted by backend search.py
  { from: '/curriculum', to: '/subjects?tab=catalogue' }, // emitted by backend search.py
];
