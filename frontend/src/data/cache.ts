import { ApiError, toApiError } from './errors';

/**
 * Module-level request cache behind `useRequest` (FRONTEND_ARCHITECTURE 6.2).
 * No dependency: a Map of entries, each with an immutable snapshot that React
 * reads through `useSyncExternalStore`.
 */
export type Key = readonly unknown[];
export type Fetcher<T> = (signal: AbortSignal) => Promise<T>;
export type RequestStatus = 'loading' | 'ready' | 'error';

export interface Snapshot<T = unknown> {
  data: T | undefined;
  /** Last failure. With `data` set this is a failed refresh: the old data stays visible. */
  error: ApiError | null;
  status: RequestStatus;
  isFetching: boolean;
}

interface Entry {
  key: Key;
  value: unknown;
  hasValue: boolean;
  error: ApiError | null;
  at: number;
  invalidated: boolean;
  inflight: { controller: AbortController; seq: number } | null;
  subscribers: number;
  listeners: Set<() => void>;
  getFetcher: (() => Fetcher<unknown>) | null;
  ephemeral: boolean;
  retry: boolean;
  snapshot: Snapshot;
  seq: number;
}

export const IDLE: Snapshot = Object.freeze({ data: undefined, error: null, status: 'loading', isFetching: false });

const entries = new Map<string, Entry>();

const sorted = (_k: string, v: unknown): unknown =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
    : v;

/** Stable string for a key: arrays of primitives and plain objects (key order does not matter). */
export const keyOf = (key: Key): string => JSON.stringify(key, sorted);

const build = (e: Entry): Snapshot => ({
  data: e.hasValue ? e.value : undefined,
  error: e.error,
  status: e.hasValue ? 'ready' : e.error ? 'error' : 'loading',
  isFetching: e.inflight !== null,
});

function publish(e: Entry): void {
  e.snapshot = build(e);
  e.listeners.forEach((l) => l());
}

export const readSnapshot = <T>(id: string): Snapshot<T> => (entries.get(id)?.snapshot ?? IDLE) as Snapshot<T>;

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(t); reject(new ApiError({ kind: 'aborted', message: 'Request aborted' })); }, { once: true });
  });

const RETRY_STATUS = new Set([502, 503, 504]);

/** One retry, 400 ms later, GET only, on a network failure or 502/503/504. Never a write. */
async function run<T>(fetcher: Fetcher<T>, signal: AbortSignal, retry: boolean): Promise<T> {
  try {
    return await fetcher(signal);
  } catch (e) {
    const err = toApiError(e);
    const retryable = retry && err.method === 'GET' && (err.kind === 'network' || RETRY_STATUS.has(err.status));
    if (!retryable || signal.aborted) throw err;
    await sleep(400, signal);
    try {
      return await fetcher(signal);
    } catch (e2) {
      throw toApiError(e2);
    }
  }
}

function start(id: string, e: Entry): void {
  if (!e.getFetcher) return;
  e.inflight?.controller.abort();
  const controller = new AbortController();
  const mine = ++e.seq;
  e.inflight = { controller, seq: mine };
  publish(e);
  run(e.getFetcher(), controller.signal, e.retry).then(
    (value) => {
      // dropped: superseded, unmounted before the answer, or the cache was reset
      if (entries.get(id) !== e || e.inflight?.seq !== mine) return;
      e.inflight = null;
      if (e.subscribers === 0) { entries.delete(id); return; }
      e.value = value; e.hasValue = true; e.error = null; e.at = Date.now(); e.invalidated = false;
      publish(e);
    },
    (err: unknown) => {
      if (entries.get(id) !== e || e.inflight?.seq !== mine) return;
      e.inflight = null;
      const apiErr = toApiError(err);
      if (apiErr.kind === 'aborted' || e.subscribers === 0) {
        if (e.subscribers === 0 && !e.hasValue) entries.delete(id);
        else publish(e);
        return;
      }
      e.error = apiErr;
      publish(e);
    },
  );
}

export interface SubscribeOptions {
  staleTime: number;
  ephemeral: boolean;
  retry: boolean;
}

export function subscribe(
  id: string,
  key: Key,
  getFetcher: () => Fetcher<unknown>,
  opts: SubscribeOptions,
  listener: () => void,
): () => void {
  let e = entries.get(id);
  if (!e) {
    e = { key, value: undefined, hasValue: false, error: null, at: 0, invalidated: false, inflight: null, subscribers: 0, listeners: new Set(), getFetcher, ephemeral: opts.ephemeral, retry: opts.retry, snapshot: IDLE, seq: 0 };
    entries.set(id, e);
  }
  e.getFetcher = getFetcher;
  e.ephemeral = e.ephemeral || opts.ephemeral;
  e.retry = opts.retry;
  e.subscribers += 1;
  e.listeners.add(listener);
  const entry = e;
  if (!entry.inflight && (!entry.hasValue || entry.invalidated || Date.now() - entry.at >= opts.staleTime)) start(id, entry);
  else if (entry.snapshot === IDLE) publish(entry);

  return () => {
    entry.listeners.delete(listener);
    entry.subscribers -= 1;
    // Deferred so StrictMode's unmount/remount (same tick) never aborts a request it is about to re-attach to.
    setTimeout(() => {
      if (entry.subscribers > 0 || entries.get(id) !== entry) return;
      if (entry.inflight) { entry.inflight.controller.abort(); entry.inflight = null; }
      if (entry.ephemeral || !entry.hasValue) entries.delete(id);
    }, 0);
  };
}

/** Refetch now (aborts an in-flight request for the key). */
export function reload(id: string): void {
  const e = entries.get(id);
  if (e) start(id, e);
}

/** Refetch only if nothing is in flight (polling tick). */
export function refresh(id: string): void {
  const e = entries.get(id);
  if (e && !e.inflight) start(id, e);
}

/** Replace the cached value (optimistic update, or a mutation response). */
export function mutateCache<T>(key: Key, updater: (prev: T | undefined) => T): void {
  const id = keyOf(key);
  const e = entries.get(id);
  if (!e) return;
  e.value = updater(e.hasValue ? (e.value as T) : undefined);
  e.hasValue = true; e.at = Date.now();
  publish(e);
}

export const peekCache = <T>(key: Key): T | undefined => {
  const e = entries.get(keyOf(key));
  return e?.hasValue ? (e.value as T) : undefined;
};

const startsWith = (key: Key, prefix: Key) => prefix.every((p, i) => JSON.stringify(p, sorted) === JSON.stringify(key[i], sorted));

/** Mark every entry whose key starts with `prefix` stale, and refetch the ones on screen. */
export function invalidate(prefix: Key): void {
  entries.forEach((e, id) => {
    if (!startsWith(e.key, prefix)) return;
    e.invalidated = true;
    if (e.subscribers > 0) start(id, e);
  });
}

export const invalidateAll = (): void => invalidate([]);

/** Test helper (see data/testing.ts): forget everything and abort what is in flight. */
export function clearCache(): void {
  entries.forEach((e) => e.inflight?.controller.abort());
  entries.clear();
}

export const cacheSize = (): number => entries.size;
