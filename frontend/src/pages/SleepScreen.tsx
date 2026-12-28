import { useState } from 'react';
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  Badge, Button, ChartContainer, EmptyState, IconButton, SectionHeader, Skeleton, StatCard, Table, chartAxisProps, chartGridProps, CHART_COLORS,
  useConfirm, type Column,
} from '../design/ui';
import { Plus, Trash2 } from '../design/icons';
import { PageState } from '../app/PageState';
import { usePageActions } from '../app/pageContext';
import { useMutation } from '../data/useMutation';
import { endpoints, moodApi, type MoodEntry, type MoodName } from '../services/api';
import type { SleepDayPoint, SleepLog, SleepSummary } from '../services/api';
import { MoodLogDialog } from '../components/lifeplanner/MoodLogDialog';
import { SleepLogDialog } from '../components/lifeplanner/SleepLogDialog';
import { MOOD_EMOJI, QUALITY_LABEL, sleepHours, useMoodAnalytics, useMoodEntries, useSleepLogs, useSleepSummary } from '../components/lifeplanner/lifeData';
import '../components/lifeplanner/life.css';

const shortDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const fullDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
const moodWhen = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

const weekColumns: Column<SleepDayPoint>[] = [
  { id: 'date', header: 'Night', cell: (d) => fullDate(d.date) },
  { id: 'hours', header: 'Hours', numeric: true, cell: (d) => (d.hours === null ? '—' : d.hours.toFixed(1)) },
  { id: 'quality', header: 'Quality', cell: (d) => (d.quality === null ? '—' : `${d.quality} · ${QUALITY_LABEL[d.quality] ?? ''}`) },
];

const SummarySkeleton = () => (
  <div className="lf-page" aria-busy="true">
    <div className="lf-stats">{[0, 1, 2, 3].map((i) => <Skeleton key={i} height="4.5rem" />)}</div>
    <Skeleton height="16rem" />
  </div>
);

/** The week at a glance: stat cards, the 7-night chart and its text summary. */
const SummaryRegion = ({ summary, onLog }: { summary: SleepSummary; onLog: () => void }) => {
  const week = summary.week;
  if (!week.some((d) => d.hours !== null)) {
    return (
      <div data-testid="sleep-empty-state">
        <EmptyState
          title="No sleep logged yet."
          description="Log a night to see your week, your average and how often you miss your target."
          action={<Button variant="primary" leadingIcon={<Plus size={16} />} onClick={onLog}>Log sleep</Button>}
        />
      </div>
    );
  }
  const text = `${summary.avg_hours !== null ? `Average ${summary.avg_hours.toFixed(1)}h · ` : ''}${summary.nights_under_target} night(s) under the ${summary.target_hours}h target${
    summary.last_night && summary.last_night.hours !== null ? ` · Last night ${summary.last_night.hours.toFixed(1)}h` : ''
  }`;
  return (
    <>
      <div className="lf-stats">
        <StatCard label="Last night" value={summary.last_night?.hours != null ? `${summary.last_night.hours.toFixed(1)}h` : '—'} />
        <StatCard label="7-night average" value={summary.avg_hours !== null ? `${summary.avg_hours.toFixed(1)}h` : '—'} hint={`Target ${summary.target_hours}h`} />
        <StatCard label="Nights under target" value={summary.nights_under_target} hint="Last 7 nights" />
      </div>
      <section className="lf-panel" aria-label="Sleep, last 7 days">
        <ChartContainer
          title="Sleep, last 7 days"
          summary={text}
          height={260}
          dataTable={<Table caption="Sleep, last 7 days" columns={weekColumns} rows={week} rowKey={(d) => d.date} />}
        >
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={week} data-testid="sleep-line-chart">
              <CartesianGrid {...chartGridProps} />
              <XAxis dataKey="date" tickFormatter={shortDate} {...chartAxisProps} />
              <YAxis domain={[0, 'auto']} unit="h" {...chartAxisProps} />
              <Tooltip />
              <ReferenceLine y={summary.target_hours} stroke="var(--ds-success)" strokeDasharray="4 4" label={{ value: `Target ${summary.target_hours}h`, position: 'insideTopRight', fill: 'var(--ds-text-secondary)' }} />
              <Line type="monotone" dataKey="hours" stroke={CHART_COLORS[0]} strokeWidth={2} connectNulls={false} />
            </LineChart>
          </ResponsiveContainer>
        </ChartContainer>
      </section>
    </>
  );
};

const LogsRegion = ({ onEdit }: { onEdit: (l: SleepLog) => void }) => {
  const logs = useSleepLogs();
  const confirm = useConfirm();
  const remove = useMutation((l: SleepLog) => endpoints.sleep.remove(l.id), {
    invalidate: [['sleep']],
    success: (_r, l) => `Deleted the sleep log for ${shortDate(l.date)}`,
    error: "Couldn't delete the sleep log",
    undo: (_r, l) => endpoints.sleep.create({ date: l.date, bedtime: l.bedtime, wake_time: l.wake_time, quality: l.quality, notes: l.notes }),
  });
  const askDelete = async (l: SleepLog) => {
    if (await confirm({ title: 'Delete this sleep log?', message: `The log for ${fullDate(l.date)} is removed. You can undo right after.`, confirmLabel: 'Delete', tone: 'danger' })) void remove.mutate(l);
  };
  const columns: Column<SleepLog>[] = [
    { id: 'date', header: 'Night', cell: (l) => fullDate(l.date) },
    { id: 'bed', header: 'Bedtime', numeric: true, cell: (l) => l.bedtime },
    { id: 'wake', header: 'Wake', numeric: true, cell: (l) => l.wake_time },
    { id: 'hours', header: 'Hours', numeric: true, cell: (l) => sleepHours(l.bedtime, l.wake_time).toFixed(1) },
    { id: 'quality', header: 'Quality', cell: (l) => `${l.quality} · ${QUALITY_LABEL[l.quality] ?? ''}` },
    { id: 'notes', header: 'Notes', cell: (l) => l.notes ?? '' },
    {
      id: 'actions',
      header: <span className="ds-sr-only">Actions</span>,
      align: 'end',
      cell: (l) => (
        <span className="lf-row-actions">
          <Button size="sm" variant="ghost" aria-label={`Edit sleep log for ${shortDate(l.date)}`} onClick={() => onEdit(l)}>Edit</Button>
          <IconButton size="sm" aria-label={`Delete sleep log for ${shortDate(l.date)}`} onClick={() => void askDelete(l)}><Trash2 size={14} /></IconButton>
        </span>
      ),
    },
  ];
  return (
    <section aria-label="Sleep log">
      <SectionHeader title="Sleep log" level={2} />
      <PageState
        request={logs}
        what="your sleep log"
        skeleton={<Skeleton height="10rem" />}
        empty={{ title: 'No nights logged', description: 'Nights you log appear here, newest first. Use Log sleep above to add one.' }}
      >
        {(rows) => <div className="lf-panel lf-flush"><Table caption="Sleep log" columns={columns} rows={rows} rowKey={(l) => l.id} /></div>}
      </PageState>
    </section>
  );
};

/** Recent mood check-ins: each row deletes with a confirm; Undo records the same check-in again. */
const MoodEntries = () => {
  const confirm = useConfirm();
  const entries = useMoodEntries();
  const remove = useMutation((e: MoodEntry) => moodApi.delete(e.id), {
    invalidate: [['mood']],
    success: (_r, e) => `Deleted “${e.mood}” mood check-in`,
    error: "Couldn't delete the mood check-in",
    // The server has no restore: Undo records the same check-in again (new id).
    undo: (_r, e) => moodApi.create({ mood: e.mood as MoodName, energy: e.energy, note: e.note }),
  });
  const askDelete = async (e: MoodEntry) => {
    const when = moodWhen(e.logged_at);
    const ok = await confirm({
      title: 'Delete this mood check-in?',
      message: `The ${e.mood} check-in from ${when} is removed. You can undo right after.`,
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (ok) await remove.mutate(e);
  };
  const columns: Column<MoodEntry>[] = [
    { id: 'when', header: 'When', width: '12rem', cell: (e) => moodWhen(e.logged_at) },
    { id: 'mood', header: 'Mood', width: '9rem', cell: (e) => `${MOOD_EMOJI[e.mood] ?? ''} ${e.mood}` },
    { id: 'energy', header: 'Energy', numeric: true, width: '6rem', cell: (e) => e.energy },
    { id: 'note', header: 'Note', cell: (e) => e.note ?? '' },
    {
      id: 'actions',
      header: <span className="ds-sr-only">Actions</span>,
      headerLabel: 'Actions',
      align: 'end',
      width: '5rem',
      cell: (e) => (
        <IconButton size="sm" aria-label={`Delete mood check-in from ${moodWhen(e.logged_at)}`} onClick={() => void askDelete(e)}>
          <Trash2 size={14} aria-hidden="true" />
        </IconButton>
      ),
    },
  ];
  return (
    <section aria-label="Mood check-ins">
      <SectionHeader level={3} title="Recent check-ins" description="Your latest mood logs, newest first." />
      <PageState
        request={entries}
        what="mood check-ins"
        skeleton={<Skeleton height="8rem" />}
        empty={{ title: 'No mood check-ins yet', description: 'Use Log mood to add a check-in.' }}
      >
        {(rows) => <div className="lf-panel lf-flush"><Table caption="Recent mood check-ins" columns={columns} rows={rows} rowKey={(e) => e.id} /></div>}
      </PageState>
    </section>
  );
};

/** Mood check-ins from the mood service (last 30 days) with a Log mood action. */
const MoodRegion = ({ onLog }: { onLog: () => void }) => {
  const mood = useMoodAnalytics();
  return (
    <section aria-label="Mood">
      <SectionHeader title="Mood" description="Your mood check-ins over the last 30 days." level={2} actions={<Button size="sm" variant="secondary" leadingIcon={<Plus size={14} />} onClick={onLog}>Log mood</Button>} />
      <PageState
        request={mood}
        isEmpty={(m) => m.total_entries === 0}
        what="mood"
        skeleton={<Skeleton height="6rem" />}
        empty={{ title: 'No mood check-ins yet', description: 'Use Log mood to add a check-in. They show up here with your most common moods.' }}
      >
        {(m) => (
          <>
            <div className="lf-panel lf-mood">
              <div className="lf-mood-facts">
                <p><span className="lf-muted">Check-ins</span> <strong className="ds-tabular">{m.total_entries}</strong></p>
                {m.dominant_mood && <p><span className="lf-muted">Most common</span> <strong>{MOOD_EMOJI[m.dominant_mood] ?? ''} {m.dominant_mood}</strong></p>}
                {m.avg_energy !== null && <p><span className="lf-muted">Average energy</span> <strong className="ds-tabular">{m.avg_energy.toFixed(1)}</strong></p>}
              </div>
              <ul className="lf-mood-list">
                {m.distribution.map((d) => <li key={d.mood}><Badge tone="neutral" icon={false}>{MOOD_EMOJI[d.mood] ?? ''} {d.mood} · {d.count}</Badge></li>)}
              </ul>
            </div>
            {m.total_entries > 0 && <MoodEntries />}
          </>
        )}
      </PageState>
    </section>
  );
};

/** Mood & sleep tab of the Life hub: the last 7 nights, every logged night (add, edit, delete) and your mood check-ins. */
export const SleepScreen = () => {
  const summary = useSleepSummary();
  const [editing, setEditing] = useState<SleepLog | 'new' | null>(null);
  const [logMood, setLogMood] = useState(false);
  usePageActions(<Button variant="primary" leadingIcon={<Plus size={16} />} onClick={() => setEditing('new')}>Log sleep</Button>);

  return (
    <div className="lf-page">
      <PageState request={summary} isEmpty={() => false} what="sleep data" skeleton={<SummarySkeleton />}>
        {(s) => <SummaryRegion summary={s} onLog={() => setEditing('new')} />}
      </PageState>
      <LogsRegion onEdit={setEditing} />
      <MoodRegion onLog={() => setLogMood(true)} />
      {logMood && <MoodLogDialog onClose={() => setLogMood(false)} />}
      {editing && <SleepLogDialog log={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
};
