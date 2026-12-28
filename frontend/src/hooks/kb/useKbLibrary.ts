import { useCallback, useEffect, useRef, useState } from 'react';
import { useConfirm } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { endpoints, type KbDocument, type KbJob } from '../../services/api';
import { isLiveJob } from '../../utils/kbJobs';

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

/** Rows per page of the document list (the API allows up to 100). */
export const LIBRARY_PAGE_SIZE = 50;
/** A search lists each document once, best matches first; it is not paged. */
export const LIBRARY_SEARCH_LIMIT = 100;
const JOB_POLL_MS = 1500;

/** Cache keys the library reads; a change anywhere in the library invalidates these. */
const libraryKeys = [['kb', 'sources'], ['kb', 'stats'], ['kb', 'documents'], ['kb', 'jobs']];

const isActive = (job: KbJob) => isLiveJob(job);
const stripMarks = (text: string) => text.replace(/<\/?mark>/g, '');

interface Filters {
  source: string;
  status: string;
  query: string;
  page: number;
}

interface DocumentsResult {
  rows: KbLibraryRow[];
  total: number;
}

/**
 * Data for the Library tab: sources, totals, jobs and the document list.
 *
 * - While a job is queued or running only the jobs endpoint is polled (1.5 s).
 * - When the last active job finishes, sources, totals and documents refresh once.
 * - Nothing polls in the background at idle: the shell notification poll already refreshes
 *   `kb/jobs` every 60 s (same cache key), and a 60 s tick for sources, totals, jobs and
 *   documents here pushed `/knowledge-base` over the steady-state idle budget
 *   (<= 4 requests/min, Stage J plan 9.2-21).  The lists refresh on mount, on every
 *   library mutation and when a job finishes.  A search is a snapshot: each search request
 *   is recorded in the search history, so it is never repeated in the background.
 */
export function useKbLibrary({ source, status, query, page }: Filters) {
  const confirm = useConfirm();

  const sources = useRequest(['kb', 'sources'], () => endpoints.kb.sources.list().then((r) => r.items));
  const stats = useRequest(['kb', 'stats'], () => endpoints.kb.stats());

  const [fast, setFast] = useState(false);
  // Same key and staleTime as the shell alert poll so the cache dedupes the jobs request.
  const jobs = useRequest(['kb', 'jobs'], () => endpoints.kb.jobs.list().then((r) => r.items ?? []), {
    pollMs: fast ? JOB_POLL_MS : undefined,
    staleTime: 30_000,
  });
  const hasActiveJob = (jobs.data ?? []).some(isActive);
  useEffect(() => setFast(hasActiveJob), [hasActiveJob]);

  const docs = useRequest<DocumentsResult>(
    ['kb', 'documents', { source, status, query, page }],
    async () => {
      if (query) {
        const res = await endpoints.kb.search.run(query, {
          mode: 'hybrid',
          page: 1,
          page_size: LIBRARY_SEARCH_LIMIT,
          ...(source ? { source_id: Number(source) } : {}),
        });
        // Search returns passages; the list shows each document once.
        const seen = new Set<number>();
        const rows: KbLibraryRow[] = [];
        for (const item of res.items) {
          if (seen.has(item.document_id)) continue;
          seen.add(item.document_id);
          rows.push({
            kind: 'hit',
            id: item.document_id,
            title: item.title ?? item.source_path ?? `Document #${item.document_id}`,
            docType: item.doc_type,
            path: item.source_path ?? null,
            sourceUrl: item.source_url ?? null,
            snippet: stripMarks(item.snippet ?? ''),
          });
        }
        return { rows, total: rows.length };
      }
      const res = await endpoints.kb.documents.list({
        source_id: source ? Number(source) : undefined,
        status: status || undefined,
        page,
        page_size: LIBRARY_PAGE_SIZE,
      });
      return { rows: res.items.map((doc): KbLibraryRow => ({ kind: 'document', id: doc.id, doc })), total: res.total ?? res.items.length };
    },
  );

  // A finished job has usually changed documents, counts and scan times.
  const wasActive = useRef(false);
  const { reload: reloadSources } = sources;
  const { reload: reloadStats } = stats;
  const { reload: reloadDocs } = docs;
  useEffect(() => {
    if (wasActive.current && !hasActiveJob) {
      reloadSources();
      reloadStats();
      if (!query) reloadDocs();
    }
    wasActive.current = hasActiveJob;
  }, [hasActiveJob, query, reloadSources, reloadStats, reloadDocs]);

  // ── Library-level actions (each toasts its own result) ──────────────

  const upload = useMutation((file: File) => endpoints.kb.documents.upload(file, source ? Number(source) : undefined), {
    invalidate: libraryKeys,
    success: (res) =>
      res.deduped ? `Duplicate detected: linked to document #${res.duplicate_of_id} (deduplicated)` : 'Document uploaded and ingested',
    error: 'Upload failed',
  });
  const importer = useMutation((arxivId: string) => endpoints.kb.papers.import(arxivId, source ? Number(source) : undefined), {
    invalidate: libraryKeys,
    success: (res) => (res.metadata_fetched ? `Imported “${res.document.title}”` : 'Paper added (arXiv offline, metadata skipped)'),
    error: 'Import failed',
  });
  const backfill = useMutation(() => endpoints.kb.reindex.backfill(), {
    invalidate: [['kb', 'jobs'], ['kb', 'sources']],
    success: 'Full reindex queued. Progress shows under Recent jobs.',
    error: 'Reindex failed',
  });
  const reindex = useMutation((id: number) => endpoints.kb.documents.reindex(id), {
    invalidate: [['kb', 'jobs'], ['kb', 'sources']],
    success: 'Reindex job queued',
    error: 'Reindex failed',
  });
  const remove = useMutation((id: number) => endpoints.kb.documents.remove(id), {
    invalidate: libraryKeys,
    success: 'Document deleted',
    error: 'Delete failed',
  });

  const { mutate: uploadMutate } = upload;
  const { mutate: importMutate } = importer;
  const { mutate: backfillMutate } = backfill;
  const { mutate: reindexMutate } = reindex;
  const { mutate: removeMutate } = remove;

  const uploadFile = useCallback(async (file: File) => (await uploadMutate(file)).ok, [uploadMutate]);
  const importPaper = useCallback(async (arxivId: string) => (await importMutate(arxivId)).ok, [importMutate]);

  const backfillAll = useCallback(async () => {
    const ok = await confirm({
      title: 'Reindex every document?',
      message: 'This re-embeds and re-tags everything. It runs in the background and can take a while.',
      confirmLabel: 'Reindex all',
    });
    if (ok) await backfillMutate();
  }, [confirm, backfillMutate]);

  const reindexDocument = useCallback((id: number) => void reindexMutate(id), [reindexMutate]);

  /** Asks first. Resolves to true when the document was deleted. */
  const removeDocument = useCallback(
    async (id: number, name = 'this document'): Promise<boolean> => {
      const ok = await confirm({
        title: `Delete ${name}?`,
        message: 'Its chunks, tags and versions are removed from the Second Brain. The source file on disk is not touched.',
        confirmLabel: 'Delete document',
        tone: 'danger',
      });
      return ok ? (await removeMutate(id)).ok : false;
    },
    [confirm, removeMutate],
  );

  return {
    sources,
    stats,
    jobs,
    docs,
    hasActiveJob,
    uploading: upload.isPending,
    importing: importer.isPending,
    reindexing: backfill.isPending,
    uploadFile,
    importPaper,
    backfillAll,
    reindexDocument,
    removeDocument,
  };
}
