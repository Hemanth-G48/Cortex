import { useCallback, useEffect, useRef, useState } from 'react';
import {
  downloadAsFile,
  endpoints,
  type KbChunk,
  type KbCitation,
  type KbConnectSuggestion,
  type KbDiffResponse,
  type KbDocument,
  type KbBacklink,
  type KbLinksResponse,
  type KbTagSuggestion,
  type KbVersion,
} from '../../services/api';
import { attempt, errorMessage, type Flash } from './useNotice';

export interface KbLinkTarget {
  kind: 'concept' | 'document';
  id: number;
  label: string;
}

/**
 * Which document the drawer shows, driven by `?doc=`.
 *
 * A document opened from the list is shown at once from the list's copy. A
 * bare id (a deep link, or a search hit) is fetched first.
 */
export function useActiveDocument(
  docId: number | null,
  setDocId: (id: number | null) => void,
  flash: Flash,
) {
  const [loaded, setLoaded] = useState<KbDocument | null>(null);
  const loadedId = loaded?.id ?? null;

  useEffect(() => {
    if (docId === null || loadedId === docId) return;
    let stale = false;
    endpoints.kb.documents
      .get(docId)
      .then((doc) => {
        if (!stale) setLoaded(doc);
      })
      .catch(() => {
        if (stale) return;
        flash(`Document #${docId} could not be opened`);
        setDocId(null);
      });
    return () => {
      stale = true;
    };
  }, [docId, loadedId, setDocId, flash]);

  const open = useCallback(
    (doc: KbDocument) => {
      setLoaded(doc);
      setDocId(doc.id);
    },
    [setDocId],
  );
  const openById = useCallback((id: number) => setDocId(id), [setDocId]);
  const close = useCallback(() => setDocId(null), [setDocId]);

  // The URL decides whether the drawer is open; a stale copy is never shown.
  const activeDoc = loaded && loaded.id === docId ? loaded : null;
  return { activeDoc, open, openById, close };
}

/**
 * Everything the document drawer shows about one document, and the actions on
 * it. Secondary data (versions, tags, links, citations, connect suggestions)
 * falls back to empty when its request fails; only the chunks request decides
 * `error`. Responses for a document that is no longer open are discarded.
 */
export function useKbDocumentDetail(
  doc: KbDocument,
  flash: Flash,
  /** Called after a change that affects the documents list. */
  onDocumentChanged: () => void,
) {
  const docId = doc.id;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [chunks, setChunks] = useState<KbChunk[]>([]);
  const [versions, setVersions] = useState<KbVersion[]>([]);
  const [diff, setDiff] = useState<KbDiffResponse | null>(null);
  const [tagSuggestions, setTagSuggestions] = useState<KbTagSuggestion[]>([]);
  const [appliedTags, setAppliedTags] = useState<KbTagSuggestion[]>([]);
  const [proposingTags, setProposingTags] = useState(false);
  const [links, setLinks] = useState<KbLinksResponse | null>(null);
  // Explicit state so a failed request is never shown as "no backlinks".
  const [linksStatus, setLinksStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [moreBacklinks, setMoreBacklinks] = useState<KbBacklink[]>([]);
  const [moreBusy, setMoreBusy] = useState(false);
  const [citations, setCitations] = useState<KbCitation[]>([]);
  const [connectItems, setConnectItems] = useState<KbConnectSuggestion[]>([]);
  const [connectBusy, setConnectBusy] = useState(false);
  const [linkBusy, setLinkBusy] = useState(false);

  // The id the drawer is showing right now; late responses check against it.
  const current = useRef(docId);
  useEffect(() => {
    current.current = docId;
  }, [docId]);

  const load = useCallback(async () => {
    const isCurrent = () => current.current === docId;
    setLoading(true);
    setError(null);
    setDiff(null);
    setLinksStatus('loading');
    setMoreBacklinks([]);
    const emptyTags = { document_id: docId, tags: [] as KbTagSuggestion[], applied: [] as KbTagSuggestion[] };
    const [chunkResult, v, t, l, cite, connect] = await Promise.all([
      endpoints.kb.documents.chunks(docId).then(
        (items) => ({ items, failure: null as string | null }),
        (e: unknown) => ({ items: [] as KbChunk[], failure: errorMessage(e) }),
      ),
      attempt(() => endpoints.kb.documents.versions(docId), [] as KbVersion[]),
      attempt(() => endpoints.kb.tags.forDocument(docId), emptyTags),
      attempt<KbLinksResponse | null>(() => endpoints.kb.documents.links(docId), null),
      attempt(() => endpoints.kb.citations.forDocument(docId), { items: [] as KbCitation[], total: 0 }),
      attempt(() => endpoints.kb.connect.suggestions(docId), {
        items: [] as KbConnectSuggestion[],
        contradiction_hints: [] as number[],
      }),
    ]);
    if (!isCurrent()) return;
    setChunks(chunkResult.items);
    setError(chunkResult.failure);
    setVersions(v);
    setTagSuggestions(t.tags ?? []);
    setAppliedTags(t.applied ?? []);
    setLinks(l);
    setLinksStatus(l === null ? 'error' : 'ready');
    setCitations(cite.items ?? []);
    setConnectItems(connect.items ?? []);
    setLoading(false);
  }, [docId]);

  useEffect(() => {
    void load();
  }, [load]);

  // ── Tags ────────────────────────────────────────────────────────────────

  /** Explicit user action: the only path that re-runs the AI tag proposal. */
  const proposeTags = useCallback(async () => {
    setProposingTags(true);
    try {
      const res = await endpoints.kb.tags.propose(docId);
      if (current.current !== docId) return;
      setTagSuggestions(res.tags ?? []);
      setAppliedTags(res.applied ?? []);
      flash('Tag suggestions refreshed ✓');
    } catch (e) {
      flash(`Suggest failed: ${errorMessage(e)}`);
    } finally {
      setProposingTags(false);
    }
  }, [docId, flash]);

  const applyTag = useCallback(
    async (tagId: number) => {
      try {
        const res = await endpoints.kb.tags.apply(docId, [tagId]);
        setTagSuggestions(res.tags ?? []);
        setAppliedTags(res.applied ?? []);
        flash('Tag applied ✓');
      } catch (e) {
        flash(`Apply failed: ${errorMessage(e)}`);
      }
    },
    [docId, flash],
  );

  const rejectTag = useCallback(
    async (tagId: number) => {
      try {
        await endpoints.kb.tags.reject(docId, tagId);
        setTagSuggestions((prev) => prev.filter((t) => t.tag_id !== tagId));
        setAppliedTags((prev) => prev.filter((t) => t.tag_id !== tagId));
        flash('Tag removed');
      } catch (e) {
        flash(`Reject failed: ${errorMessage(e)}`);
      }
    },
    [docId, flash],
  );

  /** Resolves to true when the tag was added. */
  const createTag = useCallback(
    async (rawName: string): Promise<boolean> => {
      const name = rawName.trim();
      if (!name) return false;
      try {
        const res = await endpoints.kb.tags.create(docId, name);
        setTagSuggestions(res.tags ?? []);
        setAppliedTags(res.applied ?? []);
        flash(name.startsWith('course:') ? 'Course tag added — sync Courses to see it 🧠' : 'Tag added ✓');
        return true;
      } catch (e) {
        flash(`Add tag failed: ${errorMessage(e)}`);
        return false;
      }
    },
    [docId, flash],
  );

  // ── Links, citations, connect suggestions ───────────────────────────────

  const reloadLinks = useCallback(async () => {
    const [l, cite] = await Promise.all([
      attempt<KbLinksResponse | null>(() => endpoints.kb.documents.links(docId), null),
      attempt(() => endpoints.kb.citations.forDocument(docId), { items: [] as KbCitation[], total: 0 }),
    ]);
    if (current.current !== docId) return;
    setLinks(l);
    setLinksStatus(l === null ? 'error' : 'ready');
    setMoreBacklinks([]);
    setCitations(cite.items ?? []);
  }, [docId]);

  /** Retry only the links request (citations are unaffected). */
  const retryLinks = useCallback(async () => {
    setLinksStatus('loading');
    const l = await attempt<KbLinksResponse | null>(() => endpoints.kb.documents.links(docId), null);
    if (current.current !== docId) return;
    if (l !== null) {
      setLinks(l);
      setMoreBacklinks([]);
    }
    setLinksStatus(l === null ? 'error' : 'ready');
  }, [docId]);

  /** Next page of backlinks for hub notes (the links response carries only the first). */
  const loadMoreBacklinks = useCallback(async () => {
    setMoreBusy(true);
    try {
      const offset = (links?.backlinks?.length ?? 0) + moreBacklinks.length;
      const page = await endpoints.kb.documents.backlinks(docId, offset);
      if (current.current !== docId) return;
      setMoreBacklinks((prev) => [...prev, ...page.items.filter((b) => !prev.some((p) => p.id === b.id))]);
    } catch (e) {
      flash(`Could not load more backlinks: ${errorMessage(e)}`);
    } finally {
      setMoreBusy(false);
    }
  }, [docId, links, moreBacklinks.length, flash]);

  const confirmConnect = useCallback(
    async (targetId: number) => {
      setConnectBusy(true);
      try {
        await endpoints.kb.connect.confirm(docId, targetId);
        flash('Connected ✓ — manual edge created');
        setConnectItems((prev) => prev.filter((c) => c.document_id !== targetId));
        await reloadLinks();
      } catch (e) {
        flash(`Connect failed: ${errorMessage(e)}`);
      } finally {
        setConnectBusy(false);
      }
    },
    [docId, flash, reloadLinks],
  );

  /** Concepts or documents matching `q`, for the manual link picker. */
  const searchLinkTargets = useCallback(
    async (kind: KbLinkTarget['kind'], q: string): Promise<KbLinkTarget[]> => {
      if (!q.trim()) return [];
      try {
        if (kind === 'concept') {
          const res = await endpoints.kb.concepts.list(q, 1, 8);
          return res.items.map((c) => ({ kind, id: c.id, label: c.canonical_name }));
        }
        const res = await endpoints.kb.documents.list({ q, page_size: 8 });
        return res.items.map((d) => ({ kind, id: d.id, label: d.title ?? d.path_rel ?? `#${d.id}` }));
      } catch {
        return [];
      }
    },
    [],
  );

  /** Resolves to true when the link was created. */
  const createLink = useCallback(
    async (target: KbLinkTarget): Promise<boolean> => {
      setLinkBusy(true);
      try {
        await endpoints.kb.edges.create({
          source_document_id: docId,
          target_id: target.id,
          relation: target.kind === 'concept' ? 'MENTIONS' : 'RELATED',
          target_type: target.kind,
        });
        flash(`Linked to “${target.label}” ✓`);
        await reloadLinks();
        return true;
      } catch (e) {
        flash(`Link failed: ${errorMessage(e)}`);
        return false;
      } finally {
        setLinkBusy(false);
      }
    },
    [docId, flash, reloadLinks],
  );

  const deleteEdge = useCallback(
    async (edgeId: number) => {
      try {
        await endpoints.kb.edges.remove(edgeId);
        flash('Link removed');
        await reloadLinks();
      } catch (e) {
        flash(`Remove failed: ${errorMessage(e)}`);
      }
    },
    [flash, reloadLinks],
  );

  const exportBibtex = useCallback(async () => {
    try {
      await downloadAsFile(endpoints.kb.citations.exportUrl(), 'citations.bib');
      flash('BibTeX downloaded ✓');
    } catch (e) {
      flash(`Export failed: ${errorMessage(e)}`);
    }
  }, [flash]);

  // ── Versions ────────────────────────────────────────────────────────────

  const restoreVersion = useCallback(
    async (versionId: number) => {
      if (!window.confirm('Restore this version? A rollback snapshot will be saved.')) return;
      try {
        const res = await endpoints.kb.documents.restore(docId, versionId);
        flash(`Restored — new version #${res.new_version_seq} created`);
        const next = await endpoints.kb.documents.versions(docId);
        if (current.current === docId) setVersions(next);
        onDocumentChanged();
      } catch (e) {
        flash(`Restore failed: ${errorMessage(e)}`);
      }
    },
    [docId, flash, onDocumentChanged],
  );

  const loadDiff = useCallback(
    async (from: number, to: number) => {
      try {
        const res = await endpoints.kb.documents.diff(docId, from, to);
        if (current.current === docId) setDiff(res);
      } catch {
        setDiff(null);
      }
    },
    [docId],
  );

  return {
    loading,
    error,
    reload: load,
    chunks,
    versions,
    diff,
    restoreVersion,
    loadDiff,
    tagSuggestions,
    appliedTags,
    proposingTags,
    proposeTags,
    applyTag,
    rejectTag,
    createTag,
    links,
    linksStatus,
    retryLinks,
    moreBacklinks,
    moreBusy,
    loadMoreBacklinks,
    citations,
    connectItems,
    connectBusy,
    confirmConnect,
    linkBusy,
    searchLinkTargets,
    createLink,
    deleteEdge,
    exportBibtex,
  };
}
