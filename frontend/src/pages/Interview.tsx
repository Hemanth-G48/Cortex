import { useState } from 'react';
import { useMutation } from '../data/useMutation';
import { Badge, Button, Field, Input, Textarea, useConfirm, type Tone } from '../design/ui';
import { Notice } from '../components/shared/practice/Notice';
import { useSession } from '../components/shared/practice/sessionStore';
import { useLeaveWarning } from '../components/shared/practice/useDrillKeys';
import { inlineError } from '../components/shared/practice/helpers';
import '../components/shared/practice/practice.css';
import {
  endpoints,
  type InterviewSession,
  type InterviewAnswerResponse,
  type InterviewFinishResponse,
} from '../services/api';

const SKILL_SUGGESTIONS = [
  'Programming & Software Development',
  'Data Structures & Algorithms',
  'Machine Learning Foundations',
  'Deep Learning & Neural Networks',
  'Linear Algebra & Calculus',
  'Probability & Statistics',
  'Data Analysis & Visualization',
  'Natural Language Processing',
  'Computer Vision',
  'Databases & SQL',
  'Computer Networks & Security',
  'Software Engineering & Architecture',
  'Discrete Mathematics',
  'Economics & Finance',
  'Business & Management',
  'Sciences (Physics, Chemistry, Biology)',
  'Humanities & Social Sciences',
  'Writing & Communication',
];

const LEVELS = ['beginner', 'intermediate', 'advanced'] as const;

/** A running interview. Kept in the session store so a hub tab change does not lose the answers or the scores. */
interface Run {
  session: InterviewSession;
  answers: Record<number, string>;
  graded: Record<number, InterviewAnswerResponse>;
  current: number;
  summary: InterviewFinishResponse | null;
}

const scoreTone = (s: number): Tone => (s >= 8 ? 'success' : s >= 6 ? 'warning' : 'danger');

const Feedback = ({ g }: { g: InterviewAnswerResponse }) => (
  <div className="pr-bullets-block">
    <p className="pr-small"><strong>Strengths: </strong>{g.strengths.join(' · ') || '—'}</p>
    <p className="pr-small"><strong>Misconceptions: </strong>{g.misconceptions.join(' · ') || 'none'}</p>
    <p className="pr-small"><strong>Next: </strong>{g.action_items.join(' · ') || '—'}</p>
  </div>
);

/** Interview panel: simulate a skill interview, grade each answer, finish to lock in the score. Header-less hub tab. */
export const Interview = () => {
  const [skill, setSkill] = useState('');
  const [level, setLevel] = useState<string>('intermediate');
  const [run, setRun] = useSession<Run>('practice-interview');
  const [error, setError] = useState<string | null>(null);
  const confirm = useConfirm();
  // A finished interview is already saved on the server, so only an unfinished one needs the warning.
  useLeaveWarning(run != null && run.summary == null);

  const startMut = useMutation(
    (v: { skill: string; level: string }) => endpoints.kb.interview.start(v),
    { error: "Couldn't start the interview" },
  );
  const answerMut = useMutation(
    (v: { id: number; index: number; text: string }) => endpoints.kb.interview.answer(v.id, v.index, v.text),
    { error: "Couldn't grade that answer" },
  );
  const finishMut = useMutation((id: number) => endpoints.kb.interview.finish(id), { error: "Couldn't finish the interview" });
  const busy = startMut.isPending || answerMut.isPending || finishMut.isPending;

  const start = async () => {
    if (!skill.trim()) return;
    setError(null);
    const r = await startMut.mutate({ skill: skill.trim(), level });
    if (r.ok) setRun({ session: r.data.session, answers: {}, graded: {}, current: 0, summary: null });
    else setError(inlineError(r.error));
  };

  const submitAnswer = async (r0: Run) => {
    const text = (r0.answers[r0.current] ?? '').trim();
    if (!text || busy) return;
    const index = r0.current;
    setError(null);
    const r = await answerMut.mutate({ id: r0.session.id, index, text });
    if (r.ok) setRun((cur) => (cur ? { ...cur, graded: { ...cur.graded, [index]: r.data } } : cur));
    else setError(inlineError(r.error));
  };

  const finish = async (r0: Run) => {
    if (busy) return;
    setError(null);
    const r = await finishMut.mutate(r0.session.id);
    if (r.ok) setRun((cur) => (cur ? { ...cur, summary: r.data } : cur));
    else setError(inlineError(r.error));
  };

  // Quitting discards every answer and score, so it asks first.
  const quit = async () => {
    const ok = await confirm({
      title: 'Quit this interview?',
      message: 'Your answers and scores will be lost.',
      confirmLabel: 'Quit interview',
      tone: 'danger',
    });
    if (ok) {
      setRun(null);
      setError(null);
    }
  };

  // ── Summary view ──
  if (run?.summary) {
    const { session, summary, graded } = run;
    return (
      <div className="pr">
        <div className="pr-card pr-score">
          <div className="pr-score-value">
            {summary.total_score}
            <span className="pr-score-unit"> / {session.questions.length * 10}</span>
          </div>
          <p className="pr-small">
            {summary.skill} · {summary.level} · {summary.answered} of {session.questions.length} answered
          </p>
          <Button variant="secondary" onClick={() => setRun(null)}>New interview</Button>
        </div>

        <h2 className="pr-card-title">Question review</h2>
        <ul className="pr-list">
          {session.questions.map((q, i) => {
            const g = graded[i];
            return (
              <li key={i} className="pr-card">
                <div className="pr-q-meta">
                  <Badge tone={g ? scoreTone(g.score) : 'neutral'}>{g ? `${g.score}/10` : 'unanswered'}</Badge>
                  <span className="pr-small">Q{i + 1}</span>
                </div>
                <p className="pr-q-text">{q.question}</p>
                {g && <Feedback g={g} />}
              </li>
            );
          })}
        </ul>
      </div>
    );
  }

  // ── In-progress view ──
  if (run) {
    const { session, graded, current } = run;
    const total = session.questions.length;
    const q = session.questions[current];
    const text = run.answers[current] ?? '';
    const done = Object.keys(graded).length;
    const g = graded[current];
    const patch = (p: Partial<Run>) => setRun((cur) => (cur ? { ...cur, ...p } : cur));

    return (
      <div className="pr pr-narrow">
        <div className="pr-card">
          <div className="pr-session-head">
            <h2 className="pr-card-title">{session.skill} interview</h2>
            <Badge tone="primary">{session.level}</Badge>
            <span className="pr-small">Question {current + 1} of {total}</span>
            <span className="pr-small" aria-live="polite">{done} answered</span>
            <Button variant="ghost" size="sm" className="pr-spacer" onClick={() => void quit()}>Quit</Button>
          </div>
          <div className="pr-qgrid" role="group" aria-label="Questions">
            {session.questions.map((_, i) => (
              <button
                key={i}
                type="button"
                className={`pr-qdot${graded[i] ? ' is-done' : ''}${current === i ? ' is-current' : ''}`}
                aria-label={`Question ${i + 1}${graded[i] ? ', answered' : ''}`}
                aria-current={current === i ? 'step' : undefined}
                onClick={() => patch({ current: i })}
              >
                {i + 1}
              </button>
            ))}
          </div>
        </div>

        {error && <Notice tone="danger" role="alert">{error}</Notice>}

        {q ? (
          <div className="pr-card">
            <p className="pr-q-text is-large">{q.question}</p>
            <Field label="Your answer" help="Answer as you would in the real interview. Ctrl+Enter submits.">
              <Textarea
                value={text}
                rows={6}
                disabled={!!g}
                onChange={(e) => patch({ answers: { ...run.answers, [current]: e.target.value } })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    void submitAnswer(run);
                  }
                }}
              />
            </Field>
            <div className="pr-row">
              <Button variant="primary" onClick={() => void submitAnswer(run)} disabled={busy || !text.trim() || !!g}>
                {answerMut.isPending ? 'Grading…' : g ? 'Answered' : 'Submit answer'}
              </Button>
              {g && current < total - 1 && (
                <Button variant="secondary" onClick={() => patch({ current: current + 1 })}>Next question</Button>
              )}
              {g && current === total - 1 && (
                <Button variant="secondary" onClick={() => void finish(run)} disabled={busy}>
                  {finishMut.isPending ? 'Scoring…' : 'Finish interview'}
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div className="pr-card">
            <p className="pr-q-text">All questions answered. Finish the interview to lock in your score.</p>
            <div className="pr-row">
              <Button variant="primary" onClick={() => void finish(run)} disabled={busy}>
                {finishMut.isPending ? 'Scoring…' : 'Finish interview'}
              </Button>
            </div>
          </div>
        )}

        {g && (
          <div className="pr-result" role="status" aria-label="Answer feedback">
            <div className="pr-q-meta">
              <Badge tone={scoreTone(g.score)}>{g.score}/10</Badge>
              <span className="pr-small">{g.ai_used ? 'Graded by AI' : 'Graded by the offline grader'}</span>
            </div>
            <Feedback g={g} />
          </div>
        )}
      </div>
    );
  }

  // ── Start view ──
  return (
    <div className="pr pr-narrow">
      <p className="pr-intro">
        Simulate a real skill interview. Answer questions grounded in your vault, get a grade with strengths,
        misconceptions and concrete next steps, then finish to grow your skill profile.
      </p>
      {error && <Notice tone="danger" role="alert">{error}</Notice>}
      <div className="pr-card">
        <Field label="Skill to be interviewed on">
          <Input
            value={skill}
            onChange={(e) => setSkill(e.target.value)}
            list="interview-skills"
            aria-label="Skill to practise"
            placeholder="e.g. Machine Learning Foundations"
          />
        </Field>
        <datalist id="interview-skills">
          {SKILL_SUGGESTIONS.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        <div className="pr-card-head">
          <span className="pr-small" id="interview-level">Difficulty level</span>
        </div>
        <div className="pr-diff" role="group" aria-labelledby="interview-level">
          {LEVELS.map((l) => (
            <button key={l} type="button" className="pr-diff-chip" aria-pressed={level === l} onClick={() => setLevel(l)}>
              {l[0].toUpperCase() + l.slice(1)}
            </button>
          ))}
        </div>
        <Button variant="primary" onClick={() => void start()} disabled={busy || !skill.trim()}>
          {startMut.isPending ? 'Preparing questions…' : 'Start interview'}
        </Button>
        <p className="pr-hint">Question generation can take up to a minute when AI is on.</p>
      </div>
    </div>
  );
};

export default Interview;
