import { useEffect, useRef, useState } from 'react';
import { BASE, api } from '../services/api/core';
import { readSseStream } from '../deeptutor/readSseStream';
import { useSmoothStreamText } from '../deeptutor/useSmoothStreamText';
import { onAIChatToggle } from '../utils/aiChatBus';

interface Message {
  role: 'user' | 'ai';
  text: string;
  /** true while the reply is still streaming in (not persisted). */
  streaming?: boolean;
  /** true for the transient error bubble rendered with role="alert". */
  isError?: boolean;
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
  text: "Hey! I'm Shiori, your AI study companion. Ask me about your assignments, deadlines, grades, or study plans!",
};

// Defect #61 fix: chat history survives closing the chat.
const HISTORY_KEY = 'slos-ai-chat-history';

const loadHistory = (): Message[] => {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [WELCOME];
    const parsed = JSON.parse(raw) as Message[];
    if (!Array.isArray(parsed) || parsed.length === 0) return [WELCOME];
    return parsed.map((m) => ({ role: m.role, text: m.text }));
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
function MessageBubble({ message }: { message: Message }) {
  const smoothed = useSmoothStreamText(message.text, Boolean(message.streaming));
  const text = message.streaming ? smoothed : message.text;
  return (
    <div
      role={message.isError ? 'alert' : undefined}
      style={{
        maxWidth: '85%',
        alignSelf: message.role === 'user' ? 'flex-end' : 'flex-start',
        padding: '0.55rem 0.8rem',
        borderRadius: 12,
        fontSize: '0.8rem',
        lineHeight: 1.45,
        whiteSpace: 'pre-wrap',
        background: message.role === 'user' ? 'var(--accent-muted)' : 'var(--bg-primary)',
        border: `1px solid ${message.role === 'user' ? 'var(--accent)' : 'var(--border)'}`,
        color: 'var(--text-primary)',
      }}
    >
      {text}
    </div>
  );
}

export const AIChat = () => {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>(loadHistory);
  const [input, setInput] = useState('');
  const [typing, setTyping] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const fabRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    const off = onAIChatToggle(() => setOpen((o) => !o));
    return off;
  }, []);

  // The panel replaces its assistant button while open, so focus would fall to <body> on close.
  useEffect(() => {
    if (wasOpen.current && !open) fabRef.current?.focus();
    wasOpen.current = open;
  }, [open]);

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

  // PERF-5: at most one scroll per animation frame, not one per streamed token.
  useEffect(() => {
    const frame = requestAnimationFrame(() => bottomRef.current?.scrollIntoView?.({ behavior: 'smooth' }));
    return () => cancelAnimationFrame(frame);
  }, [messages, typing, open]);

  const send = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || typing) return;
    const history = toHistoryTurns(messages);
    setMessages((m) => [...m, { role: 'user', text: trimmed }]);
    setInput('');
    setTyping(true);
    const controller = new AbortController();
    abortRef.current = controller;
    let streamed = '';
    let settled = false;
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
              const payload = (data ?? {}) as { message?: string; should_generate_plan?: boolean };
              const finalText = typeof payload.message === 'string' && payload.message ? payload.message : streamed;
              setMessages((m) => {
                const next = [...m];
                const last = next[next.length - 1];
                if (last && last.role === 'ai' && last.streaming) {
                  next[next.length - 1] = { role: 'ai', text: finalText };
                } else {
                  next.push({ role: 'ai', text: finalText });
                }
                return next;
              });
            }
          },
        },
      );
      if (!settled) {
        // Stream ended without a done frame (e.g. truncated): keep whatever
        // arrived as a completed bubble instead of losing it.
        setMessages((m) => {
          const next = [...m];
          const last = next[next.length - 1];
          if (last && last.role === 'ai' && last.streaming) {
            next[next.length - 1] = { role: 'ai', text: last.text || streamed };
          }
          return next;
        });
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        // User cancelled: keep the partial reply, mark it complete.
        setMessages((m) => {
          const next = [...m];
          const last = next[next.length - 1];
          if (last && last.role === 'ai' && last.streaming) {
            next[next.length - 1] = { role: 'ai', text: last.text || streamed };
          }
          return next;
        });
      } else {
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

  if (!open) {
    return (
      <button
        ref={fabRef}
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open AI assistant"
        className="ai-chat-fab"
        style={{
          position: 'fixed',
          // Side-by-side with the QuickCapture FAB (bottom 1.5rem, right
          // 1.5rem) — both used to share the exact same corner slot, which
          // left this button unclickable underneath the other one. Placed to
          // the LEFT so the quick-capture popover (which opens directly above
          // its button) never overlaps or clips it.
          bottom: '1.5rem',
          right: '5.5rem',
          zIndex: 900,
          width: 56,
          height: 56,
          borderRadius: '50%',
          border: 'none',
          background: 'linear-gradient(135deg, var(--accent), var(--info))',
          color: '#fff',
          fontSize: '1.5rem',
          cursor: 'pointer',
          boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
          transition: 'transform 0.15s ease, box-shadow 0.15s ease',
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.transform = 'scale(1.06)';
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.transform = 'scale(1)';
        }}
      >
        🤖
      </button>
    );
  }

  return (
    <div
      className="fade-in"
      style={{
        position: 'fixed',
        bottom: '1.5rem',
        right: '1.5rem',
        zIndex: 950,
        width: 'min(380px, calc(100vw - 3rem))',
        height: 'min(520px, calc(100vh - 6rem))',
        background: 'var(--bg-card)',
        border: '1px solid var(--border-light)',
        borderRadius: 16,
        display: 'flex',
        flexDirection: 'column',
        boxShadow: 'var(--shadow-lg)',
        overflow: 'hidden',
      }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.6rem',
          padding: '0.85rem 1rem',
          borderBottom: '1px solid var(--border)',
          background: 'var(--bg-hover)',
        }}
      >
        <span style={{ fontSize: '1.2rem' }}>🤖</span>
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 700, fontSize: '0.85rem' }}>Shiori Assistant</div>
          <div style={{ fontSize: '0.65rem', color: 'var(--text-muted)' }}>Ctrl+K to toggle</div>
        </div>
        {messages.length > 1 && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={clearChat}
            aria-label="Clear chat history"
            title="Clear chat history"
          >
            🧹
          </button>
        )}
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)} aria-label="Close AI assistant">
          ✕
        </button>
      </div>

      {/* Messages */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
        {messages.map((m, i) => (
          <MessageBubble key={i} message={m} />
        ))}
        {typing && (
          <div
            style={{
              alignSelf: 'flex-start',
              padding: '0.55rem 0.8rem',
              borderRadius: 12,
              fontSize: '0.8rem',
              background: 'var(--bg-primary)',
              border: '1px solid var(--border)',
              color: 'var(--text-muted)',
            }}
          >
            <span className="ai-typing">Shiori is typing…</span>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Quick prompts */}
      <div style={{ display: 'flex', gap: '0.35rem', padding: '0 0.85rem 0.5rem', flexWrap: 'wrap' }}>
        {QUICK_PROMPTS.map((q) => (
          <button
            key={q}
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void send(q)}
            disabled={typing}
            style={{ fontSize: '0.68rem' }}
          >
            {q}
          </button>
        ))}
      </div>

      {/* Input */}
      <div style={{ display: 'flex', gap: '0.5rem', padding: '0.6rem 0.85rem 0.85rem', borderTop: '1px solid var(--border)' }}>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void send(input)}
          placeholder="Ask about your study life…"
          aria-label="Ask about your study life"
          style={{ flex: 1, fontSize: '0.8rem' }}
        />
        {typing ? (
          <button type="button" className="btn btn-ghost" onClick={stopStreaming} aria-label="Stop generating">
            ■
          </button>
        ) : (
          <button type="button" className="btn btn-primary" onClick={() => void send(input)} disabled={!input.trim() || typing} aria-label="Send message">
            ➤
          </button>
        )}
      </div>
    </div>
  );
};
