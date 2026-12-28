import { Link, useParams } from 'react-router-dom';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  Badge, Breadcrumb, CHART_COLORS, ChartContainer, EmptyState, SectionHeader, Skeleton, StatCard,
  chartAxisProps, chartGridProps,
} from '../design/ui';
import { Page } from '../app/Page';
import { PageState } from '../app/PageState';
import { useDocumentTitle } from '../app/useRouteMeta';
import { useRequest } from '../data/useRequest';
import { endpoints } from '../services/api';
import type { Habit } from '../services/api';
import { useHabits } from '../components/habits/habitData';
import { plural } from '../utils/insights';
import '../components/habits/habits.css';

const BTN = 'ds-btn ds-btn-secondary ds-btn-md';

const TOOLTIP_STYLE = {
  background: 'var(--ds-surface-raised)',
  border: '1px solid var(--ds-border)',
  borderRadius: 'var(--ds-radius-md)',
  fontSize: 'var(--ds-text-xs)',
  color: 'var(--ds-text)',
} as const;

const PickerSkeleton = () => (
  <div className="hb-page" aria-busy="true">
    <span role="status" className="ds-sr-only">Loading habits…</span>
    <div className="hb-report-grid">{[0, 1, 2].map((i) => <Skeleton key={i} height="7rem" />)}</div>
  </div>
);

/** Reports tab: pick a habit to open its report. */
const ReportPicker = () => {
  const habits = useHabits();
  return (
    <div className="hb-page">
      <PageState
        request={habits}
        what="habits"
        skeleton={<PickerSkeleton />}
        empty={{ title: 'No habits yet', description: 'Create a habit on the Today tab to get a report for it.' }}
      >
        {(list) => (
          <ul className="hb-report-grid">
            {list.map((h) => (
              <li key={h.id} className="hb-panel hb-report-card">
                <h2 className="ds-title-section">
                  <Link className="hb-report-name" to={`/habits/${h.id}/report`}>{h.name}</Link>
                </h2>
                <div className="hb-report-nums">
                  <div className="hb-report-num"><span className="hb-muted">Current streak</span><strong>{h.current_streak}d</strong></div>
                  <div className="hb-report-num"><span className="hb-muted">Longest streak</span><strong>{h.longest_streak}d</strong></div>
                </div>
                <div className="hb-report-foot">
                  <Badge tone="neutral" icon={false}>{h.frequency === 'weekly' ? 'Weekly' : 'Daily'}</Badge>
                  <Link className="hb-link" to={`/habits/${h.id}/report`} aria-label={`View report for ${h.name}`}>View report →</Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </PageState>
    </div>
  );
};

const crumbs = (name: string) => [{ label: 'Habits', to: '/habits' }, { label: 'Reports', to: '/habits?tab=reports' }, { label: name }];

const DetailSkeleton = () => (
  <div className="hb-page" aria-busy="true">
    <span role="status" className="ds-sr-only">Loading the habit report…</span>
    <div className="hb-stats">{[0, 1, 2, 3].map((i) => <StatCard key={i} label="" value="" loading />)}</div>
    <div className="hb-panel"><Skeleton height="12rem" /></div>
  </div>
);

/** `/habits/:habitId/report`: one habit's numbers, 30-day streak graph and log heatmap. */
const ReportDetail = ({ habitId }: { habitId: number }) => {
  const habits = useHabits();
  const habit: Habit | undefined = habits.data?.find((h) => h.id === habitId);
  // Wait for the habit list: a deleted/unknown id would only earn two 404s.
  const stats = useRequest(habit ? ['habits', habitId, 'stats'] : null, () => endpoints.habits.stats(habitId));
  // Defect #46: the real per-day log heatmap (30 days of HabitLog rows, vault-anchored logs included).
  const heatmap = useRequest(habit ? ['habits', habitId, 'heatmap'] : null, () => endpoints.habits.heatmap(habitId));
  useDocumentTitle(habit?.name);

  const title = habit?.name ?? 'Habit report';
  const missing = habits.status === 'ready' && !habit;

  return (
    <Page
      title={title}
      breadcrumb={<Breadcrumb items={crumbs(habit?.name ?? 'Report')} />}
      actions={<Link className={BTN} to="/habits">Back to Habits</Link>}
    >
      {missing ? (
        <EmptyState title="Habit not found" description="It may have been deleted. Pick another habit from the Reports tab." action={<Link className={BTN} to="/habits?tab=reports">All reports</Link>} />
      ) : (
        <PageState request={habits} what="this habit" skeleton={<DetailSkeleton />}>
          {() => {
            if (!habit) return null;
            // A failed stats call reads "Not available", never 0.
            const statsMissing = stats.status === 'error' ? 'Not available' : '';
            const graph = stats.data?.streak_graph ?? [];
            const days = heatmap.data?.days ?? [];
            const logged = days.filter((d) => d.completed).length;
            return (
              <div className="hb-page">
                <div className="hb-stats">
                  <StatCard label="Records this month" value={stats.data ? stats.data.records_this_month : statsMissing} loading={stats.status === 'loading'} />
                  <StatCard label="Days missed" value={stats.data ? stats.data.days_missed : statsMissing} loading={stats.status === 'loading'} />
                  <StatCard label="Current streak" value={`${habit.current_streak}d`} />
                  <StatCard label="Longest streak" value={`${habit.longest_streak}d`} />
                  {stats.data?.is_new_record && <StatCard label="Status" value="New record" />}
                </div>

                {graph.length > 0 && (
                  <section className="hb-panel">
                    <ChartContainer
                      title="30-Day Streak Graph"
                      summary={`Streak length over the last ${plural(graph.length, 'day')}; it is ${graph[graph.length - 1].streak_length} today.`}
                      height={220}
                    >
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={graph}>
                          <CartesianGrid {...chartGridProps} />
                          <XAxis dataKey="date" {...chartAxisProps} tickFormatter={(d: string) => d.slice(5)} />
                          <YAxis {...chartAxisProps} width={36} allowDecimals={false} />
                          <Tooltip contentStyle={TOOLTIP_STYLE} />
                          <Line type="monotone" dataKey="streak_length" name="Streak" stroke={CHART_COLORS[0]} strokeWidth={2} dot={false} />
                        </LineChart>
                      </ResponsiveContainer>
                    </ChartContainer>
                  </section>
                )}

                {days.length > 0 && (
                  <section className="hb-panel" aria-label="30-Day Log Heatmap">
                    <SectionHeader level={2} title="30-Day Log Heatmap" />
                    <ul className="hb-heat">
                      {days.map((d) => (
                        <li
                          key={d.date}
                          className={`hb-heat-cell${d.completed ? ' is-on' : ''}`}
                          title={`${d.date} · ${d.count} log${d.count === 1 ? '' : 's'}`}
                        >
                          <span aria-hidden="true">{Number(d.date.slice(8))}</span>
                          <span className="ds-sr-only">{`${d.date} ${d.completed ? 'logged' : 'missed'}`}</span>
                        </li>
                      ))}
                    </ul>
                    <p className="hb-heat-legend">{plural(logged, 'logged day')} in the last 30 · filled squares are days you logged it</p>
                  </section>
                )}
              </div>
            );
          }}
        </PageState>
      )}
    </Page>
  );
};

/** One export for both uses: the Reports tab (no `:habitId`) and the report route. */
export const HabitReport = () => {
  const { habitId } = useParams<{ habitId: string }>();
  return habitId ? <ReportDetail habitId={Number(habitId)} /> : <ReportPicker />;
};
