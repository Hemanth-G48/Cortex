import { describe, expect, it, vi } from 'vitest';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { ToastContext } from '../hooks/ToastContext';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { ApiError } from '../data/errors';

type Opts = Parameters<typeof useMutation<number, string>>[1];

const setup = (fn: (n: number) => Promise<string>, opts?: Opts) => {
  const toast = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ToastContext.Provider value={{ toasts: [], toast, dismiss: () => {} }}>{children}</ToastContext.Provider>
  );
  return { toast, ...renderHook(() => useMutation(fn, opts), { wrapper }) };
};

describe('useMutation', () => {
  it('calls the function, toasts success and invalidates the listed keys', async () => {
    let n = 0;
    const read = vi.fn(async () => ++n);
    const Reader = () => { const r = useRequest<number>(['tasks', 'list'], read); return <div data-testid="v">{r.data}</div>; };
    render(<Reader />);
    await waitFor(() => expect(screen.getByTestId('v')).toHaveTextContent('1'));
    const { result, toast } = setup(async (x) => `saved ${x}`, { invalidate: [['tasks']], success: (r) => r });
    let res;
    await act(async () => { res = await result.current.mutate(5); });
    expect(res).toEqual({ ok: true, data: 'saved 5' });
    expect(toast).toHaveBeenCalledWith('saved 5', 'success', undefined);
    await waitFor(() => expect(screen.getByTestId('v')).toHaveTextContent('2'));
  });

  it('never rejects: a failure toasts the server message with Retry and is not retried', async () => {
    const fn = vi.fn(async () => { throw new ApiError({ kind: 'http', status: 400, detail: 'Title is required', method: 'POST', message: 'API 400: Title is required' }); });
    const { result, toast } = setup(fn, { error: 'Could not save task' });
    let res;
    await act(async () => { res = await result.current.mutate(1); });
    expect(res).toMatchObject({ ok: false });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith('Could not save task: Title is required', 'error', { action: { label: 'Retry', onAction: expect.any(Function) } });
    expect(result.current.error?.status).toBe(400);
  });

  it('Retry in the error toast runs the call again with the same input', async () => {
    const fn = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce('ok');
    const { result, toast } = setup(fn as never);
    await act(async () => { await result.current.mutate(7); });
    const action = (toast.mock.calls[0][2] as { action: { onAction: () => void } }).action;
    await act(async () => { action.onAction(); });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(fn).toHaveBeenLastCalledWith(7);
  });

  it('optimistic update shows at once and rolls back on failure', async () => {
    let rejectCall!: (e: Error) => void;
    const fn = () => new Promise<string>((_r, rej) => { rejectCall = rej; });
    const view = renderHook(() => useRequest<{ done: boolean }>(['task', 1], async () => ({ done: false })));
    await waitFor(() => expect(view.result.current.data).toEqual({ done: false }));
    const { result } = setup(fn, { optimistic: { key: ['task', 1], update: () => ({ done: true }) } });
    let p!: Promise<unknown>;
    act(() => { p = result.current.mutate(1); });
    await waitFor(() => expect(view.result.current.data).toEqual({ done: true }));
    await act(async () => { rejectCall(new Error('nope')); await p; });
    expect(view.result.current.data).toEqual({ done: false });
  });

  it('an undo action on the success toast runs the inverse call', async () => {
    const undo = vi.fn(async () => 'undone');
    const { result, toast } = setup(async () => 'did', { success: 'Deleted', undo });
    await act(async () => { await result.current.mutate(3); });
    const action = (toast.mock.calls[0][2] as { action: { label: string; onAction: () => void } }).action;
    expect(action.label).toBe('Undo');
    await act(async () => { action.onAction(); });
    expect(undo).toHaveBeenCalledWith('did', 3);
  });
});
