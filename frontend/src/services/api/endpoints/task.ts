// Endpoint client for this domain — extracted from services/api.ts (F8 split).

import { api } from '../core'
import type { AppNotification, BrainDump, DailyCategory, DailyScheduleItem, DailyScheduleStats, EnergyLevel } from '../types/task'
import type { DayPlanResult, DayReview } from '../types/workflow'

export const brainDumpApi = {
  // Trailing slash: the backend route is "/" under /api/braindumps; no-slash form redirects (F-18).
  get: () => api.get<{ content: string | null; linked_document_id?: number | null }>('/braindumps/'),
  save: (content: string) => api.put<BrainDump>('/braindumps/', { content }),
};


export const dailyScheduleApi = {
  list: (date: string) => api.get<DailyScheduleItem[]>(`/dailyschedule?date=${date}`),
  create: (d: {
    date: string;
    time_range: string;
    activity: string;
    category?: DailyCategory;
    location?: string | null;
    energy?: EnergyLevel;
    notes?: string | null;
  }) => api.post<DailyScheduleItem>('/dailyschedule', d),
  update: (id: number, d: Partial<Omit<DailyScheduleItem, 'id' | 'created_at'>>) =>
    api.put<DailyScheduleItem>(`/dailyschedule/${id}`, d),
  remove: (id: number) => api.del<{ ok: boolean }>(`/dailyschedule/${id}`),
  toggle: (id: number) => api.post<DailyScheduleItem>(`/dailyschedule/${id}/toggle`),
  stats: (date: string) => api.get<DailyScheduleStats>(`/dailyschedule/stats?date=${date}`),
};

/** Phase 0 daily loop: plan a day / review a day (POST /api/day/...),
 *  plus the learning-journal history + owner edits over the same rows. */
export const dayApi = {
  plan: (date?: string) =>
    api.post<DayPlanResult>(`/day/plan${date ? `?date=${encodeURIComponent(date)}` : ''}`),
  review: (date?: string) =>
    api.post<DayReview>(`/day/review${date ? `?date=${encodeURIComponent(date)}` : ''}`),
  reviews: (limit?: number) =>
    api.get<DayReview[]>(`/day/reviews${limit !== undefined ? `?limit=${limit}` : ''}`),
  updateReview: (
    date: string,
    patch: { summary?: string; next_focus?: string; learned?: string },
  ) =>
    api.put<DayReview>(`/day/review?date=${encodeURIComponent(date)}`, patch),
};


export const notificationApi = {
  list: () => api.get<AppNotification[]>('/notifications'),
  unreadCount: () => api.get<{ unread: number }>('/notifications/unread-count'),
  markRead: (id: number) => api.post<AppNotification>(`/notifications/${id}/read`),
  markAllRead: () => api.post<{ ok: boolean }>('/notifications/mark-all-read'),
  remove: (id: number) => api.del<{ ok: boolean }>(`/notifications/${id}`),
  clearAll: () => api.del<{ ok: boolean; deleted: number }>('/notifications'),
};

