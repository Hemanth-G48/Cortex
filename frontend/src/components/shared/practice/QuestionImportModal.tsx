import { useRef, useState } from 'react';
import { Button, Dialog } from '../../../design/ui';
import { endpoints, type ImportCommitResult, type ImportPreviewResult } from '../../../services/api';
import { toApiError } from '../../../data/errors';
import { Notice } from './Notice';
import { inlineError } from './helpers';
import './practice.css';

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

  const pick = (next: File | null) => {
    setFile(next);
    setPreview(null);
    setResult(null);
    setError(null);
  };

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(inlineError(toApiError(e)));
    } finally {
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

  // An upload or commit in flight keeps the dialog open (Dialog ignores Escape while `busy`): closing would hide its result.
  return (
    <Dialog
      open
      title="Import questions"
      description={<>Use CSV, JSON or XLSX, up to 2 MB and 5000 rows. Imported questions are added as approved. <a className="pr-link" href={endpoints.kb.practice.import.templateUrl} download>Download the template</a></>}
      onClose={onClose}
      busy={busy}
      size="md"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Close</Button>
          <Button disabled={!file || busy} onClick={doPreview}>Preview</Button>
          <Button variant="primary" disabled={!preview || preview.valid === 0 || busy || result !== null} onClick={doCommit}>
            {preview ? `Import ${preview.valid} question${preview.valid === 1 ? '' : 's'}` : 'Import'}
          </Button>
        </>
      }
    >
      <div className="pr">
        <input type="file" className="pr-file" accept=".csv,.json,.xlsx" aria-label="Question file" onChange={(e) => pick(e.target.files?.[0] ?? null)} />
        {error && <Notice tone="danger" role="alert">{error}</Notice>}
        {preview && (
          <div className="pr">
            <p role="status" className="pr-small">
              {preview.valid} ready · {preview.duplicates} already in the bank or repeated · {preview.invalid} need fixing
            </p>
            {preview.errors.length > 0 && (
              <ul className="pr-bullets">
                {preview.errors.slice(0, 10).map((e) => (
                  <li key={`${e.row}-${e.message}`}>Row {e.row}: {e.message}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        {result && (
          <p role="status" className="pr-small">
            Added {result.created}, skipped {result.skipped}
            {result.error_count > 0 ? `, ${result.error_count} rows need fixing` : ''}
            {result.replayed ? ' (this import was already saved).' : '.'}
          </p>
        )}
      </div>
    </Dialog>
  );
}
