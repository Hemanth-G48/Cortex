import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useRequest } from '../data/useRequest';
import { ApiError } from '../data/errors';
import { invalidate, peekCache } from '../data/cache';
import { api } from '../services/api';

const Probe = ({ k, fetcher, opts }: { k: string[] | null; fetcher: () => Promise<string>; opts?: Parameters<typeof useRequest>[2] }) => {
  const r = useRequest<string>(k, fetcher, opts);
  return <div data-testid="out">{`${r.status}|${r.data ?? ''}|${r.error?.kind ?? ''}|${r.isFetching}`}</div>;
};
const out = () => screen.getByTestId('out').textContent;

describe('useRequest', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('loads once and reports ready', async () => {
    const fetcher = vi.fn(async () => 'a');
    render(<Probe k={['x']} fetcher={fetcher} />);
    expect(out()).toMatch(/^loading/);
    await waitFor(() => expect(out()).toBe('ready|a||false'));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('dedupes two components with the same key into one request', async () => {
    const fetcher = vi.fn(() => new Promise<string>((r) => setTimeout(() => r('shared'), 10)));
    render(<><Probe k={['dup']} fetcher={fetcher} /><Probe k={['dup']} fetcher={fetcher} /></>);
    await waitFor(() => expect(screen.getAllByTestId('out').map((n) => n.textContent)).toEqual(['ready|shared||false', 'ready|shared||false']));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('does one request under StrictMode (mount, unmount, mount)', async () => {
    const fetcher = vi.fn(async () => 'a');
    render(<StrictMode><Probe k={['strict']} fetcher={fetcher} /></StrictMode>);
    await waitFor(() => expect(out()).toMatch(/^ready/));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('does not request for a null key or enabled=false', async () => {
    const fetcher = vi.fn(async () => 'a');
    const { rerender } = render(<Probe k={null} fetcher={fetcher} />);
    rerender(<Probe k={['x']} fetcher={fetcher} opts={{ enabled: false }} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('aborts an in-flight request when the last subscriber unmounts and drops the answer', async () => {
    let signal: AbortSignal | undefined;
    let resolve!: (v: string) => void;
    const fetcher = vi.fn((s?: AbortSignal) => { signal = s; return new Promise<string>((r) => { resolve = r; }); });
    const Wrap = () => { useRequest<string>(['gone'], (s) => fetcher(s)); return null; };
    const { unmount } = render(<Wrap />);
    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    unmount();
    await waitFor(() => expect(signal?.aborted).toBe(true));
    resolve('late');
    await new Promise((r) => setTimeout(r, 10));
    expect(peekCache(['gone'])).toBeUndefined();
  });

  it('reuses a fresh value within staleTime', async () => {
    const fetcher = vi.fn(async () => 'a');
    const first = render(<Probe k={['stale']} fetcher={fetcher} opts={{ staleTime: 60_000 }} />);
    await waitFor(() => expect(out()).toMatch(/^ready/));
    first.unmount();
    render(<Probe k={['stale']} fetcher={fetcher} opts={{ staleTime: 60_000 }} />);
    expect(out()).toBe('ready|a||false');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('retries a failed GET once, for a network failure', async () => {
    const calls = vi.fn();
    const fetcher = vi.fn(async () => {
      calls();
      if (calls.mock.calls.length === 1) throw new ApiError({ kind: 'network', method: 'GET', message: 'down' });
      return 'recovered';
    });
    render(<Probe k={['retry']} fetcher={fetcher} />);
    await waitFor(() => expect(out()).toBe('ready|recovered||false'), { timeout: 3000 });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('retries 503 but never 500, and never a write', async () => {
    const f503 = vi.fn(async () => { throw new ApiError({ kind: 'http', status: 503, method: 'GET', message: 'API 503' }); });
    const f500 = vi.fn(async () => { throw new ApiError({ kind: 'http', status: 500, method: 'GET', message: 'API 500' }); });
    const fPost = vi.fn(async () => { throw new ApiError({ kind: 'network', method: 'POST', message: 'down' }); });
    render(<><Probe k={['a']} fetcher={f503} /><Probe k={['b']} fetcher={f500} /><Probe k={['c']} fetcher={fPost} /></>);
    await waitFor(() => expect(screen.getAllByTestId('out').every((n) => n.textContent?.startsWith('error'))).toBe(true), { timeout: 3000 });
    expect(f503).toHaveBeenCalledTimes(2);
    expect(f500).toHaveBeenCalledTimes(1);
    expect(fPost).toHaveBeenCalledTimes(1);
  });

  it('a plain Error from the fetcher is an error state, not retried', async () => {
    const fetcher = vi.fn(async () => { throw new Error('boom'); });
    render(<Probe k={['plain']} fetcher={fetcher} />);
    await waitFor(() => expect(out()).toMatch(/^error/));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('keeps the last good data when a refresh fails (never an empty list)', async () => {
    let fail = false;
    const fetcher = vi.fn(async () => { if (fail) throw new ApiError({ kind: 'http', status: 500, method: 'GET', message: 'x' }); return 'good'; });
    const { result } = renderHook(() => useRequest<string>(['keep'], fetcher, { retry: false }));
    await waitFor(() => expect(result.current.data).toBe('good'));
    fail = true;
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.error?.status).toBe(500));
    expect(result.current.data).toBe('good');
    expect(result.current.status).toBe('ready');
  });

  it('invalidate refetches mounted keys by prefix', async () => {
    let n = 0;
    const fetcher = vi.fn(async () => `v${++n}`);
    render(<Probe k={['tasks', 'list']} fetcher={fetcher} />);
    await waitFor(() => expect(out()).toBe('ready|v1||false'));
    act(() => invalidate(['tasks']));
    await waitFor(() => expect(out()).toBe('ready|v2||false'));
  });

  it('mutate replaces the cached value for every subscriber', async () => {
    const { result } = renderHook(() => useRequest<string>(['m'], async () => 'a'));
    await waitFor(() => expect(result.current.data).toBe('a'));
    act(() => result.current.mutate((p) => `${p}+`));
    expect(result.current.data).toBe('a+');
  });

  it('keepPreviousData shows the old key data while the new key loads', async () => {
    const fetcher = vi.fn((id: string) => new Promise<string>((r) => setTimeout(() => r(`item-${id}`), 15)));
    const { result, rerender } = renderHook(({ id }) => useRequest<string>(['item', id], () => fetcher(id), { keepPreviousData: true }), { initialProps: { id: '1' } });
    await waitFor(() => expect(result.current.data).toBe('item-1'));
    rerender({ id: '2' });
    expect(result.current.data).toBe('item-1');
    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.data).toBe('item-2'));
  });

  it('polls on an interval and skips while the tab is hidden', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(async () => 'a');
    render(<Probe k={['poll']} fetcher={fetcher} opts={{ pollMs: 1000 }} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(fetcher).toHaveBeenCalledTimes(2);
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(fetcher).toHaveBeenCalledTimes(2);
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(10); });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('passes the AbortSignal through api.get to fetch', async () => {
    const fetchMock = vi.fn(async () => new Response('"ok"', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useRequest<string>(['sig'], (signal) => api.get<string>('/x', { signal })));
    await waitFor(() => expect(result.current.data).toBe('ok'));
    expect((fetchMock.mock.calls[0] as unknown[])[1]).toMatchObject({ signal: expect.any(AbortSignal) });
  });
});
