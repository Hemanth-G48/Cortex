import type { TutorChatResponse, TutorDoubtResponse, TutorTranscriptItem } from '../../services/api';
import { ApiError } from '../../data/errors';
import { localIso } from '../../utils/localDate';

export type TutorMode = 'chat' | 'solve' | 'hint' | 'check' | 'doubt';

export interface ChatTurn {
  kind: 'chat' | 'solve' | 'doubt';
  message: string;
  step?: string;
  response: TutorChatResponse | TutorDoubtResponse;
  /** Set for turns reopened from a saved transcript: no live budget or provider footer. */
  reopened?: boolean;
}

export const MODES: { id: TutorMode; label: string; hint: string; placeholder: string }[] = [
  { id: 'chat', label: 'Ask anything', hint: 'Answers from your notes, with the notes cited.', placeholder: 'e.g. Explain linear regression and how gradient descent fits it…' },
  { id: 'solve', label: 'Solve step by step', hint: 'Plans the steps, works each one from your notes and shows them.', placeholder: 'e.g. Find the gradient of the squared loss for linear regression…' },
  { id: 'hint', label: 'Hint first', hint: 'Nudges you towards the answer without giving it away.', placeholder: 'e.g. Explain linear regression and how gradient descent fits it…' },
  { id: 'check', label: 'Check my understanding', hint: 'Asks you questions to test what you know.', placeholder: 'e.g. Explain linear regression and how gradient descent fits it…' },
  { id: 'doubt', label: 'I’m stuck', hint: 'Finds the missing prerequisites behind where you got stuck.', placeholder: 'e.g. Why does maximum likelihood estimation fail on small samples?' },
];

/** Pair saved user and assistant rows into turns, in order. */
export const turnsFromTranscript = (items: TutorTranscriptItem[], sessionId: number): ChatTurn[] => {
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
export const REASON_NOTES: Record<string, string> = {
  retrieval_error: 'Your notes could not be searched, so this reply has no sources.',
  budget: "Today's AI budget is used up, so this is a deterministic answer.",
  provider_unavailable: 'The AI provider is unavailable, so this is a deterministic answer.',
};

// Two sessions can share a title; the start time tells the chips apart (VQA 8).
export const sessionChipLabel = (sess: { id: number; title?: string; created_at?: string | null }): string => {
  const base = sess.title ?? `Session ${sess.id}`;
  const started = sess.created_at ? new Date(sess.created_at) : null;
  if (!started || Number.isNaN(started.getTime())) return base;
  const hh = String(started.getHours()).padStart(2, '0');
  const mm = String(started.getMinutes()).padStart(2, '0');
  return `${base} · ${localIso(started)} ${hh}:${mm}`;
};

/** `review_prerequisite` -> `Review prerequisite` (the backend returns codes). */
export const humanize = (code: string): string => {
  const s = code.replace(/_/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : s;
};

/** The server says an unknown or foreign session id is gone with a 404. */
export const isSessionGone = (e: unknown): boolean => {
  if (e instanceof ApiError && e.status === 404) return true;
  const msg = e instanceof Error ? e.message : String(e);
  return /^API 404/.test(msg) || /session not found/i.test(msg);
};

/**
 * A sentence for people. `readSseStream` throws the raw response body on an HTTP error (`{"detail":"…"}`),
 * and the server's own `error` event as plain text: show the detail, never the JSON.
 */
export const errorSentence = (e: unknown): string => {
  if (e instanceof ApiError) return e.userMessage;
  const msg = e instanceof Error ? e.message : String(e);
  try {
    const parsed = JSON.parse(msg) as { detail?: unknown };
    if (typeof parsed.detail === 'string' && parsed.detail) return parsed.detail;
  } catch {
    /* not JSON: a plain server message */
  }
  return msg.replace(/^API \d+:\s*/, '') || 'Something went wrong. Try again.';
};
