import { lazy, Suspense } from 'react';
import { Bell } from './navIcons';
// Imported per module (not the barrel): the shell loads on every page, and the barrel would pull Table, Tabs and the chart wrapper into the first load.
import { IconButton } from '../../design/ui/Button';
import { Skeleton } from '../../design/ui/Feedback';
import { Popover } from '../../design/ui/Popover';
import { useNotifications } from '../../hooks/useNotifications';
import { useShellAlerts } from '../../hooks/useShellAlerts';

const NotificationsPanel = lazy(() => import('./NotificationsPanel').then((m) => ({ default: m.NotificationsPanel })));

/** Bell + panel: real notifications (`/notifications`) and the two shell alerts (vault jobs, vault health). */
export function NotificationsMenu() {
  const n = useNotifications();
  const alerts = useShellAlerts();
  const total = n.unread + alerts.count;

  return (
    <Popover
      label="Notifications"
      placement="bottom-end"
      className="shell-pop shell-pop-wide"
      trigger={(p) => (
        <IconButton {...p} aria-label={total > 0 ? `Notifications, ${total} new` : 'Notifications'} className="shell-bell">
          <Bell size={16} aria-hidden="true" />
          {total > 0 && <span className="shell-badge" aria-hidden="true">{total > 9 ? '9+' : total}</span>}
        </IconButton>
      )}
    >
      {({ close }) => (
        <Suspense fallback={<div className="shell-notif-skeleton" aria-busy="true" aria-label="Loading notifications"><Skeleton height="2.5rem" /></div>}>
          <NotificationsPanel n={n} alerts={alerts} close={close} />
        </Suspense>
      )}
    </Popover>
  );
}
