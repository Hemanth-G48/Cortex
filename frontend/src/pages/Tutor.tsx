import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Header } from '../components/layout/Header';
import { EmptyState } from '../components/shared/EmptyState';
import {
  endpoints,
  type TutorChatResponse,
  type TutorSource,
  type TutorDoubtResponse,
  type TutorSessionItem,
  type TutorTranscriptItem,
} from '../services/api';
import { streamTutorTurn } from '../hooks/useTutorStream';
import { SolveSteps } from '../components/tutor/SolveSteps';
import { confirmDelete } from '../utils/confirm';
import { localIso } from '../utils/localDate';

interface ChatTurn {
  kind: 'chat' | 'solve' | 'doubt';
  message: string;
  step?: string;
  response: TutorChatResponse | TutorDoubtResponse;
  /** Set for turns reopened from a saved transcript: no live budget or provider footer. */
  reopened?: boolean;
}

/** Pair saved user and assistant rows into turns, in order. */
const turnsFromTranscript = (items: TutorTranscriptItem[], sessionId: number): ChatTurn[] => {
  const out: ChatTurn[] = [];
  let pending = '';
  for (const item of items) {
    if (item.role === 'user') {
      pending = item.content;
      continue;
    }
    out.push({
      kind: item.mode === 'solve' ? 'solve' : 'chat',
      message: pending,
      reopened: true,
      response: {
        session_id: sessionId,
        answer: item.content,
        sources: item.sources,
        empty_retrieval: false,
        ai_used: false,
        mode: item.mode,
        steps: item.steps ?? [],
      },
    });
    pending = '';
  }
  return out;
};

// Why a reply is not model-generated (W3-3). ``no_evidence`` is already shown by the empty-notes banner.
const REASON_NOTES: Record<string, string> = {
  retrieval_error: 'Your notes could not be searched, so this reply has no sources.',
  budget: "Today's AI budget is used up, so this is a deterministic answer.",
  provider_unavailable: 'The AI provider is unavailable, so this is a deterministic answer.',
};

// Two sessions can share a title; the start time tells the chips apart (VQA 8).
const sessionChipLabel = (sess: { id: number; title?: string; created_at?: string | null }): string => {
  const base = sess.title ?? `Session ${sess.id}`;
  const started = sess.created_at ? new Date(sess.created_at) : null;
  if (!started || Number.isNaN(started.getTime())) return base;
  const hh = String(started.getHours()).padStart(2, '0');
  const mm = String(started.getMinutes()).padStart(2, '0');
  return `${base} · ${localIso(started)} ${hh}:${mm}`;
};

const SourceChips = ({ sources }: { sources: TutorSource[] }) => {
  if (!sources.length) return null;
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginTop: '0.55rem' }}>
      <span style={{ fontSize: '0.66rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', alignSelf: 'center' }}>
        Sources
      </span>
      {sources.map((s, i) => (
        <span
          key={`${s.chunk_id ?? 'doc'}-${i}`}
          title={s.snippet}
          style={{
            fontSize: '0.68rem',
            color: 'var(--text-secondary)',
            background: 'var(--bg-hover)',
            border: '1px solid var(--border)',
            borderRadius: 999,
            padding: '0.12rem 0.55rem',
            maxWidth: 220,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {s.title || s.source_path || `#${s.chunk_id ?? s.document_id ?? '?'}`}
        </span>
      ))}
    </div>
  );
};

const DoubtPanel = ({ response }: { response: TutorDoubtResponse }) => {
  const blocking = response.blocking_concepts ?? [];
  const followUps = response.follow_ups ?? [];
  return (
    <>
      {blocking.length > 0 && (
        <div style={{ marginTop: '0.7rem' }}>
          <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: '0.35rem' }}>
            ⛔ Likely blocking concepts
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            {blocking.map((b, i) => (
              <div
                key={i}
                style={{
                  fontSize: '0.78rem',
                  background: 'rgba(245,158,11,0.08)',
                  border: '1px solid rgba(245,158,11,0.25)',
                  borderRadius: 8,
                  padding: '0.45rem 0.65rem',
                }}
              >
                <strong style={{ color: '#f59e0b' }}>{b.concept}</strong>
                {b.topic_name && (
                  <span style={{ color: 'var(--text-muted)', marginLeft: '0.4rem' }}>· {b.topic_name}</span>
                )}
                {b.definition && (
                  <div style={{ color: 'var(--text-secondary)', marginTop: '0.2rem', fontSize: '0.72rem' }}>{b.definition}</div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
      {followUps.length > 0 && (
        <div style={{ marginTop: '0.7rem' }}>
          <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: '0.35rem' }}>
            Suggested next steps
          </div>
          <ul style={{ margin: 0, paddingLeft: '1.1rem', fontSize: '0.76rem', color: 'var(--text-secondary)', display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
            {followUps.map((f, i) => (
              <li key={i}>{f}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
};

export const Tutor = () => {
  const [mode, setMode] = useState<'chat' | 'solve' | 'hint' | 'check' | 'doubt'>('chat');
  // W5-3: "Ask Tutor about this note" opens the Tutor limited to one document.
  const location = useLocation();
  const [scopeDocId, setScopeDocId] = useState<number | null>(
    () => (location.state as { documentId?: number } | null)?.documentId ?? null,
  );
  const [scopeTitle, setScopeTitle] = useState<string | null>(
    () => (location.state as { documentTitle?: string } | null)?.documentTitle ?? null,
  );
  const [message, setMessage] = useState('');
  const [step, setStep] = useState('');
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [sessionId, setSessionId] = useState<number | null>(null);
  const [sessionCount, setSessionCount] = useState(0);
  const [sessions, setSessions] = useState<TutorSessionItem[]>([]);
  // GAP-08: the answer text while it streams, before the final reply replaces it.
  const [streamText, setStreamText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // F1: saving the open session to the Learning Journal; the note reports the last save.
  const [journalBusy, setJournalBusy] = useState(false);
  const [journalNote, setJournalNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Defect #64 fix: show the daily AI budget meter.
  const [budget, setBudget] = useState<{ today: number; limit: number; remaining: number } | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  // Phase 8 (Idea 74, phrase 37): "you studied X" chips from user_memory.
  const [known, setKnown] = useState<{ concept: string; strength: number }[]>([]);

  // Title from the first retrieved source that belongs to the scoped note.
  const scopeSourceTitle =
    scopeDocId === null ? null : turns.flatMap((t) => t.response.sources).find((s) => s.document_id === scopeDocId && s.title)?.title ?? null;
  const scopeDisplayTitle = scopeTitle ?? scopeSourceTitle;

  // Default applied by the orchestrator, owner not yet decided (plan LRN-2b, owner question 2):
  // with no title from the route, one KB document request names the scoped note.
  useEffect(() => {
    if (scopeDocId === null || scopeTitle !== null) return;
    let alive = true;
    endpoints.kb.documents
      .get(scopeDocId)
      .then((doc) => {
        if (alive && doc?.title) setScopeTitle(doc.title);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [scopeDocId, scopeTitle]);

  const loadSessions = useCallback(async () => {
    try {
      const res = await endpoints.kb.tutor.sessions();
      setSessions(res.items ?? []);
      setSessionCount(res.items?.length ?? 0);
    } catch {
      /* sidebar count is non-critical */
    }
  }, []);

  useEffect(() => {
    void loadSessions();
    endpoints.kb.memory
      .get(8)
      .then((r) => setKnown(r.items.filter((m) => m.strength > 0)))
      .catch(() => setKnown([]));
    // Defect #64 fix: daily AI budget meter.
    endpoints.ai.budget().then(setBudget).catch(() => setBudget(null));
  }, [loadSessions]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ behavior: 'smooth' });
  }, [turns]);

  const submit = async () => {
    const text = message.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (mode !== 'doubt') {
        // W1-5 / H6: send the exact user text — the backend performs its own
        // vault retrieval and stores the real message in session history.
        // GAP-08: the reply streams in; the final reply replaces the streamed text.
        // W4-1: hint and check are chat turns with a different teaching instruction.
        setStreamText('');
        const res = await streamTutorTurn(
          { message: text, session_id: sessionId, mode, ...(scopeDocId !== null ? { document_id: scopeDocId } : {}) },
          { onToken: (piece) => setStreamText((prev) => (prev ?? '') + piece) },
        );
        setSessionId(res.session_id);
        setTurns((t) => [...t, { kind: mode === 'solve' ? 'solve' : 'chat', message: text, response: res }]);
      } else {
        // W1-7 / H8: doubt continues the same tutor session.
        const res = await endpoints.kb.tutor.doubt({
          question: text,
          step_where_stuck: step.trim() || null,
          session_id: sessionId,
        });
        setSessionId(res.session_id);
        setTurns((t) => [...t, { kind: 'doubt', message: text, step: step.trim(), response: res }]);
      }
      setMessage('');
      setStep('');
      void loadSessions();
    } catch (e) {
      const msg = (e as Error).message;
      if (msg.startsWith('API 404')) {
        // H8: the backend rejects an unknown or foreign session id with 404.
        // Forget it so the next send starts a new session; the text stays in the box.
        setSessionId(null);
        setError('That tutor session is no longer available. Send your message again to start a new one.');
      } else {
        setError(msg);
      }
    } finally {
      setStreamText(null);
      setBusy(false);
    }
  };

  // GAP-08: reopen a saved session. Its turns come from the server, not from this page's memory.
  const openSession = async (id: number) => {
    setError(null);
    setJournalNote(null);
    try {
      const res = await endpoints.kb.tutor.transcript(id);
      setSessionId(id);
      setTurns(turnsFromTranscript(res.items, id));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // VQA defect 6: clear the open session. Cancelling the confirm does nothing.
  const deleteSession = async () => {
    if (sessionId === null || !confirmDelete('this Tutor session')) return;
    setError(null);
    try {
      await endpoints.kb.tutor.delete(sessionId);
      setSessionId(null);
      setTurns([]);
      await loadSessions();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // F1: one Learning Journal entry per session; the server refreshes it on a repeat save.
  const saveToJournal = async () => {
    if (sessionId === null) return;
    setError(null);
    setJournalNote(null);
    setJournalBusy(true);
    try {
      const res = await endpoints.kb.tutor.saveToJournal(sessionId);
      setJournalNote(res.created ? 'Saved to your Learning Journal.' : 'Updated your Learning Journal entry for this session.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setJournalBusy(false);
    }
  };

  return (
    <div className="page-section">
      <Header title="AI Tutor" />
      <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginBottom: '1rem' }}>
        RAG-grounded answers over your vault — every reply cites the notes it was built from.
        {sessionCount > 0 && ` ${sessionCount} past session${sessionCount === 1 ? '' : 's'}.`}
      </p>

      {/* Phase 8 (Idea 74): known-context chips — the tutor can reference
          these as prior knowledge (Rule A: nothing else is ever implied). */}
      {known.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', alignItems: 'center', marginBottom: '1rem' }}>
          <span style={{ fontSize: '0.66rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            You've studied
          </span>
          {known.map((k) => (
            <span
              key={k.concept}
              title={`strength ${Math.round(k.strength * 100)}%`}
              style={{
                fontSize: '0.68rem',
                color: 'var(--success, #10b981)',
                background: 'rgba(16,185,129,0.1)',
                border: '1px solid rgba(16,185,129,0.25)',
                borderRadius: 999,
                padding: '0.12rem 0.55rem',
              }}
            >
              {k.concept}
            </span>
          ))}
        </div>
      )}

      {scopeDocId !== null && (
        <div
          role="status"
          style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', fontSize: '0.78rem', color: 'var(--text-secondary)', marginBottom: '0.6rem' }}
        >
          📄 Answering from one note only
          {scopeDisplayTitle ? `: ${scopeDisplayTitle}` : ''}
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setScopeDocId(null)}>
            Use all notes
          </button>
        </div>
      )}

      {/* Mode toggle */}
      <div style={{ display: 'inline-flex', borderRadius: 10, overflow: 'hidden', border: '1px solid var(--border)', marginBottom: '1rem' }}>
        {(['chat', 'solve', 'hint', 'check', 'doubt'] as const).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={mode === m}
            onClick={() => setMode(m)}
            style={{
              padding: '0.45rem 1rem',
              fontSize: '0.8rem',
              border: 'none',
              cursor: 'pointer',
              background: mode === m ? 'var(--accent)' : 'transparent',
              color: mode === m ? 'var(--on-accent)' : 'var(--text-secondary)',
            }}
          >
            {m === 'chat'
              ? '💬 Ask anything'
              : m === 'solve'
                ? '🧭 Solve step by step'
                : m === 'hint'
                  ? '🪜 Hint first'
                  : m === 'check'
                    ? '✅ Check my understanding'
                    : '🧩 I’m stuck'}
          </button>
        ))}
      </div>

      {sessions.length > 0 && (
        <div aria-label="Past sessions" style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', alignItems: 'center', marginBottom: '0.9rem' }}>
          <span style={{ fontSize: '0.66rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Past sessions</span>
          {sessions.slice(0, 8).map((sess) => (
            <button
              key={sess.id}
              type="button"
              className="btn btn-ghost btn-sm"
              aria-current={sessionId === sess.id ? 'true' : undefined}
              onClick={() => void openSession(sess.id)}
              title={`${sess.message_count ?? 0} messages`}
            >
              {sessionChipLabel(sess)}
            </button>
          ))}
        </div>
      )}

      {sessionId !== null && (
        <div style={{ marginBottom: '0.9rem' }}>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => void saveToJournal()} disabled={busy || journalBusy}>
            {journalBusy ? 'Saving…' : 'Save to journal'}
          </button>
          {journalNote && (
            <span role="status" style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginLeft: '0.6rem' }}>
              {journalNote}
            </span>
          )}{' '}
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => void deleteSession()} disabled={busy}>
            Delete this session
          </button>
        </div>
      )}

      {error && (
        <div role="alert" style={{ padding: '0.6rem 1rem', borderRadius: 8, marginBottom: '0.75rem', background: '#ef444422', color: '#f87171', fontSize: '0.85rem' }}>
          {error}
        </div>
      )}

      {/* Chat transcript */}
      <div className="card" style={{ padding: '1rem', marginBottom: '1rem', minHeight: 260, maxHeight: 520, overflowY: 'auto' }}>
        {turns.length === 0 && streamText === null ? (
          <EmptyState
            icon={mode === 'chat' ? '💬' : '🧩'}
            title={mode === 'doubt' ? 'Describe where you’re stuck' : mode === 'solve' ? 'Work a problem step by step' : 'Ask your AI tutor'}
            message={
              mode === 'doubt'
                ? 'Tell us the question and the step where you got stuck — we’ll find the missing prerequisites.'
                : mode === 'solve'
                  ? 'Describe the problem. The tutor plans the steps, works through them from your notes, and shows each one.'
                  : 'Ask about any concept in your vault — answers cite the source notes.'
            }
          />
        ) : (
          <div aria-live="polite" style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
            {turns.map((t, i) => (
              <div key={i}>
                <div
                  style={{
                    alignSelf: 'flex-end',
                    background: 'var(--accent-muted)',
                    color: 'var(--text-primary)',
                    borderRadius: '14px 14px 4px 14px',
                    padding: '0.5rem 0.8rem',
                    fontSize: '0.82rem',
                    maxWidth: '85%',
                    marginLeft: 'auto',
                  }}
                >
                  {t.message}
                  {t.step && (
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: '0.15rem' }}>
                      stuck at: {t.step}
                    </div>
                  )}
                </div>
                <div
                  style={{
                    background: 'var(--bg-hover)',
                    border: '1px solid var(--border)',
                    borderRadius: '14px 14px 14px 4px',
                    padding: '0.6rem 0.85rem',
                    fontSize: '0.82rem',
                    lineHeight: 1.5,
                    color: 'var(--text-primary)',
                    marginTop: '0.4rem',
                  }}
                >
                  <div style={{ whiteSpace: 'pre-wrap' }}>{t.response.answer}</div>
                  {t.kind === 'solve' && 'steps' in t.response && t.response.steps && (
                    <SolveSteps steps={t.response.steps} />
                  )}
                  {t.response.empty_retrieval && (
                    <div style={{ fontSize: '0.68rem', color: '#f59e0b', marginTop: '0.4rem' }}>
                      ⚠ No matching notes in your vault — this answer isn’t grounded. Add notes on this topic to improve it.
                    </div>
                  )}
                  {t.response.reason && REASON_NOTES[t.response.reason] && (
                    <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', marginTop: '0.4rem' }}>
                      {REASON_NOTES[t.response.reason]}
                    </div>
                  )}
                  {/* P8-06: evidence labels and the honest "not available" states (never invented). */}
                  {(t.response.evidence?.length ?? 0) > 0 && (
                    <div data-testid="tutor-evidence" style={{ fontSize: '0.68rem', color: 'var(--text-secondary)', marginTop: '0.4rem' }}>
                      Evidence:{' '}
                      {t.response.evidence?.map((ev, i) => (
                        <span key={`${ev.source}-${i}`} style={{ marginRight: '0.5rem' }}>
                          {ev.label}{ev.freshness && ev.freshness !== 'fresh' ? ` (${ev.freshness})` : ''}
                        </span>
                      ))}
                    </div>
                  )}
                  {(t.response.unavailable?.length ?? 0) > 0 && (
                    <div data-testid="tutor-unavailable" style={{ fontSize: '0.68rem', color: 'var(--text-muted)', marginTop: '0.3rem' }}>
                      Not available: {t.response.unavailable?.join(', ')}
                    </div>
                  )}
                  {t.response.fallback_reason && (
                    <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', marginTop: '0.3rem' }}>
                      Deterministic answer: {t.response.fallback_reason}
                    </div>
                  )}
                  {t.kind === 'doubt' && <DoubtPanel response={t.response as TutorDoubtResponse} />}
                  <SourceChips sources={t.response.sources} />
                  {t.reopened ? (
                    <div style={{ fontSize: '0.62rem', color: 'var(--text-muted)', marginTop: '0.45rem' }}>📜 saved reply</div>
                  ) : t.response.ai_used ? (
                    <div style={{ fontSize: '0.62rem', color: 'var(--text-muted)', marginTop: '0.45rem' }}>✨ generated by AI</div>
                  ) : (
                    <div style={{ fontSize: '0.62rem', color: 'var(--text-muted)', marginTop: '0.45rem' }}>⚙️ offline deterministic mode</div>
                  )}
                </div>
              </div>
            ))}
            {streamText !== null && (
              <div
                aria-live="polite"
                style={{
                  background: 'var(--bg-hover)',
                  border: '1px solid var(--border)',
                  borderRadius: '14px 14px 14px 4px',
                  padding: '0.6rem 0.85rem',
                  fontSize: '0.82rem',
                  lineHeight: 1.5,
                  color: 'var(--text-primary)',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {streamText || 'Thinking…'}
              </div>
            )}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Input area */}
      <div className="card" style={{ padding: '0.9rem' }}>
        {mode === 'doubt' && (
          <input
            value={step}
            onChange={(e) => setStep(e.target.value)}
            placeholder="Optional: the exact step where you got stuck…"
            style={{ width: '100%', marginBottom: '0.5rem' }}
          />
        )}
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void submit();
              }
            }}
            aria-label="Tutor question"
            placeholder={mode === 'doubt' ? 'e.g. Why does maximum likelihood estimation fail on small samples?' : mode === 'solve' ? 'e.g. Find the gradient of the squared loss for linear regression…' : 'e.g. Explain linear regression and how gradient descent fits it…'}
            rows={2}
            style={{ flex: 1, resize: 'vertical', fontSize: '0.85rem' }}
          />
          <button type="button" className="btn btn-primary" onClick={() => void submit()} disabled={busy || !message.trim()} style={{ alignSelf: 'flex-end' }}>
            {busy ? 'Thinking…' : 'Send'}
          </button>
        </div>
        <div style={{ fontSize: '0.65rem', color: 'var(--text-muted)', marginTop: '0.4rem', display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
          <span>Enter to send · Shift+Enter for a new line</span>
          {budget && (
            <span title="Provider-backed AI calls today (local fallback is free)">
              ⚡ Budget: {budget.remaining}/{budget.limit} left today
            </span>
          )}
        </div>
      </div>
    </div>
  );
};

export default Tutor;
