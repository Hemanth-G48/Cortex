import { useState } from 'react';
import { endpoints, type IntelDayPlanProposal } from '../../services/api';
import { useKeyedSource, type Source } from '../../hooks/useDashboardData';
import { errorMessage, httpStatus } from '../../hooks/useIntel';
import { Badge, Button } from '../../design/ui';
import { SectionFrame } from './SectionFrame';

// Callers: pages/Today.tsx (full view), keyed by date. Flow: propose -> preview -> Accept / Reject.
// Not the learning-plan ScheduleProposalPanel (a different flow). No existing day-proposal UI (grep: none).

// The route answers 200 with null when no proposal exists: an honest empty state, not an error.
const fetchProposal = (date: string) => Promise.resolve().then(() => endpoints.intel.planProposal(date));

export const DayPlanSection = ({ date, onApplied }: { date: string; onApplied?: () => void }) => {
  const src: Source<IntelDayPlanProposal | null> = useKeyedSource(['day-plan', date], () => fetchProposal(date));
  // Local override: the proposal shown after propose/reject, or marked out of date after a 409.
  const [override, setOverride] = useState<IntelDayPlanProposal | null | undefined>(undefined);
  const [busy, setBusy] = useState<'propose' | 'accept' | 'reject' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const proposal = override !== undefined ? override : src.data;
  // "Loaded" includes a successful 404 (no proposal yet), so the empty state shows instead of a skeleton.
  const hasData = src.status === 'ok' || src.data !== null || override !== undefined;
  const outOfDate = proposal !== null && proposal !== undefined && (proposal.is_current === false);

  const propose = async () => {
    setBusy('propose');
    setError(null);
    setNotice(null);
    try {
      setOverride(await endpoints.intel.planPropose(date));
    } catch (e) {
      setError(`Could not propose a plan. ${errorMessage(e, 'Try again.')}`);
    } finally {
      setBusy(null);
    }
  };

  const accept = async () => {
    setBusy('accept');
    setError(null);
    setNotice(null);
    try {
      await endpoints.intel.planAccept(date);
      // The applied plan replaces the preview; the page reloads the schedule through onApplied.
      setOverride(proposal ? { ...proposal, status: 'applied' } : null);
      setNotice('Plan applied to today’s schedule.');
      onApplied?.();
    } catch (e) {
      if (httpStatus(e) === 409 && proposal) {
        // Inputs changed since the proposal: nothing was applied.
        setOverride({ ...proposal, is_current: false });
        setError('Plan out of date: your tasks or schedule changed. Propose again before accepting.');
      } else {
        setError(`Could not accept the plan. ${errorMessage(e, 'Try again.')}`);
      }
    } finally {
      setBusy(null);
    }
  };

  const reject = async () => {
    setBusy('reject');
    setError(null);
    setNotice(null);
    try {
      setOverride(await endpoints.intel.planReject(date));
      setNotice('Rejected. Your current schedule is unchanged.');
    } catch (e) {
      setError(`Could not reject the plan. ${errorMessage(e, 'Try again.')}`);
    } finally {
      setBusy(null);
    }
  };

  const previewing = proposal !== null && proposal !== undefined && proposal.status === 'proposed';
  const feasibility = proposal?.feasibility;

  return (
    <SectionFrame
      testId="today-day-plan"
      title="Daily planning"
      sub="Propose, preview, then accept or reject. Nothing changes until you accept."
      status={src.status}
      hasData={hasData}
      isEmpty={!previewing}
      emptyText={
        proposal?.status === 'rejected'
          ? 'Rejected. Your current schedule is unchanged. Propose again to try another plan.'
          : proposal?.status === 'applied'
            ? 'The last plan was applied. Propose again to plan the rest of the day.'
            : 'No plan proposed for today yet. A proposal changes nothing until you accept it.'
      }
      onRetry={src.reload}
      footer={
        <>
          {error && <p role="alert" className="md-note is-error">{error}</p>}
          {notice && <p role="status" className="md-note">{notice}</p>}
          <div className="md-card-foot">
            {previewing ? (
              <>
                <Button size="sm" variant="primary" data-testid="plan-accept" disabled={busy !== null || outOfDate} onClick={() => void accept()}>
                  {busy === 'accept' ? 'Accepting…' : 'Accept plan'}
                </Button>
                <Button size="sm" variant="ghost" data-testid="plan-reject" disabled={busy !== null} onClick={() => void reject()}>
                  {busy === 'reject' ? 'Rejecting…' : 'Reject plan'}
                </Button>
              </>
            ) : null}
            <Button size="sm" variant={previewing ? 'ghost' : 'secondary'} data-testid="plan-propose" disabled={busy !== null} onClick={() => void propose()}>
              {busy === 'propose' ? 'Proposing…' : previewing || outOfDate ? 'Propose again' : 'Propose plan'}
            </Button>
          </div>
        </>
      }
    >
      {previewing && proposal && (
        <div data-testid="plan-preview">
          {outOfDate && (
            <p data-testid="plan-out-of-date" className="md-note is-warning">
              Plan out of date: your tasks or schedule changed since this was proposed. Accept is off until you propose again.
            </p>
          )}
          <div className="md-label">Blocks ({proposal.blocks.length})</div>
          {proposal.blocks.length === 0 ? (
            <p className="md-empty">The plan has no blocks.</p>
          ) : (
            <ul className="md-list">
              {proposal.blocks.map((b, i) => (
                <li key={`${b.time_range}-${i}`} className="md-row">
                  <span className="md-time">{b.time_range}</span>
                  <span className="md-row-main">{b.activity}</span>
                  <span className="md-meta">{b.minutes} min</span>
                  {b.locked && (
                    <span data-testid="plan-locked" title="Locked blocks are kept as they are and never overwritten"><Badge tone="info">Locked</Badge></span>
                  )}
                </li>
              ))}
            </ul>
          )}

          {feasibility && (
            <>
              <div className="md-label">Feasibility</div>
              <p className="md-body">
                {feasibility.scheduled_minutes} of {feasibility.available_minutes} available minutes ·{' '}
                {feasibility.feasible ? 'fits the day' : 'does not fit the day'}
              </p>
              {feasibility.conflicts.map((c) => (
                <p key={c} className="md-note is-warning">{c}</p>
              ))}
            </>
          )}

          {proposal.unscheduled.length > 0 && (
            <>
              <div className="md-label">Did not fit ({proposal.unscheduled.length})</div>
              <ul className="md-ul">
                {proposal.unscheduled.map((u, i) => (
                  <li key={`${u.label}-${i}`}>{u.label} ({u.minutes} min): {u.reason}</li>
                ))}
              </ul>
            </>
          )}

          <div className="md-label">Changes</div>
          <p className="md-body">
            {proposal.diff.added.length} added · {proposal.diff.removed.length} removed · {proposal.diff.kept_locked} locked kept
          </p>
        </div>
      )}
    </SectionFrame>
  );
};
