import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { endpoints, type ImportCommitResult, type ImportPreviewResult } from '../../services/api';

// GAP-05: preview a CSV, JSON or XLSX bank before anything is saved. Committing is idempotent:
// one request id per open dialog, so a double click or retry adds the questions once.
const newRequestId = (): string =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

export function QuestionImportModal({
  topicId,
  onImported,
  onClose,
}: {
  topicId: number;
  onImported: () => void;
  onClose: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportPreviewResult | null>(null);
  const [result, setResult] = useState<ImportCommitResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(newRequestId());
  // Captured at mount: the Import trigger. Escape closes; unmount returns focus to the trigger (as Modal does).
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const onCloseRef = useRef(onClose);
  // Set synchronously in run(), so an Escape right after a click cannot slip past a state update.
  const busyRef = useRef(false);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Layout effect: the listener is attached in the same commit that shows the dialog (see Modal.tsx).
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // An upload or commit in flight keeps the dialog open: closing would hide its result.
      if (e.key === 'Escape' && !busyRef.current) onCloseRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      // Runs before the card leaves the DOM, so focus may still be inside it (the file input): restore unconditionally.
      opener?.focus();
    };
  }, [opener]);

  const pick = (next: File | null) => {
    setFile(next);
    setPreview(null);
    setResult(null);
    setError(null);
  };

  const run = async (action: () => Promise<void>) => {
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const doPreview = () => {
    if (!file) return;
    void run(async () => setPreview(await endpoints.kb.practice.import.preview(file, topicId)));
  };

  const doCommit = () => {
    if (!file) return;
    void run(async () => {
      const res = await endpoints.kb.practice.import.commit(file, topicId, requestId.current);
      setResult(res);
      onImported();
    });
  };

  return (
    <div role="dialog" aria-modal="true" aria-label="Import questions" className="card" style={{ padding: '1rem', marginBottom: '1rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h3 style={{ margin: 0 }}>Import questions</h3>
        <button type="button" onClick={onClose}>Close</button>
      </div>
      <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
        Use CSV, JSON or XLSX, up to 2 MB and 5000 rows. Imported questions are added as approved.{' '}
        <a href={endpoints.kb.practice.import.templateUrl} download>Download the template</a>
      </p>
      <input type="file" accept=".csv,.json,.xlsx" aria-label="Question file" onChange={(e) => pick(e.target.files?.[0] ?? null)} />
      <div style={{ display: 'flex', gap: '0.5rem', margin: '0.5rem 0' }}>
        <button type="button" disabled={!file || busy} onClick={doPreview}>Preview</button>
        <button type="button" disabled={!preview || preview.valid === 0 || busy || result !== null} onClick={doCommit}>
          {preview ? `Import ${preview.valid} question${preview.valid === 1 ? '' : 's'}` : 'Import'}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {preview && (
        <div>
          <p role="status">
            {preview.valid} ready · {preview.duplicates} already in the bank or repeated · {preview.invalid} need fixing
          </p>
          {preview.errors.length > 0 && (
            <ul style={{ fontSize: '0.8rem' }}>
              {preview.errors.slice(0, 10).map((e) => (
                <li key={`${e.row}-${e.message}`}>Row {e.row}: {e.message}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {result && (
        <p role="status">
          Added {result.created}, skipped {result.skipped}
          {result.error_count > 0 ? `, ${result.error_count} rows need fixing` : ''}
          {result.replayed ? ' (this import was already saved).' : '.'}
        </p>
      )}
    </div>
  );
}
