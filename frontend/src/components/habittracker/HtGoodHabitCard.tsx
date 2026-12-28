import { Badge, Button } from '../../design/ui';
import type { Habit } from '../../services/api';

interface Props {
  habit: Habit;
  loggedToday: boolean;
  busy: boolean;
  onComplete: (habit: Habit) => Promise<void>;
}

/** Good-habit card: XP on offer, streak, and one Complete button that turns into "Done" once logged. */
export const HtGoodHabitCard = ({ habit, loggedToday, busy, onComplete }: Props) => (
  <li className={`ht-habit-card${loggedToday ? ' is-done' : ''}`}>
    <div className="ht-habit-head">
      {habit.image_url && <img className="ht-habit-thumb" src={habit.image_url} alt="" />}
      <div>
        <h3 className="ht-habit-name">{habit.name}</h3>
        <p className="ht-muted">Complete to earn: {habit.xp_reward} XP</p>
      </div>
    </div>
    <div className="ht-habit-meta">
      <span>{habit.current_streak}d streak</span>
      <span>Best {habit.longest_streak}d</span>
    </div>
    <div className="ht-habit-foot">
      <Badge tone={loggedToday ? 'success' : 'neutral'}>{loggedToday ? 'Completed Today' : 'Not yet today'}</Badge>
      <Button
        size="sm"
        variant={loggedToday ? 'secondary' : 'primary'}
        onClick={() => void onComplete(habit)}
        disabled={loggedToday || busy}
        loading={busy}
        aria-label={`Complete ${habit.name}`}
      >
        {loggedToday ? 'Done' : 'Complete'}
      </Button>
    </div>
  </li>
);
