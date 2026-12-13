import { useId, useState } from 'react';
import { pathIsUsable, useSourcePathCheck } from '../../../hooks/kb/useKbSources';
import { Modal } from './primitives';

const intro = { fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '1rem' } as const;

interface AddSourceModalProps {
  busy: boolean;
  onClose: () => void;
  /** Resolves to true when the source was registered. */
  onAdd: (name: string, rootPath: string) => Promise<boolean>;
}

export function AddSourceModal({ busy, onClose, onAdd }: AddSourceModalProps) {
  const [name, setName] = useState('');
  const [path, setPath] = useState('');
  const { check, checking } = useSourcePathCheck(path);
  const nameId = useId();
  const pathId = useId();
  const hintId = useId();
  const usable = pathIsUsable(check);
  const hasHint = checking || check !== null;

  const submit = async () => {
    if (!usable || !name.trim() || !path.trim()) return;
    if (await onAdd(name.trim(), path.trim())) onClose();
  };

  return (
    <Modal title="Register Knowledge Source" onClose={onClose} locked={busy}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p style={intro}>
          Point at your Obsidian vault folder or any notes directory on this machine. It must exist on disk.
        </p>
        <label className="form-label" htmlFor={nameId}>
          Name
        </label>
        <input
          id={nameId}
          className="form-input"
          style={{ width: '100%', marginBottom: '0.75rem' }}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="My Obsidian Vault"
          required
        />
        <label className="form-label" htmlFor={pathId}>
          Root path
        </label>
        <input
          id={pathId}
          className="form-input"
          style={{ width: '100%', marginBottom: hasHint ? '0.4rem' : '1.25rem' }}
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="/home/me/Obsidian Vault"
          aria-describedby={hasHint ? hintId : undefined}
          aria-invalid={!usable}
          required
        />
        {/* Server-validated hint, so a bad path is caught before submitting. */}
        {hasHint && (
          <p
            id={hintId}
            role="status"
            style={{
              fontSize: '0.75rem',
              margin: '0 0 1.25rem',
              color: checking || !check ? 'var(--text-secondary)' : usable ? '#10b981' : 'var(--danger)',
            }}
          >
            {checking || !check
              ? 'Checking folder…'
              : (usable
                  ? `✓ ${check.document_count} indexable docs (${check.markdown_count} markdown)` +
                    (check.inside_source ? ` · inside “${check.inside_source.name}”` : '')
                  : `⚠ ${check.reason ?? 'path is not usable'}`) +
                (check.already_registered && check.exists
                  ? ` — already registered as “${check.already_registered.name}”`
                  : '')}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !usable}>
            {busy ? 'Adding…' : 'Add Source'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

interface UploadModalProps {
  busy: boolean;
  onClose: () => void;
  /** Resolves to true when the file was ingested. */
  onUpload: (file: File) => Promise<boolean>;
}

export function UploadModal({ busy, onClose, onUpload }: UploadModalProps) {
  const inputId = useId();
  return (
    <Modal title="Upload Document" onClose={onClose} locked={busy}>
      <p style={intro}>PDF, DOCX, PPTX, XLSX, TXT or MD (max 10 MB). Duplicate content is auto-deduplicated.</p>
      <label className="form-label" htmlFor={inputId}>
        File
      </label>
      <input
        id={inputId}
        type="file"
        accept=".pdf,.docx,.pptx,.xlsx,.txt,.md"
        disabled={busy}
        style={{ marginBottom: '1.25rem', display: 'block' }}
        onChange={(e) => {
          const input = e.target;
          const file = input.files?.[0];
          if (!file) return;
          void onUpload(file).then((ok) => {
            if (ok) onClose();
            else input.value = '';
          });
        }}
      />
      {busy && (
        <p role="status" style={intro}>
          Uploading…
        </p>
      )}
      <div className="modal-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

interface ImportPaperModalProps {
  busy: boolean;
  onClose: () => void;
  /** Resolves to true when the paper was imported. */
  onImport: (arxivId: string) => Promise<boolean>;
}

export function ImportPaperModal({ busy, onClose, onImport }: ImportPaperModalProps) {
  const [arxivId, setArxivId] = useState('');
  const inputId = useId();

  const submit = async () => {
    if (!arxivId.trim()) return;
    if (await onImport(arxivId.trim())) onClose();
  };

  return (
    <Modal title="Import arXiv Paper" onClose={onClose} locked={busy}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p style={intro}>
          Paste an arXiv ID or URL — metadata (title, authors, abstract) is fetched and ingested.
        </p>
        <label className="form-label" htmlFor={inputId}>
          arXiv ID or URL
        </label>
        <input
          id={inputId}
          className="form-input"
          style={{ width: '100%', marginBottom: '1.25rem' }}
          value={arxivId}
          onChange={(e) => setArxivId(e.target.value)}
          placeholder="1706.03762 or https://arxiv.org/abs/1706.03762"
          required
        />
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !arxivId.trim()}>
            {busy ? 'Importing…' : 'Import'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
