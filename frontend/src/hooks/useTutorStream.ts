import { readSseStream } from '../deeptutor/readSseStream';
import { BASE } from '../services/api/core';
import type { TutorChatResponse } from '../services/api/types/tutor';

export interface TutorStreamBody {
  message: string;
  session_id?: number | null;
  mode?: 'chat' | 'solve';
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
  let done: TutorChatResponse | null = null;
  await readSseStream(`${BASE}/kb/tutor/chat/stream`, body, {
    signal,
    onEvent: ({ event, data }) => {
      const payload = (data ?? {}) as Record<string, unknown>;
      if (event === 'token' && typeof payload.text === 'string') onToken?.(payload.text);
      if (event === 'done') done = payload as unknown as TutorChatResponse;
    },
  });
  if (!done) throw new Error('The tutor reply did not finish.');
  return done;
}
