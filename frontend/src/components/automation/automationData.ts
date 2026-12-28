import { useEffect, useState } from 'react';
import { useConfirm, useToast } from '../../design/ui';
import { useRequest } from '../../data/useRequest';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import { isLiveJob } from '../../utils/kbJobs';
import type {
  FocusBoard,
  HealthAudit,
  HealthAuditDuplicate,
  KbAgentRun,
  KbAutomationJob,
  KbAutomationRunResult,
  KbJob,
  KbMissingNoteSuggestion,
  KbOutdatedNote,
} from '../../services/api';

/** A tab switch inside the hub reuses a board for this long instead of refetching it (writes still refresh it). */
const STALE_MS = 10_000;
/** While a run is queued or running its row is refreshed this often; idle, nothing polls. */
const ACTIVE_POLL_MS = 3_000;

export const useFocusBoard = () => useRequest<FocusBoard>(['kb', 'focus'], () => endpoints.kb.focus.board(), { staleTime: STALE_MS });
export const useHealthAudit = () => useRequest<HealthAudit>(['kb', 'health-audit'], () => endpoints.kb.healthAudit.audit(), { staleTime: STALE_MS });

/** Registered auto-jobs (shared key with the Second Brain maintenance section). */
export const useAutomationJobs = () =>
  useRequest<KbAutomationJob[]>(['kb', 'automation', 'jobs'], () => endpoints.kb.automation.jobs().then((r) => r.jobs ?? []));

/** Auto-run jobs only: scans and imports have their own list in Second Brain. */
export const autoRuns = (jobs: KbJob[]): KbJob[] => jobs.filter((j) => j.job_type === 'auto');

/** A queued/running job that is recent enough to be treated as live (stale rows never fast-poll). */
export const isActiveJob = (j: Pick<KbJob, 'status' | 'created_at'>): boolean => isLiveJob(j);

/** Job history (shared key with the Second Brain library). Polls fast only while a run is in flight. */
export function useJobHistory() {
  const [fast, setFast] = useState(false);
  const request = useRequest<KbJob[]>(['kb', 'jobs'], () => endpoints.kb.jobs.list().then((r) => r.items ?? []), {
    pollMs: fast ? ACTIVE_POLL_MS : undefined,
    staleTime: 30_000,
  });
  const active = (request.data ?? []).some(isActiveJob);
  useEffect(() => setFast(active), [active]);
  return request;
}

/** One run in full: fetched only while its drawer is open. */
export const useJobDetail = (id: number | null) =>
  useRequest<KbJob>(['kb', 'jobs', id], () => endpoints.kb.jobs.get(id as number), { enabled: id !== null });

/** Agent run history (shared key with the Second Brain Phase 10 panel). */
export const useAgentRuns = () =>
  useRequest<KbAgentRun[]>(['kb', 'intel', 'agent-runs'], () => endpoints.kb.agents.runs().then((r) => r.items ?? []));

export const agentRunId = (r: KbAgentRun): number | null => r.id ?? r.run_id ?? null;

/** What the server said about a run request, in a sentence plus whether it actually started anything. */
export function describeRun(name: string, res: KbAutomationRunResult): { text: string; started: boolean } {
  if (res.skipped) return { text: `“${name}” did not run${res.reason ? `: ${res.reason}` : ''}`, started: false };
  if (res.status === 'queued' || res.status === 'running') return { text: `“${name}” is running in the background. Its result appears in Recent runs.`, started: true };
  if (res.status === 'failed') return { text: `“${name}” failed. Open its run for the error.`, started: false };
  return { text: `“${name}” finished`, started: true };
}

/** Run now / Run all enabled: each asks first, says what happened, and refreshes the history. */
export function useAutomationRun() {
  const confirm = useConfirm();
  const { toast } = useToast();
  const refresh = [['kb', 'jobs'], ['kb', 'automation']];

  // Manual runs bypass the background toggle on purpose: the person pressed the button for this one run.
  const one = useMutation((job: KbAutomationJob) => endpoints.kb.automation.run({ mode: 'one', name: job.name, force: true }), {
    invalidate: refresh,
    error: "Couldn't start the job",
  });
  const all = useMutation(() => endpoints.kb.automation.run({ mode: 'all', force: false }), {
    invalidate: refresh,
    error: "Couldn't start the jobs",
  });

  const runOne = async (job: KbAutomationJob) => {
    const ok = await confirm({
      title: `Run “${job.name}” now?`,
      message: (
        `${job.description} It runs once, right now${job.enabled ? '' : ', even though it is off for background runs'}. ` +
        `${job.cap != null ? `It handles at most ${job.cap} item${job.cap === 1 ? '' : 's'}. ` : ''}` +
        `${job.budget_kind ? `It spends from the daily AI budget (${job.budget_kind}). ` : ''}` +
        'Suggestions go to review queues; direct writes are limited to what the description says.'
      ),
      confirmLabel: 'Run once',
    });
    if (!ok) return null;
    const res = await one.mutate(job);
    if (res.ok) {
      const d = describeRun(job.name, res.data);
      toast(d.text, d.started ? 'success' : 'warning');
    }
    return res;
  };

  const runAll = async (enabled: KbAutomationJob[]) => {
    const ok = await confirm({
      title: `Run ${enabled.length} enabled job${enabled.length === 1 ? '' : 's'} now?`,
      message: `Runs once: ${enabled.map((j) => j.name).join(', ')}. Jobs that are off stay off. Suggestions go to review queues; direct writes are limited to what each job's description says.`,
      confirmLabel: 'Run enabled jobs',
    });
    if (!ok) return null;
    const res = await all.mutate();
    if (res.ok) {
      const results = res.data.results ?? [];
      const skipped = results.filter((r) => r.skipped).length;
      const started = results.length - skipped;
      toast(
        started === 0
          ? 'Nothing started: every job was skipped.'
          : `Started ${started} job${started === 1 ? '' : 's'}${skipped ? `; ${skipped} skipped` : ''}. Results appear in Recent runs.`,
        started === 0 ? 'warning' : 'success',
      );
    }
    return res;
  };

  return { runOne, runAll, busy: one.isPending || all.isPending };
}

/** Data-health writes: dismiss, resolve, archive (confirmed), re-scan, start a study session. */
export function useHealthActions() {
  const confirm = useConfirm();
  const refresh = [['kb', 'health-audit']];

  const rescan = useMutation(() => endpoints.kb.healthAudit.rescan(), {
    invalidate: refresh,
    success: (r) => `Re-scanned the vault: health score ${r.health_score}/100, ${r.created_outdated} new outdated-note flag${r.created_outdated === 1 ? '' : 's'}`,
    error: "Couldn't re-scan the vault",
  });
  const dismissMissing = useMutation((s: KbMissingNoteSuggestion) => endpoints.kb.healthAudit.dismissMissing(s.id), {
    invalidate: refresh,
    success: (_r, s) => `Dismissed the note gap “${String(s.concept)}”`,
    error: "Couldn't dismiss the suggestion",
  });
  const resolveOutdated = useMutation((v: { note: KbOutdatedNote; action: 'updated' | 'archived' | 'dismissed' }) =>
    endpoints.kb.healthAudit.resolveOutdated(v.note.id, v.action), {
    invalidate: refresh,
    success: (_r, v) => `Dismissed the flag on “${v.note.title}”`,
    error: "Couldn't resolve the flag",
  });
  const archiveDuplicate = useMutation((d: HealthAuditDuplicate) => endpoints.kb.healthAudit.archiveDuplicate(d.document_id), {
    invalidate: [...refresh, ['kb', 'documents'], ['kb', 'stats']],
    success: (_r, d) => `Archived “${d.title ?? `document #${d.document_id}`}”`,
    error: "Couldn't archive the document",
  });
  const startFocus = useMutation((topicId: number) => endpoints.kb.focus.start(topicId), {
    // Defect #64: the board re-reads after a start so the active-state toggle follows without a reload.
    invalidate: [['kb', 'focus']],
    success: (r) => `Started a ${r.session.duration_mins ?? '?'}-minute session${r.session.practice_task ? `: ${r.session.practice_task}` : ''}. Finish it in My Day › Focus timer to log it.`,
    error: "Couldn't start the session",
  });

  const archive = async (d: HealthAuditDuplicate) => {
    const title = d.title ?? `document #${d.document_id}`;
    const ok = await confirm({
      title: `Archive “${title}”?`,
      message: `It looks like a copy of “${d.duplicate_of_title ?? `document #${d.duplicate_of_id}`}”. Archiving removes it from your active library.`,
      confirmLabel: 'Archive',
      tone: 'danger',
    });
    return ok ? archiveDuplicate.mutate(d) : null;
  };

  return {
    rescan,
    dismissMissing,
    resolveOutdated,
    startFocus,
    archive,
    busy: dismissMissing.isPending || resolveOutdated.isPending || archiveDuplicate.isPending,
  };
}
