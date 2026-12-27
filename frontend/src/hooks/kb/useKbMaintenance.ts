import { useCallback, useState } from 'react';
import { useConfirm } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { endpoints } from '../../services/api';

const libraryKeys = [['kb', 'sources'], ['kb', 'stats'], ['kb', 'documents'], ['kb', 'jobs']];

/** Near-duplicate review queue and the automation job catalogue. */
export function useKbMaintenance() {
  const confirm = useConfirm();

  const duplicates = useRequest(['kb', 'duplicates'], () => endpoints.kb.duplicates.list());
  const automation = useRequest(['kb', 'automation', 'jobs'], () => endpoints.kb.automation.jobs().then((r) => r.jobs ?? []));
  const [autoRunning, setAutoRunning] = useState<string | null>(null);

  const scan = useMutation(() => endpoints.kb.duplicates.scan(), {
    invalidate: [['kb', 'duplicates'], ['kb', 'stats']],
    success: (res) => `Near-duplicate scan done: ${res.total} pair${res.total === 1 ? '' : 's'} found`,
    error: 'Scan failed',
  });
  const merge = useMutation((v: { keepId: number; mergeId: number }) => endpoints.kb.duplicates.merge(v.keepId, [v.mergeId]), {
    invalidate: [['kb', 'duplicates'], ...libraryKeys],
    success: (_r, v) => `Merged #${v.mergeId} into #${v.keepId}`,
    error: 'Merge failed',
  });
  const archive = useMutation((docId: number) => endpoints.kb.duplicates.archive(docId), {
    invalidate: [['kb', 'duplicates'], ['kb', 'stats'], ['kb', 'documents']],
    success: (_r, id) => `Archived #${id}`,
    error: 'Archive failed',
  });
  const run = useMutation((name: string) => endpoints.kb.automation.run({ mode: 'one', name, force: true }), {
    invalidate: [['kb', 'automation'], ...libraryKeys],
    success: (res, name) => {
      if (res.skipped) return `Automation “${name}” skipped${res.reason ? `: ${res.reason}` : ''}`;
      if (res.status === 'queued') return `Automation “${name}” queued. It runs in the background; watch Recent jobs.`;
      return `Automation “${name}” done`;
    },
    error: 'Automation failed',
  });

  const { mutate: mergeMutate } = merge;
  const { mutate: runMutate } = run;
  const { mutate: scanMutate } = scan;
  const { mutate: archiveMutate } = archive;

  const mergeDuplicate = useCallback(
    async (keepId: number, mergeId: number) => {
      const ok = await confirm({
        title: `Merge document #${mergeId} into #${keepId}?`,
        message: 'Chunks, tags and versions are reassigned to the document you keep. This cannot be undone.',
        confirmLabel: 'Merge documents',
        tone: 'danger',
      });
      if (ok) await mergeMutate({ keepId, mergeId });
    },
    [confirm, mergeMutate],
  );

  const runAutoJob = useCallback(
    async (name: string) => {
      setAutoRunning(name);
      try {
        await runMutate(name);
      } finally {
        setAutoRunning(null);
      }
    },
    [runMutate],
  );

  return {
    duplicates,
    scanning: scan.isPending,
    scanDuplicates: useCallback(() => void scanMutate(), [scanMutate]),
    mergeDuplicate,
    archiveDuplicate: useCallback((docId: number) => void archiveMutate(docId), [archiveMutate]),
    automation,
    autoRunning,
    runAutoJob,
  };
}
