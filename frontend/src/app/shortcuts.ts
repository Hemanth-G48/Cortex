/**
 * The keyboard map: ONE object read by the key handler (`hooks/useKeyboardShortcuts`) and by the help dialog
 * (`components/ShortcutModal`), so what the dialog lists is what the handler does (FRONTEND_ARCHITECTURE 7.1).
 * `Mod` is Ctrl on Windows/Linux and Cmd on macOS.
 */
export interface Binding {
  /** Display chord, `+`-separated: `Mod+K`, `Shift+/`. */
  keys: string;
  label: string;
}

export interface GoBinding {
  /** Two letters: `g` then the second one, within 600 ms. */
  key: string;
  label: string;
  /** Final URL: a hub path, optionally with `?tab=`. */
  path: string;
}

export const GLOBAL_SHORTCUTS: Binding[] = [
  { keys: 'Mod+K', label: 'Command palette: jump to a page, search, run a command' },
  { keys: 'Ctrl+Shift+K', label: 'Command palette (alternate binding)' },
  { keys: 'Mod+J', label: 'Open or close the Assistant' },
  { keys: 'Ctrl+Shift+A', label: 'Quick capture: task, assignment or note' },
];

export const PAGE_SHORTCUTS: Binding[] = [
  { keys: '?', label: 'Show this list' },
  { keys: '[', label: 'Collapse or expand the sidebar' },
  { keys: '/', label: 'Focus the page search (pages that have one)' },
  { keys: 'Esc', label: 'Close the top-most dialog or menu' },
];

/** Keys only the Calendar listens for (CalendarPage); the help dialog shows them on /calendar (CR-D4-3). */
export const CALENDAR_SHORTCUTS: Binding[] = [
  { keys: 'C', label: 'New event' },
  { keys: 'T', label: 'Jump to today' },
  { keys: 'D', label: 'Day view' },
  { keys: 'W', label: 'Week view' },
  { keys: 'M', label: 'Month view' },
  { keys: 'A', label: 'Agenda view' },
  { keys: '/', label: 'Search the calendar' },
  { keys: 'Left', label: 'Previous period' },
  { keys: 'Right', label: 'Next period' },
];

/** Every old binding keeps its key and now lands on the canonical hub URL; the rest are new. */
export const GO_SHORTCUTS: GoBinding[] = [
  { key: 'gh', label: 'Overview', path: '/' },
  { key: 'gm', label: 'My Day', path: '/today' },
  { key: 'ga', label: 'Assignments', path: '/assignments' },
  { key: 'gx', label: 'Exams', path: '/exams' },
  { key: 'gs', label: 'Timetable', path: '/courses?tab=timetable' },
  { key: 'gg', label: 'Grades', path: '/courses?tab=grades' },
  { key: 'gp', label: 'Study Planner', path: '/study-plans' },
  { key: 'gi', label: 'Import syllabus', path: '/subjects?tab=import' },
  { key: 'gt', label: 'Tasks', path: '/tasks' },
  { key: 'gj', label: 'Projects', path: '/projects' },
  { key: 'gv', label: 'Project board', path: '/projects?tab=board' },
  { key: 'gc', label: 'Calendar', path: '/calendar' },
  { key: 'go', label: 'Goals', path: '/goals' },
  { key: 'gb', label: 'Habits', path: '/habits' },
  { key: 'gu', label: 'Quest Centre', path: '/quest-centre' },
  { key: 'gl', label: 'Life', path: '/life-planner' },
  { key: 'gk', label: 'Second Brain', path: '/knowledge-base' },
  { key: 'gn', label: 'Notes', path: '/knowledge-base?tab=notes' },
  { key: 'gy', label: 'AI Tutor', path: '/tutor' },
  { key: 'gd', label: 'Flashcards', path: '/practice?tab=flashcards' },
  { key: 'gq', label: 'Quiz', path: '/practice?tab=quiz' },
  { key: 'gr', label: 'Insights', path: '/analytics' },
  { key: 'gw', label: 'Automation', path: '/workflows' },
  { key: 'ge', label: 'Settings', path: '/settings' },
];

export const isMacLike = (): boolean => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

/** `Mod+K` -> `Ctrl+K` / `Cmd+K` for display. */
export const showKeys = (keys: string): string => keys.replace(/^Mod\b/, isMacLike() ? 'Cmd' : 'Ctrl');
