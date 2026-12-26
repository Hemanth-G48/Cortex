import { useState } from 'react';
import { endpoints, type KbScheduleProposal, type LearningSchedule } from '../../services/api';

/**
 * A regenerated study schedule waiting for the user (P6-INT-5, P6-21).
 *
 * Showing it calls nothing. Accept applies it through the accept endpoint;
 * reject drops the proposal and keeps the current schedule. A failure changes
 * nothing and is shown as an alert.
 */

interface ScheduleProposalPanelProps {
  planId: number;
  proposal: KbScheduleProposal;
  /** Receives the schedule the server returns after accept or reject. */
  onSchedule: (schedule: LearningSchedule) => void;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const ScheduleProposalPanel = ({ planId, proposal, onSchedule }: ScheduleProposalPanelProps) => {
  const [busy, setBusy] = useState<'accept' | 'reject' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { added, removed, moved, unchanged } = proposal.diff;

  const run = async (action: 'accept' | 'reject') => {
    setBusy(action);
    setError(null);
    try {
      const res = action === 'accept'
        ? await endpoints.kb.learningPlans.schedule.accept(planId)
        : await endpoints.kb.learningPlans.schedule.reject(planId);
      onSchedule(res.schedule);
    } catch (e) {
      setError(e instanceof Error ? e.message : `Could not ${action} the proposed schedule.`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      aria-labelledby="schedule-proposal-heading"
      style={{ border: '1px solid var(--warning)', borderRadius: 8, padding: '0.7rem 0.85rem', marginBottom: '0.6rem' }}
    >
      <h4 id="schedule-proposal-heading" style={{ fontSize: '0.8rem', margin: 0 }}>Proposed schedule</h4>
      <p style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', margin: '0.3rem 0' }}>
        A new schedule was built from your roadmap. Nothing changes until you accept it. Reject keeps your current schedule.
      </p>
      <p style={{ fontSize: '0.74rem', margin: '0.2rem 0' }}>
        {`${added.length} added · ${moved.length} moved · ${removed.length} removed · ${unchanged} unchanged`}
      </p>
      {proposal.missed.length > 0 && (
        <p style={{ fontSize: '0.72rem', color: 'var(--text-muted)', margin: '0.2rem 0' }}>
          {`${plural(proposal.missed.length, 'missed task', 'missed tasks')} will be placed again`}
        </p>
      )}
      <ul style={{ listStyle: 'none', padding: 0, margin: '0.4rem 0', fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
        {proposal.days.map((d) => (
          <li key={d.date}>{d.label ?? d.date}: {plural(d.tasks.length, 'task', 'tasks')}</li>
        ))}
      </ul>
      {error && <p role="alert" style={{ fontSize: '0.74rem', color: 'var(--danger)', margin: '0.3rem 0' }}>{error}</p>}
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null} onClick={() => void run('accept')}>
          {busy === 'accept' ? 'Accepting…' : 'Accept proposal'}
        </button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void run('reject')}>
          {busy === 'reject' ? 'Rejecting…' : 'Reject proposal'}
        </button>
      </div>
    </section>
  );
};
