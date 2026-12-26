import { useState } from 'react';
import { endpoints, type IntelDayPlanProposal } from '../../services/api';
import { useSource, type Source } from '../../hooks/useDashboardData';
import { errorMessage, httpStatus } from '../../hooks/useIntel';
import { SectionFrame } from './SectionFrame';

// Callers: pages/Today.tsx (full view), keyed by date. Flow: propose -> preview -> Accept / Reject.
// Not the learning-plan ScheduleProposalPanel (a different flow). No existing day-proposal UI (grep: none).

const fetchProposal = (date: string) =>
  Promise.resolve().then(() => endpoints.intel.planProposal(date)).catch((e: unknown) => {
    // 404 means no proposal yet: an honest empty state, not an error.
    if (httpStatus(e) === 404) return null;
    throw e;
  });

const chip = { fontSize: '0.6rem', fontWeight: 700, textTransform: 'uppercase' as const, letterSpacing: '0.04em', padding: '0.1rem 0.45rem', borderRadius: 999 };
const subhead = { fontSize: '0.66rem', color: 'var(--text-muted)', textTransform: 'uppercase' as const, letterSpacing: '0.05em', marginTop: '0.6rem' };

export const DayPlanSection = ({ date, onApplied }: { date: string; onApplied?: () => void }) => {
  const src: Source<IntelDayPlanProposal | null> = useSource(() => fetchProposal(date));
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
      title="🧭 Daily planning"
      sub="Propose → preview → accept or reject"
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
          {error && <p role="alert" style={{ fontSize: '0.74rem', color: 'var(--danger)', margin: '0.4rem 0' }}>{error}</p>}
          {notice && <p role="status" style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', margin: '0.4rem 0' }}>{notice}</p>}
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginTop: '0.6rem' }}>
            {previewing ? (
              <>
                <button type="button" className="btn btn-sm btn-primary" data-testid="plan-accept" disabled={busy !== null || outOfDate} onClick={() => void accept()}>
                  {busy === 'accept' ? 'Accepting…' : 'Accept plan'}
                </button>
                <button type="button" className="btn btn-sm btn-ghost" data-testid="plan-reject" disabled={busy !== null} onClick={() => void reject()}>
                  {busy === 'reject' ? 'Rejecting…' : 'Reject plan'}
                </button>
              </>
            ) : null}
            <button type="button" className="btn btn-sm btn-ghost" data-testid="plan-propose" disabled={busy !== null} onClick={() => void propose()}>
              {busy === 'propose' ? 'Proposing…' : previewing || outOfDate ? 'Propose again' : 'Propose plan'}
            </button>
          </div>
        </>
      }
    >
      {previewing && proposal && (
        <div data-testid="plan-preview">
          {outOfDate && (
            <p data-testid="plan-out-of-date" style={{ fontSize: '0.74rem', color: 'var(--warning)', margin: '0.2rem 0 0.4rem' }}>
              Plan out of date: your tasks or schedule changed since this was proposed. Accept is off until you propose again.
            </p>
          )}
          <div style={subhead}>Blocks ({proposal.blocks.length})</div>
          {proposal.blocks.length === 0 ? (
            <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', margin: '0.3rem 0' }}>The plan has no blocks.</p>
          ) : (
            <ul style={{ listStyle: 'none', margin: '0.2rem 0 0', padding: 0 }}>
              {proposal.blocks.map((b, i) => (
                <li key={`${b.time_range}-${i}`} style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', fontSize: '0.75rem', padding: '0.25rem 0', borderBottom: '1px solid var(--border)' }}>
                  <span style={{ ...chip, background: 'var(--accent-muted)', color: 'var(--accent-text)' }}>{b.time_range}</span>
                  <span style={{ flex: 1 }}>{b.activity}</span>
                  <span style={{ color: 'var(--text-muted)' }}>{b.minutes} min</span>
                  {b.locked && (
                    <span data-testid="plan-locked" style={{ ...chip, background: 'var(--info-muted)', color: 'var(--info)' }} title="Locked blocks are kept as they are and never overwritten">Locked</span>
                  )}
                </li>
              ))}
            </ul>
          )}

          {feasibility && (
            <>
              <div style={subhead}>Feasibility</div>
              <p style={{ fontSize: '0.74rem', margin: '0.2rem 0' }}>
                {feasibility.scheduled_minutes} of {feasibility.available_minutes} available minutes ·{' '}
                {feasibility.feasible ? 'fits the day' : 'does not fit the day'}
              </p>
              {feasibility.conflicts.map((c) => (
                <p key={c} style={{ fontSize: '0.72rem', color: 'var(--warning)', margin: '0.1rem 0' }}>{c}</p>
              ))}
            </>
          )}

          {proposal.unscheduled.length > 0 && (
            <>
              <div style={subhead}>Did not fit ({proposal.unscheduled.length})</div>
              <ul style={{ margin: '0.2rem 0 0', paddingLeft: '1rem', fontSize: '0.72rem' }}>
                {proposal.unscheduled.map((u, i) => (
                  <li key={`${u.label}-${i}`}>{u.label} ({u.minutes} min): {u.reason}</li>
                ))}
              </ul>
            </>
          )}

          <div style={subhead}>Changes</div>
          <p style={{ fontSize: '0.74rem', margin: '0.2rem 0' }}>
            {proposal.diff.added.length} added · {proposal.diff.removed.length} removed · {proposal.diff.kept_locked} locked kept
          </p>
        </div>
      )}
    </SectionFrame>
  );
};
