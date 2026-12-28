import type { ApiError } from '../../data/errors';
import type { Tone } from '../../design/ui';
import type { KbRecommendItem, Task, TodayScheduleItem } from '../../services/api';
import { loadErrorText } from '../../hooks/useIntel';
import { stateLabel } from '../shared/mastery/stateLabels';

/** D-P7-02: three items per section. Default applied by the orchestrator, owner not yet decided. */
export const MAX_ITEMS = 3;

export type DashTone = 'danger' | 'warn' | 'muted';

/** Badge tone for a due-date urgency tone (the badge text always states the status too). */
export const badgeTone: Record<DashTone, Tone> = { danger: 'danger', warn: 'warning', muted: 'neutral' };

/**
 * Text for a failed write. A transport error from the API client shows its user sentence (never the raw
 * "API 500: ..." string); anything else thrown by a call keeps its own message.
 */
export const friendlyError = (e: ApiError): string => (e.method === 'UNKNOWN' ? e.message : e.userMessage);

/**
 * Text for a failed LOAD from `useRequest` (its error is always an ApiError). A real client error shows its user
 * sentence and keeps the raw "API <status>" text for a title attribute; an unreachable server shows the plain wording.
 * A plain Error thrown by a fetcher keeps its own message (see friendlyError).
 */
export const loadError = (e: ApiError | null, fallback: string): { text: string; detail: string | undefined } => {
  if (!e) return { text: fallback, detail: undefined };
  if (e.method === 'UNKNOWN') return loadErrorText(e.kind === 'network' ? new TypeError(e.message) : e, fallback);
  if (e.kind === 'network' || e.kind === 'timeout' || e.status === 502 || e.status === 503 || e.status === 504) {
    return { ...loadErrorText(new TypeError('Failed to fetch'), fallback), detail: e.message };
  }
  return { text: e.userMessage, detail: e.message };
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Whole days from `fromIso` to `toIso` (both local YYYY-MM-DD). Negative = past. */
export const daysUntil = (toIso: string, fromIso: string): number =>
  Math.round((new Date(`${toIso}T00:00:00`).getTime() - new Date(`${fromIso}T00:00:00`).getTime()) / 86400000);

/** Compact due-date label + urgency tone for a date string. */
export const dueInfo = (iso: string, todayIso: string): { label: string; tone: DashTone } => {
  const days = daysUntil(iso, todayIso);
  if (days < 0) return { label: days === -1 ? '1 day overdue' : `${-days} days overdue`, tone: 'danger' };
  if (days === 0) return { label: 'due today', tone: 'warn' };
  if (days === 1) return { label: 'due tomorrow', tone: 'warn' };
  if (days <= 7) return { label: `due in ${days} days`, tone: 'warn' };
  const [, m, day] = iso.split('-');
  return { label: `due ${Number(day)} ${MONTHS[Number(m) - 1]}`, tone: 'muted' };
};

const PRIORITY_RANK: Record<string, number> = { High: 0, Medium: 1, Low: 2 };
const rank = (t: Task) => PRIORITY_RANK[t.priority_tag ?? ''] ?? 3;

/** Highest priority first; ties by earliest due date. */
export const byPriorityThenDue = (a: Task, b: Task) =>
  rank(a) - rank(b) || (a.due_date ?? '').localeCompare(b.due_date ?? '');

export const REASON_LABELS: Record<string, string> = {
  readiness: 'prerequisites ready',
  weakness: 'weakest topic',
  due_reviews: 'due for review',
  concept_gaps: 'concept gap',
  exam_proximity: 'exam soon',
  subject_coverage: 'subject behind',
};

// Used only when the backend sent no reason_text (an older backend): a line from the reason code and state.
const derivedReason: Record<string, (label: string | null) => string> = {
  blocked_by_prerequisite: () => 'Waiting on a prerequisite',
  blocked_by_deferred_prerequisite: () => 'Waiting on a deferred prerequisite',
  evidence_below_threshold: (label) => (label ? `${label}: practise to confirm it` : 'Practise to confirm it'),
  weak_state: (label) => (label ? `${label}: needs practice on recent evidence` : 'Needs practice on recent evidence'),
  needs_explanation_check: () => 'Covered, but needs a manual check',
};

/** One line on why a topic is recommended: reason_text, else derived from reason_code and state, else reason. */
export const recommendationReason = (r: KbRecommendItem): string | null => {
  if (r.reason_text) return r.reason_text;
  const derive = r.reason_code ? derivedReason[r.reason_code] : undefined;
  return derive ? derive(stateLabel(r.state)) : (r.reason ?? null);
};

export interface NextAction {
  kind: 'overdue-task' | 'study' | 'due-task' | 'block';
  title: string;
  /** Why this is suggested, in plain words. */
  reason: string;
  meta?: string;
  cta: { label: string; to: string };
}

interface PickInput {
  tasks: Task[];
  studyItems: KbRecommendItem[];
  schedule: TodayScheduleItem[];
  todayIso: string;
  nowHM: string;
}

/**
 * The single next best action, with a reason. Order, from most to least urgent:
 * an overdue task, the backend's ready study recommendation, a task due today,
 * then the next undone block of today's plan. Deterministic, no AI call.
 */
export const pickNextAction = ({ tasks, studyItems, schedule, todayIso, nowHM }: PickInput): NextAction | null => {
  const open = tasks.filter((t) => t.status !== 'Completed' && t.due_date);
  const overdue = open.filter((t) => (t.due_date as string) < todayIso).sort(byPriorityThenDue)[0];
  if (overdue) {
    return {
      kind: 'overdue-task',
      title: overdue.title,
      reason: dueInfo(overdue.due_date as string, todayIso).label,
      cta: { label: 'Open in Tasks', to: '/tasks' },
    };
  }

  const study = studyItems.find((s) => s.ready);
  if (study) {
    const reasons = Object.entries(study.reasons)
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([k]) => REASON_LABELS[k] ?? k);
    return {
      kind: 'study',
      title: study.topic_name,
      reason: study.reason_text ?? study.reason ?? (reasons.length ? reasons.join(', ') : 'recommended for you'),
      meta: `${study.session_length_mins} min session`,
      cta: { label: 'Start studying', to: `/practice?topic=${study.topic_id}` },
    };
  }

  const dueToday = open.filter((t) => t.due_date === todayIso).sort(byPriorityThenDue)[0];
  if (dueToday) {
    return { kind: 'due-task', title: dueToday.title, reason: 'due today', cta: { label: 'Open in Tasks', to: '/tasks' } };
  }

  const block = schedule.find((s) => !s.done && s.time_range.slice(0, 5) >= nowHM);
  if (block) {
    return {
      kind: 'block',
      title: block.activity,
      reason: "next block in today's plan",
      meta: block.time_range,
      cta: { label: "Open today's plan", to: '/today' },
    };
  }
  return null;
};
