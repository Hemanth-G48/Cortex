import { useCallback, useEffect, useRef, useState } from 'react';
import {
  endpoints,
  type KbDocument,
  type KbJob,
  type KbSource,
  type KbStats,
} from '../../services/api';
import { usePolling } from '../usePolling';
import { attempt, errorMessage, type Flash } from './useNotice';

/** A line in the documents list: a stored document, or a search hit. */
export type KbLibraryRow =
  | { kind: 'document'; id: number; doc: KbDocument }
  | {
      kind: 'hit';
      id: number;
      title: string;
      docType: string;
      path: string | null;
      sourceUrl: string | null;
      snippet: string;
    };

export const LIBRARY_PAGE_SIZE = 100;
const JOB_POLL_MS = 1500;
const BACKGROUND_REFRESH_MS = 60_000;

const isActive = (job: KbJob) => job.status === 'queued' || job.status === 'running';
const stripMarks = (text: string) => text.replace(/<\/?mark>/g, '');

interface Filters {
  source: string;
  status: string;
  query: string;
}

/**
 * Data for the Knowledge Base page: sources, stats, jobs and the document
 * list, with the page's only polling.
 *
 * - While a job is queued or running, only the jobs endpoint is polled.
 * - When the last active job finishes, sources, stats and documents refresh once.
 * - A slow background refresh picks up changes made by the folder watcher. It
 *   pauses while the tab is hidden.
 */
export function useKbLibrary({ source, status, query }: Filters, flash: Flash) {
  const [sources, setSources] = useState<KbSource[]>([]);
  const [stats, setStats] = useState<KbStats | null>(null);
  const [jobs, setJobs] = useState<KbJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [rows, setRows] = useState<KbLibraryRow[]>([]);
  const [total, setTotal] = useState(0);
  const [docsLoading, setDocsLoading] = useState(true);
  const [docsError, setDocsError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const refreshOverview = useCallback(async () => {
    try {
      const [s, j, st] = await Promise.all([
        endpoints.kb.sources.list(),
        attempt(() => endpoints.kb.jobs.list(), { items: [] as KbJob[], total: 0 }),
        attempt<KbStats | null>(() => endpoints.kb.stats(), null),
      ]);
      setSources(s.items);
      setJobs(j.items);
      setStats(st);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshJobs = useCallback(async () => {
    try {
      const res = await endpoints.kb.jobs.list();
      setJobs(res.items);
    } catch {
      /* keep the last known jobs; the next tick retries */
    }
  }, []);

  // Guards against an older request finishing after a newer one.
  const docsSeq = useRef(0);

  const refreshDocs = useCallback(
    async (silent = false) => {
      // Search results are a snapshot. Each search request is recorded in the
      // search history, so background refreshes must not repeat it.
      if (silent && query) return;
      const seq = ++docsSeq.current;
      if (!silent) setDocsLoading(true);
      try {
        let nextRows: KbLibraryRow[];
        let nextTotal: number;
        if (query) {
          const res = await endpoints.kb.search.run(query, {
            mode: 'hybrid',
            page: 1,
            page_size: LIBRARY_PAGE_SIZE,
            ...(source ? { source_id: Number(source) } : {}),
          });
          // Search returns passages; the list shows each document once.
          const seen = new Set<number>();
          nextRows = [];
          for (const item of res.items) {
            if (seen.has(item.document_id)) continue;
            seen.add(item.document_id);
            nextRows.push({
              kind: 'hit',
              id: item.document_id,
              title: item.title ?? item.source_path ?? `Document #${item.document_id}`,
              docType: item.doc_type,
              path: item.source_path ?? null,
              sourceUrl: item.source_url ?? null,
              snippet: stripMarks(item.snippet ?? ''),
            });
          }
          nextTotal = nextRows.length;
        } else {
          const res = await endpoints.kb.documents.list({
            source_id: source ? Number(source) : undefined,
            status: status || undefined,
            page_size: LIBRARY_PAGE_SIZE,
          });
          nextRows = res.items.map((doc) => ({ kind: 'document', id: doc.id, doc }));
          nextTotal = res.total ?? res.items.length;
        }
        if (seq !== docsSeq.current) return;
        setRows(nextRows);
        setTotal(nextTotal);
        setDocsError(null);
      } catch (e) {
        if (seq !== docsSeq.current) return;
        // A failed background refresh keeps what is on screen.
        if (!silent) {
          setRows([]);
          setTotal(0);
          setDocsError(errorMessage(e));
        }
      } finally {
        if (seq === docsSeq.current) setDocsLoading(false);
      }
    },
    [source, status, query],
  );

  const refresh = useCallback(async () => {
    await Promise.all([refreshOverview(), refreshDocs(true)]);
  }, [refreshOverview, refreshDocs]);

  useEffect(() => {
    void refreshOverview();
  }, [refreshOverview]);

  useEffect(() => {
    void refreshDocs();
  }, [refreshDocs]);

  const hasActiveJob = jobs.some(isActive);
  usePolling(() => void refreshJobs(), JOB_POLL_MS, hasActiveJob);

  // A finished job has usually changed documents, counts and scan times.
  const wasActive = useRef(false);
  useEffect(() => {
    if (wasActive.current && !hasActiveJob) void refresh();
    wasActive.current = hasActiveJob;
  }, [hasActiveJob, refresh]);

  usePolling(() => void refresh(), BACKGROUND_REFRESH_MS);

  // ── Library-level actions ──────────────────────────────────────────────

  const uploadFile = useCallback(
    async (file: File): Promise<boolean> => {
      setBusy('upload');
      try {
        const res = await endpoints.kb.documents.upload(file, source ? Number(source) : undefined);
        flash(
          res.deduped
            ? `Duplicate detected — linked to document #${res.duplicate_of_id} (deduplicated)`
            : 'Document uploaded & ingested ✓',
        );
        await refresh();
        return true;
      } catch (e) {
        flash(`Upload failed: ${errorMessage(e)}`);
        return false;
      } finally {
        setBusy(null);
      }
    },
    [source, flash, refresh],
  );

  const importPaper = useCallback(
    async (arxivId: string): Promise<boolean> => {
      setBusy('paper');
      try {
        const res = await endpoints.kb.papers.import(arxivId, source ? Number(source) : undefined);
        flash(
          res.metadata_fetched
            ? `Imported “${res.document.title}” ✓`
            : 'Paper added (arXiv offline — metadata skipped)',
        );
        await refresh();
        return true;
      } catch (e) {
        flash(`Import failed: ${errorMessage(e)}`);
        return false;
      } finally {
        setBusy(null);
      }
    },
    [source, flash, refresh],
  );

  const backfillAll = useCallback(async () => {
    if (!window.confirm('Reindex ALL documents? This re-embeds and re-tags everything.')) return;
    setBusy('backfill');
    try {
      await endpoints.kb.reindex.backfill();
      flash('Full reindex queued');
    } catch (e) {
      flash(`Backfill failed: ${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
    await refreshOverview();
  }, [flash, refreshOverview]);

  const reindexDocument = useCallback(
    async (id: number) => {
      try {
        await endpoints.kb.documents.reindex(id);
        flash('Reindex job queued');
        await refreshOverview();
      } catch (e) {
        flash(`Reindex failed: ${errorMessage(e)}`);
      }
    },
    [flash, refreshOverview],
  );

  /** Resolves to true when the document was deleted. */
  const removeDocument = useCallback(
    async (id: number): Promise<boolean> => {
      try {
        await endpoints.kb.documents.remove(id);
        // Drop the row at once; search results are not refetched in the background.
        setRows((prev) => prev.filter((row) => row.id !== id));
        await refreshDocs(true);
        return true;
      } catch (e) {
        flash(`Delete failed: ${errorMessage(e)}`);
        return false;
      }
    },
    [flash, refreshDocs],
  );

  return {
    sources,
    stats,
    jobs,
    loading,
    error,
    rows,
    total,
    docsLoading,
    docsError,
    hasActiveJob,
    busy,
    refresh,
    refreshOverview,
    refreshDocs,
    uploadFile,
    importPaper,
    backfillAll,
    reindexDocument,
    removeDocument,
  };
}
