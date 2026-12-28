import { useState } from 'react';
import { Button, Skeleton } from '../design/ui';
import { useHabitTrackerData } from '../hooks/useHabitTrackerData';
import {
  HtStatusWindow,
  HtPomodoro,
  HtRewards,
  HtQuickActions,
  HtHabitModal,
  HtLifeAreasGrid,
  HtDailyGoodHabits,
  HtDailyBadHabits,
  HtCompletedCalendar,
} from '../components/habittracker';
import { ProgressBarsQC } from '../components/shared/widgets/ProgressBarsQC';
import '../components/habits/habits.css';
import '../components/habittracker/habitTracker.css';

const SidebarSkeleton = () => (
  <div className="ht-card" aria-busy="true">
    <Skeleton height="1rem" width="50%" />
    <Skeleton height="6rem" />
  </div>
);

/**
 * Gamified Habit Tracker tab: a sidebar (status window, Pomodoro, rewards) beside quick actions + progress +
 * life areas, the daily good and bad habit rows, and the two completed-habit calendars. Header-less: the hub
 * supplies the page title. Every widget has its own request, so one failing widget does not blank the rest.
 */
export const GamifiedHabitTracker = () => {
  const d = useHabitTrackerData();
  const [modalKind, setModalKind] = useState<'good' | 'bad' | null>(null);

  const totalXp = d.statusWindow.data?.character?.xp ?? d.summary.data?.total_xp ?? 0;
  const today = d.todayItems.data ?? [];

  return (
    <div className="ht-root">
      {d.failed.length > 0 && (
        <p role="alert" className="ht-note">
          Some widgets failed to load: {d.failed.join(', ')}.{' '}
          <Button variant="ghost" size="sm" onClick={d.retryFailed}>Retry</Button>
        </p>
      )}

      <div className="ht-layout">
        <aside className="ht-sidebar" aria-label="Player">
          {d.statusWindow.status === 'loading' ? <SidebarSkeleton /> : <HtStatusWindow statusWindow={d.statusWindow.data ?? null} />}
          <HtPomodoro />
          {d.summary.status === 'loading' ? (
            <SidebarSkeleton />
          ) : (
            <HtRewards rewards={d.summary.data?.rewards_available ?? []} totalXp={totalXp} />
          )}
        </aside>

        <div className="ht-main">
          <div className="ht-top">
            <HtQuickActions onCreate={setModalKind} />
            {/* ProgressBarsQC renders its own card and title. */}
            <ProgressBarsQC progress={d.progress.data ?? null} />
          </div>
          <HtLifeAreasGrid areas={d.summary.data?.life_areas ?? []} />

          {d.goodHabits.status === 'loading' ? (
            <div className="ht-card" aria-busy="true"><Skeleton height="1rem" width="40%" /><Skeleton height="6rem" /></div>
          ) : (
            <HtDailyGoodHabits
              habits={d.goodHabits.data ?? []}
              todayItems={today}
              overviewDays={d.goodWeek.data ?? []}
              onCreate={() => setModalKind('good')}
            />
          )}

          {d.badHabits.status === 'loading' ? (
            <div className="ht-card" aria-busy="true"><Skeleton height="1rem" width="40%" /><Skeleton height="6rem" /></div>
          ) : (
            <HtDailyBadHabits
              habits={d.badHabits.data ?? []}
              todayItems={today}
              overviewDays={d.badWeek.data ?? []}
              allDays={d.badAllTime.data}
              onCreate={() => setModalKind('bad')}
            />
          )}

          <HtCompletedCalendar type="good" />
          <HtCompletedCalendar type="bad" />
        </div>
      </div>

      {modalKind && <HtHabitModal kind={modalKind} onClose={() => setModalKind(null)} />}
    </div>
  );
};
