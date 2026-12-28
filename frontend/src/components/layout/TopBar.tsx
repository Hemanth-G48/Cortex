import type { ReactNode } from 'react';
import { emit } from '../../data/events';
import { Plus, Search } from '../../design/icons';
import { PanelLeft } from './navIcons';
import { Button, IconButton } from '../../design/ui/Button';
import { showKeys } from '../../app/shortcuts';
import { toggleSidebar, useSidebar } from '../../hooks/useSidebar';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { NotificationsMenu } from './NotificationsMenu';
import { RAIL_BREAKPOINT } from './Sidebar';
import { UserMenu } from './UserMenu';
import './shell.css';

/** Sticky top bar: sidebar toggle, the command-palette trigger, the Assistant trigger, Quick capture, notifications, account. */
export function TopBar({ assistant }: { assistant?: ReactNode } = {}) {
  const { collapsed } = useSidebar();
  const narrow = useMediaQuery(RAIL_BREAKPOINT);
  return (
    <header className="shell-top">
      {!narrow && (
        <IconButton aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!collapsed} aria-keyshortcuts="[" onClick={toggleSidebar}>
          <PanelLeft size={16} aria-hidden="true" />
        </IconButton>
      )}
      <button type="button" className="shell-search" aria-label="Search or run a command" aria-keyshortcuts="Control+K Meta+K" onClick={() => emit('shell:palette')}>
        <Search size={14} aria-hidden="true" />
        <span className="shell-search-text">Search or jump to…</span>
        <kbd className="shell-kbd">{showKeys('Mod+K')}</kbd>
      </button>
      <div className="shell-top-spacer" />
      {assistant}
      <Button size="sm" variant="secondary" leadingIcon={<Plus size={14} aria-hidden="true" />} aria-keyshortcuts="Control+Shift+A" onClick={() => emit('shell:capture', {})}>
        New
      </Button>
      <NotificationsMenu />
      <UserMenu />
    </header>
  );
}
