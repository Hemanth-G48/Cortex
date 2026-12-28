import type { Tone } from '../../design/ui';
import type { LearningPlanDetail, LearningTask } from '../../services/api';

/** How the learner wants to study (roadmap -> study schedule modes). */
export const SCHEDULE_MODES: { key: string; label: string; hint: string }[] = [
  { key: 'daily_hours', label: 'Daily hours', hint: 'Pack tasks into days up to a fixed number of hours' },
  { key: 'modules_per_day', label: 'Modules per day', hint: 'A fixed number of tasks/modules per day' },
  { key: 'time_slots', label: 'Fixed time slots', hint: 'Study at the same daily times (e.g. 07:00-08:00)' },
  { key: 'hybrid', label: 'Hours and modules', hint: 'An hours budget AND a per-day module cap' },
  { key: 'ai_instruction', label: 'Tell AI', hint: 'Describe your routine in your own words and let the AI schedule it' },
];

export const fmtMins = (m: number) => (m >= 60 ? `${(m / 60).toFixed(m % 60 === 0 ? 0 : 1)}h` : `${m}m`);
export const fmtDate = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString() : '—');
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Honest crawl states. "CRAWLED" is only ever shown when the request succeeded and content was extracted. */
export const CRAWL_STATUS: Record<string, { tone: Tone; label: string }> = {
  crawled: { tone: 'success', label: 'CRAWLED' },
  discovered: { tone: 'info', label: 'DISCOVERED' },
  auth_required: { tone: 'warning', label: 'SIGN-IN REQUIRED' },
  extraction_failed: { tone: 'warning', label: 'EXTRACTION FAILED' },
  http_error: { tone: 'danger', label: 'HTTP ERROR' },
  not_found: { tone: 'danger', label: 'NOT FOUND' },
  ai_generated: { tone: 'primary', label: 'AI-GENERATED' },
};

export const TOPIC_STATUS: Record<string, { tone: Tone; label: string }> = {
  known: { tone: 'success', label: 'Known' },
  partial: { tone: 'warning', label: 'Partial' },
  unknown: { tone: 'info', label: 'To learn' },
  advanced_unknown: { tone: 'danger', label: 'Advanced' },
};

export const DIFFICULTY_TONE: Record<string, Tone> = { beginner: 'success', intermediate: 'warning', advanced: 'danger' };

export const AUTH_HINT = 'URL discovered on the site; fetching it bounces to sign-in. Open it in your browser to access.';
export const GATED_HINT = 'This resource exists on the platform but its URL is only exposed to signed-in users. Open the path page to access it.';

export const parseResourceLines = (raw: string): { label?: string; url?: string }[] =>
  raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split('|').map((s) => s.trim());
      if (parts.length >= 2 && parts[1]) return { label: parts[0] || undefined, url: parts[1] };
      if (parts[0].startsWith('http://') || parts[0].startsWith('https://')) return { url: parts[0] };
      return { label: parts[0] };
    });

export const splitList = (raw: string) => raw.split(',').map((s) => s.trim()).filter(Boolean);

/** The plan with `next` swapped in for its task, and every rollup (overall, per path, next task) recomputed. */
export const withTask = (plan: LearningPlanDetail, next: LearningTask): LearningPlanDetail => {
  const tasks = plan.tasks.map((t) => (t.id === next.id ? next : t));
  const done = tasks.filter((t) => t.done).length;
  const path_progress = plan.path_progress.map((p) => {
    const pt = tasks.filter((t) => t.path_id === p.path_id);
    const pd = pt.filter((t) => t.done).length;
    return { ...p, done_tasks: pd, total_tasks: pt.length, progress_percent: pt.length ? Math.round((pd / pt.length) * 100) : 0 };
  });
  return {
    ...plan,
    tasks,
    path_progress,
    stats: { ...plan.stats, total_tasks: tasks.length, done_tasks: done, progress_percent: tasks.length ? Math.round((done / tasks.length) * 100) : 0 },
    next_task: tasks.find((t) => !t.done) ?? null,
  };
};

/** True when some resource is sign-in gated or has no URL yet: the plan is worth re-verifying. */
export const needsReverify = (plan: LearningPlanDetail): boolean =>
  (plan.source?.paths ?? []).some((p) =>
    (p.resources ?? []).some((r) => r.crawl_status === 'auth_required' || (r.crawl_status === 'discovered' && !r.url)),
  );
