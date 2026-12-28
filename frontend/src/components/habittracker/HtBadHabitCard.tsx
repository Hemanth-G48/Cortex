import { Badge, Button } from '../../design/ui';
import type { Habit } from '../../services/api';

interface Props {
  habit: Habit;
  loggedToday: boolean;
  busy: boolean;
  onAdmit: (habit: Habit) => Promise<void>;
  // Defect #48: tally derived from the habit's own log rows rather than the counter cached on the habit row.
  daysCaught?: number;
}

/** Bad-habit card: the penalty, how often you were caught, and an honest "Shit I did it" button. */
export const HtBadHabitCard = ({ habit, loggedToday, busy, onAdmit, daysCaught }: Props) => (
  <li className={`ht-habit-card${loggedToday ? ' is-done' : ''}`}>
    <div className="ht-habit-head">
      {habit.image_url && <img className="ht-habit-thumb" src={habit.image_url} alt="" />}
      <div>
        <h3 className="ht-habit-name">{habit.name}</h3>
        <p className="ht-muted">Shit I did it: -{habit.xp_penalty} XP</p>
      </div>
    </div>
    <div className="ht-habit-meta">
      <span>Caught {daysCaught ?? habit.days_caught}x</span>
    </div>
    <div className="ht-habit-foot">
      <Badge tone={loggedToday ? 'warning' : 'neutral'}>{loggedToday ? 'Admitted Today' : 'Clean so far today'}</Badge>
      <Button
        size="sm"
        variant="danger"
        onClick={() => void onAdmit(habit)}
        disabled={loggedToday || busy}
        loading={busy}
        aria-label={`Admit ${habit.name}`}
      >
        {loggedToday ? 'Admitted' : 'Shit I did it'}
      </Button>
    </div>
  </li>
);
