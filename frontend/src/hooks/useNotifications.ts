import { useRequest } from '../data/useRequest';
import { useMutation } from '../data/useMutation';
import { notificationApi, type AppNotification } from '../services/api';

const KEY = ['notifications'] as const;
/** Steady-state budget (FRONTEND_ARCHITECTURE 6.6): one list request a minute, none while the tab is hidden. */
export const NOTIFICATION_POLL_MS = 60_000;

/**
 * The owner's notifications through the request cache. `unread` is derived from the list (the endpoint returns
 * every row), so the bell costs one request per poll instead of two. Mutations patch the cache first and roll
 * back with an error toast if the server refuses.
 */
export const useNotifications = () => {
  const list = useRequest<AppNotification[]>(KEY, () => notificationApi.list(), { pollMs: NOTIFICATION_POLL_MS, staleTime: 20_000 });
  const notifications = list.data ?? [];
  const unread = notifications.filter((n) => !n.read).length;

  const markRead = useMutation((id: number) => notificationApi.markRead(id), {
    optimistic: { key: KEY, update: (prev: AppNotification[], id: number) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)) },
    error: "Couldn't mark it as read",
  });
  const markAllRead = useMutation(() => notificationApi.markAllRead(), {
    optimistic: { key: KEY, update: (prev: AppNotification[]) => prev.map((n) => ({ ...n, read: true })) },
    error: "Couldn't mark all as read",
  });
  const remove = useMutation((id: number) => notificationApi.remove(id), {
    optimistic: { key: KEY, update: (prev: AppNotification[], id: number) => prev.filter((n) => n.id !== id) },
    error: "Couldn't delete the notification",
  });
  const clearAll = useMutation(() => notificationApi.clearAll(), {
    optimistic: { key: KEY, update: () => [] as AppNotification[] },
    invalidate: [KEY],
    success: 'Notifications cleared',
    error: "Couldn't clear the notifications",
  });

  return {
    notifications,
    unread,
    status: list.status,
    error: list.error,
    reload: list.reload,
    markRead: markRead.mutate,
    markAllRead: markAllRead.mutate,
    remove: remove.mutate,
    clearAll: clearAll.mutate,
  };
};
