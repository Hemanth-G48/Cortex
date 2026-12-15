// Writer endpoints (Feature 4a + 4b) — imported directly by pages/Writer.tsx.
// Kept out of endpoints/index.ts to avoid cross-feature merge conflicts.

import { api } from '../core'
import type {
  WriterDraft,
  WriterDraftCreate,
  WriterDraftSummary,
  WriterDraftUpdate,
  WriterEditAcceptRequest,
  WriterEditAcceptResult,
  WriterEditProposal,
  WriterEditRejectResult,
  WriterEditRequest,
  WriterOptions,
  WriterRevisionDetail,
  WriterRevisionSummary,
} from '../types/writer'

export const writerApi = {
  options: () => api.get<WriterOptions>('/writer/options'),
  list: () => api.get<WriterDraftSummary[]>('/writer/drafts'),
  get: (id: number) => api.get<WriterDraft>(`/writer/drafts/${id}`),
  create: (data: WriterDraftCreate) => api.post<WriterDraft>('/writer/drafts', data),
  update: (id: number, data: WriterDraftUpdate) => api.put<WriterDraft>(`/writer/drafts/${id}`, data),
  remove: (id: number) => api.del<{ ok: boolean }>(`/writer/drafts/${id}`),
  proposeEdit: (draftId: number, data: WriterEditRequest) =>
    api.post<WriterEditProposal>(`/writer/drafts/${draftId}/edits`, data),
  getEdit: (draftId: number, proposalId: number) =>
    api.get<WriterEditProposal>(`/writer/drafts/${draftId}/edits/${proposalId}`),
  acceptEdit: (draftId: number, proposalId: number, data: WriterEditAcceptRequest) =>
    api.post<WriterEditAcceptResult>(`/writer/drafts/${draftId}/edits/${proposalId}/accept`, data),
  rejectEdit: (draftId: number, proposalId: number) =>
    api.post<WriterEditRejectResult>(`/writer/drafts/${draftId}/edits/${proposalId}/reject`),
  revisions: (draftId: number) =>
    api.get<WriterRevisionSummary[]>(`/writer/drafts/${draftId}/revisions`),
  revision: (draftId: number, revisionId: number) =>
    api.get<WriterRevisionDetail>(`/writer/drafts/${draftId}/revisions/${revisionId}`),
  restoreRevision: (
    draftId: number,
    revisionId: number,
    data: { base_content_hash?: string | null },
  ) => api.post<WriterDraft>(`/writer/drafts/${draftId}/revisions/${revisionId}/restore`, data),
}
