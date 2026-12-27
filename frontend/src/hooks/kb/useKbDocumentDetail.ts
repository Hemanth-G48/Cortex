import { useCallback, useEffect, useState } from 'react';
import { useConfirm } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { errorText } from '../../data/errors';
import {
  downloadAsFile,
  endpoints,
  type KbBacklink,
  type KbDiffResponse,
  type KbDocument,
  type KbTagSuggestion,
} from '../../services/api';
import { useToast } from '../useToast';
import type { Flash } from './useNotice';

export interface KbLinkTarget {
  kind: 'concept' | 'document';
  id: number;
  label: string;
}

/** Drawer sections: each one loads its own data only while it is open. */
export type DocumentTab = 'overview' | 'content' | 'connections' | 'insights';

/**
 * Which document the drawer shows, driven by `?doc=`.
 *
 * A document opened from the list is shown at once from the list's copy. A
 * bare id (a deep link, or a search hit) is fetched first.
 */
export function useActiveDocument(docId: number | null, setDocId: (id: number | null) => void, flash: Flash) {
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
        flash(`Document #${docId} could not be opened`, 'error');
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

const emptyTags = { tags: [] as KbTagSuggestion[], applied: [] as KbTagSuggestion[] };

/**
 * Everything the document drawer shows about one document, and the actions on it.
 * Every resource is its own `useRequest`, enabled only while its tab is open, so opening a document costs
 * the requests of the visible tab and a failure in one section shows there with a Retry, never as an empty list.
 */
export function useKbDocumentDetail(
  doc: KbDocument,
  tab: DocumentTab,
  /** Called after a change that affects the documents list. */
  onDocumentChanged: () => void,
) {
  const docId = doc.id;
  const confirm = useConfirm();
  const { toast } = useToast();

  const chunks = useRequest(['kb', 'doc', docId, 'chunks'], () => endpoints.kb.documents.chunks(docId), { enabled: tab === 'content' });
  const versions = useRequest(['kb', 'doc', docId, 'versions'], () => endpoints.kb.documents.versions(docId), { enabled: tab === 'content' });
  const tags = useRequest(['kb', 'doc', docId, 'tags'], () => endpoints.kb.tags.forDocument(docId), { enabled: tab === 'overview' });
  const links = useRequest(['kb', 'doc', docId, 'links'], () => endpoints.kb.documents.links(docId), { enabled: tab === 'connections' });
  const citations = useRequest(['kb', 'doc', docId, 'citations'], () => endpoints.kb.citations.forDocument(docId), { enabled: tab === 'connections' });
  const connect = useRequest(['kb', 'doc', docId, 'connect'], () => endpoints.kb.connect.suggestions(docId), { enabled: tab === 'connections' });

  const [diff, setDiff] = useState<KbDiffResponse | null>(null);
  const [moreBacklinks, setMoreBacklinks] = useState<KbBacklink[]>([]);
  const [moreBusy, setMoreBusy] = useState(false);
  const { mutate: mutateTags } = tags;
  const { reload: reloadLinks } = links;
  const { reload: reloadCitations } = citations;
  const { reload: reloadVersions } = versions;

  // ── Tags ────────────────────────────────────────────────────────────

  const setTags = useCallback(
    (res: { tags?: KbTagSuggestion[]; applied?: KbTagSuggestion[] }) => mutateTags(() => ({ document_id: docId, tags: res.tags ?? [], applied: res.applied ?? [] })),
    [mutateTags, docId],
  );

  /** Explicit user action: the only path that re-runs the AI tag proposal (browsing never triggers AI). */
  const propose = useMutation(() => endpoints.kb.tags.propose(docId), { success: 'Tag suggestions refreshed', error: 'Suggest failed' });
  const apply = useMutation((tagId: number) => endpoints.kb.tags.apply(docId, [tagId]), { success: 'Tag applied', error: 'Apply failed' });
  const create = useMutation((name: string) => endpoints.kb.tags.create(docId, name), {
    success: (_r, name) => (name.startsWith('course:') ? 'Course tag added. Sync Courses to see it.' : 'Tag added'),
    error: 'Add tag failed',
  });
  const { mutate: proposeMutate } = propose;
  const { mutate: applyMutate } = apply;
  const { mutate: createMutate } = create;

  const proposeTags = useCallback(async () => {
    const r = await proposeMutate();
    if (r.ok) setTags(r.data);
  }, [proposeMutate, setTags]);
  const applyTag = useCallback(
    async (tagId: number) => {
      const r = await applyMutate(tagId);
      if (r.ok) setTags(r.data);
    },
    [applyMutate, setTags],
  );
  /** Resolves to true when the tag was added. */
  const createTag = useCallback(
    async (rawName: string): Promise<boolean> => {
      const name = rawName.trim();
      if (!name) return false;
      const r = await createMutate(name);
      if (r.ok) setTags(r.data);
      return r.ok;
    },
    [createMutate, setTags],
  );
  const rejectTag = useCallback(
    async (tagId: number) => {
      try {
        await endpoints.kb.tags.reject(docId, tagId);
        mutateTags((prev) => {
          const p = prev ?? { document_id: docId, ...emptyTags };
          return { ...p, tags: (p.tags ?? []).filter((t) => t.tag_id !== tagId), applied: (p.applied ?? []).filter((t) => t.tag_id !== tagId) };
        });
        toast('Tag removed', 'success');
      } catch (e) {
        toast(`Could not remove the tag: ${errorText(e)}`, 'error');
      }
    },
    [docId, mutateTags, toast],
  );

  // ── Links, citations, connect suggestions ───────────────────────────

  const refreshLinks = useCallback(() => {
    setMoreBacklinks([]);
    reloadLinks();
    reloadCitations();
  }, [reloadLinks, reloadCitations]);

  /** Next page of backlinks for hub notes (the links response carries only the first). */
  const loadMoreBacklinks = useCallback(async () => {
    setMoreBusy(true);
    try {
      const offset = (links.data?.backlinks?.length ?? 0) + moreBacklinks.length;
      const page = await endpoints.kb.documents.backlinks(docId, offset);
      setMoreBacklinks((prev) => [...prev, ...page.items.filter((b) => !prev.some((p) => p.id === b.id))]);
    } catch (e) {
      toast(`Could not load more backlinks: ${errorText(e)}`, 'error');
    } finally {
      setMoreBusy(false);
    }
  }, [docId, links.data, moreBacklinks.length, toast]);

  const confirmConnectM = useMutation((targetId: number) => endpoints.kb.connect.confirm(docId, targetId), {
    success: 'Connected: manual link created',
    error: 'Connect failed',
  });
  const { mutate: confirmConnectMutate } = confirmConnectM;
  const { mutate: mutateConnect } = connect;
  const confirmConnect = useCallback(
    async (targetId: number) => {
      const r = await confirmConnectMutate(targetId);
      if (!r.ok) return;
      mutateConnect((prev) => ({
        ...(prev ?? { items: [], contradiction_hints: [] }),
        items: (prev?.items ?? []).filter((c) => c.document_id !== targetId),
      }));
      refreshLinks();
    },
    [confirmConnectMutate, mutateConnect, refreshLinks],
  );

  /** Concepts or documents matching `q`, for the manual link picker. */
  const searchLinkTargets = useCallback(async (kind: KbLinkTarget['kind'], q: string): Promise<KbLinkTarget[]> => {
    if (!q.trim()) return [];
    try {
      if (kind === 'concept') {
        const res = await endpoints.kb.concepts.list(q, 1, 8);
        return res.items.map((c) => ({ kind, id: c.id, label: c.canonical_name }));
      }
      const res = await endpoints.kb.documents.list({ q, page_size: 8 });
      return res.items.map((d) => ({ kind, id: d.id, label: d.title ?? d.path_rel ?? `#${d.id}` }));
    } catch {
      // best-effort: the picker just shows no matches; the user can retype
      return [];
    }
  }, []);

  const linkM = useMutation(
    (target: KbLinkTarget) =>
      endpoints.kb.edges.create({
        source_document_id: docId,
        target_id: target.id,
        relation: target.kind === 'concept' ? 'MENTIONS' : 'RELATED',
        target_type: target.kind,
      }),
    { success: (_r, t) => `Linked to “${t.label}”`, error: 'Link failed' },
  );
  const { mutate: linkMutate } = linkM;
  /** Resolves to true when the link was created. */
  const createLink = useCallback(
    async (target: KbLinkTarget): Promise<boolean> => {
      const r = await linkMutate(target);
      if (r.ok) refreshLinks();
      return r.ok;
    },
    [linkMutate, refreshLinks],
  );

  const edgeM = useMutation((edgeId: number) => endpoints.kb.edges.remove(edgeId), { success: 'Link removed', error: 'Could not remove the link' });
  const { mutate: edgeMutate } = edgeM;
  const deleteEdge = useCallback(
    async (edgeId: number) => {
      const r = await edgeMutate(edgeId);
      if (r.ok) refreshLinks();
    },
    [edgeMutate, refreshLinks],
  );

  const exportBibtex = useCallback(async () => {
    try {
      await downloadAsFile(endpoints.kb.citations.exportUrl(), 'citations.bib');
      toast('BibTeX downloaded', 'success');
    } catch (e) {
      toast(`Export failed: ${errorText(e)}`, 'error');
    }
  }, [toast]);

  // ── Versions ────────────────────────────────────────────────────────

  const restoreM = useMutation((versionId: number) => endpoints.kb.documents.restore(docId, versionId), {
    success: (res) => `Restored: new version #${res.new_version_seq} created`,
    error: 'Restore failed',
  });
  const { mutate: restoreMutate } = restoreM;
  const restoreVersion = useCallback(
    async (versionId: number) => {
      const ok = await confirm({
        title: 'Restore this version?',
        message: 'The current text is replaced by the older version. A rollback snapshot is saved first, so you can restore again.',
        confirmLabel: 'Restore version',
      });
      if (!ok) return;
      const r = await restoreMutate(versionId);
      if (!r.ok) return;
      reloadVersions();
      onDocumentChanged();
    },
    [confirm, restoreMutate, reloadVersions, onDocumentChanged],
  );

  const loadDiff = useCallback(
    async (from: number, to: number) => {
      try {
        setDiff(await endpoints.kb.documents.diff(docId, from, to));
      } catch (e) {
        setDiff(null);
        toast(`Could not compare versions: ${errorText(e)}`, 'error');
      }
    },
    [docId, toast],
  );

  return {
    chunks,
    versions,
    diff,
    restoreVersion,
    loadDiff,
    tags,
    proposingTags: propose.isPending,
    proposeTags,
    applyTag,
    rejectTag,
    createTag,
    links,
    refreshLinks,
    moreBacklinks,
    moreBusy,
    loadMoreBacklinks,
    citations,
    connect,
    connectBusy: confirmConnectM.isPending,
    confirmConnect,
    linkBusy: linkM.isPending,
    searchLinkTargets,
    createLink,
    deleteEdge,
    exportBibtex,
  };
}
