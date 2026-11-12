import { useCallback, useEffect, useState } from 'react';
import { confirmDelete } from '../../utils/confirm';
import { endpoints, type KbSource, type KbSourcePathValidation } from '../../services/api';
import { errorMessage, type Flash } from './useNotice';

export interface KbSyncStatus {
  last_scanned_at: string | null;
  sync_type: string;
}

/** True when the pre-flight check says the folder can be registered. */
export const pathIsUsable = (check: KbSourcePathValidation | null): boolean =>
  !check || (check.exists && check.is_dir && check.readable);

/**
 * Actions on knowledge sources. `busy` names the action in flight
 * (`scan-3`, `sync-3`, `reindex-3`, `syncpath-3`, `source`) so the matching
 * button can show progress.
 */
export function useKbSources(sources: KbSource[], flash: Flash, refresh: () => Promise<void>) {
  const [busy, setBusy] = useState<string | null>(null);
  const [syncStatuses, setSyncStatuses] = useState<Record<number, KbSyncStatus>>({});

  // Refetch sync status only when a syncable source appears or is rescanned,
  // not on every refresh of the sources list.
  const syncKey = sources
    .filter((s) => s.sync_type !== 'none')
    .map((s) => `${s.id}:${s.last_scanned_at ?? ''}`)
    .join(',');

  const loadSyncStatuses = useCallback(async () => {
    const ids = syncKey ? syncKey.split(',').map((part) => Number(part.split(':')[0])) : [];
    const next: Record<number, KbSyncStatus> = {};
    await Promise.all(
      ids.map(async (id) => {
        try {
          const st = await endpoints.kb.sources.syncStatus(id);
          next[id] = { last_scanned_at: st.last_scanned_at, sync_type: st.sync_type };
        } catch {
          /* source not syncable yet */
        }
      }),
    );
    setSyncStatuses(next);
  }, [syncKey]);

  useEffect(() => {
    void loadSyncStatuses();
  }, [loadSyncStatuses]);

  const run = useCallback(
    async (key: string, failure: string, work: () => Promise<void>): Promise<boolean> => {
      setBusy(key);
      try {
        await work();
        return true;
      } catch (e) {
        flash(`${failure}: ${errorMessage(e)}`);
        return false;
      } finally {
        setBusy(null);
      }
    },
    [flash],
  );

  /** Resolves to true when the source was registered. */
  const add = useCallback(
    (name: string, rootPath: string) =>
      run('source', 'Failed to add source', async () => {
        await endpoints.kb.sources.create({ name, root_path: rootPath, source_type: 'vault_folder' });
        flash('Source registered ✓');
        await refresh();
      }),
    [run, flash, refresh],
  );

  /** Scan the whole source, or only `folder` (relative to the source root). */
  const scan = useCallback(
    (id: number, folder?: string) =>
      run(`scan-${id}`, 'Scan failed', async () => {
        const res = await endpoints.kb.sources.scan(id, folder);
        const s = res.summary;
        const where = folder ? ` of “${folder}”` : '';
        flash(
          s
            ? `Scan${where} — ${s.added ?? 0} added, ${s.changed ?? 0} changed, ${s.duplicates_found ?? 0} duplicates`
            : 'Scan job queued',
        );
        await refresh();
      }),
    [run, flash, refresh],
  );

  const sync = useCallback(
    (id: number) =>
      run(`sync-${id}`, 'Sync failed', async () => {
        const res = await endpoints.kb.sources.sync(id);
        if (res.skipped) flash(`Sync skipped — ${res.reason ?? ''}`);
        else if (res.copied !== undefined) {
          // "local" adapter (Copy Recent Notes): delta-copied knowledge files.
          flash(
            `Copy Recent Notes — ${res.copied} copied, ${res.unchanged ?? 0} unchanged, ${res.removed ?? 0} removed`,
          );
        } else {
          flash(
            `Sync done — ${res.imported ?? 0} imported, ${res.unchanged ?? 0} unchanged${res.skipped_stale ? `, ${res.skipped_stale} stale` : ''}`,
          );
        }
        await refresh();
        void loadSyncStatuses();
      }),
    [run, flash, refresh, loadSyncStatuses],
  );

  /** Save the external vault that "Copy Recent Notes" mirrors. Does not sync. */
  const saveSyncPath = useCallback(
    async (id: number, path: string) => {
      const value = path.trim();
      if (!value) {
        flash('Enter the external vault folder path first');
        return false;
      }
      return run(`syncpath-${id}`, 'Could not save external vault', async () => {
        await endpoints.kb.sources.update(id, { sync_source_path: value, sync_type: 'local' });
        flash('External vault saved — hit Copy Recent Notes to sync');
        await refresh();
      });
    },
    [run, flash, refresh],
  );

  const reindex = useCallback(
    async (id: number) => {
      await run(`reindex-${id}`, 'Reindex failed', async () => {
        await endpoints.kb.reindex.source(id);
        flash('Reindex job queued for source');
      });
      await refresh();
    },
    [run, flash, refresh],
  );

  const toggle = useCallback(
    (source: KbSource) =>
      run(`toggle-${source.id}`, 'Could not update source', async () => {
        await endpoints.kb.sources.update(source.id, { enabled: !source.enabled });
        await refresh();
      }),
    [run, refresh],
  );

  /** Asks for confirmation. Resolves to true when the source was removed. */
  const remove = useCallback(
    async (id: number): Promise<boolean> => {
      if (!confirmDelete('this source and ALL of its documents, chunks and versions')) return false;
      return run(`remove-${id}`, 'Could not remove source', async () => {
        await endpoints.kb.sources.remove(id);
        await refresh();
      });
    },
    [run, refresh],
  );

  return { busy, syncStatuses, add, scan, sync, saveSyncPath, reindex, toggle, remove };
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
