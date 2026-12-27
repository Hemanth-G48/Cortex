import { useCallback, useEffect, useState } from 'react';
import { useConfirm } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { endpoints, type KbSource, type KbSourcePathValidation } from '../../services/api';
import { useToast } from '../useToast';

export interface KbSyncStatus {
  last_scanned_at: string | null;
  sync_type: string;
}

/** True when the pre-flight check says the folder can be registered. */
export const pathIsUsable = (check: KbSourcePathValidation | null): boolean =>
  !check || (check.exists && check.is_dir && check.readable);

const sourceKeys = [['kb', 'sources'], ['kb', 'stats'], ['kb', 'documents'], ['kb', 'jobs']];

/**
 * Actions on knowledge sources. `busy` names the action in flight (`scan-3`, `sync-3`, `reindex-3`,
 * `syncpath-3`, `toggle-3`, `remove-3`, `source`) so the matching button can show progress. Every action
 * toasts its own result through `useMutation`.
 */
export function useKbSources(sources: KbSource[]) {
  const confirm = useConfirm();
  const { toast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  // Sync status is fetched once per set of syncable sources (and again after a scan), not per list refresh.
  const syncIds = sources.filter((s) => s.sync_type !== 'none').map((s) => ({ id: s.id, at: s.last_scanned_at ?? '' }));
  const statuses = useRequest<Record<number, KbSyncStatus>>(
    ['kb', 'sources', 'sync-status', syncIds],
    async () => {
      const next: Record<number, KbSyncStatus> = {};
      await Promise.all(
        syncIds.map(async ({ id }) => {
          try {
            const st = await endpoints.kb.sources.syncStatus(id);
            next[id] = { last_scanned_at: st.last_scanned_at, sync_type: st.sync_type };
          } catch {
            // best-effort: a source that cannot report its sync time just shows "—"
          }
        }),
      );
      return next;
    },
    { enabled: syncIds.length > 0 },
  );

  const create = useMutation((v: { name: string; root: string }) => endpoints.kb.sources.create({ name: v.name, root_path: v.root, source_type: 'vault_folder' }), {
    invalidate: sourceKeys,
    success: 'Source registered',
    error: 'Failed to add source',
  });
  const scanM = useMutation((v: { id: number; folder?: string }) => endpoints.kb.sources.scan(v.id, v.folder), {
    invalidate: sourceKeys,
    success: (res, v) => {
      const s = res.summary;
      const where = v.folder ? ` of “${v.folder}”` : '';
      return s ? `Scan${where} — ${s.added ?? 0} added, ${s.changed ?? 0} changed, ${s.duplicates_found ?? 0} duplicates` : 'Scan job queued';
    },
    error: 'Scan failed',
  });
  const syncM = useMutation((id: number) => endpoints.kb.sources.sync(id), {
    invalidate: [...sourceKeys, ['kb', 'sources', 'sync-status']],
    success: (res) => {
      if (res.skipped) return `Sync skipped${res.reason ? `: ${res.reason}` : ''}`;
      // "local" adapter (Copy Recent Notes): delta-copied knowledge files.
      if (res.copied !== undefined) return `Copy Recent Notes: ${res.copied} copied, ${res.unchanged ?? 0} unchanged, ${res.removed ?? 0} removed`;
      return `Sync done: ${res.imported ?? 0} imported, ${res.unchanged ?? 0} unchanged${res.skipped_stale ? `, ${res.skipped_stale} stale` : ''}`;
    },
    error: 'Sync failed',
  });
  const savePath = useMutation((v: { id: number; path: string }) => endpoints.kb.sources.update(v.id, { sync_source_path: v.path, sync_type: 'local' }), {
    invalidate: sourceKeys,
    success: 'External vault saved. Run Copy Recent Notes to sync it.',
    error: 'Could not save external vault',
  });
  const reindexM = useMutation((id: number) => endpoints.kb.reindex.source(id), {
    invalidate: sourceKeys,
    success: 'Reindex job queued for the source',
    error: 'Reindex failed',
  });
  const toggleM = useMutation((s: KbSource) => endpoints.kb.sources.update(s.id, { enabled: !s.enabled }), {
    invalidate: sourceKeys,
    success: (_r, s) => (s.enabled ? `Paused “${s.name}”` : `Resumed “${s.name}”`),
    error: 'Could not update source',
  });
  const removeM = useMutation((id: number) => endpoints.kb.sources.remove(id), {
    invalidate: sourceKeys,
    success: (r) => `Source removed (${r.deleted_documents} documents deleted)`,
    error: 'Could not remove source',
  });

  const run = useCallback(async (key: string, work: () => Promise<{ ok: boolean }>): Promise<boolean> => {
    setBusy(key);
    try {
      return (await work()).ok;
    } finally {
      setBusy(null);
    }
  }, []);

  const { mutate: createMutate } = create;
  const { mutate: scanMutate } = scanM;
  const { mutate: syncMutate } = syncM;
  const { mutate: savePathMutate } = savePath;
  const { mutate: reindexMutate } = reindexM;
  const { mutate: toggleMutate } = toggleM;
  const { mutate: removeMutate } = removeM;

  /** Resolves to true when the source was registered. */
  const add = useCallback((name: string, root: string) => run('source', () => createMutate({ name, root })), [run, createMutate]);
  /** Scan the whole source, or only `folder` (relative to the source root). */
  const scan = useCallback((id: number, folder?: string) => run(`scan-${id}`, () => scanMutate({ id, folder })), [run, scanMutate]);
  const sync = useCallback((id: number) => run(`sync-${id}`, () => syncMutate(id)), [run, syncMutate]);
  const reindex = useCallback((id: number) => run(`reindex-${id}`, () => reindexMutate(id)), [run, reindexMutate]);
  const toggle = useCallback((s: KbSource) => run(`toggle-${s.id}`, () => toggleMutate(s)), [run, toggleMutate]);

  /** Save the external vault that "Copy Recent Notes" mirrors. Does not sync. */
  const saveSyncPath = useCallback(
    async (id: number, path: string) => {
      const value = path.trim();
      if (!value) {
        toast('Enter the external vault folder path first', 'error');
        return false;
      }
      return run(`syncpath-${id}`, () => savePathMutate({ id, path: value }));
    },
    [run, savePathMutate, toast],
  );

  /** Asks first. Resolves to true when the source was removed. */
  const remove = useCallback(
    async (id: number, name = 'this source'): Promise<boolean> => {
      const ok = await confirm({
        title: `Remove ${name}?`,
        message: 'All of its documents, chunks and versions are removed from the Second Brain. The folder on disk is not touched.',
        confirmLabel: 'Remove source',
        tone: 'danger',
      });
      return ok ? run(`remove-${id}`, () => removeMutate(id)) : false;
    },
    [confirm, run, removeMutate],
  );

  return { busy, syncStatuses: statuses.data ?? {}, add, scan, sync, saveSyncPath, reindex, toggle, remove };
}

/**
 * Server-side check of a candidate source folder, debounced, so the form can
 * say whether the path is usable before it is submitted.
 */
export function useSourcePathCheck(path: string) {
  const [check, setCheck] = useState<KbSourcePathValidation | null>(null);
  const [checking, setChecking] = useState(false);
  const candidate = path.trim();

  useEffect(() => {
    if (!candidate) {
      setCheck(null);
      setChecking(false);
      return;
    }
    let stale = false;
    setChecking(true);
    const timer = window.setTimeout(() => {
      endpoints.kb.sources
        .validate(candidate)
        .then((res) => !stale && setCheck(res))
        .catch(() => !stale && setCheck(null))
        .finally(() => !stale && setChecking(false));
    }, 400);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [candidate]);

  return { check, checking };
}
