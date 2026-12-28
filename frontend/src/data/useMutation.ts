import { useCallback, useRef, useState } from 'react';
import { useToast } from '../hooks/useToast';
import { invalidate, mutateCache, peekCache, type Key } from './cache';
import { toApiError, type ApiError } from './errors';

export interface OptimisticUpdate<V> {
  /** Cache key to patch before the server answers. */
  key: Key;
  /** Next value from the previous one. Only for the safe cases (FRONTEND_ARCHITECTURE 6.5). */
  update: (prev: never, vars: V) => unknown;
}

export interface UseMutationOptions<V, R> {
  /** Keys (prefixes) to refetch after success, e.g. `[['tasks']]`. */
  invalidate?: Key[];
  optimistic?: OptimisticUpdate<V>;
  /** Success toast text. Omit for no toast. */
  success?: string | ((result: R, vars: V) => string);
  /** Error toast prefix; the toast reads "<prefix>: <server message>" and offers Retry. */
  error?: string;
  /** Adds an Undo action to the success toast. Runs the inverse call, then invalidates again. */
  undo?: (result: R, vars: V) => Promise<unknown>;
}

export type MutationResult<R> = { ok: true; data: R } | { ok: false; error: ApiError };

export interface UseMutationResult<V, R> {
  /** Never rejects: resolves to `{ok}`. Toasts and invalidation happen inside. */
  mutate: (vars: V) => Promise<MutationResult<R>>;
  isPending: boolean;
  error: ApiError | null;
  reset: () => void;
}

/** One place for "success feedback": call, optimistic patch + rollback, invalidate, toast. Writes are never retried. */
export function useMutation<V = void, R = unknown>(fn: (vars: V) => Promise<R>, opts: UseMutationOptions<V, R> = {}): UseMutationResult<V, R> {
  const { toast } = useToast();
  const [isPending, setPending] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const toastRef = useRef(toast);
  toastRef.current = toast;

  const mutate = useCallback(async (vars: V): Promise<MutationResult<R>> => {
    const o = optsRef.current;
    let rollback: (() => void) | null = null;
    if (o.optimistic) {
      const { key, update } = o.optimistic;
      const prev = peekCache<never>(key);
      if (prev !== undefined) {
        mutateCache(key, (p) => update(p as never, vars));
        rollback = () => mutateCache(key, () => prev);
      }
    }
    setPending(true);
    setError(null);
    try {
      const data = await fnRef.current(vars);
      o.invalidate?.forEach((k) => invalidate(k));
      if (o.success) {
        const message = typeof o.success === 'function' ? o.success(data, vars) : o.success;
        const undo = o.undo;
        toastRef.current(message, 'success', undo ? {
          action: {
            label: 'Undo',
            onAction: () => {
              undo(data, vars)
                .then(() => o.invalidate?.forEach((k) => invalidate(k)))
                .catch((e: unknown) => toastRef.current(toApiError(e).userMessage, 'error'));
            },
          },
        } : undefined);
      }
      return { ok: true, data };
    } catch (e) {
      rollback?.();
      const err = toApiError(e);
      setError(err);
      const prefix = o.error ?? "That didn't save";
      toastRef.current(`${prefix}: ${err.userMessage}`, 'error', { action: { label: 'Retry', onAction: () => { void mutate(vars); } } });
      return { ok: false, error: err };
    } finally {
      setPending(false);
    }
  }, []);

  const reset = useCallback(() => setError(null), []);
  return { mutate, isPending, error, reset };
}
