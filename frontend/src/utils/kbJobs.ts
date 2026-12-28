import type { KbJob } from '../services/api/types/kb';

/**
 * A queued/running job older than this is treated as orphaned.  The backend leaves a
 * `running` row behind when its process dies: `resume_interrupted_jobs()` only runs at
 * startup when the database is fresh or KB_STARTUP_BACKFILL is on (default off), so on
 * an existing database the row stays `running` forever.  The UI must not fast-poll such
 * a row: with a 30 h old stuck job the Library sent ~45 requests/min at idle (Stage J
 * plan 9.2-21 caps steady state at 4/min).  The row itself still shows as running until
 * the backend reconciles it.
 */
export const STALE_ACTIVE_JOB_MS = 60 * 60_000;

export type JobLiveness = Pick<KbJob, 'status' | 'created_at'>;

/** The backend stores naive UTC timestamps (`CURRENT_TIMESTAMP`); parse those as UTC. */
const parseUtc = (iso: string | null | undefined): number => {
  if (!iso) return NaN;
  let s = iso.trim().replace(' ', 'T');
  if (!/(?:z|[+-]\d\d:?\d\d)$/i.test(s)) s += 'Z';
  return Date.parse(s);
};

/** True when the job claims to be queued/running and started recently enough to trust it as live. */
export function isLiveJob(job: JobLiveness, now: number = Date.now()): boolean {
  if (job.status !== 'queued' && job.status !== 'running') return false;
  const started = parseUtc(job.created_at);
  if (Number.isNaN(started)) return true; // no usable timestamp: keep the old fast-poll behaviour
  return now - started <= STALE_ACTIVE_JOB_MS;
}
