import type { HabitTrackerLifeArea } from '../../services/api';

interface Props {
  areas: HabitTrackerLifeArea[];
}

/** Life areas: name, all-time XP and status as text (never colour alone). */
export const HtLifeAreasGrid = ({ areas }: Props) => (
  <section className="ht-card" aria-labelledby="ht-life-title">
    <h2 id="ht-life-title" className="ds-title-card">Life Areas</h2>
    {areas.length === 0 ? (
      <p className="ht-empty">No life areas yet.</p>
    ) : (
      <ul className="ht-life-grid">
        {areas.map((a) => (
          <li key={a.id} className="ht-life-card">
            <span className="ht-life-name">{a.name}</span>
            <span className="ht-muted">All Time XP: {a.total_xp_earned}</span>
            <span className="ht-life-status">{a.status}</span>
          </li>
        ))}
      </ul>
    )}
  </section>
);
