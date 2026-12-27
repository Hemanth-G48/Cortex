import { useId } from 'react';
import { useRequest } from './useRequest';

export type SourceStatus = 'loading' | 'ok' | 'error';

export interface Source<T> {
  data: T | null;
  status: SourceStatus;
  reload: () => void;
}

/**
 * Back-compat wrapper over `useRequest` with the legacy `useSource` shape
 * (the Dashboard's nine sources, `useIntel`, the Today sections): one
 * request per mount, `status` of its own, a failure is never read as "empty".
 * The key is per-instance (no cross-component dedupe) and dropped on unmount;
 * packages migrate to `useRequest` with real keys. No retry, to keep the
 * call counts these callers had.
 */
export function useSource<T>(fetcher: () => Promise<T>): Source<T> {
  const id = useId();
  const req = useRequest<T>(['source', id], () => fetcher(), { ephemeral: true, retry: false });
  const status: SourceStatus = req.isFetching ? 'loading' : req.error ? 'error' : req.data !== undefined ? 'ok' : 'loading';
  return { data: req.error ? null : (req.data ?? null), status, reload: req.reload };
}
