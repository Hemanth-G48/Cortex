import { useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useRequest } from '../data/useRequest';
import { useMutation } from '../data/useMutation';
import { invalidate } from '../data/cache';
import { Badge, Button, EmptyState, ErrorState, Field, Input, SectionHeader, Skeleton, Textarea, useConfirm, useToast } from '../design/ui';
import { Plus, Search, Trash2 } from '../design/icons';
import { endpoints, type TutorSessionItem } from '../services/api';
import { streamTutorTurn } from '../hooks/useTutorStream';
import { TutorTurn } from '../components/tutor/TutorTurn';
import { useStickToBottom } from '../components/tutor/useStickToBottom';
import { MODES, errorSentence, isSessionGone, sessionChipLabel, turnsFromTranscript, type ChatTurn, type TutorMode } from '../components/tutor/tutorHelpers';
import '../components/tutor/tutor.css';

const SESSIONS_KEY = ['tutor', 'sessions'] as const;
const VISIBLE_SESSIONS = 8;

/** The AI Tutor panel (header-less: the hub's Page renders the h1). */
export const Tutor = () => {
  const [mode, setMode] = useState<TutorMode>('chat');
  // W5-3: "Ask Tutor about this note" opens the Tutor limited to one document.
  const location = useLocation();
  const [scopeDocId, setScopeDocId] = useState<number | null>(() => (location.state as { documentId?: number } | null)?.documentId ?? null);
  const routeTitle = (location.state as { documentTitle?: string } | null)?.documentTitle ?? null;
  const [message, setMessage] = useState('');
  const [step, setStep] = useState('');
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [sessionId, setSessionId] = useState<number | null>(null);
  // The turn being answered: shown at once, so the thread reads as a conversation while the reply streams.
  const [pending, setPending] = useState<{ message: string; step: string } | null>(null);
  // GAP-08: the answer text while it streams, before the final reply replaces it.
  const [streamText, setStreamText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ title: string; text: string } | null>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const confirm = useConfirm();
  const { toast } = useToast();

  const sessions = useRequest(SESSIONS_KEY, () => endpoints.kb.tutor.sessions());
  // Phase 8 (Idea 74, phrase 37): "you studied X" chips from user_memory.
  const known = useRequest(['tutor', 'memory'], () => endpoints.kb.memory.get(8).then((r) => r.items.filter((m) => m.strength > 0)));
  // Defect #64 fix: show the daily AI budget meter.
  const budget = useRequest(['tutor', 'budget'], () => endpoints.ai.budget());
  // Default applied by the orchestrator, owner not yet decided (plan LRN-2b, owner question 2):
  // with no title from the route, one KB document request names the scoped note.
  const scopeDoc = useRequest(['kb', 'document', scopeDocId], () => endpoints.kb.documents.get(scopeDocId as number), {
    enabled: scopeDocId !== null && routeTitle === null,
  });

  // Title from the first retrieved source that belongs to the scoped note.
  const scopeSourceTitle = scopeDocId === null ? null : turns.flatMap((t) => t.response.sources).find((s) => s.document_id === scopeDocId && s.title)?.title ?? null;
  const scopeTitle = routeTitle ?? scopeDoc.data?.title ?? scopeSourceTitle;

  const { onScroll, follow } = useStickToBottom(threadRef, [turns, pending, streamText]);
  const current = MODES.find((m) => m.id === mode) ?? MODES[0];
  const sessionList = sessions.data?.items ?? [];

  const submit = async () => {
    const text = message.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    setPending({ message: text, step: mode === 'doubt' ? step.trim() : '' });
    follow();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      if (mode !== 'doubt') {
        // W1-5 / H6: send the exact user text — the backend performs its own
        // vault retrieval and stores the real message in session history.
        // GAP-08: the reply streams in; the final reply replaces the streamed text.
        // W4-1: hint and check are chat turns with a different teaching instruction.
        setStreamText('');
        const res = await streamTutorTurn(
          { message: text, session_id: sessionId, mode, ...(scopeDocId !== null ? { document_id: scopeDocId } : {}) },
          { onToken: (piece) => setStreamText((prev) => (prev ?? '') + piece), signal: controller.signal },
        );
        setSessionId(res.session_id);
        setTurns((t) => [...t, { kind: mode === 'solve' ? 'solve' : 'chat', message: text, response: res }]);
      } else {
        // W1-7 / H8: doubt continues the same tutor session.
        const res = await endpoints.kb.tutor.doubt({ question: text, step_where_stuck: step.trim() || null, session_id: sessionId });
        setSessionId(res.session_id);
        setTurns((t) => [...t, { kind: 'doubt', message: text, step: step.trim(), response: res }]);
      }
      setMessage('');
      setStep('');
      invalidate(SESSIONS_KEY);
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        toast('Stopped before the reply finished. Your question is still in the box.', 'info');
      } else if (isSessionGone(e)) {
        // H8: the backend rejects an unknown or foreign session id with 404.
        // Forget it so the next send starts a new session; the text stays in the box.
        setSessionId(null);
        setError({ title: 'That session is gone', text: 'That tutor session is no longer available. Send your message again to start a new one.' });
      } else {
        setError({ title: "The tutor couldn't answer", text: errorSentence(e) });
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setStreamText(null);
      setPending(null);
      setBusy(false);
    }
  };

  // GAP-08: reopen a saved session. Its turns come from the server, not from this page's memory.
  const openSession = useMutation((id: number) => endpoints.kb.tutor.transcript(id).then((res) => ({ id, res })), { error: "Couldn't open that session" });
  const onOpenSession = async (id: number) => {
    setError(null);
    const r = await openSession.mutate(id);
    if (!r.ok) return;
    setSessionId(id);
    setTurns(turnsFromTranscript(r.data.res.items, id));
  };

  const startNew = () => {
    setSessionId(null);
    setTurns([]);
    setError(null);
    composerRef.current?.focus();
  };

  // VQA defect 6: clear the open session. There is no restore endpoint, so no Undo is offered: the dialog says so.
  const removeSession = useMutation((id: number) => endpoints.kb.tutor.delete(id), {
    invalidate: [[...SESSIONS_KEY]],
    success: 'Session deleted.',
    error: "Couldn't delete the session",
  });
  const onDelete = async () => {
    if (sessionId === null) return;
    const ok = await confirm({ title: 'Delete this session?', message: 'The conversation is removed for good. This cannot be undone.', confirmLabel: 'Delete', tone: 'danger' });
    if (!ok) return;
    const r = await removeSession.mutate(sessionId);
    if (!r.ok) return;
    setSessionId(null);
    setTurns([]);
  };

  // F1: one Learning Journal entry per session; the server refreshes it on a repeat save.
  const saveToJournal = useMutation((id: number) => endpoints.kb.tutor.saveToJournal(id), {
    success: (r) => (r.created ? 'Saved to your Learning Journal.' : 'Updated your Learning Journal entry for this session.'),
    error: "Couldn't save to the Learning Journal",
  });

  const openTitle = sessionList.find((s) => s.id === sessionId);
  const sessionLabel = sessionId === null ? 'New conversation' : openTitle?.title ?? `Session ${sessionId}`;
  const showEmpty = turns.length === 0 && pending === null;

  return (
    <div className="tut">
      <p className="tut-intro">
        Answers grounded in your own notes: every reply cites the notes it was built from.
        {sessionList.length > 0 && ` ${sessionList.length} past session${sessionList.length === 1 ? '' : 's'}.`}
      </p>

      {scopeDocId !== null && (
        <div role="status" className="tut-scope">
          <span>Answering from one note only{scopeTitle ? `: ${scopeTitle}` : ''}</span>
          <Button size="sm" onClick={() => setScopeDocId(null)}>Use all notes</Button>
        </div>
      )}

      <div className="tut-layout">
        <section className="tut-card" aria-label="Conversation">
          <div className="tut-card-head">
            <h2 className="tut-card-title">{sessionLabel}</h2>
            {sessionId !== null && (
              <div className="tut-card-actions">
                <Button size="sm" onClick={() => void saveToJournal.mutate(sessionId)} disabled={busy || saveToJournal.isPending} loading={saveToJournal.isPending}>
                  {saveToJournal.isPending ? 'Saving…' : 'Save to journal'}
                </Button>
                <Button size="sm" variant="ghost" leadingIcon={<Trash2 size={14} />} onClick={() => void onDelete()} disabled={busy || removeSession.isPending}>
                  Delete this session
                </Button>
              </div>
            )}
          </div>

          <div ref={threadRef} onScroll={onScroll} className="tut-thread" aria-live="polite" aria-busy={busy || openSession.isPending}>
            {showEmpty ? (
              <EmptyState
                className="tut-thread-empty"
                compact
                icon={<Search size={20} />}
                title={mode === 'doubt' ? 'Describe where you’re stuck' : mode === 'solve' ? 'Work a problem step by step' : 'Ask your AI tutor'}
                description={current.hint}
                action={<Button onClick={() => { setMessage(current.placeholder.replace(/^e\.g\. /, '')); composerRef.current?.focus(); }}>Try an example</Button>}
              />
            ) : (
              <>
                {turns.map((t, i) => <TutorTurn key={i} turn={t} />)}
                {pending && (
                  <div className="tut-turn">
                    <div className="tut-msg is-user">
                      <span className="ds-sr-only">You: </span>
                      {pending.message}
                      {pending.step && <div className="tut-muted">Stuck at: {pending.step}</div>}
                    </div>
                    {streamText !== null && (
                      <div className="tut-msg is-ai tut-streaming">
                        <span className="ds-sr-only">Tutor: </span>
                        {streamText || 'Thinking…'}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {error && (
            <div className="tut-error">
              <ErrorState compact title={error.title} message={error.text} onRetry={() => void submit()} />
            </div>
          )}

          <div className="tut-composer">
            <div role="group" aria-label="Tutor mode" className="tut-modes">
              {MODES.map((m) => (
                <Button key={m.id} size="sm" className="tut-mode" aria-pressed={mode === m.id} onClick={() => setMode(m.id)}>
                  {m.label}
                </Button>
              ))}
            </div>
            <p className="tut-muted tut-mode-hint">{current.hint}</p>
            {mode === 'doubt' && (
              <Field label="Where you got stuck (optional)" hideLabel>
                <Input value={step} onChange={(e) => setStep(e.target.value)} placeholder="Optional: the exact step where you got stuck…" />
              </Field>
            )}
            <div className="tut-compose-row">
              <Field label="Tutor question" hideLabel>
                <Textarea
                  ref={composerRef}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void submit();
                    }
                  }}
                  placeholder={current.placeholder}
                  rows={2}
                />
              </Field>
              {busy && streamText !== null && <Button onClick={() => abortRef.current?.abort()}>Stop</Button>}
              <Button variant="primary" onClick={() => void submit()} disabled={busy || !message.trim()}>
                {busy ? 'Thinking…' : 'Send'}
              </Button>
            </div>
            <div className="tut-footer tut-muted">
              <span>Enter to send · Shift+Enter for a new line</span>
            </div>
          </div>
        </section>

        <div className="tut-rail">
          <section className="tut-panel" aria-label="Past sessions">
            <div className="tut-panel-head">
              <SectionHeader level={3} title="Past sessions" />
              <Button size="sm" leadingIcon={<Plus size={14} />} onClick={startNew} disabled={busy}>New session</Button>
            </div>
            {sessions.status === 'loading' ? (
              <div aria-busy="true"><Skeleton height="2rem" /><Skeleton height="2rem" /></div>
            ) : sessions.status === 'error' ? (
              <ErrorState compact title="Couldn't load sessions" message={sessions.error?.userMessage} onRetry={sessions.reload} retrying={sessions.isFetching} />
            ) : sessionList.length === 0 ? (
              <p className="tut-muted">No saved sessions yet. Your conversations are saved here as you go.</p>
            ) : (
              <ul className="tut-sessions">
                {sessionList.slice(0, VISIBLE_SESSIONS).map((sess: TutorSessionItem) => (
                  <li key={sess.id}>
                    <button
                      type="button"
                      className="tut-session"
                      aria-current={sessionId === sess.id ? 'true' : undefined}
                      aria-label={sessionChipLabel(sess)}
                      disabled={busy || openSession.isPending}
                      onClick={() => void onOpenSession(sess.id)}
                    >
                      <span className="tut-session-title">{sess.title ?? `Session ${sess.id}`}</span>
                      <span className="tut-session-meta">{sess.message_count ?? 0} messages</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {sessionList.length > VISIBLE_SESSIONS && <p className="tut-muted">Showing the latest {VISIBLE_SESSIONS} of {sessionList.length}.</p>}
          </section>

          {/* Phase 8 (Idea 74): known-context chips — the tutor can reference
              these as prior knowledge (Rule A: nothing else is ever implied). */}
          {known.status === 'ready' && (known.data?.length ?? 0) > 0 && (
            <section className="tut-panel" aria-label="What you have studied">
              <SectionHeader level={3} title="You’ve studied" description="The tutor can build on these." />
              <div className="tut-tags">
                {known.data?.map((k) => (
                  <Badge key={k.concept} tone="neutral" icon={false}>{k.concept} · {Math.round(k.strength * 100)}%</Badge>
                ))}
              </div>
            </section>
          )}

          {budget.status === 'ready' && typeof budget.data?.limit === 'number' && (
            <section className="tut-panel tut-budget" aria-label="AI budget">
              <SectionHeader level={3} title="AI budget today" />
              <progress className="tut-meter" max={budget.data.limit} value={budget.data.remaining} aria-label="AI calls left today" />
              <span className="tut-muted">{budget.data.remaining} of {budget.data.limit} AI calls left. The local fallback is free.</span>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};

export default Tutor;
