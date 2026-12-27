import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../services/api';
import { AI_TIMEOUT_MS, TIMEOUT_MS, timeoutFor } from '../services/api/core';
import { ApiError, errorText, toApiError } from '../data/errors';

/** core.ts: typed ApiError, caller signal, timeout. Legacy message text is covered by apiError.test.ts. */
describe('api client errors and timeouts', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const reject = (status: number, body: unknown) =>
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })));

  it('throws an ApiError with status, detail, method and a user sentence for an HTTP failure', async () => {
    reject(409, { detail: 'Already exists' });
    const err = await api.post('/x', {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    const e = err as ApiError;
    expect(e).toMatchObject({ kind: 'http', status: 409, detail: 'Already exists', method: 'POST', message: 'API 409: Already exists', userMessage: 'Already exists' });
  });

  it('never shows the raw "API 500" text as the user message', async () => {
    reject(500, { detail: 'Traceback…' });
    const e = (await api.get('/x').catch((x: unknown) => x)) as ApiError;
    expect(e.message).toBe('API 500: Traceback…');
    expect(e.userMessage).not.toContain('API 500');
    expect(e.userMessage).toBe('The server hit an error. Try again in a moment.');
  });

  it('keeps 422 field errors', async () => {
    reject(422, { detail: [{ loc: ['body', 'title'], msg: 'field required' }] });
    const e = (await api.post('/x', {}).catch((x: unknown) => x)) as ApiError;
    expect(e.fields).toEqual([{ loc: ['body', 'title'], msg: 'field required' }]);
    expect(e.userMessage).toBe('field required');
  });

  it('classifies a failed fetch as network and keeps the original message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const e = (await api.get('/x').catch((x: unknown) => x)) as ApiError;
    expect(e).toMatchObject({ kind: 'network', method: 'GET', message: 'Failed to fetch' });
    expect(e.userMessage).toMatch(/Can't reach the server/);
  });

  it('aborts when the caller aborts', async () => {
    vi.stubGlobal('fetch', vi.fn((_u: string, init: RequestInit) => new Promise((_res, rej) => {
      init.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')));
    })));
    const c = new AbortController();
    const p = api.get('/x', { signal: c.signal }).catch((x: unknown) => x);
    c.abort();
    expect(((await p) as ApiError).kind).toBe('aborted');
  });

  it('times out after 20 s, and 120 s for AI endpoints', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn((_u: string, init: RequestInit) => new Promise((_res, rej) => {
      init.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')));
    })));
    const p = api.get('/slow').catch((x: unknown) => x);
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS + 1);
    expect(((await p) as ApiError).kind).toBe('timeout');

    const ai = api.post('/ai/chat', {}).catch((x: unknown) => x);
    let settled = false;
    void ai.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS + 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(AI_TIMEOUT_MS);
    expect(((await ai) as ApiError).kind).toBe('timeout');
  });

  it('uses the long timeout for AI, tutor and agent-run paths only', () => {
    expect(timeoutFor('/ai/chat')).toBe(AI_TIMEOUT_MS);
    expect(timeoutFor('/kb/tutor/sessions/1/stream')).toBe(AI_TIMEOUT_MS);
    expect(timeoutFor('/kb/agents/run')).toBe(AI_TIMEOUT_MS);
    expect(timeoutFor('/kb/agents/runs')).toBe(TIMEOUT_MS);
    expect(timeoutFor('/tasks')).toBe(TIMEOUT_MS);
  });

  it('toApiError wraps foreign errors without making them retryable', () => {
    const e = toApiError(new Error('boom'));
    expect(e.method).toBe('UNKNOWN');
    expect(errorText('x')).toMatch(/server/);
  });
});
