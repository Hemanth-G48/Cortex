import { useEffect, useState } from 'react';
import {
  endpoints,
  type IntelPendingInference,
  type IntelPreferenceProvenance,
  type IntelPreferenceView,
  type UserPreference,
} from '../../services/api';

const DEPTHS = [
  { value: 'overview', label: 'Overview first', hint: 'Big picture before details' },
  { value: 'deep_dive', label: 'Deep dive', hint: 'Full derivations and nuance' },
] as const;

const STYLES = [
  { value: 'concise', label: 'Concise', hint: 'Short, to the point' },
  { value: 'detailed', label: 'Detailed', hint: 'Thorough and complete' },
] as const;

const EXPLANATION_STYLES = [
  { value: 'plain', label: 'Plain English', hint: 'Simple words, minimal jargon' },
  { value: 'analogy', label: 'Analogies', hint: 'Connect to familiar ideas' },
  { value: 'formal', label: 'Formal', hint: 'Precise academic register' },
] as const;

// Percent of "Maximum study time per day" the planner fills; the rest is slack. Mirrors WORKLOAD_PERCENT in backend day_plan.py.
const WORKLOAD = [
  { value: 'low', label: 'Light', hint: 'Plans up to 60% of the daily maximum' },
  { value: 'medium', label: 'Moderate', hint: 'Plans up to 80% of the daily maximum' },
  { value: 'high', label: 'Heavy', hint: 'Plans up to 100% of the daily maximum' },
] as const;

const PLANNING = [
  { value: 'manual', label: 'Manual', hint: 'Plans are proposed; nothing changes until you accept' },
  { value: 'suggest', label: 'Suggest', hint: 'Plans are proposed; nothing changes until you accept' },
] as const;

// Shown under the planning choice: the two options do not differ yet.
const PLANNING_NOTE = 'Both options behave the same for now. The planner proposes a plan, and your schedule changes only when you accept it.';

const DOMAINS = [
  { value: 'study', label: 'Study tasks' },
  { value: 'revisit', label: 'Revision' },
  { value: 'read', label: 'Reading' },
  { value: 'practice', label: 'Practice' },
  { value: 'deadline', label: 'Deadlines' },
] as const;

const SESSION_LENGTHS = [15, 25, 30, 45, 60, 90, 120];
const BREAK_LENGTHS = [5, 10, 15, 20, 30, 60];

/** Local date and time for a backend timestamp (W-F gap: updated_at was not shown). */
const formatUpdatedAt = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};

const SOURCE_TEXT: Record<IntelPreferenceProvenance['source'], string> = {
  default: 'Default',
  explicit: 'Set by you',
  inferred: 'Suggested (inferred)',
  unknown: 'Set before tracking',
};

type Values = Record<string, unknown>;

// Display fallback only; the backend owns the real defaults (services/kb/preferences.py defaults()).
const DEFAULT_VALUES: Values = {
  depth: 'overview',
  examples_vs_theory: 0.5,
  style: 'concise',
  session_length_mins: 30,
  pomodoro_break_mins: 5,
  explanation_style: 'plain',
  onboarding_completed: false,
  work_start: '09:00',
  work_end: '21:00',
  max_daily_study_minutes: 240,
  workload_tolerance: 'medium',
  planning_mode: 'manual',
  recommendation_domains_off: [],
};

function formatValue(field: string, value: unknown): string {
  if (Array.isArray(value)) return value.length ? value.join(', ') : 'none';
  if (field === 'examples_vs_theory' && typeof value === 'number') return `${Math.round(value * 100)}% examples`;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return String(value ?? '');
}

function pickFields(source: Values, fields: string[]): Values {
  const out: Values = {};
  for (const f of fields) out[f] = source[f];
  return out;
}

/**
 * Phase 8 (P8-07) — learning and planning preferences with provenance.
 * Each field shows where its value came from: default, set by you, set before
 * tracking (reset to change it), or a suggested inference (accept or reject).
 * Only changed fields are sent on save, so an untouched field never becomes
 * "explicit". Every value is validated on the backend.
 */
export const LearningPreferences = () => {
  const [view, setView] = useState<IntelPreferenceView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Values>({});
  const [dirty, setDirty] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // Keeps unsaved edits when the server view is refreshed after an action.
  const applyView = (next: IntelPreferenceView) => {
    setView(next);
    setDraft((prev) => ({ ...next.values, ...pickFields(prev, dirty) }));
  };

  // Loads through the existing profile GET. It is the same /users/me/preferences
  // route as endpoints.intel.preferences, and the response carries provenance and
  // pending too. A response without them (an older server) reads as all-default.
  const fetchView = () =>
    Promise.resolve()
      .then(() => endpoints.kb.preferences.get())
      .then((raw) => {
        const r = (raw ?? {}) as unknown as Partial<IntelPreferenceView> & Values;
        const flat = (r.values ?? r) as Values;
        return {
          values: { ...DEFAULT_VALUES, ...flat },
          provenance: r.provenance ?? {},
          pending: r.pending ?? [],
        } as IntelPreferenceView;
      });

  const refresh = async () => {
    try {
      applyView(await fetchView());
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  };

  // Mount-only fetch: it must not re-run on edits, or unsaved changes would be lost.
  useEffect(() => {
    let active = true;
    fetchView()
      .then((v) => {
        if (!active) return;
        setView(v);
        setDraft({ ...v.values });
        setLoadError(null);
      })
      .catch((e: unknown) => {
        if (active) setLoadError((e as Error).message);
      });
    return () => {
      active = false;
    };
  }, []);

  const setField = (field: string, value: unknown) => {
    setDraft((d) => ({ ...d, [field]: value }));
    setDirty((list) => (list.includes(field) ? list : [...list, field]));
  };

  const run = async (action: () => Promise<IntelPreferenceView>, okMessage: string) => {
    setBusy(true);
    try {
      applyView(await action());
      setMessage(okMessage);
    } catch (e) {
      setMessage(`Failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (dirty.length === 0) {
      setMessage('No changes to save.');
      return;
    }
    setBusy(true);
    try {
      const body = pickFields(draft, dirty);
      // The PUT response is the same superset as GET; the typed client only knows the flat profile.
      await endpoints.kb.preferences.update(body as unknown as Partial<UserPreference>);
      setDirty([]);
      await refresh();
      setMessage(`Saved — ${new Date().toLocaleTimeString()}`);
    } catch (e) {
      setMessage(`Failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  if (loadError && !view) {
    return (
      <div role="alert" style={{ fontSize: '0.8rem' }}>
        <p style={{ color: 'var(--danger, #ef4444)' }}>Could not load preferences: {loadError}</p>
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => void refresh()}>
          Retry
        </button>
      </div>
    );
  }

  if (!view) {
    return <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>Loading preferences…</p>;
  }

  const pendingFor = (field: string): IntelPendingInference | undefined =>
    view.pending.find((p) => p.field === field);

  /** Status line for one field: source badge, reset, or the pending suggestion. */
  const renderStatus = (field: string) => {
    const pending = pendingFor(field);
    if (pending) {
      return (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center', fontSize: '0.72rem' }}>
          <span style={{ color: 'var(--warning, #f59e0b)' }}>
            {SOURCE_TEXT.inferred}: {formatValue(field, pending.new)}
            {pending.reason ? ` (from ${pending.reason})` : ''}
          </span>
          <button type="button" className="btn btn-sm btn-primary" disabled={busy}
            onClick={() => void run(() => endpoints.intel.inferenceAccept(pending.key), `Applied ${field}.`)}>
            Accept
          </button>
          <button type="button" className="btn btn-sm btn-ghost" disabled={busy}
            onClick={() => void run(() => endpoints.intel.inferenceReject(pending.key), `Dismissed suggestion for ${field}.`)}>
            Reject
          </button>
        </div>
      );
    }
    const source = view.provenance[field]?.source ?? 'default';
    return (
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center', fontSize: '0.72rem', color: 'var(--text-muted)' }}>
        <span>{SOURCE_TEXT[source]}</span>
        {view.provenance[field]?.updated_at && (
          <span data-testid={`updated-${field}`}>Updated {formatUpdatedAt(view.provenance[field].updated_at as string)}</span>
        )}
        {(source === 'explicit' || source === 'unknown') && (
          <button type="button" className="btn btn-sm btn-ghost" disabled={busy}
            onClick={() => void run(() => endpoints.intel.preferenceReset(field), `Reset ${field} to its default.`)}>
            Reset to default
          </button>
        )}
        {dirty.includes(field) && <span style={{ color: 'var(--warning, #f59e0b)' }}>Unsaved change</span>}
      </div>
    );
  };

  const v = (field: string) => draft[field];
  const sessionOptions = Array.from(new Set([...SESSION_LENGTHS, Number(v('session_length_mins'))])).sort((a, b) => a - b);
  const breakOptions = Array.from(new Set([...BREAK_LENGTHS, Number(v('pomodoro_break_mins'))])).sort((a, b) => a - b);
  const domainsOff = (v('recommendation_domains_off') as string[] | undefined) ?? [];

  return (
    <div>
      <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginBottom: '1rem' }}>
        How do you like to learn and plan? Preferences shape the AI tutor, your daily plan and recommendations.
        Values you choose are marked "Set by you". Suggestions from your activity are never applied until you accept them.
      </p>

      <section aria-label="Learning preferences">
        <div className="field-row">
          <label>Preferred depth</label>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            {DEPTHS.map((d) => (
              <label key={d.value} style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start', cursor: 'pointer', fontSize: '0.8rem' }}>
                <input type="radio" name="kb-depth" checked={v('depth') === d.value}
                  onChange={() => setField('depth', d.value)} />
                <span>
                  <strong>{d.label}</strong>
                  <span style={{ display: 'block', color: 'var(--text-muted)', fontSize: '0.7rem' }}>{d.hint}</span>
                </span>
              </label>
            ))}
          </div>
          {renderStatus("depth")}
        </div>

        <div className="field-row">
          <label>Answer style</label>
          <div style={{ display: 'flex', gap: '0.75rem' }}>
            {STYLES.map((s) => (
              <button key={s.value} type="button"
                className={`btn btn-sm ${v('style') === s.value ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setField('style', s.value)} title={s.hint}>
                {s.label}
              </button>
            ))}
          </div>
          {renderStatus("style")}
        </div>

        <div className="field-row">
          <label>Explanation style</label>
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
            {EXPLANATION_STYLES.map((s) => (
              <button key={s.value} type="button"
                className={`btn btn-sm ${v('explanation_style') === s.value ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setField('explanation_style', s.value)} title={s.hint}>
                {s.label}
              </button>
            ))}
          </div>
          {renderStatus("explanation_style")}
        </div>

        <div className="field-row">
          <label>
            Examples vs theory — <strong>{Math.round(Number(v('examples_vs_theory')) * 100)}%</strong> examples
          </label>
          <input type="range" aria-label="Examples versus theory" min={0} max={1} step={0.1}
            value={Number(v('examples_vs_theory'))}
            onChange={(e) => setField('examples_vs_theory', Number(e.target.value))}
            style={{ width: '100%', maxWidth: 360 }} />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.68rem', color: 'var(--text-muted)', maxWidth: 360 }}>
            <span>Pure theory</span>
            <span>Examples-first</span>
          </div>
          {renderStatus("examples_vs_theory")}
        </div>
      </section>

      <section aria-label="Study time and planning">
        <div className="field-row">
          <label htmlFor="pref-session-length">Preferred session length</label>
          <select id="pref-session-length" aria-label="Session length" value={Number(v('session_length_mins'))}
            onChange={(e) => setField('session_length_mins', Number(e.target.value))}>
            {sessionOptions.map((m) => (
              <option key={m} value={m}>{m} minutes</option>
            ))}
          </select>
          {renderStatus("session_length_mins")}
        </div>

        <div className="field-row">
          <label htmlFor="pref-break-length">Break length</label>
          <select id="pref-break-length" aria-label="Break length" value={Number(v('pomodoro_break_mins'))}
            onChange={(e) => setField('pomodoro_break_mins', Number(e.target.value))}>
            {breakOptions.map((m) => (
              <option key={m} value={m}>{m} minutes</option>
            ))}
          </select>
          {renderStatus("pomodoro_break_mins")}
        </div>

        <div className="field-row">
          <label htmlFor="pref-max-study">Maximum study time per day (minutes)</label>
          <input id="pref-max-study" type="number" min={15} max={480} step={15}
            value={Number(v('max_daily_study_minutes'))}
            onChange={(e) => setField('max_daily_study_minutes', Number(e.target.value))} />
          {renderStatus("max_daily_study_minutes")}
        </div>

        <div className="field-row">
          <label>Study hours</label>
          <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <label htmlFor="pref-work-start" style={{ fontSize: '0.8rem' }}>From</label>
            <input id="pref-work-start" type="time" value={String(v('work_start') ?? '')}
              onChange={(e) => setField('work_start', e.target.value)} />
            <label htmlFor="pref-work-end" style={{ fontSize: '0.8rem' }}>to</label>
            <input id="pref-work-end" type="time" value={String(v('work_end') ?? '')}
              onChange={(e) => setField('work_end', e.target.value)} />
          </div>
          <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
            The end time must be after the start time; otherwise both return to the defaults.
          </span>
          {renderStatus("work_start")}
          {renderStatus("work_end")}
        </div>

        <div className="field-row">
          <label>Workload tolerance</label>
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
            {WORKLOAD.map((w) => (
              <button key={w.value} type="button"
                className={`btn btn-sm ${v('workload_tolerance') === w.value ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setField('workload_tolerance', w.value)} title={w.hint}>
                {w.label}
              </button>
            ))}
          </div>
          {renderStatus("workload_tolerance")}
        </div>

        <div className="field-row">
          <label>Planning</label>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            {PLANNING.map((p) => (
              <label key={p.value} style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start', cursor: 'pointer', fontSize: '0.8rem' }}>
                <input type="radio" name="pref-planning-mode" checked={v('planning_mode') === p.value}
                  onChange={() => setField('planning_mode', p.value)} />
                <span>
                  <strong>{p.label}</strong>
                  <span style={{ display: 'block', color: 'var(--text-muted)', fontSize: '0.7rem' }}>{p.hint}</span>
                </span>
              </label>
            ))}
          </div>
          <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>{PLANNING_NOTE}</span>
          {renderStatus("planning_mode")}
        </div>
      </section>

      <section aria-label="Recommendations">
        <div className="field-row">
          <label>Show these recommendations</label>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
            {DOMAINS.map((d) => (
              <label key={d.value} style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', cursor: 'pointer', fontSize: '0.8rem' }}>
                <input type="checkbox" checked={!domainsOff.includes(d.value)}
                  onChange={(e) => {
                    const next = e.target.checked
                      ? domainsOff.filter((x) => x !== d.value)
                      : [...domainsOff, d.value];
                    setField('recommendation_domains_off', next);
                  }} />
                {d.label}
              </label>
            ))}
          </div>
          {renderStatus("recommendation_domains_off")}
        </div>
      </section>

      <section aria-label="Survey">
        <div className="field-row">
          <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', fontSize: '0.8rem', cursor: 'pointer' }}>
            <input type="checkbox" checked={Boolean(v('onboarding_completed'))}
              onChange={(e) => setField('onboarding_completed', e.target.checked)} />
            I've completed the learning survey — use these preferences now
          </label>
          {renderStatus("onboarding_completed")}
        </div>
      </section>

      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginTop: '1rem' }}>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => void save()} disabled={busy}>
          {busy ? 'Saving…' : 'Save preferences'}
        </button>
        {message && (
          <span role="status" style={{ fontSize: '0.72rem', color: message.startsWith('Failed') ? 'var(--danger, #ef4444)' : 'var(--success, #10b981)' }}>
            {message}
          </span>
        )}
      </div>
    </div>
  );
};
