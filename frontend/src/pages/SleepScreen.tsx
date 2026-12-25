import { useCallback, useEffect, useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Header } from '../components/layout/Header';
import { EmptyState } from '../components/shared/EmptyState';
import { endpoints } from '../services/api';
import type { SleepSummary } from '../services/api';

/** Mood & Sleep screen — last-7-days chart over the existing sleep routes. */
export const SleepScreen = () => {
  const [summary, setSummary] = useState<SleepSummary | null>(null);
  // A failed load is an error with Retry, not "Loading…" forever (W3).
  const [loadError, setLoadError] = useState(false);

  const load = useCallback(() => {
    setLoadError(false);
    endpoints.sleep.summary().then(setSummary).catch(() => setLoadError(true));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const week = summary?.week ?? [];
  const hasData = week.some((d) => d.hours !== null);

  return (
    <div>
      <Header title="Mood & Sleep" />
      <div className="page-section">
        <h2>Sleep — last 7 days</h2>
        {loadError ? (
          <EmptyState icon="⚠️" title="Could not load sleep data" message="The sleep summary failed to load. Retry to try again." onRetry={load} />
        ) : !summary && <div className="vault-muted">Loading…</div>}
        {/* The copy names no logging screen: none exists in the app yet (W3 load-state pass). */}
        {summary && !hasData && (
          <div className="card" data-testid="sleep-empty-state">
            No sleep logged yet.
          </div>
        )}
        {summary && hasData && (
          <>
            <div className="card" style={{ marginBottom: '1rem' }}>
              <ResponsiveContainer width="100%" height={260}>
                <LineChart data={week} data-testid="sleep-line-chart">
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis dataKey="date" />
                  <YAxis domain={[0, 'auto']} unit="h" />
                  <Tooltip />
                  <ReferenceLine y={summary.target_hours} stroke="var(--success)" strokeDasharray="4 4" label={`Target ${summary.target_hours}h`} />
                  <Line type="monotone" dataKey="hours" stroke="var(--accent)" strokeWidth={2} connectNulls={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
            <div className="vault-muted">
              {summary.avg_hours !== null && <>Average {summary.avg_hours.toFixed(1)}h · </>}
              {summary.nights_under_target} night(s) under the {summary.target_hours}h target
              {summary.last_night && summary.last_night.hours !== null && (
                <> · Last night {summary.last_night.hours.toFixed(1)}h</>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
