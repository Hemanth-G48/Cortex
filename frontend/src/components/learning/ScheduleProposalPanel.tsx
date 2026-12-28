import { useState } from 'react';
import { Button } from '../../design/ui';
import { endpoints, type KbScheduleProposal, type LearningSchedule } from '../../services/api';
import { isApiError } from '../../data/errors';

/**
 * A regenerated study schedule waiting for the user (P6-INT-5, P6-21).
 *
 * Showing it calls nothing. It lists what would change (added, moved, removed, unchanged), the missed
 * tasks that would be placed again and the day-by-day layout with task titles. Accept applies it through
 * the accept endpoint; reject drops the proposal and keeps the current schedule. A failure changes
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
  const addedIds = new Set(added);
  const movedIds = new Set(moved.map((m) => m.task_id));

  const run = async (action: 'accept' | 'reject') => {
    setBusy(action);
    setError(null);
    try {
      const res = action === 'accept'
        ? await endpoints.kb.learningPlans.schedule.accept(planId)
        : await endpoints.kb.learningPlans.schedule.reject(planId);
      onSchedule(res.schedule);
    } catch (e) {
      setError(isApiError(e) ? e.userMessage : e instanceof Error ? e.message : `Could not ${action} the proposed schedule.`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="lp-proposal" aria-labelledby="schedule-proposal-heading">
      <h4 id="schedule-proposal-heading">Proposed schedule</h4>
      <p>A new schedule was built from your roadmap. Nothing changes until you accept it. Reject keeps your current schedule.</p>
      <p className="lp-diff">{`${added.length} added · ${moved.length} moved · ${removed.length} removed · ${unchanged} unchanged`}</p>
      {proposal.missed.length > 0 && <p>{`${plural(proposal.missed.length, 'missed task', 'missed tasks')} will be placed again`}</p>}
      <ul className="lp-proposal-days" aria-label="Proposed days">
        {proposal.days.map((d) => (
          <li key={d.date}>
            <span className="lp-proposal-day">{d.label ?? d.date}: {plural(d.tasks.length, 'task', 'tasks')}</span>
            <ul className="lp-proposal-tasks">
              {d.tasks.map((t) => (
                <li key={t.task_id}>
                  {t.title}
                  {addedIds.has(t.task_id) ? ' (new)' : movedIds.has(t.task_id) ? ' (moved)' : ''}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="lp-error">{error}</p>}
      <div className="lp-row">
        <Button variant="primary" size="sm" loading={busy === 'accept'} disabled={busy !== null && busy !== 'accept'} onClick={() => void run('accept')}>
          {busy === 'accept' ? 'Accepting…' : 'Accept proposal'}
        </Button>
        <Button variant="ghost" size="sm" loading={busy === 'reject'} disabled={busy !== null && busy !== 'reject'} onClick={() => void run('reject')}>
          {busy === 'reject' ? 'Rejecting…' : 'Reject proposal'}
        </Button>
      </div>
    </section>
  );
};
