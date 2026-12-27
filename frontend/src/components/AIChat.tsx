import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { BASE, api } from '../services/api/core';
import { readSseStream } from '../deeptutor/readSseStream';
import { useSmoothStreamText } from '../deeptutor/useSmoothStreamText';
import { onAIChatToggle } from '../utils/aiChatBus';
import { onAIChatOpen } from './assistant/assistantBus';
import { useStickToBottom } from './tutor/useStickToBottom';
import { Button, Field, IconButton, Textarea } from '../design/ui';
import { Trash2, X } from '../design/icons';
import './assistant/assistant.css';

interface Message {
  role: 'user' | 'ai';
  text: string;
  /** true while the reply is still streaming in (not persisted). */
  streaming?: boolean;
  /** true for the transient error bubble rendered with role="alert". */
  isError?: boolean;
  /** From the stream's `done` frame: false means the built-in answer built from your data, not the AI model. */
  aiUsed?: boolean;
}

export type ChatHistoryTurn = { role: 'user' | 'assistant'; content: string };

const QUICK_PROMPTS = [
  'What are my upcoming deadlines?',
  'Give me a study tip',
  'How are my grades looking?',
  'Help',
];

const WELCOME: Message = {
  role: 'ai',
  text: 'Hi, I can answer questions about your assignments, deadlines, grades and study plans, using your own data.',
};

// Defect #61 fix: chat history survives closing the chat.
const HISTORY_KEY = 'slos-ai-chat-history';

const loadHistory = (): Message[] => {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [WELCOME];
    const parsed = JSON.parse(raw) as Message[];
    if (!Array.isArray(parsed) || parsed.length === 0) return [WELCOME];
    return parsed.map((m) => ({ role: m.role, text: m.text, ...(typeof m.aiUsed === 'boolean' ? { aiUsed: m.aiUsed } : {}) }));
  } catch {
    return [WELCOME];
  }
};

/** Last 6 completed turns (excludes the welcome bubble) as API history rows. */
export function toHistoryTurns(messages: Message[]): ChatHistoryTurn[] {
  return messages
    .filter((m) => !m.streaming && !m.isError && m.text.trim())
    .slice(1) // drop the welcome bubble — it is not a real turn
    .slice(-6)
    .map((m) => ({
      role: m.role === 'user' ? ('user' as const) : ('assistant' as const),
      content: m.text,
    }));
}

/** Renders one message bubble; the streaming bubble is smoothed. */
function MessageBubble({ message, onRetry }: { message: Message; onRetry?: () => void }) {
  const smoothed = useSmoothStreamText(message.text, Boolean(message.streaming));
  const text = message.streaming ? smoothed : message.text;
  const kind = message.isError ? 'is-error' : message.role === 'user' ? 'is-user' : 'is-ai';
  const isReply = message.role === 'ai' && !message.isError && !message.streaming && typeof message.aiUsed === 'boolean';
  return (
    <div className={`asst-msg ${kind}`}>
      <p className="asst-bubble" role={message.isError ? 'alert' : undefined}>
        <span className="ds-sr-only">{message.role === 'user' ? 'You: ' : 'Assistant: '}</span>
        {text}
      </p>
      {message.isError && onRetry && (
        <div className="asst-error-row">
          <Button size="sm" onClick={onRetry}>Retry</Button>
        </div>
      )}
      {isReply && <p className="asst-meta">{message.aiUsed ? 'AI-generated' : 'Built-in answer from your data (no AI model used)'}</p>}
    </div>
  );
}

/**
 * The Assistant: a non-modal docked region (not a dialog: the page behind stays usable). Opens from its
 * button, Ctrl/Cmd+J, the shell's toggle bus or `openAIChat(prompt?)`. Escape closes it when focus is
 * inside and focus returns to its button. The draft survives closing.
 */
export const AIChat = () => {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>(loadHistory);
  const [input, setInput] = useState('');
  const [typing, setTyping] = useState(false);
  const threadRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const fabRef = useRef<HTMLButtonElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    const offToggle = onAIChatToggle(() => setOpen((o) => !o));
    const offOpen = onAIChatOpen((prompt) => {
      setOpen(true);
      if (prompt) setInput(prompt);
    });
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      offToggle();
      offOpen();
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  // Focus follows the panel: into the composer on open, back to the opening button on close.
  useEffect(() => {
    if (open) composerRef.current?.focus();
    else if (wasOpen.current) fabRef.current?.focus();
    wasOpen.current = open;
  }, [open]);

  // A reply still streaming when the page goes away is abandoned.
  useEffect(() => () => abortRef.current?.abort(), []);

  // Persist the conversation (cap at the last 100 messages; transient
  // streaming frames and error bubbles are never saved).
  useEffect(() => {
    const complete = messages.filter((m) => !m.streaming && !m.isError).slice(-100);
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(complete));
    } catch {
      /* storage full/unavailable — keep session-only */
    }
  }, [messages]);

  // PERF-5: at most one scroll per animation frame, and none once the reader scrolled up.
  const { onScroll, follow } = useStickToBottom(threadRef, [messages, typing, open], bottomRef);

  const send = async (text: string, prior: Message[] = messages) => {
    const trimmed = text.trim();
    if (!trimmed || typing) return;
    const history = toHistoryTurns(prior);
    setMessages([...prior, { role: 'user', text: trimmed }]);
    setInput('');
    setTyping(true);
    follow();
    const controller = new AbortController();
    abortRef.current = controller;
    let streamed = '';
    let settled = false;
    // Turn the in-flight bubble into a completed one (keeps whatever arrived).
    const settleStreaming = (patch: Partial<Message> = {}) =>
      setMessages((m) => {
        const next = [...m];
        const last = next[next.length - 1];
        if (last && last.role === 'ai' && last.streaming) next[next.length - 1] = { role: 'ai', text: last.text || streamed, ...patch };
        return next;
      });
    const appendStreaming = (nextText: string) => {
      setMessages((m) => {
        const next = [...m];
        const last = next[next.length - 1];
        if (last && last.role === 'ai' && last.streaming) {
          next[next.length - 1] = { role: 'ai', text: nextText, streaming: true };
        } else {
          next.push({ role: 'ai', text: nextText, streaming: true });
        }
        return next;
      });
    };
    try {
      await readSseStream(
        `${BASE}/ai/chat/stream`,
        { message: trimmed, history },
        {
          signal: controller.signal,
          onEvent: ({ event, data }) => {
            if (event === 'token') {
              const piece =
                data != null && typeof data === 'object' && 'text' in data
                  ? String((data as { text?: unknown }).text ?? '')
                  : '';
              if (!piece) return;
              streamed += piece;
              appendStreaming(streamed);
            } else if (event === 'done') {
              settled = true;
              const payload = (data ?? {}) as { message?: string; should_generate_plan?: boolean; ai_used?: boolean };
              const finalText = typeof payload.message === 'string' && payload.message ? payload.message : streamed;
              const aiUsed = typeof payload.ai_used === 'boolean' ? { aiUsed: payload.ai_used } : {};
              setMessages((m) => {
                const next = [...m];
                const last = next[next.length - 1];
                if (last && last.role === 'ai' && last.streaming) {
                  next[next.length - 1] = { role: 'ai', text: finalText, ...aiUsed };
                } else {
                  next.push({ role: 'ai', text: finalText, ...aiUsed });
                }
                return next;
              });
            }
          },
        },
      );
      // Stream ended without a done frame (e.g. truncated): keep what arrived instead of losing it.
      if (!settled) settleStreaming();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        // User cancelled: keep the partial reply, mark it complete.
        settleStreaming();
      } else {
        settleStreaming();
        setMessages((m) => [
          ...m,
          { role: 'ai', text: "Sorry — I couldn't reach the assistant. Check that the backend is running.", isError: true },
        ]);
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setTyping(false);
    }
  };

  // Retry re-sends the last question: the failed attempt (that question and what followed) is dropped first.
  const retry = () => {
    const at = messages.map((m) => m.role).lastIndexOf('user');
    if (at < 0) return;
    void send(messages[at].text, messages.slice(0, at));
  };

  const stopStreaming = () => {
    abortRef.current?.abort();
  };

  // Clearing the visible thread also clears the server-side chat memory so
  // earlier topics are not recalled into the next conversation. Best-effort:
  // a failed request must not block clearing the local thread.
  const clearChat = () => {
    setMessages([WELCOME]);
    void api.del('/ai/chat/memory').catch(() => undefined);
  };

  const onPanelKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Escape' && !e.defaultPrevented) {
      e.stopPropagation();
      setOpen(false);
    }
  };

  const onComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send(input);
    }
  };

  if (!open) {
    return (
      <button ref={fabRef} type="button" className="asst-fab" onClick={() => setOpen(true)} aria-label="Open AI assistant" title="Assistant (Ctrl+J)">
        Assistant
      </button>
    );
  }

  const lastUser = messages.map((m) => m.role).lastIndexOf('user');
  const lastIsError = Boolean(messages[messages.length - 1]?.isError);

  return (
    <aside className="asst-panel fade-in" aria-label="Assistant" onKeyDown={onPanelKeyDown}>
      <header className="asst-head">
        <div className="asst-head-text">
          <h2 className="asst-title">Assistant</h2>
          <p className="asst-sub">Answers from your own data · <kbd className="asst-kbd">Ctrl+J</kbd> to toggle</p>
        </div>
        {messages.length > 1 && (
          <IconButton aria-label="Clear chat history" title="Clear chat history" size="sm" onClick={clearChat}>
            <Trash2 size={16} />
          </IconButton>
        )}
        <IconButton aria-label="Close AI assistant" title="Close (Esc)" size="sm" onClick={() => setOpen(false)}>
          <X size={16} />
        </IconButton>
      </header>

      <div ref={threadRef} onScroll={onScroll} className="asst-thread" role="log" aria-label="Conversation" aria-live="polite" aria-busy={typing}>
        {messages.map((m, i) => (
          <MessageBubble key={i} message={m} onRetry={m.isError && lastIsError && lastUser >= 0 ? retry : undefined} />
        ))}
        {typing && <div className="asst-typing">Assistant is typing…</div>}
        <div ref={bottomRef} />
      </div>

      {messages.length <= 1 && (
        <div className="asst-prompts" role="group" aria-label="Suggested questions">
          {QUICK_PROMPTS.map((q) => (
            <Button key={q} size="sm" onClick={() => void send(q)} disabled={typing}>
              {q}
            </Button>
          ))}
        </div>
      )}

      <div className="asst-composer">
        <Field label="Ask about your study life" hideLabel>
          <Textarea
            ref={composerRef}
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onComposerKeyDown}
            placeholder="Ask about your study life…"
          />
        </Field>
        {typing ? (
          <Button onClick={stopStreaming} aria-label="Stop generating">Stop</Button>
        ) : (
          <Button variant="primary" onClick={() => void send(input)} disabled={!input.trim()} aria-label="Send message">Send</Button>
        )}
      </div>
    </aside>
  );
};
