import type { Tone } from '../../design/ui';
import type {
  ApprovalStatus,
  AuditDecision,
  AuditOutcome,
  AutomationCeilingOut,
  EventStatus,
  RunStatus,
  StepStatus,
} from '../../services/api';

/** The six frozen workflow templates (P9-B registry keys; PHASE9 §2.7) with the decision 1 safe defaults. */
export interface WorkflowMeta {
  key: string;
  label: string;
  description: string;
  /** Safe-default autonomy level (PHASE9 §5.1 decision 1); shown until the owner saves a rule. */
  defaultLevel: number;
}

export const WORKFLOWS: WorkflowMeta[] = [
  {
    key: 'daily_startup',
    label: 'Daily Startup',
    description: 'Reads today’s context and recommendations, proposes a daily plan, and applies planner rows only after you approve.',
    defaultLevel: 1,
  },
  {
    key: 'missed_task_recovery',
    label: 'Missed Task Recovery',
    description: 'Finds overdue tasks and proposes new dates in free time; rescheduling each task needs your approval.',
    defaultLevel: 1,
  },
  {
    key: 'adaptive_study_planning',
    label: 'Adaptive Study Planning',
    description: 'Ranks weak topics and due revisions, drafts a study plan, and applies it only with your approval.',
    defaultLevel: 1,
  },
  {
    key: 'exam_preparation',
    label: 'Examination Preparation',
    description: 'Checks exam readiness, drafts a preparation plan and creates practice tasks only after you approve.',
    defaultLevel: 1,
  },
  {
    key: 'weekly_review',
    label: 'Weekly Review',
    description: 'Summarises the week and drafts next week’s focus; nothing in your planner changes.',
    defaultLevel: 0,
  },
  {
    key: 'second_brain_research',
    label: 'Second Brain Research',
    description: 'Searches and explains notes, drafts a summary and link suggestions; creating a note or tagging needs your approval.',
    defaultLevel: 0,
  },
];

export const workflowLabel = (key: string): string => WORKFLOWS.find((w) => w.key === key)?.label ?? key;
export const workflowScope = (key: string): string => `workflow:${key}`;
export const eventScopeType = (scope: string): string => (scope.startsWith('event:') ? scope.slice('event:'.length) : scope);

export const MAX_LEVEL = 3;
/** AUTOMATION_MAX_LEVEL default (PHASE9 §5.4.2 A-6 / decision 19). */
export const DEFAULT_CEILING = 2;

export interface LevelOption {
  value: number;
  label: string;
  description: string;
}

/** L0-L3 meanings from PHASE9 §2.3. L3 is only offered when the operator ceiling allows it. */
export const LEVEL_OPTIONS: LevelOption[] = [
  { value: 0, label: 'L0 — Read only', description: 'Reads data; changes nothing.' },
  { value: 1, label: 'L1 — Prepare', description: 'Drafts and proposals only; nothing is applied.' },
  { value: 2, label: 'L2 — Approve every write', description: 'Runs only after you approve the exact inputs.' },
  { value: 3, label: 'L3 — Pre-authorised', description: 'Narrow, reversible, rule-configured and audited.' },
];

export const levelLabel = (level: number): string => LEVEL_OPTIONS.find((o) => o.value === level)?.label ?? `L${level}`;

/** Clamp the operator ceiling (GET /automation/ceiling) to a usable 0-3 cap; falls back to the config default. */
export const ceilingCap = (ceiling: AutomationCeilingOut | undefined): number => {
  const raw = ceiling?.max_level;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_CEILING;
  return Math.min(MAX_LEVEL, Math.max(0, Math.floor(raw)));
};

export interface StatusMeta {
  label: string;
  tone: Tone;
}

export const formatWord = (value: string): string => value.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

const fallbackStatus = (value: string): StatusMeta => ({ label: formatWord(value), tone: 'neutral' });

export const RUN_STATUS_META: Record<RunStatus, StatusMeta> = {
  queued: { label: 'Queued', tone: 'neutral' },
  planning: { label: 'Planning', tone: 'info' },
  awaiting_approval: { label: 'Awaiting approval', tone: 'warning' },
  running: { label: 'Running', tone: 'info' },
  paused: { label: 'Paused', tone: 'warning' },
  verifying: { label: 'Verifying', tone: 'info' },
  completed: { label: 'Completed', tone: 'success' },
  completed_with_skips: { label: 'Completed with skips', tone: 'warning' },
  failed: { label: 'Failed', tone: 'danger' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  interrupted: { label: 'Interrupted', tone: 'warning' },
};

export const runStatus = (status: string): StatusMeta => RUN_STATUS_META[status as RunStatus] ?? fallbackStatus(status);

export const STEP_STATUS_META: Record<StepStatus, StatusMeta> = {
  pending: { label: 'Pending', tone: 'neutral' },
  awaiting_approval: { label: 'Awaiting approval', tone: 'warning' },
  running: { label: 'Running', tone: 'info' },
  done: { label: 'Done', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  skipped: { label: 'Skipped', tone: 'neutral' },
  compensated: { label: 'Compensated', tone: 'info' },
};

export const stepStatus = (status: string): StatusMeta => STEP_STATUS_META[status as StepStatus] ?? fallbackStatus(status);

export const APPROVAL_STATUS_META: Record<ApprovalStatus, StatusMeta> = {
  pending: { label: 'Pending', tone: 'warning' },
  approved: { label: 'Approved', tone: 'success' },
  rejected: { label: 'Rejected', tone: 'danger' },
  expired: { label: 'Expired', tone: 'warning' },
  superseded: { label: 'Superseded', tone: 'neutral' },
};

export const approvalStatus = (status: string): StatusMeta => APPROVAL_STATUS_META[status as ApprovalStatus] ?? fallbackStatus(status);

export const EVENT_STATUS_META: Record<EventStatus, StatusMeta> = {
  new: { label: 'New', tone: 'neutral' },
  processing: { label: 'Processing', tone: 'info' },
  done: { label: 'Done', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  dead: { label: 'Dead', tone: 'danger' },
};

export const eventStatus = (status: string): StatusMeta => EVENT_STATUS_META[status as EventStatus] ?? fallbackStatus(status);

export const AUDIT_DECISION_META: Record<AuditDecision, StatusMeta> = {
  allowed: { label: 'Allowed', tone: 'success' },
  needs_approval: { label: 'Needs approval', tone: 'warning' },
  denied: { label: 'Denied', tone: 'danger' },
  invalid: { label: 'Invalid', tone: 'danger' },
  limit: { label: 'Limit', tone: 'warning' },
};

export const auditDecision = (decision: string): StatusMeta => AUDIT_DECISION_META[decision as AuditDecision] ?? fallbackStatus(decision);

export const AUDIT_OUTCOME_META: Record<AuditOutcome, StatusMeta> = {
  ok: { label: 'Ok', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  skipped: { label: 'Skipped', tone: 'neutral' },
  compensated: { label: 'Compensated', tone: 'info' },
};

export const auditOutcome = (outcome: string | null | undefined): StatusMeta | null =>
  outcome ? AUDIT_OUTCOME_META[outcome as AuditOutcome] ?? fallbackStatus(outcome) : null;

/** Short local date and time; a dash when the server sent none. */
export const formatDateTime = (iso: string | null | undefined): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
};

/** Local date and time for an epoch-seconds timestamp (approvals.expires_at is integer UTC seconds). */
export const formatEpochSeconds = (epoch: number | null | undefined): string => {
  if (epoch == null) return '—';
  const d = new Date(epoch * 1000);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
};

export const isExpired = (expiresAt: number, nowMs: number = Date.now()): boolean => expiresAt * 1000 <= nowMs;

/** Readable rendering of an arbitrary contract value; never drops falsy values such as `false` or `0`. */
export const formatValue = (value: unknown): string => {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
};

export const prettyJson = (value: unknown): string => {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
};

export const shortHash = (hash: string, edge = 8): string =>
  hash.length > edge * 2 + 1 ? `${hash.slice(0, edge)}…${hash.slice(-edge)}` : hash;

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** `{l3_per_day: 5}` -> "l3 per day 5"; an empty object reads as "No limits". */
export const limitsText = (limits: Record<string, unknown>): string => {
  const parts = Object.entries(limits).map(([key, value]) => `${key.replace(/_/g, ' ')} ${formatValue(value)}`);
  return parts.length ? parts.join(', ') : 'No limits';
};
