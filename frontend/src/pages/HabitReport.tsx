import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
} from 'recharts';
import { Header } from '../components/layout/Header';
import { endpoints } from '../services/api';
import type { Habit, HabitHeatmapDay, HabitStats } from '../services/api';

export const HabitReport = () => {
  const { habitId } = useParams<{ habitId: string }>();
  const navigate = useNavigate();
  const [habit, setHabit] = useState<Habit | null>(null);
  const [allHabits, setAllHabits] = useState<Habit[]>([]);
  const [stats, setStats] = useState<HabitStats | null>(null);
  // Defect #46: the report reads the real per-day log heatmap. The endpoint
  // covers 30 days of HabitLog rows (including vault-anchored logs), instead of
  // relying on the derived streak series alone.
  const [heatmapDays, setHeatmapDays] = useState<HabitHeatmapDay[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [habitError, setHabitError] = useState<'missing' | 'failed' | null>(null);

  useEffect(() => {
    if (!habitId) {
      endpoints.habits.list().then((h) => {
        setAllHabits(h);
        setLoaded(true);
      });
      return;
    }
    const id = Number(habitId);
    endpoints.habits
      .list()
      .then((h) => {
        const found = h.find((x) => x.id === id) ?? null;
        setHabit(found);
        setHabitError(found ? null : 'missing');
      })
      .catch(() => setHabitError('failed'));
    endpoints.habits.stats(id).then(setStats).catch(() => {});
    endpoints.habits
      .heatmap(id)
      .then((hm) => setHeatmapDays(hm.days))
      .catch(() => setHeatmapDays([]));
  }, [habitId]);


  // No habit selected → show a picker (nav link /habit-report).
  if (!habitId) {
    if (!loaded) return <div className="vault-muted">Loading…</div>;
    return (
      <div>
        <Header title="Habit Report" />
        <div className="card-grid">
          {allHabits.length === 0 && <div className="vault-muted">No habits yet.</div>}
          {allHabits.map((h) => (
            <button
              key={h.id}
              className="card"
              style={{ textAlign: 'left', cursor: 'pointer', color: 'var(--text-primary)' }}
              onClick={() => navigate(`/habits/${h.id}/report`)}
            >
              <div style={{ fontWeight: 600 }}>{h.name}</div>
              <div className="vault-muted">Current streak: {h.current_streak}d · View report →</div>
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (!habit) {
    if (habitError === 'missing') return <div className="vault-muted">Habit not found.</div>;
    if (habitError === 'failed') return <div className="notice notice-error" role="alert">Could not load this habit.</div>;
    return <div className="vault-muted">Loading…</div>;
  }

  const graphData = stats?.streak_graph ?? [];

  return (
    <div>
      <Header title={habit.name} />
      <div className="card" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
          <div>
            <div className="label">Records this month</div>
            <div className="value">{stats ? stats.records_this_month : 'Not available'}</div>
          </div>
          <div>
            <div className="label">Days missed</div>
            <div className="value">{stats ? stats.days_missed : 'Not available'}</div>
          </div>
          <div>
            <div className="label">Current streak</div>
            <div className="value">{habit.current_streak}d</div>
          </div>
          <div>
            <div className="label">Longest streak</div>
            <div className="value">{habit.longest_streak}d</div>
          </div>
          {stats?.is_new_record && (
            <div style={{ color: 'var(--habit-red)', fontWeight: 700, fontSize: 13 }}>
              🏆 New record!
            </div>
          )}
        </div>
      </div>

      {graphData.length > 0 && (
        <div className="card">
          <div className="vault-heading" style={{ marginBottom: 8 }}>30-Day Streak Graph</div>
          <ResponsiveContainer width="100%" height={200}>
            <LineChart data={graphData}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--vault-border)" />
              <XAxis
                dataKey="date"
                tick={{ fontSize: 10, fill: 'var(--vault-text-muted)' }}
                tickFormatter={(d) => d.slice(5)}
              />
              <YAxis
                tick={{ fontSize: 10, fill: 'var(--vault-text-muted)' }}
                width={36}
              />
              <Tooltip
                contentStyle={{
                  background: 'var(--vault-bg-card)',
                  border: '1px solid var(--vault-border)',
                  borderRadius: 6,
                  fontSize: 12,
                }}
              />
              <Line
                type="monotone"
                dataKey="streak_length"
                stroke="var(--habit-blue)"
                strokeWidth={2}
                dot={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* Defect #46: per-day log heatmap straight from the HabitLog rows, so
          vault-anchored logs show up here too. */}
      {heatmapDays.length > 0 && (
        <div className="card" style={{ marginTop: 16 }}>
          <div className="vault-heading" style={{ marginBottom: 8 }}>30-Day Log Heatmap</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {heatmapDays.map((d) => (
              <div
                key={d.date}
                title={`${d.date} · ${d.count} log${d.count === 1 ? '' : 's'}`}
                aria-label={`${d.date} ${d.completed ? 'logged' : 'missed'}`}
                style={{
                  width: 16,
                  height: 16,
                  borderRadius: 3,
                  background: d.completed
                    ? 'var(--habit-blue)'
                    : 'var(--vault-border)',
                  opacity: d.completed ? 1 : 0.45,
                }}
              />
            ))}
          </div>
          <div className="vault-muted" style={{ marginTop: 6, fontSize: '0.72rem' }}>
            {heatmapDays.filter((d) => d.completed).length} logged days in the last 30
          </div>
        </div>
      )}

      <button
        className="btn-complete"
        style={{ marginTop: 12 }}
        onClick={() => navigate('/habits')}
      >
        Back to Habits
      </button>
    </div>
  );
};
