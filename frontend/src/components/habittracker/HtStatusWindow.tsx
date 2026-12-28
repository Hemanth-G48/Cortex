import { Badge } from '../../design/ui';
import type { HabitTrackerStatusWindow } from '../../services/api';

interface Props {
  statusWindow: HabitTrackerStatusWindow | null;
}

/** Time-based greeting. */
const greeting = (): string => {
  const h = new Date().getHours();
  if (h < 12) return 'Good Morning Player';
  if (h < 17) return 'Good Afternoon Player';
  return 'Good Evening Player';
};

const signed = (n: number) => `${n >= 0 ? '+' : '−'}${Math.abs(n)} XP`;

/** Sidebar Status Window: your character, level progress and today's habit XP. */
export const HtStatusWindow = ({ statusWindow }: Props) => {
  if (!statusWindow || !statusWindow.character) {
    return (
      <section className="ht-card" aria-labelledby="ht-sw-title">
        <h2 id="ht-sw-title" className="ds-title-card">Status Window</h2>
        <p className="ht-empty">No character yet — seed the RPG module.</p>
      </section>
    );
  }

  const { character, xp_to_next, today_habits } = statusWindow;
  const goodToday = today_habits.filter((t) => t.habit_type !== 'bad').length;
  const badToday = today_habits.length - goodToday;
  const xpToday = today_habits.reduce((sum, t) => sum + t.xp_change, 0);

  return (
    <section className="ht-card" aria-labelledby="ht-sw-title">
      <h2 id="ht-sw-title" className="ds-title-card">Status Window</h2>

      <div className="ht-sw-header">
        <div>
          <div className="ht-sw-name">{greeting()}</div>
          <div className="ht-muted">{character.class_name}</div>
        </div>
        <Badge tone="primary" icon={false}>{`Level ${character.level}`}</Badge>
      </div>

      <div className="ht-xp">
        <div className="ht-xp-row"><span>Total XP</span><span>{character.xp.toLocaleString()}</span></div>
        <progress className="hb-progress" aria-label="XP to next level" value={character.xp % 1000} max={1000} />
        <div className="ht-xp-row">
          <span>{xp_to_next ?? 0} XP left to next level</span>
          {character.current_streak > 0 && <span>{character.current_streak} day streak</span>}
        </div>
      </div>

      <div>
        <h3 className="ht-sub">Today&apos;s Stats</h3>
        {today_habits.length === 0 ? (
          <p className="ht-empty">Nothing logged yet today: go earn some XP.</p>
        ) : (
          <ul className="ht-today-list">
            {today_habits.map((t) => (
              <li key={t.id} className="ht-today-item">
                <span className="ht-today-text">{t.habit_name}</span>
                <span className="ht-today-xp">{signed(t.xp_change)}</span>
              </li>
            ))}
            <li className="ht-xp-row ht-today-net"><span>Today net</span><span>{signed(xpToday)}</span></li>
            <li className="ht-xp-row"><span>Good / Bad</span><span>{goodToday} / {badToday}</span></li>
          </ul>
        )}
      </div>
    </section>
  );
};
