import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';

export const DOCUMENT_STATUSES = ['new', 'changed', 'unchanged', 'deleted', 'failed'] as const;

const positiveInt = (raw: string | null): number | null => {
  if (!raw || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return n > 0 ? n : null;
};

export interface KbFilters {
  /** Source id as a string, '' for all sources. */
  source: string;
  /** Document status, '' for any. */
  status: string;
  /** Submitted search query, '' for none. */
  query: string;
  /** Document shown in the drawer, from `?doc=`. */
  docId: number | null;
  setSource: (value: string) => void;
  setStatus: (value: string) => void;
  setQuery: (value: string) => void;
  setDocId: (value: number | null) => void;
  /** Drop source, status and query; keeps the open document. */
  clear: () => void;
}

/**
 * Knowledge Base filters, kept in the URL (`source`, `status`, `q`, `doc`) so
 * a reload or a shared link restores the same view. Unknown or malformed
 * values are ignored. Updates replace the history entry.
 */
export function useKbFilters(): KbFilters {
  const [params, setParams] = useSearchParams();

  const source = positiveInt(params.get('source'))?.toString() ?? '';
  const rawStatus = params.get('status') ?? '';
  const status = (DOCUMENT_STATUSES as readonly string[]).includes(rawStatus) ? rawStatus : '';
  const query = (params.get('q') ?? '').trim();
  const docId = positiveInt(params.get('doc'));

  const patch = useCallback(
    (changes: Record<string, string | null>) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [key, value] of Object.entries(changes)) {
            if (value) next.set(key, value);
            else next.delete(key);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  const actions = useMemo(
    () => ({
      setSource: (value: string) => patch({ source: value || null }),
      setStatus: (value: string) => patch({ status: value || null }),
      setQuery: (value: string) => patch({ q: value.trim() || null }),
      setDocId: (value: number | null) => patch({ doc: value === null ? null : String(value) }),
      clear: () => patch({ source: null, status: null, q: null }),
    }),
    [patch],
  );

  return { source, status, query, docId, ...actions };
}
