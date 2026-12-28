import { useState } from 'react';
import { useMutation } from '../../data/useMutation';
import { Button, Checkbox, useConfirm, useToast } from '../../design/ui';
import { CircleAlert, CircleCheck } from '../../design/icons';
import { endpoints } from '../../services/api';
import { localIso } from '../../utils/localDate';
import { SettingsRow, SettingsSection } from './SettingsUi';

/** Every section of the JSON export: a name and the call that reads it. */
const EXPORT_SECTIONS: [string, () => Promise<unknown>][] = [
  ['courses', () => endpoints.courses.list()],
  ['assignments', () => endpoints.assignments.list()],
  ['exams', () => endpoints.exams.list()],
  ['notes', () => endpoints.notes.list()],
  ['tasks', () => endpoints.tasks.list()],
  ['habits', () => endpoints.habits.list(true)],
  ['goals', () => endpoints.goals.list()],
  ['grades', () => endpoints.grades.list()],
  ['gpa', () => endpoints.grades.gpa()],
  ['flashcard-decks', () => endpoints.flashcards.list()],
  ['study-plans', () => endpoints.studyPlans.list()],
  ['quests', () => endpoints.quests.list()],
  ['projects', () => endpoints.projects.list()],
  ['life-areas', () => endpoints.lifeAreas.list()],
  ['journal', () => endpoints.journal.list()],
  ['pomodoro-sessions', () => endpoints.pomodoro.list()],
  ['schedule', () => endpoints.schedule.list()],
  ['google-status', () => endpoints.google.status()],
  // Defect #66 fix: KB data (documents + sources) included in the export.
  ['kb-documents', () => endpoints.kb.documents.list({}).then((r) => r.items ?? r)],
  ['kb-sources', () => endpoints.kb.sources.list().then((r) => r.items ?? r)],
];

type Result = { ok: boolean; lines: string[] };

const ResultNote = ({ result }: { result: Result }) => (
  <div className={`st-result ${result.ok ? 'is-ok' : 'is-fail'}`} role={result.ok ? 'status' : 'alert'}>
    {result.ok ? <CircleCheck size={16} aria-hidden="true" /> : <CircleAlert size={16} aria-hidden="true" />}
    <span className="st-note">{result.lines.join('\n')}</span>
  </div>
);

/** Settings › Data: export everything as JSON, download a vault backup, restore from one. */
export function DataTools() {
  const confirm = useConfirm();
  const { toast } = useToast();
  const [exporting, setExporting] = useState(false);
  const [dropped, setDropped] = useState<string[]>([]);
  const [backupFile, setBackupFile] = useState<File | null>(null);
  const [replaceDb, setReplaceDb] = useState(false);
  const [backupResult, setBackupResult] = useState<Result | null>(null);

  const exportData = async () => {
    setExporting(true);
    const out: Record<string, unknown> = { exported_at: new Date().toISOString() };
    const results = await Promise.allSettled(EXPORT_SECTIONS.map(([k, fn]) => fn().then((v) => [k, v] as const)));
    const failed: string[] = [];
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') out[r.value[0]] = r.value[1];
      else failed.push(EXPORT_SECTIONS[i][0]);
    });
    // A section that failed is left out of the file; name it instead of dropping it silently.
    setDropped(failed);
    const url = URL.createObjectURL(new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    // Local date, not UTC: toISOString() names yesterday's file before 05:30 IST.
    a.download = `slos-data-${localIso()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setExporting(false);
    toast(failed.length ? `Export downloaded without ${failed.join(', ')}` : 'Export downloaded', failed.length ? 'warning' : 'success');
  };

  const backup = useMutation(() => endpoints.kb.backup.export(), { success: 'Backup downloaded', error: "Couldn't build the backup" });
  const restore = useMutation((file: File) => endpoints.kb.backup.restore(file, replaceDb), { error: "Couldn't restore the backup" });

  const onRestore = async () => {
    if (!backupFile) return;
    // Restore writes over the vault files in their current folders, so the user confirms the exact file first.
    const ok = await confirm({
      title: `Restore “${backupFile.name}”?`,
      message: `Vault files are overwritten with the backup copies.${replaceDb ? ' The database snapshot is replaced too (restart the backend afterwards).' : ''} This cannot be undone.`,
      confirmLabel: 'Restore backup',
      tone: 'danger',
    });
    if (!ok) return;
    setBackupResult(null);
    const res = await restore.mutate(backupFile);
    if (!res.ok) {
      setBackupResult({ ok: false, lines: [res.error.userMessage] });
      return;
    }
    const r = res.data;
    const lines = [`Restored ${r.restored_files} vault file(s) across ${r.sources_matched} source(s).`];
    if (r.database_restored) lines.push('Database snapshot applied. Restart the backend to reconnect.');
    if (r.database_skipped) lines.push('Database snapshot was not applied (safe default).');
    r.warnings.forEach((w) => lines.push(`Warning: ${w}`));
    setBackupResult({ ok: r.warnings.length === 0, lines });
    toast('Backup restored', 'success');
    setBackupFile(null);
  };

  return (
    <>
      <SettingsSection title="Export" description="A JSON snapshot of your courses, assignments, habits, grades, notes and more. Stays on this machine.">
        <SettingsRow label="Export all data" description="Reads each area and downloads one file. Areas that cannot be read are named, never silently dropped.">
          <Button onClick={() => void exportData()} loading={exporting}>Export JSON</Button>
          {dropped.length > 0 && (
            <div className="st-result is-fail" role="alert">
              <CircleAlert size={16} aria-hidden="true" />
              <span>Could not include in the export: {dropped.join(', ')}. Try the export again.</span>
            </div>
          )}
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title="Vault backup" description="A timestamped zip of your Second Brain vault files plus a consistent snapshot of the database. Keep it somewhere safe.">
        <SettingsRow label="Download full backup" description="Builds the zip on the server and downloads it.">
          <Button onClick={() => void backup.mutate()} loading={backup.isPending}>Backup vault</Button>
        </SettingsRow>
        <SettingsRow
          label="Restore from backup"
          description="Pick a vault-backup zip. Vault files are always restored into their original folders. The database snapshot is only applied when you tick the box (safe default: live data is never overwritten)."
        >
          <input
            className="ds-input st-file"
            type="file"
            aria-label="Backup file"
            accept=".zip,application/zip"
            onChange={(e) => { setBackupFile(e.target.files?.[0] ?? null); setBackupResult(null); }}
          />
          <Checkbox label="Also replace the database snapshot (restart the backend afterwards)" checked={replaceDb} onChange={(e) => setReplaceDb(e.target.checked)} />
          <Button variant="danger" onClick={() => void onRestore()} loading={restore.isPending} disabled={!backupFile} title={backupFile ? undefined : 'Choose a backup file first'}>Restore backup</Button>
          {backupResult && <ResultNote result={backupResult} />}
        </SettingsRow>
      </SettingsSection>
    </>
  );
}
