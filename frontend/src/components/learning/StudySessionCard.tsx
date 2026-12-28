import { Button } from '../../design/ui';
import type { PlanSessionState } from '../../services/api';
import { fmtDate } from './helpers';

interface Props {
  state: PlanSessionState | null;
  busy: boolean;
  starting: boolean;
  completing: boolean;
  onStart: () => void;
  onComplete: () => void;
}

/** Study-Session Loop: a micro-session on the next incomplete task. Explicit start and complete only. */
export const StudySessionCard = ({ state, busy, starting, completing, onStart, onComplete }: Props) => (
  <section className="lp-card" aria-labelledby="lp-session-title">
    <div className="lp-card-head">
      <h2 id="lp-session-title" className="lp-card-title">Study Session</h2>
      <span className="lp-grow" />
      {state?.live_session ? (
        <Button size="sm" variant="primary" loading={completing} disabled={busy && !completing} onClick={onComplete}>{completing ? 'Completing…' : 'Complete session'}</Button>
      ) : (
        <Button size="sm" loading={starting} disabled={(busy && !starting) || state?.completed} onClick={onStart}>{starting ? 'Starting…' : 'Start session on next task'}</Button>
      )}
    </div>
    {state?.live_session ? (
      <div>
        <p className="lp-next"><strong>{state.live_session.practice_task}</strong></p>
        <p className="lp-small">{state.live_session.duration_mins} min · started {fmtDate(state.live_session.created_at)} · complete it to mark the task done</p>
      </div>
    ) : state?.completed ? (
      <p className="lp-done">Every task in this plan is complete. Nothing left to study.</p>
    ) : (
      <p className="lp-hint">
        Opens a focused {state?.next_task ? `session on “${state.next_task.title}”` : 'session on your next task'}.
        Completing it checks the task off and advances the roadmap.
      </p>
    )}
  </section>
);
