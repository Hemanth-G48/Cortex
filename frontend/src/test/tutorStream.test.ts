import { describe, it, expect, vi, afterEach } from 'vitest';
import { streamTutorTurn } from '../hooks/useTutorStream';

const DONE = {
  session_id: 5,
  answer: 'Hello',
  sources: [],
  empty_retrieval: false,
  ai_used: true,
  mode: 'chat',
  steps: [],
};

function sseResponse(frames: string[]): Response {
  return new Response(frames.join(''), {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

describe('streamTutorTurn', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('passes token text to onToken and resolves with the done reply', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        sseResponse([
          'event: token\ndata: {"text":"Hel"}\n\n',
          'event: token\ndata: {"text":"lo"}\n\n',
          `event: done\ndata: ${JSON.stringify(DONE)}\n\n`,
        ]),
      ),
    );
    const pieces: string[] = [];

    const res = await streamTutorTurn(
      { message: 'hi', session_id: null, mode: 'chat' },
      { onToken: (t) => pieces.push(t) },
    );

    expect(pieces).toEqual(['Hel', 'lo']);
    expect(res.answer).toBe('Hello');
    expect(res.session_id).toBe(5);
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(String(url)).toMatch(/\/kb\/tutor\/chat\/stream$/);
    expect(JSON.parse(String(init?.body))).toEqual({ message: 'hi', session_id: null, mode: 'chat' });
  });

  it('rejects with the server message on an error event', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        sseResponse(['event: error\ndata: {"message":"Provider is down"}\n\n']),
      ),
    );

    await expect(streamTutorTurn({ message: 'hi' })).rejects.toThrow('Provider is down');
  });

  it('rejects when the stream ends without a done event', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(sseResponse(['event: token\ndata: {"text":"Hel"}\n\n'])),
    );

    await expect(streamTutorTurn({ message: 'hi' })).rejects.toThrow(/final done event/);
  });
});
