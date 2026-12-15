// Writer endpoints (Feature 4a) — imported directly by pages/Writer.tsx.
// Kept out of endpoints/index.ts to avoid cross-feature merge conflicts.

import { api } from '../core'
import type {
  WriterDraft,
  WriterDraftCreate,
  WriterDraftSummary,
  WriterDraftUpdate,
  WriterOptions,
} from '../types/writer'

export const writerApi = {
  options: () => api.get<WriterOptions>('/writer/options'),
  list: () => api.get<WriterDraftSummary[]>('/writer/drafts'),
  get: (id: number) => api.get<WriterDraft>(`/writer/drafts/${id}`),
  create: (data: WriterDraftCreate) => api.post<WriterDraft>('/writer/drafts', data),
  update: (id: number, data: WriterDraftUpdate) => api.put<WriterDraft>(`/writer/drafts/${id}`, data),
  remove: (id: number) => api.del<{ ok: boolean }>(`/writer/drafts/${id}`),
}
