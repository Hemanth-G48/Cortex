import { useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import {
  Badge,
  Button,
  Drawer,
  EmptyState,
  SectionHeader,
  Skeleton,
  useConfirm,
} from '../../design/ui';
import { PageState } from '../../app/PageState';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { useOnline } from '../../hooks/useOnline';
import { endpoints } from '../../services/api';
import type { RunOut } from '../../services/api';
import {
  formatDateTime,
  formatValue,
  formatWord,
  runStatus,
  stepStatus,
  workflowLabel,
} from './automationCentre';
import './automationCentre.css';

type RunAction = 'pause' | 'resume' | 'cancel' | 'retry';

const ACTIONS: Record<RunAction, { call: (id: number) => Promise<RunOut>; done: string }> = {
  pause: { call: endpoints.automation.runs.pause, done: 'paused' },
  resume: { call: endpoints.automation.runs.resume, done: 'resumed' },
  cancel: { call: endpoints.automation.runs.cancel, done: 'cancelled' },
  retry: { call: endpoints.automation.runs.retry, done: 'retried' },
};

/** Statuses the backend state machine accepts for pause / resume / cancel / retry (§2.5, A-21). */
const CAN_CANCEL: RunOut['status'][] = ['queued', 'running'];

const DetailSkeleton = (
  <div className="app-skeleton-stack">
    <Skeleton height="1.5rem" width="45%" />
    <Skeleton height="1rem" />
    <Skeleton height="1rem" width="70%" />
    <Skeleton height="6rem" />
  </div>
);

/**
 * Run detail drawer (P9-G): status, progress, steps with status and read-back verification,
 * and the pause / resume / cancel / retry controls wired to `POST /automation/runs/{id}/…`.
 * Every write is state-machine checked by the server; the toast repeats the status it returned.
 */
export function RunDetail({ runId, onClose }: { runId: number | null; onClose: () => void }) {
  const online = useOnline();
  const confirm = useConfirm();
  const [pendingKind, setPendingKind] = useState<RunAction | null>(null);
  const detail = useRequest<RunOut>(
    runId === null ? null : ['automation', 'run', runId],
    () => endpoints.automation.runs.get(runId as number),
    { enabled: runId !== null },
  );
  const action = useMutation<{ id: number; kind: RunAction }, RunOut>(({ id, kind }) => ACTIONS[kind].call(id), {
    invalidate: [['automation']],
    success: (run, vars) => `Run #${run.id} ${ACTIONS[vars.kind].done} — ${runStatus(run.status).label}`,
    error: "Couldn't update the run",
  });

  const runAction = async (run: RunOut, kind: RunAction) => {
    if (kind === 'cancel') {
      const ok = await confirm({
        title: `Cancel run #${run.id}?`,
        message: 'Steps already done stay done; the remaining steps are skipped.',
        confirmLabel: 'Cancel run',
        cancelLabel: 'Keep running',
        tone: 'danger',
      });
      if (!ok) return;
    }
    setPendingKind(kind);
    try {
      await action.mutate({ id: run.id, kind });
    } finally {
      setPendingKind(null);
    }
  };

  return (
    <Drawer
      open={runId !== null}
      title={runId === null ? 'Run' : `Run #${runId}`}
      description="Steps, verification results and controls for this run."
      onClose={onClose}
      size="lg"
      busy={action.isPending}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      }
    >
      {!online && detail.data === undefined ? (
        <div className="ac-offline" role="status" data-testid="run-detail-offline">
          <Badge tone="warning">Offline</Badge>
          <p>You're offline, so this run can't load yet. It will load when you reconnect.</p>
          <Button variant="secondary" size="sm" onClick={detail.reload}>
            Retry
          </Button>
        </div>
      ) : (
        <>
          {!online && (
            <p className="ac-offline-note" role="status" data-testid="run-detail-offline">
              <Badge tone="warning">Offline</Badge> Showing the last data loaded. Changes can't be saved until you
              reconnect.
            </p>
          )}
          <PageState request={detail} what="this run" isEmpty={() => false} skeleton={DetailSkeleton}>
            {(run) => {
              const status = runStatus(run.status);
              const busy = action.isPending;
              const pct = run.step_count > 0 ? Math.min(100, Math.round((run.progress / run.step_count) * 100)) : 0;
              const canPause = run.status === 'running';
              const canResume = run.status === 'paused' || run.status === 'interrupted';
              const canCancel = CAN_CANCEL.includes(run.status);
              const canRetry = run.status === 'failed';
              const controlsAvailable = canPause || canResume || canCancel || canRetry;
              return (
                <div className="ac-stack">
                  <div className="ac-card-head">
                    <h3 className="ds-title-card ac-card-title">
                      {workflowLabel(run.workflow_key)} <span className="ac-mono ac-muted">{run.workflow_key}</span>
                    </h3>
                    <Badge tone={status.tone}>{status.label}</Badge>
                  </div>
                  <dl className="ac-detail-facts">
                    <dt>Trigger</dt>
                    <dd>{formatWord(run.trigger)}</dd>
                    <dt>Progress</dt>
                    <dd>
                      {run.progress} of {run.step_count} {run.step_count === 1 ? 'step' : 'steps'} done
                    </dd>
                    <dt>Created</dt>
                    <dd>{formatDateTime(run.created_at)}</dd>
                    <dt>Updated</dt>
                    <dd>{formatDateTime(run.updated_at)}</dd>
                    {run.request_text && (
                      <>
                        <dt>Request</dt>
                        <dd>{run.request_text}</dd>
                      </>
                    )}
                    {run.error_code && (
                      <>
                        <dt>Error</dt>
                        <dd>
                          <span className="ac-mono">{run.error_code}</span>
                        </dd>
                      </>
                    )}
                  </dl>
                  <div
                    className="ac-progress"
                    role="progressbar"
                    aria-label="Run progress"
                    aria-valuemin={0}
                    aria-valuemax={run.step_count}
                    aria-valuenow={run.progress}
                  >
                    <span style={{ '--ac-progress': `${pct}%` } as CSSProperties} />
                  </div>
                  {controlsAvailable ? (
                    <div className="ac-actions" role="group" aria-label="Run controls">
                      {canPause && (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={!online || busy}
                          loading={pendingKind === 'pause'}
                          aria-label={`Pause run ${run.id}`}
                          onClick={() => void runAction(run, 'pause')}
                        >
                          Pause
                        </Button>
                      )}
                      {canResume && (
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={!online || busy}
                          loading={pendingKind === 'resume'}
                          aria-label={`Resume run ${run.id}`}
                          onClick={() => void runAction(run, 'resume')}
                        >
                          Resume
                        </Button>
                      )}
                      {canCancel && (
                        <Button
                          variant="danger"
                          size="sm"
                          disabled={!online || busy}
                          loading={pendingKind === 'cancel'}
                          aria-label={`Cancel run ${run.id}`}
                          onClick={() => void runAction(run, 'cancel')}
                        >
                          Cancel
                        </Button>
                      )}
                      {canRetry && (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={!online || busy}
                          loading={pendingKind === 'retry'}
                          aria-label={`Retry run ${run.id}`}
                          onClick={() => void runAction(run, 'retry')}
                        >
                          Retry
                        </Button>
                      )}
                      {busy && (
                        <span className="ac-hint" role="status">
                          Updating the run…
                        </span>
                      )}
                    </div>
                  ) : run.status === 'awaiting_approval' ? (
                    <p className="ac-hint">
                      Waiting for your decision.{' '}
                      <Link to="/automation?tab=approvals">Open the Approvals tab</Link> to approve or reject the pending
                      step.
                    </p>
                  ) : (
                    <p className="ac-hint">No run controls are available for status {status.label}.</p>
                  )}
                  <div className="ac-steps" role="region" aria-label={`Steps of run #${run.id}`}>
                    <SectionHeader level={3} title={`Steps (${run.steps.length})`} />
                    {run.steps.length === 0 ? (
                      <EmptyState compact title="No steps recorded yet" description="The template’s steps appear here once the run is planned." />
                    ) : (
                      <ol className="ac-step-list">
                        {run.steps.map((s) => {
                          const st = stepStatus(s.status);
                          return (
                            <li key={s.id} className="ac-step">
                              <div className="ac-step-head">
                                <span className="ac-step-ord">#{s.ordinal}</span>
                                <span className="ac-mono ac-step-tool">{s.tool}</span>
                                <Badge tone="info">L{s.level}</Badge>
                                <Badge tone={st.tone}>{st.label}</Badge>
                                <span className="ac-step-attempts">
                                  {s.attempts} {s.attempts === 1 ? 'attempt' : 'attempts'}
                                </span>
                              </div>
                              {s.verified ? (
                                <div className="ac-verify">
                                  <div>
                                    <Badge tone={s.verified.ok ? 'success' : 'danger'}>
                                      {s.verified.ok ? 'Verified' : 'Verify failed'}
                                    </Badge>
                                  </div>
                                  <span className="ac-verify-line">Expected: {formatValue(s.verified.expected)}</span>
                                  <span className="ac-verify-line">Observed: {formatValue(s.verified.observed)}</span>
                                </div>
                              ) : (
                                <span className="ac-muted">Not verified</span>
                              )}
                            </li>
                          );
                        })}
                      </ol>
                    )}
                  </div>
                </div>
              );
            }}
          </PageState>
        </>
      )}
    </Drawer>
  );
}
