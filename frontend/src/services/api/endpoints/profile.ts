import { request } from '../core'
import type { User } from '../types/user'

export const profileApi = {
  get: () => request<{ user: User }>('/profile'),
  update: (d: Partial<User>) =>
    request<{ user: User }>('/profile', { method: 'PUT', body: JSON.stringify(d) }),
  // Server-persisted client prefs (audit defect #96 — AI model etc.).
  getPrefs: () => request<{ prefs: Record<string, unknown> }>('/profile/prefs'),
  updatePrefs: (d: Record<string, unknown>) =>
    request<{ prefs: Record<string, unknown> }>('/profile/prefs', { method: 'PUT', body: JSON.stringify(d) }),
}

// ── Mood analytics (for Journal mood chips) ──────────────────────────────

export interface MoodDistributionItem {
  mood: string
  count: number
}

export interface MoodAnalytics {
  total_entries: number
  avg_energy: number | null
  dominant_mood: string | null
  distribution: MoodDistributionItem[]
  daily_trend: Array<{ date: string; avg_energy: number; mood: string }>
}

export const moodApi = {
  // NOTE: paths here are relative to the client's `/api` base (see
  // services/api/core.ts) — a leading `/api` would double the prefix
  // (`/api/api/...`) and 404.
  analytics: (days = 30) => request<MoodAnalytics>(`/mood/analytics?days=${days}`),
  // POST/GET/DELETE /api/mood (routers/mood.py). `mood` is one of MOODS below; energy 1-5.
  list: (limit = 100) => request<MoodEntry[]>(`/mood?limit=${limit}`),
  create: (d: { mood: MoodName; energy?: number; note?: string | null }) =>
    request<MoodEntry>('/mood', { method: 'POST', body: JSON.stringify(d) }),
  delete: (id: number) => request<{ ok: boolean }>(`/mood/${id}`, { method: 'DELETE' }),
}

/** The moods the backend accepts (schemas/mood.py MOODS). */
export const MOODS = ['stressed', 'focused', 'relaxed'] as const
export type MoodName = (typeof MOODS)[number]

export interface MoodEntry {
  id: number
  mood: string
  energy: number
  note: string | null
  logged_at: string
}

// ── Knowledge Base related documents (defect #42 fix) ────────────────────
//
// Backed by GET /api/kb/documents/:document_id/related (kb_related.py).
// Returns RELATED / WIKILINK / BACKLINK neighbors with weights.

export interface KbRelatedDoc {
  id: number
  title: string
  relation: string | null
  weight: number | null
}

export interface KbRelatedResponse {
  document_id: number
  related: KbRelatedDoc[]
  method: string
}

export const kbRelatedApi = {
  // Relative to the client's `/api` base — see the moodApi note above.
  forDocument: (documentId: number) =>
    request<KbRelatedResponse>(`/kb/documents/${documentId}/related`),
}
