import { useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { PageState } from '../app/PageState';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Badge, Button, EmptyState, Field, Select, Skeleton, TabPanel, Tabs, Textarea, type Tone } from '../design/ui';
import { Check, CircleCheck, CircleX, Clock, Plus, RefreshCw, X } from '../design/icons';
import { ChoiceList } from '../components/shared/practice/ChoiceList';
import { Notice } from '../components/shared/practice/Notice';
import { QuestionImportModal } from '../components/shared/practice/QuestionImportModal';
import { ReviewQueuePanel } from '../components/shared/practice/ReviewQueuePanel';
import { useSession } from '../components/shared/practice/sessionStore';
import { useDrillKeys } from '../components/shared/practice/useDrillKeys';
import { inlineError, letterOf, pct } from '../components/shared/practice/helpers';
import '../components/shared/practice/practice.css';
import {
  endpoints,
  type AdaptiveSession,
  type MistakeAnalysisResponse,
  type PracticeAnswerResponse,
  type PracticeGenerateResponse,
  type PracticeQuestionItem,
  type PublicPracticeQuestion,
  type SubjectProfile,
  type TopicItem,
} from '../services/api';

type Mode = 'bank' | 'adaptive' | 'review' | 'mistakes';

const MODES = [
  { id: 'bank', label: 'Questions' },
  { id: 'adaptive', label: 'Adaptive' },
  { id: 'review', label: 'Review' },
  { id: 'mistakes', label: 'Mistakes' },
];

const DIFFICULTY: Record<string, { label: string; tone: Tone }> = {
  E: { label: 'Easy', tone: 'success' },
  M: { label: 'Medium', tone: 'warning' },
  H: { label: 'Hard', tone: 'danger' },
};
const difficultyOf = (d: string) => DIFFICULTY[d] ?? { label: d, tone: 'neutral' as Tone };

/** The adaptive drill survives a hub tab change: it lives in the session store, not in the component. */
interface Drill {
  topicId: number;
  session: AdaptiveSession;
  question: PublicPracticeQuestion | null;
  interactionId: number | null;
  result: PracticeAnswerResponse | null;
}

const readDeepLinkTopic = (value: string | null): number | null => {
  const tid = Number(value);
  return value && Number.isInteger(tid) && tid > 0 ? tid : null;
};

/** Question bank panel: bank, adaptive drill, spaced review of mistakes, mistake analysis (header-less hub tab). */
export const Practice = () => {
  const [params] = useSearchParams();
  const [deepLink, setDeepLink] = useState<number | null>(() => readDeepLinkTopic(params.get('topic')));
  const [mode, setMode] = useState<Mode>(deepLink != null ? 'adaptive' : 'bank');
  const [subjectChoice, setSubjectChoice] = useState<number | null>(null);
  const [topicChoice, setTopicChoice] = useState<number | null>(null);

  const subjectsReq = useRequest<SubjectProfile[]>(['practice', 'subjects'], async () => {
    const res = await endpoints.subjects.list();
    return (res.items ?? []).filter((s) => s.status === 'confirmed');
  });
  const subjects = subjectsReq.data ?? [];
  const subjectId = subjectChoice ?? subjects[0]?.id ?? null;

  const topicsReq = useRequest<TopicItem[]>(
    ['practice', 'topics', subjectId],
    async () => ((await endpoints.subjects.topics.list(subjectId as number)).items ?? []).filter((t) => t.status === 'confirmed'),
    { enabled: subjectId != null },
  );
  const topics = topicsReq.data ?? [];
  // A deep-linked topic stays selected even when the default subject's list does not include it.
  const topicId = topicChoice ?? deepLink ?? topics[0]?.id ?? null;

  const onSubject = (v: string) => {
    setDeepLink(null);
    setTopicChoice(null);
    setSubjectChoice(Number(v) || null);
  };
  const onTopic = (v: string) => {
    setDeepLink(null);
    setTopicChoice(Number(v) || null);
  };

  return (
    <div className="pr">
      <p className="pr-intro">Generate a question bank from your topics, drill adaptively, and learn from every mistake.</p>
      <PageState
        request={subjectsReq}
        what="subjects"
        skeleton={<Skeleton height="4.5rem" />}
        empty={{
          title: 'No confirmed subjects yet',
          description: 'Practice works on the topics of a confirmed subject. Confirm a subject first.',
          action: <Link className="ds-btn ds-btn-primary ds-btn-md" to="/subjects">Open Subjects</Link>,
        }}
      >
        {() => (
          <>
            <div className="pr-card">
              <div className="pr-scope">
                <Field label="Subject">
                  <Select value={subjectId ?? ''} onChange={(e) => onSubject(e.target.value)}>
                    {subjects.map((s) => (
                      <option key={s.id} value={s.id}>{s.parsed?.title ?? `Subject #${s.id}`}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="Topic" help={topicsReq.status === 'error' ? 'Topics did not load. Pick the subject again to retry.' : undefined}>
                  <Select value={topicId ?? ''} onChange={(e) => onTopic(e.target.value)}>
                    {topics.map((t) => (
                      <option key={t.id} value={t.id}>{t.name}</option>
                    ))}
                    {topicId != null && !topics.some((t) => t.id === topicId) && <option value={topicId}>Topic #{topicId}</option>}
                  </Select>
                </Field>
              </div>
            </div>
            <Tabs items={MODES} value={mode} onChange={(id) => setMode(id as Mode)} label="Practice sections">
              <TabPanel id="bank"><Bank topicId={topicId} topicsLoading={topicsReq.status === 'loading'} /></TabPanel>
              <TabPanel id="adaptive"><Adaptive topicId={topicId} subjectId={subjectId} /></TabPanel>
              <TabPanel id="review">
                {topicId != null ? <ReviewQueuePanel topicId={topicId} /> : <EmptyState title="Pick a topic" description="The review queue is shown per topic." />}
              </TabPanel>
              <TabPanel id="mistakes"><Mistakes topicId={topicId} /></TabPanel>
            </Tabs>
          </>
        )}
      </PageState>
    </div>
  );
};

/* ───────────────────────── Question bank ───────────────────────── */

const QUESTION_TYPES = [
  { value: 'choice', label: 'Multiple choice' },
  { value: 'short_answer', label: 'Short answer' },
  { value: 'fill_in_blank', label: 'Fill in the blank' },
  { value: 'numeric', label: 'Numeric' },
];

const Bank = ({ topicId, topicsLoading }: { topicId: number | null; topicsLoading: boolean }) => {
  const bank = useRequest<PracticeQuestionItem[]>(
    ['practice', 'bank', topicId],
    async () => (await endpoints.kb.practice.questions({ topic_id: topicId as number })).items ?? [],
    { enabled: topicId != null },
  );
  const [importOpen, setImportOpen] = useState(false);
  // GAP-06: the question type asked for, and a notice when template questions were used.
  const [questionType, setQuestionType] = useState('choice');
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const run = useRef(0);

  const gen = useMutation(
    () => endpoints.kb.practice.generate({ topic_id: topicId as number, count: 5, question_types: [questionType] }),
    { invalidate: [['practice', 'bank']], error: "Couldn't generate questions" },
  );
  const generate = async () => {
    if (topicId == null) return;
    const mine = ++run.current;
    setGenerating(true);
    setError(null);
    setNote(null);
    const r = await gen.mutate();
    if (mine !== run.current) return; // the learner stopped waiting; the server may still finish
    setGenerating(false);
    if (!r.ok) { setError(inlineError(r.error)); return; }
    const pipeline = (r.data as PracticeGenerateResponse).pipeline;
    setNote(
      pipeline?.mode === 'fallback'
        ? `Template questions were used instead of model-written ones (${(pipeline.fallback_reason ?? 'unavailable').replace(/_/g, ' ')}).`
        : null,
    );
  };
  const stopWaiting = () => {
    run.current += 1;
    setGenerating(false);
  };

  const review = useMutation(
    (v: { id: number; action: 'approve' | 'reject' }) =>
      v.action === 'approve' ? endpoints.kb.practice.approve(v.id) : endpoints.kb.practice.reject(v.id),
    {
      invalidate: [['practice', 'bank']],
      success: (_r, v) => (v.action === 'approve' ? 'Question approved' : 'Question rejected'),
      error: "Couldn't update the question",
    },
  );
  const decide = async (id: number, action: 'approve' | 'reject') => {
    setBusyId(id);
    await review.mutate({ id, action });
    setBusyId(null);
  };

  if (topicId == null) {
    return <EmptyState title={topicsLoading ? 'Loading topics…' : 'Pick a topic'} description="The question bank belongs to a topic of a confirmed subject." />;
  }
  const pending = (bank.data ?? []).filter((q) => q.status !== 'approved');
  const approved = (bank.data ?? []).filter((q) => q.status === 'approved');
  return (
    <div className="pr">
      <div className="pr-toolbar">
        <Field label="Question type">
          <Select value={questionType} onChange={(e) => setQuestionType(e.target.value)} disabled={generating}>
            {QUESTION_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </Select>
        </Field>
        <Button variant="primary" leadingIcon={<Plus size={16} />} onClick={() => void generate()} disabled={generating}>
          {generating ? 'Generating…' : 'Generate 5 questions'}
        </Button>
        <Button onClick={() => setImportOpen(true)}>Import questions</Button>
        {pending.length > 0 && (
          <Button variant="ghost" leadingIcon={<RefreshCw size={14} />} onClick={bank.reload}>Refresh</Button>
        )}
      </div>
      {generating && (
        <Notice tone="info" action={<Button size="sm" onClick={stopWaiting}>Stop waiting</Button>}>
          Writing questions from this topic&apos;s notes. With an AI model this can take up to a minute. Stopping only stops the wait: a request already sent can still finish, and its questions appear after a refresh.
        </Notice>
      )}
      {note && <p role="status" className="pr-small">{note}</p>}
      {error && <Notice tone="danger" role="alert">{error}</Notice>}
      <PageState
        request={bank}
        what="questions"
        skeleton={<div className="pr-list"><Skeleton height="6rem" /><Skeleton height="6rem" /></div>}
        empty={{
          title: 'No questions yet',
          description: 'Generate your first question set. Each question is grounded in the topic’s notes.',
          action: <Button variant="primary" leadingIcon={<Plus size={16} />} onClick={() => void generate()} disabled={generating}>Generate 5 questions</Button>,
        }}
      >
        {(data) => (
          <>
            <p className="pr-summary"><span><strong>{approved.length}</strong> approved</span><span><strong>{pending.length}</strong> pending review</span><span><strong>{data.length}</strong> in this topic</span></p>
            <ul className="pr-list">
              {data.map((q) => {
                const d = difficultyOf(q.difficulty);
                const ok = q.status === 'approved';
                return (
                  <li key={q.id} className="pr-card">
                    <div className="pr-q-meta">
                      <Badge tone={d.tone}>{d.label}</Badge>
                      {q.bloom_level && <Badge>{q.bloom_level}</Badge>}
                      <span className="pr-spacer" />
                      {ok ? <Badge tone="success">Approved</Badge> : <Badge tone="warning" icon={false}><Clock size={12} aria-hidden="true" /> Pending review</Badge>}
                    </div>
                    <p className="pr-q-text">{q.question}</p>
                    {q.options.length > 0 && (
                      <ul className="pr-q-options">
                        {q.options.map((o, i) => <li key={i}>{letterOf(i)}. {o}</li>)}
                      </ul>
                    )}
                    {!ok && (
                      <div className="pr-q-actions">
                        <Button variant="primary" size="sm" leadingIcon={<Check size={14} />} disabled={busyId === q.id} aria-label={`Approve: ${q.question}`} onClick={() => void decide(q.id, 'approve')}>Approve</Button>
                        <Button size="sm" variant="ghost" leadingIcon={<X size={14} />} disabled={busyId === q.id} aria-label={`Reject: ${q.question}`} onClick={() => void decide(q.id, 'reject')}>Reject</Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </PageState>
      {importOpen && <QuestionImportModal topicId={topicId} onImported={() => bank.reload()} onClose={() => setImportOpen(false)} />}
    </div>
  );
};

/* ───────────────────────── Adaptive drill ───────────────────────── */

const Adaptive = ({ topicId, subjectId }: { topicId: number | null; subjectId: number | null }) => {
  const [stored, setDrill] = useSession<Drill>('practice-adaptive');
  const drill = stored && stored.topicId === topicId ? stored : null;
  const [selected, setSelected] = useState<number | null>(null);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [grading, setGrading] = useState(false);

  const start = useMutation((tid: number) => endpoints.kb.practice.session(tid), { error: "Couldn't start the session" });
  const answer = useMutation(
    (v: { interactionId: number; answer: string }) =>
      // One key per served question: a double-click or a retry replays the same result.
      endpoints.kb.practice.answer({ interaction_id: v.interactionId, answer: v.answer, idempotency_key: `q${v.interactionId}` }),
    { error: "Couldn't check your answer" },
  );

  const next = async () => {
    if (topicId == null) return;
    setLoading(true);
    setError(null);
    setSelected(null);
    setTyped('');
    const r = await start.mutate(topicId);
    setLoading(false);
    if (!r.ok) { setError(inlineError(r.error)); return; }
    setDrill({ topicId, session: r.data.session, question: r.data.question, interactionId: r.data.interaction_id, result: null });
  };

  const q = drill?.question ?? null;
  const options = q?.options ?? [];
  const given = options.length > 0 ? (selected != null ? options[selected] : '') : typed.trim();

  const submit = async () => {
    if (!drill || !q || drill.interactionId == null || !given) return;
    setGrading(true);
    setError(null);
    const r = await answer.mutate({ interactionId: drill.interactionId, answer: given });
    setGrading(false);
    if (!r.ok) { setError(inlineError(r.error)); return; }
    setDrill({ ...drill, session: { ...drill.session, tier: r.data.tier, streak: r.data.streak }, question: null, interactionId: null, result: r.data });
  };

  useDrillKeys({
    enabled: q != null,
    onChoose: (i) => { if (i < options.length) setSelected(i); },
    onSubmit: () => void submit(),
  });

  if (topicId == null) return <EmptyState title="Pick a topic" description="Adaptive practice drills one topic at a time." />;

  if (!drill) {
    return (
      <div className="pr-card pr-narrow">
        <h3 className="pr-card-title">Adaptive session</h3>
        <p className="pr-small">Adaptive practice picks the difficulty from your mastery and adjusts the tier as you answer: up on streaks, down on slips. Answers are checked on the server.</p>
        {error && <Notice tone="danger" role="alert">{error}</Notice>}
        <div>
          <Button variant="primary" onClick={() => void next()} disabled={loading}>{loading ? 'Starting…' : 'Start adaptive session'}</Button>
        </div>
      </div>
    );
  }

  const tier = difficultyOf(drill.session.tier);
  const head = (
    <div className="pr-session-head">
      <Badge tone={tier.tone}>Tier {drill.session.tier} · {tier.label}</Badge>
      <span className="pr-small">Streak {drill.session.streak}</span>
      {drill.session.reason && <span className="pr-small pr-muted pr-spacer">{drill.session.reason.replace(/_/g, ' ')}</span>}
    </div>
  );

  if (q) {
    return (
      <div className="pr-card pr-narrow">
        {head}
        <p className="pr-q-text is-large">{q.question}</p>
        {options.length > 0 ? (
          <ChoiceList options={options} selected={selected} onSelect={setSelected} label="Answer options" disabled={grading} />
        ) : (
          <Field label="Your answer" help="Checked on the server against your notes.">
            <Textarea value={typed} onChange={(e) => setTyped(e.target.value)} rows={3} disabled={grading} placeholder="Write your answer" />
          </Field>
        )}
        {error && <Notice tone="danger" role="alert">{error}</Notice>}
        <div className="pr-row">
          <Button variant="primary" onClick={() => void submit()} disabled={grading || loading || !given}>{grading ? 'Checking…' : 'Submit answer'}</Button>
          <Button variant="ghost" className="pr-spacer" leadingIcon={<RefreshCw size={14} />} onClick={() => void next()} disabled={loading || grading}>{loading ? 'Loading…' : 'New question'}</Button>
        </div>
        {options.length > 0 && <p className="pr-hint">Keys: 1 to {options.length} choose, Enter submits</p>}
      </div>
    );
  }

  const r = drill.result;
  return (
    <div className="pr-card pr-narrow">
      {head}
      {r && (
        <div className={`pr-result ${r.verdict === 'correct' ? 'is-correct' : 'is-wrong'}`} role="status">
          <p className="pr-verdict">
            {r.verdict === 'correct' ? <CircleCheck size={20} aria-hidden="true" /> : <CircleX size={20} aria-hidden="true" />}
            {r.verdict === 'correct' ? 'Correct' : 'Not quite'}
          </p>
          {r.feedback && <p className="pr-small">{r.feedback}</p>}
          <p className="pr-small">Correct answer: <strong>{r.correct_answer}</strong></p>
          {r.explanation && <p className="pr-small">{r.explanation}</p>}
          <p className="pr-small">
            {r.tier_moved
              ? `Tier moved up! Accuracy at this tier: ${pct(r.accuracy_at_tier * 100)}%`
              : `Recorded — accuracy at this tier: ${pct(r.accuracy_at_tier * 100)}%`}
          </p>
          {r.counts_toward_mastery === false && (
            <Notice tone="warning">Unverified practice: does not count toward mastery</Notice>
          )}
          {/* No topic route exists; the subject page lists this topic. */}
          {subjectId != null && <p className="pr-small"><Link className="pr-link" to={`/subjects/${subjectId}`}>Open subject</Link></p>}
        </div>
      )}
      {error && <Notice tone="danger" role="alert">{error}</Notice>}
      <div>
        <Button variant="primary" onClick={() => void next()} disabled={loading}>{loading ? 'Loading…' : 'Next question'}</Button>
      </div>
    </div>
  );
};

/* ───────────────────────── Mistake analysis ───────────────────────── */

const Mistakes = ({ topicId }: { topicId: number | null }) => {
  const bank = useRequest<PracticeQuestionItem[]>(
    ['practice', 'bank', topicId],
    async () => (await endpoints.kb.practice.questions({ topic_id: topicId as number })).items ?? [],
    { enabled: topicId != null },
  );
  const approved = (bank.data ?? []).filter((q) => q.status === 'approved');
  const [questionId, setQuestionId] = useState<number | null>(null);
  const [answer, setAnswer] = useState('');
  const [analysis, setAnalysis] = useState<MistakeAnalysisResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState(false);

  const analyze = useMutation(
    (v: { question_id: number; student_answer: string }) => endpoints.kb.practice.mistakeAnalysis(v),
    { invalidate: [['tasks']], error: "Couldn't analyze the mistake" },
  );
  const run = async () => {
    if (questionId == null || !answer.trim()) return;
    setAnalyzing(true);
    setError(null);
    setAnalysis(null);
    const r = await analyze.mutate({ question_id: questionId, student_answer: answer });
    setAnalyzing(false);
    if (r.ok) setAnalysis(r.data);
    else setError(inlineError(r.error));
  };

  if (topicId == null) return <EmptyState title="Pick a topic" description="Mistake analysis uses the approved questions of a topic." />;
  return (
    <div className="pr-card pr-narrow">
      <h3 className="pr-card-title">Explain my mistake</h3>
      <p className="pr-small">Paste your actual answer to an approved bank question and get a precise divergence analysis with revision tasks.</p>
      <Field label="Question">
        <Select
          value={questionId ?? ''}
          disabled={bank.status !== 'ready'}
          onChange={(e) => { setQuestionId(Number(e.target.value) || null); setAnalysis(null); }}
        >
          <option value="">{bank.status === 'error' ? 'Questions did not load' : approved.length === 0 && bank.status === 'ready' ? 'No approved questions in this topic' : 'Choose an approved question'}</option>
          {approved.map((q) => <option key={q.id} value={q.id}>{q.question.slice(0, 80)}</option>)}
        </Select>
      </Field>
      <Field label="Your answer" help="As you wrote it.">
        <Textarea value={answer} onChange={(e) => setAnswer(e.target.value)} rows={3} />
      </Field>
      {error && <Notice tone="danger" role="alert">{error}</Notice>}
      <div>
        <Button variant="primary" onClick={() => void run()} disabled={analyzing || questionId == null || !answer.trim()}>{analyzing ? 'Analyzing…' : 'Analyze my mistake'}</Button>
      </div>
      {analysis && (
        <div className="pr" aria-live="polite">
          <p className="pr-small"><strong>Divergence: </strong>{analysis.divergence}</p>
          {analysis.missed_points.length > 0 && (
            <>
              <p className="pr-block-title">Missed points</p>
              <ul className="pr-bullets">{analysis.missed_points.map((m, i) => <li key={i}>{m}</li>)}</ul>
            </>
          )}
          {analysis.concept_definition && <Notice tone="info"><strong>Concept: </strong>{analysis.concept_definition}</Notice>}
          <Notice tone="warning"><strong>Recommendation: </strong>{analysis.recommendation}</Notice>
          {analysis.revision_task_created && <p className="pr-small"><Check size={14} aria-hidden="true" /> A revision task was added to your tasks.</p>}
        </div>
      )}
    </div>
  );
};

export default Practice;
