import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { IDLE, keyOf, mutateCache, readSnapshot, refresh, reload, subscribe, type Fetcher, type Key, type Snapshot } from './cache';
import type { ApiError } from './errors';

export interface UseRequestOptions {
  /** ms a cached value counts as fresh (default 0: dedupe only while a request is in flight). */
  staleTime?: number;
  /** false (or a null key) => no request: closed UI never fetches. */
  enabled?: boolean;
  /** Refetch every N ms; skipped while the tab is hidden, caught up when it is shown again. */
  pollMs?: number;
  /** After a key change keep showing the previous key's data until the new data arrives. */
  keepPreviousData?: boolean;
  /** Retry a failed GET once (default true). `useSource` turns it off to keep legacy call counts. */
  retry?: boolean;
  /** Drop the cache entry when the last subscriber leaves (anonymous keys). */
  ephemeral?: boolean;
}

export interface UseRequestResult<T> {
  data: T | undefined;
  error: ApiError | null;
  status: Snapshot['status'];
  isFetching: boolean;
  reload: () => void;
  /** Replace the cached value (optimistic update). */
  mutate: (updater: (prev: T | undefined) => T) => void;
}

/**
 * One door for reads: dedupe, abort, typed errors, explicit status.
 * `fetcher` receives an AbortSignal; pass it on (`api.get(path, { signal })`)
 * where the endpoint accepts it. An unmounted request is dropped either way.
 */
export function useRequest<T>(key: Key | null, fetcher: Fetcher<T>, opts: UseRequestOptions = {}): UseRequestResult<T> {
  const { staleTime = 0, enabled = true, pollMs, keepPreviousData = false, retry = true, ephemeral = false } = opts;
  const active = enabled && key !== null;
  const id = active ? keyOf(key) : null;
  const keyRef = useRef(key);
  const fetcherRef = useRef(fetcher);
  useEffect(() => {
    keyRef.current = key;
    fetcherRef.current = fetcher;
  });
  // This effect is declared before useSyncExternalStore, so the refs are current when it (re)subscribes.

  const sub = useCallback(
    (onChange: () => void) =>
      id === null
        ? () => {}
        : subscribe(id, keyRef.current ?? [], () => (s) => fetcherRef.current(s), { staleTime, ephemeral, retry }, onChange),
    [id, staleTime, ephemeral, retry],
  );
  const snap = useSyncExternalStore(sub, () => (id === null ? IDLE : readSnapshot<T>(id)), () => IDLE) as Snapshot<T>;

  const previous = useRef<T | undefined>(undefined);
  useEffect(() => {
    if (snap.data !== undefined) previous.current = snap.data;
  }, [snap.data]);

  useEffect(() => {
    if (id === null || !pollMs) return;
    let missed = false;
    const tick = () => {
      if (document.hidden) { missed = true; return; }
      refresh(id);
    };
    const onVisible = () => {
      if (!document.hidden && missed) { missed = false; refresh(id); }
    };
    const timer = window.setInterval(tick, pollMs);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [id, pollMs]);

  const doReload = useCallback(() => { if (id !== null) reload(id); }, [id]);
  const doMutate = useCallback(
    (updater: (prev: T | undefined) => T) => { if (keyRef.current) mutateCache<T>(keyRef.current, updater); },
    [],
  );

  const data = snap.data === undefined && keepPreviousData ? previous.current : snap.data;
  return { data, error: snap.error, status: snap.status, isFetching: snap.isFetching, reload: doReload, mutate: doMutate };
}
