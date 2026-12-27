import '../taskmanager/tasks.css';

interface VaultHeaderProps {
  title?: string;
}

/**
 * Section title bar for the vault pages that have not moved under a hub yet (Habit logs, Database).
 * A plain div, not a `header`: a banner landmark nested in `main` is invalid. Not used by D2 pages any more.
 */
export const VaultHeader = ({ title = 'Productivity Vault' }: VaultHeaderProps) => (
  <div className="bd-legacy-title">{title}</div>
);
