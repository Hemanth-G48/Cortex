import { Badge, Checkbox } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { endpoints, kbCaptureXpApi } from '../../services/api';
import type { StatusWindow } from '../../services/api';
import { QcProgress } from '../shared/widgets/Progress';
import { XP_KEYS, xpLevel } from './qcData';
import './quest-centre.css';

interface Props {
  statusWindow: StatusWindow | null;
  onXpRefresh?: () => void;
}

/** Character summary: name, level, XP to the next level, and today's quests as a checklist. */
export const StatusWindowWidget = ({ statusWindow, onXpRefresh }: Props) => {
  const complete = useMutation(
    async (id: number) => {
      const q = await endpoints.quests.complete(id);
      // best-effort: also feed the Second Brain XP tracker (defect #79); the quest is already complete.
      kbCaptureXpApi.award(q.xp_reward).catch(() => {});
      return q;
    },
    { invalidate: [...XP_KEYS], success: (q) => `Quest complete: +${q.xp_reward} XP`, error: "Couldn't complete the quest" },
  );

  if (!statusWindow || !statusWindow.character) {
    return (
      <section className="qc-card" aria-label="Status window">
        <h2 className="qc-card-title">Status window</h2>
        <p className="qc-note">No character yet — seed the RPG module.</p>
      </section>
    );
  }

  const { character, xp_to_next, today_tasks } = statusWindow;
  const { into } = xpLevel(character.xp);

  const toggle = async (id: number, done: boolean) => {
    if (done) return; // forward-complete only, so XP is never awarded twice
    const res = await complete.mutate(id);
    if (res.ok) onXpRefresh?.();
  };

  return (
    <section className="qc-card" aria-label="Status window">
      <div className="qc-hero">
        <div className="qc-hero-id">
          <h2 className="qc-hero-name">{character.name}</h2>
          <div className="qc-hero-sub">
            <span>{character.class_name}</span>
            <Badge tone="primary">Level {character.level}</Badge>
            {character.current_streak > 0 && (
              <Badge tone="warning">{character.current_streak} day streak</Badge>
            )}
          </div>
        </div>
        <div className="qc-xp-total">{character.xp.toLocaleString()}<span className="qc-muted"> XP total</span></div>
      </div>

      <div className="qc-xp">
        <QcProgress value={into} max={1000} label="XP to next level" showLabel={false} valueText={`${into} / 1000`} />
        <div className="qc-xp-row"><span>{xp_to_next ?? 0} XP left to next level</span></div>
      </div>

      <div>
        <h3 className="qc-card-title">Today&apos;s tasks</h3>
        {today_tasks.length === 0 ? (
          <p className="qc-note">All caught up — no quests due today.</p>
        ) : (
          <ul className="qc-today">
            {today_tasks.map((t) => {
              const done = t.status === 'Completed';
              return (
                <li key={t.id} className={`qc-today-item${done ? ' is-done' : ''}`}>
                  <Checkbox label={t.title} checked={done} disabled={complete.isPending} onChange={() => void toggle(t.id, done)} aria-label={`Mark ${t.title} done`} />
                  <span className="qc-today-xp">+{t.xp_reward} XP</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
};
