import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Header } from '../components/layout/Header';
import { Quiz as QuizRunner } from '../components/quiz/Quiz';
import { endpoints } from '../services/api';
import type { KbDocument, Quiz as QuizModel, QuizHistoryItem } from '../services/api';

const DemoNotice = () => (
  <div
    role="status"
    style={{
      display: 'flex',
      gap: '0.5rem',
      alignItems: 'flex-start',
      background: 'var(--warning-muted)',
      border: '1px solid var(--warning)',
      borderRadius: 12,
      padding: '0.75rem 1rem',
      marginBottom: '1rem',
      fontSize: '0.75rem',
      color: 'var(--warning)',
      lineHeight: 1.5,
    }}
  >
    <span>⚠️</span>
    <span>
      Demo quiz — AI was unavailable, so these are template questions and are not grounded in your note.
    </span>
  </div>
);

export const Quiz = () => {
  const [phase, setPhase] = useState<'setup' | 'quiz'>('setup');
  const [quiz, setQuiz] = useState<QuizModel | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [documents, setDocuments] = useState<KbDocument[]>([]);
  const [documentsLoading, setDocumentsLoading] = useState(true);
  const [selectedDocument, setSelectedDocument] = useState('');
  // GAP-07: the note a generated quiz came from, shown above the questions.
  const [sourceDoc, setSourceDoc] = useState<KbDocument | null>(null);
  const [history, setHistory] = useState<QuizHistoryItem[]>([]);
  const [aiMode, setAiMode] = useState('Offline');
  const [searchParams, setSearchParams] = useSearchParams();
  const quizIdParam = searchParams.get('id');
  const [quizLoadError, setQuizLoadError] = useState<string | null>(null);

  useEffect(() => {
    endpoints.kb.documents
      .list({ page_size: 50 })
      .then((r) => {
        setDocuments((r.items ?? []).filter((d) => d.status !== 'deleted'));
      })
      .catch(() => setDocuments([]))
      .finally(() => setDocumentsLoading(false));
    endpoints.ai
      .health()
      .then((h) => setAiMode(h.available && h.model ? `AI · ${h.model}` : 'Offline'))
      .catch(() => setAiMode('Offline'));
    endpoints.quizzes.history().then((r) => setHistory(r)).catch(() => {});
  }, []);

  const reloadHistory = () => {
    endpoints.quizzes.history().then((r) => setHistory(r)).catch(() => {});
  };

  // Reading quiz: with ?id= present (e.g. "Generate quiz" on a note), load
  // that saved quiz and run it.
  useEffect(() => {
    if (!quizIdParam) return;
    let cancelled = false;
    setQuizLoadError(null);
    setQuiz(null);
    endpoints.quizzes
      .get(Number(quizIdParam))
      .then((q) => {
        if (!cancelled) setQuiz(q);
      })
      .catch((e: unknown) => {
        if (!cancelled) setQuizLoadError(e instanceof Error ? e.message : 'Could not load this quiz.');
      });
    return () => {
      cancelled = true;
    };
  }, [quizIdParam]);

  const startQuiz = async () => {
    if (!selectedDocument) {
      setError('Choose a note or document from your Second Brain to generate a quiz.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const created = await endpoints.kb.quizzes.generate(Number(selectedDocument), 10, 'medium');
      const full = await endpoints.quizzes.get(created.id);
      setQuiz(full);
      setPhase('quiz');
      // Provenance is best-effort and never blocks the quiz: fetched after it shows.
      // The Promise wrapper turns a synchronous throw into a rejection that .catch handles.
      Promise.resolve()
        .then(() => endpoints.kb.quizzes.sourceDocument(created.id))
        .then(setSourceDoc)
        .catch(() => setSourceDoc(null));
    } catch (e) {
      setQuiz(null);
      setError(e instanceof Error ? e.message : 'Could not generate a quiz from this note.');
    } finally {
      setLoading(false);
    }
  };

  const submitAttempt = async (answers: (number | null)[]) => {
    if (!quiz) return null;
    const result = await endpoints.quizzes.attempt(quiz.id, answers);
    reloadHistory();
    return result;
  };

  const quit = () => {
    // Reading-quiz exit: back to the plain quiz page (query cleared).
    if (quizIdParam) {
      setSearchParams({}, { replace: true });
      setQuizLoadError(null);
    }
    setQuiz(null);
    setPhase('setup');
    setError(null);
    reloadHistory();
  };

  // ── Reading quiz loaded by ?id ──
  if (quizIdParam) {
    return (
      <div className="fade-in" style={{ maxWidth: 560, margin: '0 auto' }}>
        <Header title="Quiz" />
        {quiz ? (
          <>
            {quiz.generation_source === 'demo' && <DemoNotice />}
            <QuizRunner quiz={quiz} onSubmit={submitAttempt} onExit={quit} />
          </>
        ) : quizLoadError ? (
          <div className="card empty-state">
            <div className="empty-icon">❓</div>
            <div className="empty-title">Could not load this quiz</div>
            <div className="empty-message">{quizLoadError}</div>
            <div className="empty-action">
              <button type="button" className="btn btn-primary" onClick={quit}>Back</button>
            </div>
          </div>
        ) : (
          <div className="card" style={{ textAlign: 'center', padding: '2rem' }}>
            Loading quiz…
          </div>
        )}
      </div>
    );
  }

  // ── Quiz phase ──
  if (phase === 'quiz' && quiz) {
    return (
      <div className="fade-in" style={{ maxWidth: 560, margin: '0 auto' }}>
        <Header title="Quiz" />
        {quiz.generation_source === 'demo' && <DemoNotice />}
        {sourceDoc && (
          <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', margin: '0 0 0.6rem' }}>
            From note: <strong>{sourceDoc.title || `Document #${sourceDoc.id}`}</strong>
          </p>
        )}
        <QuizRunner quiz={quiz} onSubmit={submitAttempt} onExit={quit} />
      </div>
    );
  }

  // ── Setup phase ──
  return (
    <div className="fade-in" style={{ maxWidth: 560, margin: '0 auto' }}>
      <Header title="Quiz" />
      <div className="card" style={{ padding: '1.75rem' }}>
        <h2 className="widget-title" style={{ marginBottom: '0.5rem' }}>🧠 Quiz Generator</h2>
        <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '1.25rem' }}>
          Test yourself with questions grounded in one of your Second Brain notes or documents.
        </p>
        {aiMode === 'Offline' && (
          <div
            style={{
              display: 'flex',
              gap: '0.5rem',
              alignItems: 'flex-start',
              background: 'var(--warning-muted)',
              border: '1px solid var(--warning)',
              borderRadius: 12,
              padding: '0.75rem 1rem',
              marginBottom: '1.25rem',
              fontSize: '0.75rem',
              color: 'var(--warning)',
              lineHeight: 1.5,
            }}
          >
            <span>⚠️</span> AI is offline — a labelled demo quiz will be generated.
          </div>
        )}
        {error && (
          <div
            role="alert"
            style={{
              padding: '0.6rem 1rem',
              borderRadius: 8,
              marginBottom: '1rem',
              background: '#ef444422',
              color: '#ef4444',
              fontSize: '0.85rem',
            }}
          >
            {error}
          </div>
        )}
        <div style={{ marginBottom: '1.25rem' }}>
          <label
            htmlFor="quiz-document-select"
            style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-secondary)', marginBottom: '0.4rem', fontWeight: 700 }}
          >
            Choose a note or document
          </label>
          {documentsLoading ? (
            <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Loading your notes…</div>
          ) : documents.length === 0 ? (
            <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
              No notes or documents in your Second Brain yet. Add one first to generate a quiz.
            </div>
          ) : (
            <select
              id="quiz-document-select"
              value={selectedDocument}
              onChange={(e) => setSelectedDocument(e.target.value)}
              style={{ width: '100%' }}
            >
              <option value="">— Select a note —</option>
              {documents.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title || d.path_rel || 'Untitled'}
                </option>
              ))}
            </select>
          )}
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => void startQuiz()}
          disabled={loading || documentsLoading}
          style={{ width: '100%', padding: '0.8rem' }}
        >
          {loading ? 'Generating…' : '✨ Start Quiz'}
        </button>
      </div>

      {history.length > 0 && (
        <div className="card" style={{ marginTop: '1rem' }}>
          <h2 className="widget-title" style={{ marginBottom: '0.5rem' }}>📜 Quiz History</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            {history.slice(0, 5).map((h) => (
              <div key={h.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', padding: '0.4rem 0', borderBottom: '1px solid var(--border)' }}>
                <span style={{ color: 'var(--text-secondary)' }}>
                  Attempt #{h.id}{h.created_at ? ` · ${new Date(h.created_at).toLocaleDateString()}` : ''}
                </span>
                {/* A null score means the attempt was never graded; show that, not 0. */}
                <span style={{ fontWeight: 700 }}>{h.score == null ? 'Not scored' : `${h.score}/${h.total_questions ?? '—'}`}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
