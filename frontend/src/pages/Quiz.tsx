import { useCallback, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { PageState } from '../app/PageState';
import { invalidate } from '../data/cache';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Badge, Button, EmptyState, ErrorState, Field, LoadingState, Select, Skeleton } from '../design/ui';
import { Quiz as QuizRunner, type QuizProgress } from '../components/shared/quiz/Quiz';
import { Notice } from '../components/shared/practice/Notice';
import { useSession } from '../components/shared/practice/sessionStore';
import { useLeaveWarning } from '../components/shared/practice/useDrillKeys';
import { inlineError } from '../components/shared/practice/helpers';
import '../components/shared/practice/practice.css';
import { endpoints } from '../services/api';
import type { KbDocument, Quiz as QuizModel, QuizHistoryItem } from '../services/api';

/** A generated quiz being taken. Kept in the session store so a hub tab change does not lose the questions or the answers. */
interface Run {
  quiz: QuizModel;
  documentId: number;
  source: KbDocument | null;
  progress?: QuizProgress;
}

const DemoNotice = () => (
  <Notice tone="warning" role="status">
    Demo quiz — AI was unavailable, so these are template questions and are not grounded in your note.
  </Notice>
);

/** Quiz panel: generate a quiz from a Second Brain note, take it, see the history. Header-less hub tab. */
export const Quiz = () => {
  const [params, setParams] = useSearchParams();
  const quizIdParam = params.get('id');
  const [run, setRun] = useSession<Run>('practice-quiz');
  const [selectedDocument, setSelectedDocument] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  useLeaveWarning(run != null);

  const docs = useRequest<KbDocument[]>(['practice', 'quiz-docs'], async () => ((await endpoints.kb.documents.list({ page_size: 50 })).items ?? []).filter((d) => d.status !== 'deleted'));
  // Best-effort: when the health check fails the page simply says AI is offline.
  const health = useRequest(['practice', 'ai-health'], () => endpoints.ai.health(), { retry: false });
  const aiOffline = !(health.data?.available && health.data.model);
  const history = useRequest<QuizHistoryItem[]>(['quizzes', 'history'], () => endpoints.quizzes.history());

  // Reading quiz: with ?id= present (e.g. "Generate quiz" on a note), load that saved quiz and run it.
  const saved = useRequest<QuizModel>(['quizzes', 'one', quizIdParam], () => endpoints.quizzes.get(Number(quizIdParam)), { enabled: !!quizIdParam });

  const generate = useMutation(
    async (documentId: number) => {
      const created = await endpoints.kb.quizzes.generate(documentId, 10, 'medium');
      return endpoints.quizzes.get(created.id);
    },
    { error: "Couldn't generate the quiz" },
  );
  const start = async (documentId = Number(selectedDocument)) => {
    if (!documentId) {
      setError('Choose a note or document from your Second Brain to generate a quiz.');
      return;
    }
    setLoading(true);
    setError(null);
    const r = await generate.mutate(documentId);
    setLoading(false);
    if (!r.ok) { setError(inlineError(r.error)); return; }
    setRun({ quiz: r.data, documentId, source: null });
    // Provenance is best-effort and never blocks the quiz: fetched after it shows.
    // The Promise wrapper turns a synchronous throw into a rejection that .catch handles.
    Promise.resolve()
      .then(() => endpoints.kb.quizzes.sourceDocument(r.data.id))
      .then((source) => setRun((cur) => (cur && cur.quiz.id === r.data.id ? { ...cur, source } : cur)))
      .catch(() => undefined);
  };

  const submitAttempt = async (quiz: QuizModel, answers: (number | null)[]) => {
    const result = await endpoints.quizzes.attempt(quiz.id, answers);
    invalidate(['quizzes', 'history']);
    return result;
  };

  const quit = () => {
    // Reading-quiz exit: back to the plain quiz tab (the id is cleared, the tab stays).
    if (quizIdParam) setParams((p) => { const n = new URLSearchParams(p); n.delete('id'); return n; }, { replace: true });
    setRun(null);
    setError(null);
    history.reload();
  };

  const onProgress = useCallback((progress: QuizProgress) => setRun((cur) => (cur ? { ...cur, progress } : cur)), [setRun]);

  // ── Reading quiz loaded by ?id ──
  if (quizIdParam) {
    return (
      <div className="pr pr-narrow">
        {saved.status === 'ready' && saved.data ? (
          <>
            {saved.data.generation_source === 'demo' && <DemoNotice />}
            <QuizRunner quiz={saved.data} onSubmit={(a) => submitAttempt(saved.data!, a)} onExit={quit} />
          </>
        ) : saved.status === 'error' ? (
          <ErrorState
            title="Could not load this quiz"
            message={saved.error ? (saved.error.method === 'UNKNOWN' ? saved.error.message : saved.error.userMessage) : undefined}
            onRetry={saved.reload}
          />
        ) : (
          <LoadingState label="Loading quiz…" />
        )}
        {saved.status === 'error' && <div><Button onClick={quit}>Back</Button></div>}
      </div>
    );
  }

  // ── Quiz phase ──
  if (run) {
    return (
      <div className="pr pr-narrow">
        {run.quiz.generation_source === 'demo' && <DemoNotice />}
        {run.source && <p className="pr-small">From note: <strong>{run.source.title || `Document #${run.source.id}`}</strong></p>}
        <QuizRunner key={run.quiz.id} quiz={run.quiz} resume={run.progress} onProgress={onProgress} onSubmit={(a) => submitAttempt(run.quiz, a)} onExit={quit} onRetry={() => { const id = run.documentId; setRun(null); void start(id); }} />
      </div>
    );
  }

  // ── Setup phase ──
  const documents = docs.data ?? [];
  return (
    <div className="pr pr-narrow">
      <section className="pr-card">
        <h2 className="pr-card-title">Quiz generator</h2>
        <p className="pr-small">Test yourself with questions grounded in one of your Second Brain notes or documents.</p>
        {aiOffline && health.status !== 'loading' && (
          <Notice tone="warning">AI is offline — a labelled demo quiz will be generated.</Notice>
        )}
        {error && <Notice tone="danger" role="alert">{error}</Notice>}
        {docs.status === 'loading' ? (
          <Skeleton height="2.5rem" />
        ) : docs.status === 'error' ? (
          <ErrorState compact title="Couldn't load your notes" message={docs.error?.userMessage} onRetry={docs.reload} />
        ) : documents.length === 0 ? (
          <EmptyState
            compact
            title="No notes or documents yet"
            description="Add one to your Second Brain first, then generate a quiz from it."
            action={<Link className="ds-btn ds-btn-secondary ds-btn-md" to="/knowledge-base">Open Second Brain</Link>}
          />
        ) : (
          <Field label="Choose a note or document">
            <Select value={selectedDocument} onChange={(e) => setSelectedDocument(e.target.value)}>
              <option value="">Select a note</option>
              {documents.map((d) => <option key={d.id} value={d.id}>{d.title || d.path_rel || 'Untitled'}</option>)}
            </Select>
          </Field>
        )}
        <div>
          <Button variant="primary" onClick={() => void start()} disabled={loading || docs.status === 'loading'}>{loading ? 'Generating…' : 'Start quiz'}</Button>
        </div>
        <p className="pr-hint">Ten medium questions. With an AI model, writing them can take up to a minute.</p>
      </section>

      <section className="pr-card" aria-label="Quiz history">
        <h2 className="pr-card-title">Quiz history</h2>
        <PageState
          request={history}
          what="quiz history"
          skeleton={<Skeleton height="2.5rem" />}
          empty={{ title: 'No quiz attempts yet', description: 'Your scores will show here after your first quiz.' }}
        >
          {(items) => (
            <ul className="pr-list">
              {items.slice(0, 5).map((h) => (
                <li key={h.id} className="pr-row">
                  <span className="pr-small pr-grow">
                    Attempt #{h.id}{h.created_at ? ` · ${new Date(h.created_at).toLocaleDateString()}` : ''}
                  </span>
                  {/* A null score means the attempt was never graded; show that, not 0. */}
                  {h.score == null ? <Badge>Not scored</Badge> : <span className="pr-small ds-tabular"><strong>{h.score}/{h.total_questions ?? '—'}</strong></span>}
                </li>
              ))}
            </ul>
          )}
        </PageState>
      </section>
    </div>
  );
};

export default Quiz;
