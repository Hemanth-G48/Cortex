import { readSseStream } from '../deeptutor/readSseStream';
import { BASE } from '../services/api/core';
import type { TutorChatResponse, TutorSource } from '../services/api/types/tutor';

export interface TutorStreamBody {
  message: string;
  session_id?: number | null;
  mode?: 'chat' | 'solve' | 'hint' | 'check';
}

/**
 * Send one tutor turn to the streaming endpoint and resolve with the final reply.
 *
 * ``onToken`` receives text as it arrives; the server's ``done`` reply (sanitised, with sources and
 * steps) is the final answer, so callers should replace streamed text with ``done.answer``. A server
 * ``error`` event rejects with the server's message, and nothing was saved on the server.
 */
export async function streamTutorTurn(
  body: TutorStreamBody,
  { onToken, signal }: { onToken?: (text: string) => void; signal?: AbortSignal } = {},
): Promise<TutorChatResponse> {
  let done: Partial<TutorChatResponse> | null = null;
  let text = '';
  let sources: TutorSource[] | undefined;
  await readSseStream(`${BASE}/kb/tutor/chat/stream`, body, {
    signal,
    onEvent: ({ event, data }) => {
      const payload = (data ?? {}) as Record<string, unknown>;
      if (event === 'token' && typeof payload.text === 'string') {
        text += payload.text;
        onToken?.(payload.text);
      }
      if (event === 'sources' && Array.isArray(payload.sources)) sources = payload.sources as TutorSource[];
      if (event === 'done') done = payload as Partial<TutorChatResponse>;
    },
  });
  if (!done) throw new Error('The tutor reply did not finish.');
  // done wins when it carries the reply; otherwise the streamed text and sources stand in for it.
  const reply = done as Partial<TutorChatResponse>;
  return {
    session_id: reply.session_id as number,
    answer: reply.answer ?? text,
    sources: reply.sources ?? sources ?? [],
    empty_retrieval: reply.empty_retrieval ?? false,
    ai_used: reply.ai_used ?? false,
    ...reply,
  } as TutorChatResponse;
}
