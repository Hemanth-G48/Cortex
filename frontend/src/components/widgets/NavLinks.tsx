import { NavLink } from 'react-router-dom';
import { useProfile } from '../../hooks/useProfile';

interface NavGroup {
  label: string;
  links: { to: string; label: string; icon: string }[];
}

// Groups, labels and icons follow INFORMATION_ARCHITECTURE.md §3.1. Routes are unchanged.
// Default applied by the orchestrator, owner not yet decided (IA-D2, IA-D6, D-P7-19).
// Icons Mock Exams, Flashcard Review, Vault Database and Goal Setup differ from the IA
// table only where the IA icon would repeat within the same group.
const studentGroups: NavGroup[] = [
  {
    label: 'Overview',
    links: [
      { to: '/', label: 'Dashboard', icon: '📊' },
      { to: '/today', label: 'Today', icon: '📅' },
      { to: '/weekly-review', label: 'Weekly Review', icon: '🗓️' },
      { to: '/workflows', label: 'Data Health', icon: '⚙️' },
    ],
  },
  {
    label: 'Learning',
    links: [
      { to: '/learning-planner', label: 'Learning Path Planner', icon: '🗺️' },
      { to: '/study-plans', label: 'Study Plans', icon: '🗓️' },
      { to: '/courses', label: 'Courses', icon: '📚' },
      { to: '/subjects', label: 'Subjects', icon: '📘' },
      { to: '/browse', label: 'Browse Curriculum', icon: '🗂️' },
      { to: '/assignments', label: 'Assignments', icon: '📝' },
      { to: '/exams', label: 'Exams', icon: '📋' },
      { to: '/grades', label: 'Grades', icon: '📊' },
      { to: '/import', label: 'Import Syllabus', icon: '📥' },
      { to: '/tutor', label: 'AI Tutor', icon: '🧑‍🏫' },
      { to: '/practice', label: 'Practice', icon: '🎯' },
      { to: '/mocks', label: 'Mock Exams', icon: '⏳' },
      { to: '/quiz', label: 'Quiz', icon: '❓' },
      { to: '/flashcards', label: 'Flashcards', icon: '🃏' },
      { to: '/flashcard-review', label: 'Flashcard Review', icon: '🔁' },
      { to: '/interview', label: 'Interview Prep', icon: '🎤' },
      { to: '/gap-analysis', label: 'Gap Analysis', icon: '🕳️' },
      { to: '/skills', label: 'Skills', icon: '🛠️' },
      { to: '/analytics', label: 'Analytics', icon: '📈' },
    ],
  },
  {
    label: 'Productivity',
    links: [
      { to: '/tasks', label: 'Tasks', icon: '✅' },
      { to: '/schedule', label: 'Schedule', icon: '⏰' },
      { to: '/calendar', label: 'Calendar', icon: '🗓️' },
      { to: '/pomodoro', label: 'Focus (Pomodoro)', icon: '⏱️' },
      { to: '/habits', label: 'Habits', icon: '🔄' },
      { to: '/habit-tracker', label: 'Gamified Habits', icon: '🔥' },
      { to: '/habit-report', label: 'Habit Report', icon: '📈' },
      { to: '/habit-logs', label: 'Habit Logs', icon: '📜' },
      { to: '/archive-habits', label: 'Archived Habits', icon: '🗃️' },
      { to: '/goals', label: 'Goals', icon: '🎯' },
      { to: '/goals-setting', label: 'Goal Setup', icon: '🧭' },
    ],
  },
  {
    label: 'Knowledge',
    links: [
      { to: '/knowledge-base', label: 'Second Brain', icon: '🧠' },
      { to: '/notes', label: 'Notes', icon: '📓' },
      { to: '/writer', label: 'Writer', icon: '✍️' },
      { to: '/reading', label: 'Reading', icon: '📖' },
      { to: '/book-gaps', label: 'Book Gaps', icon: '🔍' },
      { to: '/knowledge-graph', label: 'Knowledge Graph', icon: '🕸️' },
      { to: '/vault-search', label: 'Vault Search', icon: '🔎' },
      { to: '/kb-insights', label: 'Second Brain Insights', icon: '🩺' },
      { to: '/quality', label: 'Note Quality', icon: '🏆' },
      { to: '/vault', label: 'Vault Dashboard', icon: '🗄️' },
      { to: '/vault-database', label: 'Vault Database', icon: '🛢️' },
    ],
  },
  {
    label: 'Projects',
    links: [
      { to: '/projects', label: 'Projects', icon: '📁' },
      { to: '/quests', label: 'Quests', icon: '⚔️' },
      { to: '/missions', label: 'Missions', icon: '🎯' },
      { to: '/quest-centre', label: 'Quest Centre', icon: '🏆' },
      { to: '/rpg-dashboard', label: 'RPG Dashboard', icon: '📊' },
      { to: '/character', label: 'Character', icon: '👤' },
      { to: '/leaderboard', label: 'Leaderboard', icon: '🥇' },
      { to: '/rewards', label: 'Rewards', icon: '🎁' },
    ],
  },
  {
    label: 'Life',
    links: [
      { to: '/life-planner', label: 'Life Planner', icon: '🌱' },
      { to: '/life-areas', label: 'Life Areas', icon: '🎯' },
      { to: '/fitness-hub', label: 'Fitness Hub', icon: '💪' },
      { to: '/fitness', label: 'Workouts', icon: '🏋️' },
      { to: '/sleep', label: 'Mood & Sleep', icon: '😴' },
      { to: '/journal', label: 'Journal', icon: '📔' },
    ],
  },
  {
    label: 'Settings',
    links: [
      { to: '/settings', label: 'Settings', icon: '⚙️' },
    ],
  },
];

const adminGroups: NavGroup[] = [
  {
    label: 'Admin',
    links: [
      { to: '/admin', label: 'Curriculum Admin', icon: '🛠️' },
    ],
  },
];

/** Categorised navigation links replacing the flat sidebar nav */
export const NavLinks = () => {
  // Single-owner app: no teacher role; admin is the owner's `is_admin` flag.
  const { profile: user } = useProfile();
  const base = studentGroups;
  const groups = user?.is_admin ? [...base, ...adminGroups] : base;

  return (
    <nav className="sidebar-nav">
      {groups.map((g) => (
        <div key={g.label} className="nav-group">
          <div className="nav-group-label">{g.label}</div>
          {g.links.map((l) => (
            <NavLink
              key={l.to}
              to={l.to}
              end={l.to === '/'}
              className={({ isActive }) => `sidebar-link${isActive ? ' active' : ''}`}
            >
              <span>{l.icon}</span>
              {l.label}
            </NavLink>
          ))}
        </div>
      ))}
    </nav>
  );
};
