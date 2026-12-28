// Phase 9 Automation Centre endpoint wrappers (PHASE9 §2.10, P9-A frozen contracts).
// Loaded on first call from `./index` (dynamic import): only the lazily loaded
// Automation Centre panels use these 17 wrappers, so splitting them out keeps the
// eager `endpoints` module — and with it the initial JS bundle — under budget.
import { api } from '../core'
import type { ApprovalDecision, ApprovalOut, ApprovalStatus, AuditOut, AutomationCeilingOut, EventOut, EventStatus, RuleIn, RuleOut, RunCreate, RunOut, RunStatus } from '../types/automation'

export const endpoints = {
  automation: {
    workflows: () => api.get<RuleOut[]>('/automation/workflows'),
    ceiling: () => api.get<AutomationCeilingOut>('/automation/ceiling'),
    rules: {
      list: () => api.get<RuleOut[]>('/automation/rules'),
      set: (scope: string, body: RuleIn) => api.put<RuleOut>(`/automation/rules/${encodeURIComponent(scope)}`, body),
    },
    runs: {
      list: (status?: RunStatus) =>
        api.get<RunOut[]>(`/automation/runs${status ? `?status=${encodeURIComponent(status)}` : ''}`),
      get: (id: number) => api.get<RunOut>(`/automation/runs/${id}`),
      create: (body: RunCreate) => api.post<RunOut>('/automation/runs', body),
      pause: (id: number) => api.post<RunOut>(`/automation/runs/${id}/pause`),
      resume: (id: number) => api.post<RunOut>(`/automation/runs/${id}/resume`),
      cancel: (id: number) => api.post<RunOut>(`/automation/runs/${id}/cancel`),
      retry: (id: number) => api.post<RunOut>(`/automation/runs/${id}/retry`),
    },
    approvals: {
      list: (status: ApprovalStatus = 'pending') =>
        api.get<ApprovalOut[]>(`/automation/approvals?status=${encodeURIComponent(status)}`),
      approve: (id: number, body: ApprovalDecision) => api.post<ApprovalOut>(`/automation/approvals/${id}/approve`, body),
      reject: (id: number, body: ApprovalDecision) => api.post<ApprovalOut>(`/automation/approvals/${id}/reject`, body),
    },
    audit: {
      list: (runId?: number | null, limit?: number) => {
        const params = new URLSearchParams();
        if (runId !== undefined && runId !== null) params.set('run_id', String(runId));
        if (limit !== undefined) params.set('limit', String(limit));
        const query = params.toString();
        return api.get<AuditOut[]>(`/automation/audit${query ? `?${query}` : ''}`);
      },
    },
    events: {
      list: (status?: EventStatus) =>
        api.get<EventOut[]>(`/automation/events${status ? `?status=${encodeURIComponent(status)}` : ''}`),
      retry: (id: number) => api.post<EventOut>(`/automation/events/${id}/retry`),
    },
  },
};

/** The `endpoints.automation` surface: workflows, ceiling, rules, runs, approvals, audit, events. */
export type AutomationEndpoints = typeof endpoints.automation;
