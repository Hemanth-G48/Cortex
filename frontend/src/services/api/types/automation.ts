// Phase 9 automation contracts (PHASE9 §2.10, frozen in Wave 1 P9-A).
// Mirrors backend/app/schemas/automation.py exactly; later changes need an explicit
// contract change. Closed vocabularies match app.models.kb.autonomy.

export type RunTrigger = 'user' | 'event' | 'schedule';

export type RunStatus =
  | 'queued'
  | 'planning'
  | 'awaiting_approval'
  | 'running'
  | 'paused'
  | 'verifying'
  | 'completed'
  | 'completed_with_skips'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export type StepStatus =
  | 'pending'
  | 'awaiting_approval'
  | 'running'
  | 'done'
  | 'failed'
  | 'skipped'
  | 'compensated';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'superseded';

export type DecidedBy = 'user' | 'rule' | 'none';

export type AuditActor = 'planner' | 'user' | 'event' | 'scheduler' | 'settings' | 'owner_route';

export type AuditDecision = 'allowed' | 'needs_approval' | 'denied' | 'invalid' | 'limit';

export type AuditOutcome = 'ok' | 'failed' | 'skipped' | 'compensated';

export type EventStatus = 'new' | 'processing' | 'done' | 'failed' | 'dead';

export const RUN_STATUSES: RunStatus[] = [
  'queued',
  'planning',
  'awaiting_approval',
  'running',
  'paused',
  'verifying',
  'completed',
  'completed_with_skips',
  'failed',
  'cancelled',
  'interrupted',
];

export const STEP_STATUSES: StepStatus[] = [
  'pending',
  'awaiting_approval',
  'running',
  'done',
  'failed',
  'skipped',
  'compensated',
];

export const APPROVAL_STATUSES: ApprovalStatus[] = [
  'pending',
  'approved',
  'rejected',
  'expired',
  'superseded',
];

export const EVENT_STATUSES: EventStatus[] = ['new', 'processing', 'done', 'failed', 'dead'];

/** Read-back verification recorded on a step: `{expected, observed, ok}`. */
export interface VerifiedOut {
  expected: unknown;
  observed: unknown;
  ok: boolean;
}

export interface StepOut {
  id: number;
  user_id: number;
  run_id: number;
  ordinal: number;
  tool: string;
  level: number;
  inputs: Record<string, unknown>;
  inputs_hash: string;
  template_version_hash: string;
  idempotency_key: string;
  status: StepStatus;
  result: unknown;
  verified: VerifiedOut | null;
  attempts: number;
  started_at: string | null;
  finished_at: string | null;
}

export interface ApprovalOut {
  id: number;
  user_id: number;
  run_id: number;
  step_id: number;
  tool: string;
  level: number;
  inputs_hash: string;
  /** NULL once the run reached a terminal status (A-16); inputs_hash stays. */
  inputs: Record<string, unknown> | null;
  status: ApprovalStatus;
  decided_at: string | null;
  /** Integer UTC epoch seconds. */
  expires_at: number;
  decided_by: DecidedBy;
}

export interface RunOut {
  id: number;
  user_id: number;
  workflow_key: string;
  trigger: RunTrigger;
  request_text: string | null;
  status: RunStatus;
  params: Record<string, unknown>;
  plan: Record<string, unknown>[];
  /** Count of finished steps out of step_count. */
  progress: number;
  step_count: number;
  tool_calls: number;
  lease_owner: string | null;
  lease_until: string | null;
  error_code: string | null;
  created_at: string | null;
  updated_at: string | null;
  steps: StepOut[];
  approvals: ApprovalOut[];
}

export interface AuditOut {
  id: number;
  user_id: number;
  seq: number;
  prev_hash: string;
  hash: string;
  run_id: number | null;
  step_id: number | null;
  tool: string;
  level: number | null;
  actor: AuditActor;
  decision: AuditDecision;
  outcome: AuditOutcome | null;
  inputs_hash: string | null;
  refs: Record<string, unknown>;
  created_at: string | null;
}

/** `PUT /api/automation/rules/{scope}` body. Extra keys are rejected. */
export interface RuleIn {
  enabled: boolean;
  max_level: number;
  limits?: Record<string, unknown>;
}

export interface RuleOut {
  /** `workflow:<key>` or `event:<type>`. */
  scope: string;
  enabled: boolean;
  max_level: number;
  limits: Record<string, unknown>;
  updated_at: string | null;
}

export interface EventOut {
  id: number;
  user_id: number;
  event_type: string;
  source_type: string | null;
  source_id: number | null;
  dedupe_key: string;
  payload: Record<string, unknown>;
  status: EventStatus;
  attempts: number;
  next_attempt_at: string | null;
  last_error: string | null;
  created_at: string | null;
}

/** `POST /api/automation/runs` body: workflow_key + params, or NL text. */
export interface RunCreate {
  workflow_key?: string | null;
  params?: Record<string, unknown>;
  text?: string | null;
}

/** Approve/reject body (A-3): only `id` and `inputs_hash` are accepted. */
export interface ApprovalDecision {
  id: number;
  inputs_hash: string;
}

/**
 * `GET /api/automation/ceiling` (read-only operator cap; P9-B OWNER_ONLY_ROUTES /
 * decision 19). Not part of the P9-A schemas: the response shape `{ max_level }`
 * is the UI contract assumption recorded for P9-G part 1 and confirmed in part 2.
 */
export interface AutomationCeilingOut {
  max_level: number;
}
