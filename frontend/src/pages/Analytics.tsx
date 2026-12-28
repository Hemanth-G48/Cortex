import { useMemo, useState } from 'react';
import { PageState } from '../app/PageState';
import { useRequest } from '../data/useRequest';
import { Button, ChartContainer, Field, Select, Skeleton, StatCard, Table, useToast, type Column } from '../design/ui';
import { LearningAnalyticsPanel } from '../components/analytics/LearningAnalyticsPanel';
import { StudyHeatmap } from '../components/analytics/StudyHeatmap';
import { TimeTrackerBars } from '../components/analytics/TimeTrackerBars';
import { GradeTrendChart } from '../components/grades/GradeTrendChart';
import { PASS_PCT, gradePercent } from '../components/grades/gradeMath';
import { fmtMinutes, mondayKey, plural, shortDate } from '../components/insights/helpers';
import '../components/insights/insights.css';
import { endpoints } from '../services/api';
import type { GPAResponse, Grade, HeatmapDay, WeeklyFocus } from '../services/api';
import { toIso } from '../utils/vaultDates';
import { localIso } from '../utils/localDate';

/** The one date-range control of the Insights hub. `auto` sizes the window from the vault's own history. */
const RANGES = [
  { id: 'auto', label: 'Since your first note' },
  { id: '8', label: 'Last 8 weeks' },
  { id: '12', label: 'Last 12 weeks' },
  { id: '26', label: 'Last 26 weeks' },
  { id: '52', label: 'Last 52 weeks' },
];

/** Defect #67: weeks of history for `auto` come from the vault's first indexed note, clamped to a sane chart width. */
const autoWeeks = (oldest: string | null | undefined): number => {
  if (!oldest) return 52;
  const days = Math.ceil((Date.now() - new Date(`${oldest}T00:00:00`).getTime()) / 86_400_000);
  return Math.min(156, Math.max(8, Math.ceil(days / 7)));
};

const weeklyColumns: Column<WeeklyFocus>[] = [
  { id: 'week', header: 'Week of', cell: (w) => shortDate(w.label) },
  { id: 'min', header: 'Minutes', numeric: true, cell: (w) => w.minutes },
];

interface HeatWeek { week: string; days: number; minutes: number }
const heatColumns: Column<HeatWeek>[] = [
  { id: 'week', header: 'Week of', cell: (w) => shortDate(w.week) },
  { id: 'days', header: 'Active days', numeric: true, cell: (w) => w.days },
  { id: 'min', header: 'Minutes', numeric: true, cell: (w) => w.minutes },
];

const gradeColumns: Column<Grade>[] = [
  { id: 'title', header: 'Item', cell: (g) => g.title },
  { id: 'score', header: 'Score', numeric: true, cell: (g) => `${g.points_earned}/${g.points_possible}` },
  { id: 'pct', header: 'Percent', numeric: true, cell: (g) => { const p = gradePercent(g); return p === null ? '—' : `${Math.round(p)}%`; } },
];

const StatsSkeleton = (
  <div className="ig-stats">
    {Array.from({ length: 7 }, (_, i) => <StatCard key={i} label="Loading" value="" loading />)}
  </div>
);

const ChartSkeleton = (
  <div className="ig-card"><Skeleton height="1rem" width="35%" /><Skeleton height="8rem" /></div>
);

const byWeek = (days: HeatmapDay[]): HeatWeek[] => {
  const out = new Map<string, HeatWeek>();
  days.forEach((d) => {
    const key = mondayKey(d.date);
    const w = out.get(key) ?? { week: key, days: 0, minutes: 0 };
    w.minutes += d.minutes;
    if (d.minutes > 0) w.days += 1;
    out.set(key, w);
  });
  return [...out.values()];
};

/** Analytics tab: totals, weekly focus, grade trend, focus heatmap and the learning-evidence panel. Header-less hub panel. */
export const Analytics = () => {
  const { toast } = useToast();
  const [range, setRange] = useState('auto');
  const [trendCourse, setTrendCourse] = useState<number | null>(null);

  const summary = useRequest(['analytics', 'summary'], () => endpoints.analytics.summary());
  // Only the auto range needs the vault's first-note date; a failure falls back to the default window.
  const stats = useRequest(['kb', 'stats'], () => endpoints.kb.stats().catch(() => null), { enabled: range === 'auto', retry: false });
  const weeks = range === 'auto' ? (stats.status === 'loading' ? null : autoWeeks(stats.data?.oldest_document_date)) : Number(range);
  const weeklyWeeks = weeks === null ? null : Math.min(26, weeks);

  const weekly = useRequest<WeeklyFocus[]>(['analytics', 'weekly-focus', weeklyWeeks], () => endpoints.analytics.weeklyFocus(weeklyWeeks ?? 8), { enabled: weeks !== null, keepPreviousData: true });
  const heat = useRequest<HeatmapDay[]>(['analytics', 'heatmap', weeks], () => endpoints.analytics.heatmap(weeks ?? 52), { enabled: weeks !== null, keepPreviousData: true });
  const heatStart = useMemo(() => toIso(new Date(Date.now() - (weeks ?? 52) * 7 * 86_400_000)), [weeks]);
  // Overlays for the heatmap: the habit calendar's failure is said out loud; today's daily note is best-effort.
  const habitCal = useRequest(['habits', 'calendar', 'good', heatStart], () => endpoints.habits.calendar('good', heatStart, toIso(new Date())), { enabled: weeks !== null, retry: false });
  const dailyNote = useRequest(['kb', 'daily-notes', 'today'], () => endpoints.kb.dailyNotes.today().catch(() => null), { retry: false });
  const gpa = useRequest<GPAResponse>(['grades', 'gpa'], () => endpoints.grades.gpa());
  const grades = useRequest<Grade[]>(['grades', 'list'], () => endpoints.grades.list());

  const habitDays = useMemo(() => new Set((habitCal.data ?? []).flatMap((day) => (day.logs.length > 0 ? [day.date] : []))), [habitCal.data]);
  // The daily-notes feed is day-scoped today; mark that date when the day has any captured note so the overlay stays honest.
  const noteDays = useMemo(() => new Set(dailyNote.data && dailyNote.data.documents.length > 0 ? [dailyNote.data.date] : []), [dailyNote.data]);

  const trend = {
    data: gpa.data && grades.data ? { gpa: gpa.data, grades: grades.data } : undefined,
    error: gpa.error ?? grades.error,
    status: gpa.status === 'error' || grades.status === 'error' ? ('error' as const) : gpa.status === 'ready' && grades.status === 'ready' ? ('ready' as const) : ('loading' as const),
    isFetching: gpa.isFetching || grades.isFetching,
    reload: () => { gpa.reload(); grades.reload(); },
  };

  const exportCsv = () => {
    const s = summary.data;
    if (!s) return;
    const lines = ['section,key,value'];
    lines.push(`summary,total_focus_minutes,${s.total_focus_minutes}`);
    lines.push(`summary,weekly_focus_minutes,${s.weekly_focus_minutes}`);
    lines.push(`summary,completion_rate,${s.completion_rate}`);
    lines.push(`summary,gpa,${s.gpa ?? ''}`);
    lines.push(`summary,total_xp,${s.total_xp}`);
    lines.push(`summary,level,${s.level}`);
    lines.push(`summary,current_streak,${s.current_streak}`);
    (weekly.data ?? []).forEach((w) => lines.push(`weekly_focus,${w.label},${w.minutes}`));
    (heat.data ?? []).forEach((d) => lines.push(`heatmap,${d.date},${d.minutes}`));
    if (gpa.data?.gpa !== undefined && gpa.data.gpa !== null) lines.push(`gpa,cumulative,${gpa.data.gpa}`);
    (grades.data ?? []).forEach((g) => lines.push(`grade,${g.title},${g.points_earned}/${g.points_possible}`));

    const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `slos-analytics-${localIso()}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast(`Exported ${a.download}`, 'success');
  };

  return (
    <div className="ig">
      <p className="ig-intro">How much you study, how your grades move and what your notes say you have learned.</p>

      <div className="ig-toolbar" role="group" aria-label="Analytics options">
        <Field label="Range" help={range === 'auto' ? 'Sized from your vault history.' : undefined}>
          <Select value={range} onChange={(e) => setRange(e.target.value)}>
            {RANGES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
          </Select>
        </Field>
        <div className="ig-spacer">
          <Button onClick={exportCsv} disabled={!summary.data}>Export CSV</Button>
        </div>
      </div>

      <PageState request={summary} what="analytics" skeleton={StatsSkeleton} isEmpty={() => false}>
        {(s) => (
          <section className="ig-stats" aria-label="Totals">
            <StatCard label="Total focus" value={fmtMinutes(s.total_focus_minutes)} />
            <StatCard label="This week" value={fmtMinutes(s.weekly_focus_minutes)} />
            <StatCard label="Completion" value={`${s.completion_rate}%`} hint={`${s.completed_assignments}/${s.total_assignments} assignments done`} />
            <StatCard label="GPA" value={s.gpa !== null ? s.gpa.toFixed(2) : '—'} />
            <StatCard label="XP" value={String(s.total_xp)} />
            <StatCard label="Level" value={`Lv.${s.level}`} />
            <StatCard label="Streak" value={`${s.current_streak}d`} />
          </section>
        )}
      </PageState>

      <div className="ig-grid-2">
        <PageState
          request={weekly}
          what="weekly focus"
          skeleton={ChartSkeleton}
          empty={{ title: 'No focus data yet', description: 'Weekly focus fills in once you log study time from My Day.' }}
        >
          {(data) => (
            <ChartContainer
              title="Weekly focus"
              summary={`${fmtMinutes(data.reduce((n, w) => n + w.minutes, 0))} of focused work in the last ${plural(data.length, 'week')}.`}
              height={190}
              dataTable={<Table caption="Weekly focus minutes" columns={weeklyColumns} rows={data} rowKey={(w) => w.week} density="compact" />}
            >
              <TimeTrackerBars data={data} />
            </ChartContainer>
          )}
        </PageState>

        <PageState
          request={trend}
          what="grade trend"
          skeleton={ChartSkeleton}
          isEmpty={(d) => d.gpa.courses.length === 0}
          empty={{ title: 'No graded courses yet', description: 'Add grades to a course in Courses and the trend appears here.' }}
        >
          {({ gpa: g, grades: all }) => {
            const course = g.courses.find((c) => c.course_id === trendCourse) ?? g.courses[0];
            const rows = all.filter((x) => x.course_id === course.course_id);
            const last = rows.length ? gradePercent(rows[rows.length - 1]) : null;
            return (
              <ChartContainer
                title={`Grade trend: ${course.title}`}
                summary={rows.length === 0
                  ? 'No graded items yet for this course.'
                  : `${plural(rows.length, 'graded item')}${last === null ? '' : `, latest ${Math.round(last)}%`}. The dashed line marks the ${PASS_PCT}% pass mark.`}
                height={160}
                actions={
                  <Select size="sm" aria-label="Grade trend course" value={course.course_id} onChange={(e) => setTrendCourse(Number(e.target.value))}>
                    {g.courses.map((c) => <option key={c.course_id} value={c.course_id}>{c.title}</option>)}
                  </Select>
                }
                dataTable={rows.length ? <Table caption={`Grades for ${course.title}`} columns={gradeColumns} rows={rows} rowKey={(x) => x.id} density="compact" /> : undefined}
              >
                <GradeTrendChart grades={rows} height={160} />
              </ChartContainer>
            );
          }}
        </PageState>
      </div>

      <PageState
        request={heat}
        what="focus heatmap"
        skeleton={ChartSkeleton}
        empty={{ title: 'No focus sessions yet', description: 'Each day you study shows up here, shaded by minutes. Start a focus session from My Day.' }}
      >
        {(days) => (
          <ChartContainer
            title="Focus heatmap"
            summary={`Daily focus minutes over the last ${Math.max(8, Math.round(days.length / 7))} weeks.`}
            height={150}
            dataTable={<Table caption="Focus minutes by week" columns={heatColumns} rows={byWeek(days)} rowKey={(w) => w.week} density="compact" maxHeight="16rem" stickyHeader />}
          >
            <StudyHeatmap days={days} habitDays={habitDays} noteDays={noteDays} />
          </ChartContainer>
        )}
      </PageState>
      {habitCal.status === 'error' && (
        <p className="ig-muted ig-small" role="status">Habit calendar could not be loaded, so habit days are not shown.</p>
      )}

      <LearningAnalyticsPanel />
    </div>
  );
};

