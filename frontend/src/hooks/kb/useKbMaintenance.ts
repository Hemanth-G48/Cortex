import { useCallback, useEffect, useState } from 'react';
import { endpoints, type KbAutomationJob, type KbDuplicateItem } from '../../services/api';
import { errorMessage, type Flash } from './useNotice';

/** Near-duplicate review queue and the automation job catalogue. */
export function useKbMaintenance(flash: Flash, refresh: () => Promise<void>) {
  const [duplicates, setDuplicates] = useState<KbDuplicateItem[]>([]);
  // The API caps the list; `total` is the real number of pairs.
  const [duplicatesTotal, setDuplicatesTotal] = useState(0);
  const [scanning, setScanning] = useState(false);
  const [autoJobs, setAutoJobs] = useState<KbAutomationJob[]>([]);
  const [autoRunning, setAutoRunning] = useState<string | null>(null);

  const loadDuplicates = useCallback(async () => {
    try {
      const res = await endpoints.kb.duplicates.list();
      setDuplicates(res.items);
      setDuplicatesTotal(res.total ?? res.items.length);
    } catch {
      setDuplicates([]);
      setDuplicatesTotal(0);
    }
  }, []);

  const loadAutoJobs = useCallback(async () => {
    try {
      const res = await endpoints.kb.automation.jobs();
      setAutoJobs(res.jobs ?? []);
    } catch {
      setAutoJobs([]);
    }
  }, []);

  useEffect(() => {
    void loadDuplicates();
    void loadAutoJobs();
  }, [loadDuplicates, loadAutoJobs]);

  const scanDuplicates = useCallback(async () => {
    setScanning(true);
    try {
      const res = await endpoints.kb.duplicates.scan();
      setDuplicates(res.items);
      setDuplicatesTotal(res.total ?? res.items.length);
      flash(`Near-dup scan done — ${res.total} pair${res.total === 1 ? '' : 's'} found`);
    } catch (e) {
      flash(`Scan failed: ${errorMessage(e)}`);
    } finally {
      setScanning(false);
    }
  }, [flash]);

  const mergeDuplicate = useCallback(
    async (keepId: number, mergeId: number) => {
      if (
        !window.confirm(
          `Merge document #${mergeId} into #${keepId}? Chunks, tags and versions will be reassigned.`,
        )
      )
        return;
      try {
        await endpoints.kb.duplicates.merge(keepId, [mergeId]);
        flash(`Merged #${mergeId} into #${keepId}`);
        await Promise.all([loadDuplicates(), refresh()]);
      } catch (e) {
        flash(`Merge failed: ${errorMessage(e)}`);
      }
    },
    [flash, loadDuplicates, refresh],
  );

  const archiveDuplicate = useCallback(
    async (docId: number) => {
      try {
        await endpoints.kb.duplicates.archive(docId);
        flash(`Archived #${docId}`);
        await loadDuplicates();
      } catch (e) {
        flash(`Archive failed: ${errorMessage(e)}`);
      }
    },
    [flash, loadDuplicates],
  );

  const runAutoJob = useCallback(
    async (name: string) => {
      setAutoRunning(name);
      try {
        const res = await endpoints.kb.automation.run({ mode: 'one', name, force: true });
        if (res.skipped) {
          flash(`Automation “${name}” skipped${res.reason ? ` — ${res.reason}` : ''}`);
        } else if (res.status === 'queued') {
          flash(`Automation “${name}” queued — running in background (watch Jobs below)`);
        } else {
          flash(`Automation “${name}” done`);
        }
        await Promise.all([refresh(), loadAutoJobs()]);
      } catch (e) {
        flash(`Automation failed: ${errorMessage(e)}`);
      } finally {
        setAutoRunning(null);
      }
    },
    [flash, refresh, loadAutoJobs],
  );

  return {
    duplicates,
    duplicatesTotal,
    scanning,
    scanDuplicates,
    mergeDuplicate,
    archiveDuplicate,
    autoJobs,
    autoRunning,
    runAutoJob,
  };
}
