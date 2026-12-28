import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { PageState } from '../app/PageState';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Badge, Button, Field, Input, Select, Skeleton, useConfirm } from '../design/ui';
import { Plus } from '../design/icons';
import { ChoiceList } from '../components/shared/practice/ChoiceList';
import { Notice } from '../components/shared/practice/Notice';
import { useSession } from '../components/shared/practice/sessionStore';
import { useLeaveWarning } from '../components/shared/practice/useDrillKeys';
import { clock, inlineError, pct } from '../components/shared/practice/helpers';
import '../components/shared/practice/practice.css';
import {
  endpoints,
  type MockAttemptItem,
  type MockQuestionItem,
  type MockSubmitResponse,
  type MockTestItem,
  type SubjectProfile,
} from '../services/api';

/** A paper being sat. It lives in the session store so a hub tab change does not lose the attempt or its clock. */
interface Running {
  mock: MockTestItem;
  attemptId: number;
  answers: Record<number, string>;
  /** Wall-clock end of the paper (ms), so remounting after a tab change keeps the countdown honest. */
  endsAt: number;
}

type ResumableAttempt = MockAttemptItem & {
  answers?: Record<string, string>;
  remaining_secs?: number | null;
};

type MockListItem = MockTestItem & {
  active_attempt?: ResumableAttempt | null;
};

const STATUS_FILTERS = [
  { value: '', label: 'All papers' },
  { value: 'draft', label: 'Draft' },
  { value: 'active', label: 'Active' },
  { value: 'completed', label: 'Completed' },
];

const width = (ratio: number) => ({ '--pr-w': `${ratio * 100}%` }) as CSSProperties;

/** Mock exams panel: build a timed paper from the approved question bank, sit it, read the per-topic score. */
export const Mocks = () => {
  const [running, setRunning] = useSession<Running>('practice-mock-run');
  const [result, setResult] = useState<MockSubmitResponse | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const confirm = useConfirm();
  const submittingRef = useRef(false);
  const progressChain = useRef<Promise<void>>(Promise.resolve());
  useLeaveWarning(running != null);

  const submitMut = useMutation(
    (v: { attemptId: number; answers: Record<number, string> }) => endpoints.kb.mocks.submit(v.attemptId, v.answers),
    { invalidate: [['practice', 'mocks']], error: "Couldn't submit the paper" },
  );
  const submit = useCallback(async () => {
    if (!running || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    const r = await submitMut.mutate({ attemptId: running.attemptId, answers: running.answers });
    submittingRef.current = false;
    setSubmitting(false);
    if (r.ok) {
      setResult(r.data);
      setRunning(null);
    } else {
      setSubmitError(inlineError(r.error));
    }
  }, [running, submitMut, setRunning]);
  const submitRef = useRef(submit);
  useEffect(() => { submitRef.current = submit; });

  // Wall-clock countdown; at zero the paper is submitted automatically so an expired paper is scored and saved (M7).
  const [now, setNow] = useState(() => Date.now());
  const attemptId = running?.attemptId;
  const endsAt = running?.endsAt;
  useEffect(() => {
    if (attemptId == null) return;
    setNow(Date.now());
    const iv = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(iv);
  }, [attemptId]);
  const remaining = endsAt == null ? null : Math.max(0, Math.ceil((endsAt - now) / 1000));
  const autoSubmitted = useRef<number | null>(null);
  useEffect(() => {
    if (attemptId == null || remaining == null || remaining > 0 || autoSubmitted.current === attemptId) return;
    autoSubmitted.current = attemptId;
    void submitRef.current();
  }, [attemptId, remaining]);

  // Persist answers as they change (serialized so late responses cannot overwrite newer ones) so a reload can resume.
  const answers = running?.answers;
  useEffect(() => {
    if (attemptId == null || answers == null) return;
    const snapshot = answers;
    progressChain.current = progressChain.current.then(async () => {
      try {
        await endpoints.kb.mocks.progress(attemptId, snapshot);
      } catch {
        /* best-effort: a lost progress save does not interrupt the exam; the final submit carries every answer */
      }
    });
  }, [attemptId, answers]);

  if (running && remaining != null) {
    const questions = running.mock.questions ?? [];
    const answered = Object.keys(running.answers).length;
    const over = remaining <= 0;
    const unanswered = questions.length - answered;
    const onSubmit = async () => {
      if (unanswered > 0 && !(await confirm({
        title: 'Submit with unanswered questions?',
        message: `${unanswered} of ${questions.length} questions have no answer. They will be marked wrong. You cannot change answers after submitting.`,
        confirmLabel: 'Submit paper',
      }))) return;
      void submit();
    };
    return (
      <div className="pr">
        <div className="pr-card pr-sticky">
          <div className="pr-session-head">
            <h2 className="pr-card-title">{running.mock.title}</h2>
            <span className="pr-small">{questions.length} questions</span>
            <span className={`pr-timer${remaining <= 60 ? ' is-low' : ''}`} role="timer" aria-label="Time remaining">{clock(remaining)}</span>
            <span className="pr-small" aria-live="polite">
              {over ? (submitting ? 'Time is up. Submitting…' : 'Time is up. Auto-submitting') : `${answered}/${questions.length} answered`}
            </span>
            <Button variant="primary" className="pr-spacer" onClick={() => void onSubmit()} disabled={submitting}>{submitting ? 'Submitting…' : 'Submit paper'}</Button>
          </div>
          <div className="pr-bar" aria-hidden="true"><span style={width(questions.length ? answered / questions.length : 0)} /></div>
          <p className="pr-hint">Your answers are saved as you go. Leaving this tab keeps the paper and its clock running; closing the browser asks you first.</p>
        </div>
        {submitError && <Notice tone="danger" role="alert" action={<Button size="sm" onClick={() => void submit()}>Retry</Button>}>{submitError}</Notice>}
        <ol className="pr-list">
          {questions.map((q, qi) => (
            <li key={q.id}>
              <QuestionCard
                q={q}
                index={qi}
                selected={running.answers[q.id]}
                onSelect={(v) => setRunning((r) => (r ? { ...r, answers: { ...r.answers, [q.id]: v } } : r))}
              />
            </li>
          ))}
        </ol>
        <div>
          <Button variant="primary" onClick={() => void onSubmit()} disabled={submitting}>{submitting ? 'Submitting…' : 'Submit paper'}</Button>
        </div>
      </div>
    );
  }

  if (result) return <ResultView result={result} onBack={() => setResult(null)} />;

  return (
    <PaperList
      onStarted={(mock, attempt) => {
        const saved: Record<number, string> = {};
        for (const [k, v] of Object.entries(attempt.answers ?? {})) {
          const qid = Number(k);
          if (Number.isFinite(qid)) saved[qid] = String(v);
        }
        const secs = typeof attempt.remaining_secs === 'number' ? attempt.remaining_secs : (mock.duration_mins ?? 45) * 60;
        autoSubmitted.current = null;
        setNow(Date.now());
        setResult(null);
        setRunning({ mock, attemptId: attempt.id, answers: saved, endsAt: Date.now() + secs * 1000 });
      }}
    />
  );
};

/* ───────────────────────── Paper list and builder ───────────────────────── */

const PaperList = ({ onStarted }: { onStarted: (mock: MockTestItem, attempt: ResumableAttempt) => void }) => {
  const subjectsReq = useRequest<SubjectProfile[]>(['practice', 'subjects'], async () => {
    const res = await endpoints.subjects.list();
    return (res.items ?? []).filter((s) => s.status === 'confirmed');
  });
  const subjects = subjectsReq.data ?? [];
  const [subjectChoice, setSubjectChoice] = useState<number | null>(null);
  const subjectId = subjectChoice ?? (subjects[0] ? subjects[0].curriculum_subject_id ?? subjects[0].id : null);
  const [title, setTitle] = useState('');
  // Kept as text so a blank field is rejected instead of silently becoming 0.
  const [countText, setCountText] = useState('10');
  const [durationText, setDurationText] = useState('45');
  const [statusFilter, setStatusFilter] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  // Defect #75: which papers to list is decided by the server.
  const mocks = useRequest<MockTestItem[]>(['practice', 'mocks', statusFilter], async () => (await endpoints.kb.mocks.list(statusFilter || undefined)).items ?? []);
  // Practice-ready bank size (approved questions). Best-effort: when it fails the count is simply not shown.
  const bank = useRequest(['practice', 'mocks', 'bank-ready'], async () => (await endpoints.kb.practice.questions({ status: 'approved' })).items?.length ?? 0, { retry: false });

  const build = useMutation(
    (v: { subject_id: number; title?: string; question_count: number; duration_mins: number }) => endpoints.kb.mocks.build(v),
    { invalidate: [['practice', 'mocks']], success: (r) => `Built “${r.mock.title}”`, error: "Couldn't build the paper" },
  );
  const onBuild = async () => {
    if (subjectId == null) return;
    const questionCount = Number(countText);
    const minutes = Number(durationText);
    if (!Number.isInteger(questionCount) || questionCount < 3 || questionCount > 50) {
      setFormError('Questions must be a whole number from 3 to 50.');
      return;
    }
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 240) {
      setFormError('Minutes must be a whole number from 5 to 240.');
      return;
    }
    setFormError(null);
    const r = await build.mutate({ subject_id: subjectId, title: title.trim() || undefined, question_count: questionCount, duration_mins: minutes });
    if (r.ok) setTitle('');
    else setFormError(inlineError(r.error));
  };

  const startMut = useMutation((mock: MockTestItem) => endpoints.kb.mocks.start(mock.id), { error: "Couldn't start the paper" });
  const [startError, setStartError] = useState<string | null>(null);
  const start = async (mock: MockTestItem) => {
    setBusyId(mock.id);
    setStartError(null);
    const r = await startMut.mutate(mock);
    setBusyId(null);
    if (r.ok) onStarted(mock, r.data.attempt as ResumableAttempt);
    else setStartError(inlineError(r.error));
  };

  return (
    <div className="pr">
      <p className="pr-intro">Build timed exam papers from your approved question bank, run them under the clock, and get per-topic scores.</p>
      <section className="pr-card" aria-label="Build a paper">
        <h3 className="pr-card-title">Build a paper</h3>
        <div className="pr-toolbar">
          <Field label="Subject">
            <Select value={subjectId ?? ''} disabled={subjects.length === 0} onChange={(e) => setSubjectChoice(Number(e.target.value) || null)}>
              {subjects.length === 0 && <option value="">{subjectsReq.status === 'error' ? 'Subjects did not load' : 'No confirmed subjects'}</option>}
              {subjects.map((s) => (
                <option key={s.id} value={s.curriculum_subject_id ?? s.id}>{s.parsed?.title ?? `Subject #${s.id}`}</option>
              ))}
            </Select>
          </Field>
          <Field label="Title">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Midterm Mock" />
          </Field>
          <Field label="Questions" className="ds-field-narrow">
            <Input type="number" min={3} max={50} value={countText} onChange={(e) => setCountText(e.target.value)} />
          </Field>
          <Field label="Minutes" className="ds-field-narrow">
            <Input type="number" min={5} max={240} value={durationText} onChange={(e) => setDurationText(e.target.value)} />
          </Field>
          <Button variant="primary" leadingIcon={<Plus size={16} />} onClick={() => void onBuild()} disabled={build.isPending || subjectId == null}>
            {build.isPending ? 'Building…' : 'Build paper'}
          </Button>
        </div>
        {bank.data != null && (
          <p className="pr-small">{bank.data} approved practice question{bank.data === 1 ? '' : 's'} in the bank</p>
        )}
        {formError && <Notice tone="danger" role="alert">{formError}</Notice>}
      </section>

      <div className="pr-row">
        <Field label="Show">
          <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            {STATUS_FILTERS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </Select>
        </Field>
      </div>
      {startError && <Notice tone="danger" role="alert">{startError}</Notice>}
      <PageState
        request={mocks}
        what="mock papers"
        skeleton={<div className="pr-list"><Skeleton height="3.5rem" /><Skeleton height="3.5rem" /></div>}
        empty={{ title: statusFilter ? 'No papers with this status' : 'No mock papers yet', description: 'Build your first timed paper from a confirmed subject’s question bank.' }}
      >
        {(data) => (
          <ul className="pr-list">
            {data.map((mock) => (
              <PaperRow key={mock.id} mock={mock} busy={busyId === mock.id} onStart={() => void start(mock)} />
            ))}
          </ul>
        )}
      </PageState>
    </div>
  );
};

const PaperRow = ({ mock, busy, onStart }: { mock: MockTestItem; busy: boolean; onStart: () => void }) => {
  const [open, setOpen] = useState(false);
  const attempts = useRequest<MockAttemptItem[]>(['practice', 'mocks', 'attempts', mock.id], async () => (await endpoints.kb.mocks.attempts(mock.id)).items ?? [], { enabled: open });
  const activeAttempt = (mock as MockListItem).active_attempt;
  return (
    <li className="pr-card">
      <div className="pr-card-head">
        <h3 className="pr-card-title pr-grow">{mock.title}</h3>
        <Badge tone={mock.status === 'completed' ? 'success' : mock.status === 'active' ? 'info' : 'neutral'}>{mock.status}</Badge>
        <span className="pr-small">
          {mock.question_count} Qs · {mock.duration_mins} min
          {mock.attempt_count ? ` · ${mock.attempt_count} attempt${mock.attempt_count === 1 ? '' : 's'}` : ''}
        </span>
        <Button variant="primary" size="sm" aria-label={`${activeAttempt ? 'Resume' : 'Start'} ${mock.title}`} onClick={onStart} disabled={busy}>
          {activeAttempt ? 'Resume' : 'Start'}
        </Button>
        <Button size="sm" variant="ghost" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} attempts for ${mock.title}`} onClick={() => setOpen((o) => !o)}>
          {open ? 'Hide' : 'Attempts'}
        </Button>
      </div>
      {open && (
        <div className="pr-attempts" aria-live="polite">
          <PageState request={attempts} what="attempts" skeleton={<Skeleton height="1.5rem" />} empty={{ title: 'No attempts yet', description: 'Start the paper to record your first attempt.' }}>
            {(items) => items.map((a) => (
              <div key={a.id} className="pr-attempt">
                <span>#{a.id}</span>
                <span>{a.started_at ? new Date(a.started_at).toLocaleString() : '—'}</span>
                <Badge tone={a.total && a.score / a.total >= 0.6 ? 'success' : 'warning'}>{a.score}/{a.total}</Badge>
              </div>
            ))}
          </PageState>
        </div>
      )}
    </li>
  );
};

/* ───────────────────────── Sitting a paper ───────────────────────── */

const QuestionCard = ({ q, index, selected, onSelect }: { q: MockQuestionItem; index: number; selected?: string; onSelect: (v: string) => void }) => (
  <section className="pr-card" aria-label={`Question ${index + 1}`}>
    <div className="pr-q-meta">
      <Badge tone="primary" icon={false}>Q{index + 1}</Badge>
      <span className="pr-small pr-muted">{({ E: 'Easy', M: 'Medium', H: 'Hard' } as Record<string, string>)[q.difficulty] ?? q.difficulty}</span>
    </div>
    <p className="pr-q-text">{q.question}</p>
    {q.options.length > 0 ? (
      // Submit the option *text*: the backend scores `answer === option text`.
      <ChoiceList options={q.options} selected={selected != null ? q.options.indexOf(selected) : null} onSelect={(i) => onSelect(q.options[i])} label={`Answer options for question ${index + 1}`} />
    ) : (
      <Input aria-label={`Answer to question ${index + 1}`} value={selected ?? ''} onChange={(e) => onSelect(e.target.value)} placeholder="Type your answer" />
    )}
  </section>
);

/* ───────────────────────── Result ───────────────────────── */

const ResultView = ({ result, onBack }: { result: MockSubmitResponse; onBack: () => void }) => {
  // The result only carries topic ids; names come from the subject's topic list.
  const subjects = useRequest<SubjectProfile[]>(['practice', 'subjects'], async () => ((await endpoints.subjects.list()).items ?? []).filter((s) => s.status === 'confirmed'));
  const papers = useRequest<MockTestItem[]>(['practice', 'mocks', ''], async () => (await endpoints.kb.mocks.list(undefined)).items ?? []);
  const paper = (papers.data ?? []).find((m) => m.id === result.mock_test_id);
  const profile = (subjects.data ?? []).find((s) => s.curriculum_subject_id != null && s.curriculum_subject_id === paper?.subject_id);
  const names = useRequest<Record<number, string>>(
    ['practice', 'mock-topics', profile?.id ?? null],
    async () => Object.fromEntries(((await endpoints.subjects.topics.list(profile!.id)).items ?? []).map((t) => [t.id, t.name])),
    { enabled: profile != null, retry: false },
  );
  const rows = Object.entries(result.per_topic);
  const score = pct(result.percentage);
  return (
    <div className="pr">
      <section className="pr-card pr-score" aria-label="Result" aria-live="polite">
        <p className="pr-score-value">{score}<span className="pr-score-unit">%</span></p>
        <p className="pr-small">{result.score} / {result.total} correct</p>
        {result.late_submission && <Badge tone="warning">Late submission</Badge>}
        {(result.unverified_items ?? 0) > 0 && <Notice tone="warning">Unverified practice: does not count toward mastery</Notice>}
        <Button onClick={onBack}>Back to papers</Button>
      </section>
      <section className="pr-card" aria-label="Per-topic breakdown">
        <h3 className="pr-card-title">Per-topic breakdown</h3>
        {rows.length === 0 ? (
          <p className="pr-small">No topic data recorded.</p>
        ) : (
          rows.map(([tid, b]) => {
            const ratio = b.correct / Math.max(1, b.total);
            return (
              <div key={tid} className="pr-breakdown">
                {/* Fallback label when a topic name is missing (default applied by the orchestrator, owner not yet decided). */}
                <span className="pr-breakdown-name">{names.data?.[Number(tid)] ?? 'Unnamed topic'}</span>
                <div className={`pr-bar ${ratio >= 1 ? 'is-good' : ratio >= 0.5 ? 'is-mid' : 'is-low'}`} aria-hidden="true"><span style={width(ratio)} /></div>
                <span className="pr-small ds-tabular">{b.correct}/{b.total}</span>
              </div>
            );
          })
        )}
      </section>
    </div>
  );
};

export default Mocks;
