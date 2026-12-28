import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PageState } from '../../app/PageState';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { Button, Checkbox, Input, Radio, Select, Skeleton } from '../../design/ui';
import {
  endpoints,
  type IntelPendingInference,
  type IntelPreferenceProvenance,
  type IntelPreferenceView,
  type UserPreference,
} from '../../services/api';
import { SaveBar, Segmented, SettingsRow, SettingsSection } from '../settings/SettingsUi';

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

// Loads through the existing profile GET. It is the same /users/me/preferences route as
// endpoints.intel.preferences, and the response carries provenance and pending too.
// A response without them (an older server) reads as all-default.
const fetchView = (): Promise<IntelPreferenceView> =>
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

const KEY = ['kb', 'preferences'];

const PrefsSkeleton = () => (
  <SettingsSection title="Learning preferences">
    <Skeleton height="2.5rem" /><Skeleton height="2.5rem" /><Skeleton height="2.5rem" />
  </SettingsSection>
);

/**
 * Phase 8 (P8-07): learning and planning preferences with provenance.
 * Each field shows where its value came from: default, set by you, set before
 * tracking (reset to change it), or a suggested inference (accept or reject).
 * Only changed fields are sent on save, so an untouched field never becomes
 * "explicit". Every value is validated on the backend.
 */
export const LearningPreferences = () => {
  const request = useRequest<IntelPreferenceView>(KEY, fetchView);
  const [draft, setDraft] = useState<Values>({});
  const [dirty, setDirty] = useState<string[]>([]);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const dirtyRef = useRef<string[]>([]);
  dirtyRef.current = dirty;

  // A refreshed server view keeps the fields the user has edited and not saved yet.
  useEffect(() => {
    if (request.data) setDraft((prev) => ({ ...request.data!.values, ...pickFields(prev, dirtyRef.current) }));
  }, [request.data]);

  const setField = (field: string, value: unknown) => {
    setDraft((d) => ({ ...d, [field]: value }));
    setDirty((list) => (list.includes(field) ? list : [...list, field]));
    setSavedAt(null);
  };

  const act = useMutation((run: () => Promise<unknown>) => run(), { invalidate: [KEY], error: "Couldn't update the preference" });
  const save = useMutation(
    (body: Values) => endpoints.kb.preferences.update(body as unknown as Partial<UserPreference>),
    { invalidate: [KEY], success: 'Preferences saved', error: "Couldn't save preferences" },
  );

  const doSave = async () => {
    const res = await save.mutate(pickFields(draft, dirty));
    if (res.ok) {
      setDirty([]);
      setSavedAt(new Date().toLocaleTimeString());
    }
  };
  const discard = () => {
    if (request.data) setDraft({ ...request.data.values });
    setDirty([]);
  };
  const busy = act.isPending || save.isPending;

  return (
    <PageState
      request={request}
      what="learning preferences"
      isEmpty={() => false}
      skeleton={<PrefsSkeleton />}
    >
      {(view) => {
        const pendingFor = (field: string): IntelPendingInference | undefined => view.pending.find((p) => p.field === field);

        /** Status line for one field: source badge, reset, or the pending suggestion. */
        const status = (field: string): ReactNode => {
          const pending = pendingFor(field);
          if (pending) {
            return (
              <div className="st-status is-pending">
                <span>
                  {SOURCE_TEXT.inferred}: {formatValue(field, pending.new)}
                  {pending.reason ? ` (from ${pending.reason})` : ''}
                </span>
                <Button size="sm" variant="primary" disabled={busy} onClick={() => void act.mutate(() => endpoints.intel.inferenceAccept(pending.key))}>Accept</Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act.mutate(() => endpoints.intel.inferenceReject(pending.key))}>Reject</Button>
              </div>
            );
          }
          const source = view.provenance[field]?.source ?? 'default';
          return (
            <div className="st-status">
              <span>{SOURCE_TEXT[source]}</span>
              {view.provenance[field]?.updated_at && (
                <span data-testid={`updated-${field}`}>Updated {formatUpdatedAt(view.provenance[field].updated_at as string)}</span>
              )}
              {(source === 'explicit' || source === 'unknown') && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act.mutate(() => endpoints.intel.preferenceReset(field))}>Reset to default</Button>
              )}
              {dirty.includes(field) && <span className="st-unsaved">Unsaved change</span>}
            </div>
          );
        };

        const v = (field: string) => draft[field] ?? view.values[field];
        const sessionOptions = Array.from(new Set([...SESSION_LENGTHS, Number(v('session_length_mins'))])).sort((a, b) => a - b);
        const breakOptions = Array.from(new Set([...BREAK_LENGTHS, Number(v('pomodoro_break_mins'))])).sort((a, b) => a - b);
        const domainsOff = (v('recommendation_domains_off') as string[] | undefined) ?? [];

        return (
          <SettingsSection
            title="Learning preferences"
            description="Preferences shape the AI tutor, your daily plan and recommendations. Values you choose are marked “Set by you”. Suggestions from your activity are never applied until you accept them."
          >
            <SettingsRow label="Preferred depth">
              <div className="st-choices" role="radiogroup" aria-label="Preferred depth">
                {DEPTHS.map((d) => (
                  <Radio key={d.value} name="kb-depth" label={d.label} description={d.hint} checked={v('depth') === d.value} onChange={() => setField('depth', d.value)} />
                ))}
              </div>
              {status('depth')}
            </SettingsRow>

            <SettingsRow label="Answer style">
              <Segmented label="Answer style" value={String(v('style'))} options={STYLES} onChange={(s) => setField('style', s)} />
              {status('style')}
            </SettingsRow>

            <SettingsRow label="Explanation style">
              <Segmented label="Explanation style" value={String(v('explanation_style'))} options={EXPLANATION_STYLES} onChange={(s) => setField('explanation_style', s)} />
              {status('explanation_style')}
            </SettingsRow>

            <SettingsRow label="Examples vs theory" htmlFor="pref-examples" description={<><strong>{Math.round(Number(v('examples_vs_theory')) * 100)}%</strong> examples</>}>
              <input
                id="pref-examples"
                className="st-range"
                type="range"
                aria-label="Examples versus theory"
                min={0}
                max={1}
                step={0.1}
                value={Number(v('examples_vs_theory'))}
                onChange={(e) => setField('examples_vs_theory', Number(e.target.value))}
              />
              <div className="st-range-scale"><span>Pure theory</span><span>Examples-first</span></div>
              {status('examples_vs_theory')}
            </SettingsRow>

            <SettingsRow label="Preferred session length" htmlFor="pref-session-length">
              <Select id="pref-session-length" aria-label="Session length" value={Number(v('session_length_mins'))} onChange={(e) => setField('session_length_mins', Number(e.target.value))}>
                {sessionOptions.map((m) => <option key={m} value={m}>{m} minutes</option>)}
              </Select>
              {status('session_length_mins')}
            </SettingsRow>

            <SettingsRow label="Break length" htmlFor="pref-break-length">
              <Select id="pref-break-length" aria-label="Break length" value={Number(v('pomodoro_break_mins'))} onChange={(e) => setField('pomodoro_break_mins', Number(e.target.value))}>
                {breakOptions.map((m) => <option key={m} value={m}>{m} minutes</option>)}
              </Select>
              {status('pomodoro_break_mins')}
            </SettingsRow>

            <SettingsRow label="Maximum study time per day (minutes)" htmlFor="pref-max-study">
              <Input id="pref-max-study" type="number" min={15} max={480} step={15} value={Number(v('max_daily_study_minutes'))} onChange={(e) => setField('max_daily_study_minutes', Number(e.target.value))} />
              {status('max_daily_study_minutes')}
            </SettingsRow>

            <SettingsRow label="Study hours" description="The end time must be after the start time; otherwise both return to the defaults.">
              <div className="st-time">
                <label htmlFor="pref-work-start" className="st-muted">From</label>
                <Input id="pref-work-start" type="time" value={String(v('work_start') ?? '')} onChange={(e) => setField('work_start', e.target.value)} />
                <label htmlFor="pref-work-end" className="st-muted">to</label>
                <Input id="pref-work-end" type="time" value={String(v('work_end') ?? '')} onChange={(e) => setField('work_end', e.target.value)} />
              </div>
              {status('work_start')}
              {status('work_end')}
            </SettingsRow>

            <SettingsRow label="Workload tolerance">
              <Segmented label="Workload tolerance" value={String(v('workload_tolerance'))} options={WORKLOAD} onChange={(s) => setField('workload_tolerance', s)} />
              {status('workload_tolerance')}
            </SettingsRow>

            <SettingsRow label="Planning">
              <div className="st-choices" role="radiogroup" aria-label="Planning">
                {PLANNING.map((p) => (
                  <Radio key={p.value} name="pref-planning-mode" label={p.label} description={p.hint} checked={v('planning_mode') === p.value} onChange={() => setField('planning_mode', p.value)} />
                ))}
              </div>
              <p className="st-muted">{PLANNING_NOTE}</p>
              {status('planning_mode')}
            </SettingsRow>

            <SettingsRow label="Show these recommendations">
              <div className="st-choices" role="group" aria-label="Recommendation types">
                {DOMAINS.map((d) => (
                  <Checkbox
                    key={d.value}
                    label={d.label}
                    checked={!domainsOff.includes(d.value)}
                    onChange={(e) => setField('recommendation_domains_off', e.target.checked ? domainsOff.filter((x) => x !== d.value) : [...domainsOff, d.value])}
                  />
                ))}
              </div>
              {status('recommendation_domains_off')}
            </SettingsRow>

            <SettingsRow label="Learning survey">
              <Checkbox
                label="I've completed the learning survey: use these preferences now"
                checked={Boolean(v('onboarding_completed'))}
                onChange={(e) => setField('onboarding_completed', e.target.checked)}
              />
              {status('onboarding_completed')}
            </SettingsRow>

            {savedAt && <p role="status" className="st-status">Saved at {savedAt}</p>}
            <SaveBar dirty={dirty.length > 0} saving={save.isPending} onSave={() => void doSave()} onDiscard={discard} saveLabel="Save preferences" />
          </SettingsSection>
        );
      }}
    </PageState>
  );
};
