import { NavLink } from 'react-router-dom';

const navItems = [
  { to: '/', label: 'Dashboard', icon: '📊' },
  { to: '/today', label: 'Today', icon: '📅' },
  { to: '/weekly-review', label: 'Weekly Review', icon: '🗓️' },
  { to: '/learning-planner', label: 'Learning Path Planner', icon: '🗺️' },
  { to: '/workflows', label: 'Workflows', icon: '⚙️' },
  { to: '/tasks', label: 'Tasks', icon: '✅' },
  { to: '/schedule', label: 'Schedule', icon: '📆' },
  { to: '/habits', label: 'Habits', icon: '🔄' },
  { to: '/goals', label: 'Goals', icon: '🎯' },
  { to: '/projects', label: 'Projects', icon: '📁' },
  { to: '/notes', label: 'Notes', icon: '📓' },
  { to: '/journal', label: 'Journal', icon: '📔' },
  { to: '/settings', label: 'Settings', icon: '⚙️' },
];

export const SimpleSidebar = () => (
  <aside className="simple-sidebar">
    <div className="simple-sidebar-logo">Student OS</div>
    <nav>
      {navItems.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.to === '/'}
          className={({ isActive }) => `simple-sidebar-link${isActive ? ' active' : ''}`}
        >
          <span>{item.icon}</span>
          {item.label}
        </NavLink>
      ))}
    </nav>
  </aside>
);
