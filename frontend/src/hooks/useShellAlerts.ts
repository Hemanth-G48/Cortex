import { useRequest } from '../data/useRequest';
import { endpoints, type KbHealth, type KbJob } from '../services/api';

/** Vault health score under which the shell raises an alert (the old sidebar used the same threshold). */
export const HEALTH_ALERT_BELOW = 45;

const isActiveJob = (j: KbJob) => j.status === 'queued' || j.status === 'running';

/**
 * Real shell alerts: running or queued vault jobs (`kb.jobs`) and a low vault health score (`kb.health`).
 * Polled visibility-aware; a failed poll keeps the last known values (it must never read as "0 jobs", W3).
 * `enabled` is false while the shell has no profile, so a stopped backend is not asked twice.
 */
export const useShellAlerts = (enabled = true) => {
  const jobs = useRequest<KbJob[]>(['kb', 'jobs'], () => endpoints.kb.jobs.list().then((r) => r.items ?? []), {
    pollMs: 60_000,
    staleTime: 30_000,
    enabled,
  });
  // One cache key for the whole app: the library, job history and shell alerts share this response.
  const health = useRequest<KbHealth>(['kb', 'health'], () => endpoints.kb.health(), {
    pollMs: 300_000,
    staleTime: 120_000,
    enabled,
  });
  const jobsRunning = (jobs.data ?? []).filter(isActiveJob).length;
  const healthScore = health.data?.score ?? null;
  const lowHealth = healthScore !== null && healthScore < HEALTH_ALERT_BELOW;
  return { jobsRunning, healthScore, lowHealth, count: (jobsRunning > 0 ? 1 : 0) + (lowHealth ? 1 : 0) };
};
