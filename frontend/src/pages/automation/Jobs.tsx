import { useState } from 'react';
import { Badge, Button, SectionHeader, Skeleton } from '../../design/ui';
import { PageState } from '../../app/PageState';
import { JobRules, NotAvailableYet } from '../../components/automation/InfoPanels';
import { RunDrawer, RunHistory } from '../../components/automation/RunHistory';
import { autoRuns, useAutomationJobs, useAutomationRun, useJobHistory } from '../../components/automation/automationData';
import { formatDateTime, itemsText, jobStatus, summaryText } from '../../components/automation/format';
import type { KbAutomationJob, KbJob } from '../../services/api';
import '../../components/automation/automation.css';

const JobsSkeleton = () => (
  <div className="au-jobs" aria-busy="true">
    {[0, 1, 2].map((i) => <Skeleton key={i} height="11rem" />)}
  </div>
);

interface CardProps {
  job: KbAutomationJob;
  last: KbJob | undefined;
  running: boolean;
  disabled: boolean;
  onRun: () => void;
  onOpen: (id: number) => void;
}

const JobCard = ({ job, last, running, disabled, onRun, onOpen }: CardProps) => {
  const status = last ? jobStatus(last.status) : null;
  const summary = last ? summaryText(last.summary) : null;
  return (
    <li className="au-panel au-job">
      <div className="au-job-head">
        <h3 className="au-job-name">{job.name}</h3>
        <Badge tone={job.enabled ? 'success' : 'neutral'} icon={job.enabled}>{job.enabled ? 'On' : 'Off'}</Badge>
      </div>
      <p className="au-job-desc">{job.description}</p>
      <dl className="au-facts">
        <dt>Background runs</dt>
        <dd>{job.enabled ? 'On' : 'Off'}</dd>
        <dt>Server setting</dt>
        <dd className="au-mono">{job.toggle}</dd>
        <dt>Item cap</dt>
        <dd className="au-num">{job.cap != null ? `${job.cap} per run` : 'No cap'}</dd>
        <dt>AI budget</dt>
        <dd>{job.budget_kind ? `Spends the daily ${job.budget_kind} budget` : 'None listed'}</dd>
      </dl>
      <div className="au-job-last" aria-label={`Last run of ${job.name}`}>
        {last && status ? (
          <>
            <Badge tone={status.tone}>{status.label}</Badge>
            <span className="au-num">{formatDateTime(last.finished_at ?? last.created_at)}</span>
            <span className="au-num">{itemsText(last.processed_items, last.total_items)}</span>
            {summary && <span>{summary}</span>}
            {last.error && <span className="au-error">{last.error.length > 90 ? `${last.error.slice(0, 90)}…` : last.error}</span>}
          </>
        ) : (
          <span className="au-muted">No run recorded yet.</span>
        )}
      </div>
      <div className="au-job-foot">
        <Button variant="secondary" size="sm" loading={running} disabled={disabled && !running} aria-label={`Run ${job.name} now`} onClick={onRun}>
          {running ? 'Starting…' : 'Run now'}
        </Button>
        {last && <Button variant="ghost" size="sm" aria-label={`Details of the last ${job.name} run`} onClick={() => onOpen(last.id)}>Last run details</Button>}
      </div>
    </li>
  );
};

/** Automation hub, Auto-run jobs tab: the registered jobs, Run now behind a confirmation, and the run log. */
export const AutomationJobs = () => {
  const jobs = useAutomationJobs();
  const history = useJobHistory();
  const run = useAutomationRun();
  const [openRun, setOpenRun] = useState<number | null>(null);
  const [runningName, setRunningName] = useState<string | null>(null);

  const lastByJob = new Map<string, KbJob>();
  // Newest first from the server: the first row seen per job is its last run.
  for (const j of autoRuns(history.data ?? [])) if (j.ref_type && !lastByJob.has(j.ref_type)) lastByJob.set(j.ref_type, j);

  const enabled = (jobs.data ?? []).filter((j) => j.enabled);

  const runOne = async (job: KbAutomationJob) => {
    setRunningName(job.name);
    try {
      await run.runOne(job);
    } finally {
      setRunningName(null);
    }
  };

  return (
    <div className="au-page">
      <p className="au-intro">
        Auto-run jobs tidy and prepare your Second Brain: tagging, linking, summaries, flashcard candidates and more.
        They run in the background when their server setting is On, or once when you press Run now.
      </p>

      <section className="au-section" aria-label="Auto-run jobs">
        <SectionHeader
          level={2}
          title={`Auto-run jobs${jobs.data ? ` (${jobs.data.length})` : ''}`}
          description="Toggles are server settings, shown on each card. Run now always asks first and runs the job once."
          actions={
            <Button
              variant="secondary"
              size="sm"
              disabled={enabled.length === 0 || run.busy}
              loading={run.busy && runningName === null}
              onClick={() => void run.runAll(enabled)}
            >
              {enabled.length === 0 && jobs.data ? 'No jobs are On' : `Run enabled jobs${enabled.length ? ` (${enabled.length})` : ''}`}
            </Button>
          }
        />
        <PageState request={jobs} what="auto-run jobs" skeleton={<JobsSkeleton />} empty={{ title: 'No auto-run jobs are registered', description: 'The server did not report any jobs.' }}>
          {(list) => (
            <ul className="au-jobs" aria-label="Auto-run jobs">
              {list.map((j) => (
                <JobCard
                  key={j.name}
                  job={j}
                  last={lastByJob.get(j.name)}
                  running={runningName === j.name}
                  disabled={run.busy}
                  onRun={() => void runOne(j)}
                  onOpen={setOpenRun}
                />
              ))}
            </ul>
          )}
        </PageState>
      </section>

      <RunHistory request={history} onOpen={setOpenRun} />
      <JobRules />
      <NotAvailableYet />
      <RunDrawer id={openRun} onClose={() => setOpenRun(null)} />
    </div>
  );
};
