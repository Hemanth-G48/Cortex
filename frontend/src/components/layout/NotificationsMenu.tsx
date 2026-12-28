import { Link } from 'react-router-dom';
import { Check, Trash2 } from '../../design/icons';
import { Bell } from './navIcons';
// Imported per module (not the barrel): the shell loads on every page, and the barrel would pull Table, Tabs and the chart wrapper into the first load.
import { Badge } from '../../design/ui/Badge';
import { Button, IconButton } from '../../design/ui/Button';
import { useConfirm } from '../../design/ui/confirmContext';
import { cx } from '../../design/ui/cx';
import { EmptyState, ErrorState, Skeleton } from '../../design/ui/Feedback';
import { Popover } from '../../design/ui/Popover';
import { useNotifications } from '../../hooks/useNotifications';
import { useShellAlerts } from '../../hooks/useShellAlerts';
import type { AppNotification } from '../../services/api';

/** Where a notification's `ref_type` lives in the app (backend values: assignment | course | todo | book | schedule). */
const refPath = (n: AppNotification): string | null => {
  switch (n.ref_type) {
    case 'assignment': return '/assignments';
    case 'course': return n.ref_id ? `/courses/${n.ref_id}` : '/courses';
    case 'todo': return '/tasks';
    case 'book': return '/knowledge-base?tab=reading';
    case 'schedule': return '/courses?tab=timetable';
    default: return null;
  }
};

/** Server timestamps are naive UTC (`func.now()`): read them as UTC so "5 minutes ago" is right in every time zone. */
// date-fns' formatDistance pulls the whole en-US locale (7 KB) into the first load; the bell needs only this.
const since = (d: Date): string => {
  const s = Math.max(0, Math.round((Date.now() - d.getTime()) / 1000));
  if (s < 60) return 'just now';
  const units: [number, string][] = [[60, 'minute'], [3600, 'hour'], [86400, 'day'], [2592000, 'month'], [31536000, 'year']];
  let i = 0;
  while (i < units.length - 1 && s >= units[i + 1][0]) i += 1;
  const n = Math.floor(s / units[i][0]);
  return `${n} ${units[i][1]}${n === 1 ? '' : 's'} ago`;
};

const ago = (iso: string): string => {
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(d.getTime()) ? '' : since(d);
};

/** Bell + panel: real notifications (`/notifications`) and the two shell alerts (vault jobs, vault health). */
export function NotificationsMenu() {
  const n = useNotifications();
  const alerts = useShellAlerts();
  const confirm = useConfirm();
  const total = n.unread + alerts.count;

  const clearAll = async (close: () => void) => {
    if (!(await confirm({ title: 'Delete all notifications?', message: 'This removes every notification, read or not. It cannot be undone.', confirmLabel: 'Delete all', tone: 'danger' }))) return;
    close();
    void n.clearAll();
  };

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
        <div className="shell-notif">
          <div className="shell-pop-head">
            <h2 className="shell-pop-title">Notifications</h2>
            <div className="shell-pop-actions">
              <Button size="sm" variant="ghost" onClick={() => void n.markAllRead()} disabled={n.unread === 0}>Mark all read</Button>
              <Button size="sm" variant="ghost" onClick={() => void clearAll(close)} disabled={n.notifications.length === 0}>Clear all</Button>
            </div>
          </div>

          {alerts.count > 0 && (
            <ul className="shell-alerts" aria-label="System alerts">
              {alerts.jobsRunning > 0 && (
                <li>
                  <Badge tone="info" variant="subtle">Running</Badge>
                  <Link to="/workflows?tab=jobs" onClick={close}>{alerts.jobsRunning} vault job{alerts.jobsRunning === 1 ? '' : 's'} running</Link>
                </li>
              )}
              {alerts.lowHealth && (
                <li>
                  <Badge tone="warning" variant="subtle">Needs attention</Badge>
                  <Link to="/workflows?tab=health" onClick={close}>Vault health {Math.round(alerts.healthScore ?? 0)}/100</Link>
                </li>
              )}
            </ul>
          )}

          <div aria-live="polite">
            {n.status === 'loading' && n.notifications.length === 0 ? (
              <div className="shell-notif-skeleton" aria-busy="true" aria-label="Loading notifications">
                <Skeleton height="2.5rem" />
                <Skeleton height="2.5rem" />
              </div>
            ) : n.status === 'error' && n.notifications.length === 0 ? (
              <ErrorState compact title="Couldn't load notifications" message={n.error?.userMessage} onRetry={n.reload} />
            ) : n.notifications.length === 0 ? (
              <EmptyState compact title="You're all caught up" description="Reminders and system messages appear here." />
            ) : (
              <ul className="shell-notif-list">
                {n.notifications.slice(0, 30).map((item) => {
                  const to = refPath(item);
                  return (
                    <li key={item.id} className={cx('shell-notif-item', !item.read && 'is-unread')}>
                      <div className="shell-notif-main">
                        <div className="shell-notif-title">
                          {!item.read && <span className="ds-sr-only">Unread: </span>}
                          {to ? <Link to={to} onClick={() => { close(); if (!item.read) void n.markRead(item.id); }}>{item.title}</Link> : item.title}
                        </div>
                        {item.body && <div className="shell-notif-body">{item.body}</div>}
                        <div className="shell-notif-time">{ago(item.created_at)}</div>
                      </div>
                      <div className="shell-notif-actions">
                        {!item.read && (
                          <IconButton size="sm" aria-label={`Mark "${item.title}" as read`} onClick={() => void n.markRead(item.id)}>
                            <Check size={14} aria-hidden="true" />
                          </IconButton>
                        )}
                        <IconButton size="sm" aria-label={`Delete "${item.title}"`} onClick={() => void n.remove(item.id)}>
                          <Trash2 size={14} aria-hidden="true" />
                        </IconButton>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          {n.notifications.length > 30 && <p className="shell-pop-foot">Showing the newest 30 of {n.notifications.length}.</p>}
        </div>
      )}
    </Popover>
  );
}
