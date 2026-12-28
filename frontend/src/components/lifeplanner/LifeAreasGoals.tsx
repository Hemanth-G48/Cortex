import { useMemo } from 'react';
import { Badge, Button, EmptyState, SectionHeader } from '../../design/ui';
import { useRequest } from '../../data/useRequest';
import { endpoints } from '../../services/api';
import type { Goal, KbMastery } from '../../services/api';
import './life.css';

interface LifeAreasGoalsProps {
  goals: Goal[];
  onAchieve: (goal: Goal) => void;
  /** The goal being completed right now (its button shows a spinner). */
  busyId?: number | null;
}

const RING = 44;
const STROKE = 6;
const RADIUS = (RING - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

const ProgressRing = ({ value, achieved }: { value: number; achieved: boolean }) => {
  const pct = Math.min(100, Math.max(0, value));
  return (
    <svg width={RING} height={RING} viewBox={`0 0 ${RING} ${RING}`} className={`lf-ring${achieved ? ' is-achieved' : ''}`} aria-hidden="true">
      <circle cx={RING / 2} cy={RING / 2} r={RADIUS} className="lf-ring-bg" />
      <circle
        cx={RING / 2} cy={RING / 2} r={RADIUS} className="lf-ring-fg"
        strokeDasharray={CIRCUMFERENCE} strokeDashoffset={CIRCUMFERENCE * (1 - pct / 100)}
      />
      <text x="50%" y="50%" dy="0.35em" textAnchor="middle" className="lf-ring-text">{Math.round(pct)}</text>
    </svg>
  );
};

/** Vault mastery sparkline (defect #40): the subject's real daily mastery from its practice logs; nothing until two points exist. */
const MasterySparkline = ({ mastery }: { mastery: KbMastery }) => {
  const points = mastery.trend.slice(-20);
  if (points.length < 2) return null;
  const w = 120;
  const h = 22;
  const scores = points.map((p) => p.score_pct);
  const min = Math.min(...scores);
  const span = Math.max(...scores) - min || 1;
  const line = points.map((p, i) => `${(i / (points.length - 1)) * w},${h - ((p.score_pct - min) / span) * h}`).join(' ');
  return (
    <div className="lf-spark">
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Vault mastery trend">
        <polyline points={line} className="lf-spark-line" />
      </svg>
      <span className="lf-muted">Vault mastery {Math.round(mastery.score_pct)}%</span>
    </div>
  );
};

/** Quarterly goals with a progress ring. A completed goal shows a read-only "Achieved" badge: there is nothing left to click. */
export const LifeAreasGoals = ({ goals, onAchieve, busyId = null }: LifeAreasGoalsProps) => {
  const subjectIds = useMemo(
    () => [...new Set(goals.map((g) => g.subject_id).filter((id): id is number => typeof id === 'number'))].sort((a, b) => a - b),
    [goals],
  );
  // One request for every linked subject (was one per subject); a failure just draws no sparkline.
  const mastery = useRequest<Record<number, KbMastery>>(
    ['kb', 'mastery', 'by-subject', subjectIds.join(',')],
    async () => {
      const rows = await Promise.all(subjectIds.map((id) => endpoints.kb.mastery({ subject: id }).then((m) => [id, m] as const).catch(() => null)));
      return Object.fromEntries(rows.filter((r): r is readonly [number, KbMastery] => r !== null));
    },
    { enabled: subjectIds.length > 0, staleTime: 30_000 },
  );
  const bySubject = mastery.data ?? {};

  return (
    <section aria-label="Quarterly goals">
      <SectionHeader title="Quarterly goals" level={2} />
      {goals.length === 0 ? (
        <div className="lf-panel"><EmptyState compact title="No goals yet" description="Set quarterly goals on the Goals page." /></div>
      ) : (
        <ul className="lf-goal-grid">
          {goals.map((g) => (
            <li key={g.id} className={`lf-panel lf-goal${g.is_completed ? ' is-achieved' : ''}`}>
              <div className="lf-goal-main">
                <ProgressRing value={g.is_completed ? 100 : g.progress_percentage} achieved={g.is_completed} />
                <div className="lf-goal-text">
                  <p className="lf-goal-title">{g.title}</p>
                  <p className="lf-muted">{g.quarter} {g.year} · {g.is_completed ? 'Completed' : `${Math.round(g.progress_percentage)}% done`}</p>
                  {g.subject_id != null && bySubject[g.subject_id] && <MasterySparkline mastery={bySubject[g.subject_id]} />}
                </div>
              </div>
              {g.is_completed ? (
                <Badge tone="success">Achieved</Badge>
              ) : (
                <Button size="sm" variant="secondary" loading={busyId === g.id} aria-label={`Mark achieved: ${g.title}`} onClick={() => onAchieve(g)}>
                  Mark achieved
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};
