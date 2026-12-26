import { useId, useState } from 'react';
import { pathIsUsable, useSourcePathCheck } from '../../../hooks/kb/useKbSources';
import { clipApi } from '../../../services/api/endpoints/clip';
import type { KbClipPreview } from '../../../services/api/types/kb';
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

// ── Feature 5: Clip Web Page ─────────────────────────────────────────────

interface ClipWebPageModalProps {
  onClose: () => void;
  /** Called after a clip is saved or found as a duplicate, to refresh lists. */
  onSaved: () => void;
  flash: (message: string) => void;
}

/** Client-side URL check mirroring the backend's scheme/host requirements. */
export function validateClipUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return 'Enter a URL to clip.';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return 'Enter a complete http:// or https:// URL.';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'Only http:// and https:// pages can be clipped.';
  }
  if (!parsed.hostname) return 'Enter a complete http:// or https:// URL.';
  return null;
}

const errorText = (e: unknown): string => {
  const message = e instanceof Error && e.message ? e.message : 'Request failed';
  return message.replace(/^API \d+:\s*/, '') || 'Request failed';
};

export function ClipWebPageModal({ onClose, onSaved, flash }: ClipWebPageModalProps) {
  const [url, setUrl] = useState('');
  const [preview, setPreview] = useState<KbClipPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<'preview' | 'confirm' | null>(null);
  const inputId = useId();
  const errorId = useId();
  const busy = loading !== null;

  const runPreview = async () => {
    const validation = validateClipUrl(url);
    if (validation) {
      setPreview(null);
      setError(validation);
      return;
    }
    setLoading('preview');
    setError(null);
    try {
      const result = await clipApi.preview(url.trim());
      setPreview(result);
    } catch (e) {
      setPreview(null);
      setError(errorText(e));
    } finally {
      setLoading(null);
    }
  };

  const confirm = async () => {
    if (!preview) return;
    setLoading('confirm');
    setError(null);
    try {
      const result = await clipApi.confirm({
        source_url: preview.source_url,
        canonical_url: preview.canonical_url,
        title: preview.title,
        content: preview.content,
        retrieved_at: preview.retrieved_at,
        language: preview.language,
      });
      if (result.deduped) {
        const id = result.duplicate_of_id ?? preview.duplicate_of_id;
        flash(
          id
            ? `Duplicate detected — linked to document #${id} (not saved again)`
            : 'Duplicate detected — this page is already in your library',
        );
      } else {
        flash(`Clipped “${result.document?.title ?? preview.title}” ✓`);
      }
      onSaved();
      onClose();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(null);
    }
  };

  return (
    <Modal
      title="Clip Web Page"
      onClose={onClose}
      locked={busy}
      style={{ maxWidth: 'min(640px, 94vw)' }}
    >
      <p style={intro}>
        Paste a public http:// or https:// page. Cortex fetches it safely, extracts the readable
        article, and lets you preview before saving it to your Second Brain.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void runPreview();
        }}
      >
        <label className="form-label" htmlFor={inputId}>
          Page URL
        </label>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            id={inputId}
            className="form-input"
            style={{ flex: '1 1 260px', minWidth: 0 }}
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              if (error) setError(null);
            }}
            placeholder="https://example.com/article"
            disabled={busy}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            autoFocus
          />
          <button type="submit" className="btn btn-primary" disabled={busy || !url.trim()}>
            {loading === 'preview' ? 'Fetching…' : 'Preview'}
          </button>
        </div>
      </form>

      {error && (
        <div
          id={errorId}
          role="alert"
          style={{
            marginTop: '0.75rem',
            padding: '0.6rem 0.8rem',
            borderRadius: 8,
            border: '1px solid #ef444455',
            background: '#ef444411',
            fontSize: '0.82rem',
            overflowWrap: 'anywhere',
          }}
        >
          {error}
        </div>
      )}

      {loading === 'preview' && (
        <p role="status" style={intro}>
          Fetching and extracting the page…
        </p>
      )}

      {preview && (
        <section
          aria-label="Clip preview"
          style={{
            marginTop: '1rem',
            padding: '0.85rem',
            borderRadius: 10,
            border: '1px solid var(--border, #e5e7eb)',
            maxHeight: '55vh',
            overflow: 'auto',
          }}
        >
          <h3 style={{ margin: '0 0 0.25rem', fontSize: '1rem', overflowWrap: 'anywhere' }}>
            {preview.title}
          </h3>
          <div
            style={{
              fontSize: '0.75rem',
              color: 'var(--text-secondary)',
              overflowWrap: 'anywhere',
            }}
          >
            <a href={preview.source_url} target="_blank" rel="noopener noreferrer">
              {preview.source_url}
            </a>
          </div>
          {preview.canonical_url && preview.canonical_url !== preview.source_url && (
            <div
              style={{
                fontSize: '0.72rem',
                color: 'var(--text-secondary)',
                overflowWrap: 'anywhere',
              }}
            >
              Canonical: {preview.canonical_url}
            </div>
          )}
          <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', marginTop: '0.3rem' }}>
            {preview.length.toLocaleString()} characters
            {preview.language ? ` · ${preview.language}` : ''} · retrieved {preview.retrieved_at}
          </div>

          {preview.warnings.length > 0 && (
            <ul
              style={{
                margin: '0.5rem 0',
                paddingLeft: '1.1rem',
                fontSize: '0.78rem',
                color: 'var(--warning)',
              }}
            >
              {preview.warnings.map((warning) => (
                <li key={warning} style={{ overflowWrap: 'anywhere' }}>
                  {warning}
                </li>
              ))}
            </ul>
          )}

          <div
            style={{
              marginTop: '0.6rem',
              padding: '0.65rem',
              borderRadius: 8,
              background: 'var(--surface-2, #f8fafc)',
              fontSize: '0.8rem',
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
              lineHeight: 1.5,
            }}
          >
            {preview.content_preview}
          </div>

          <div className="modal-actions" style={{ marginTop: '0.85rem' }}>
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void confirm()}
              disabled={busy}
            >
              {loading === 'confirm' ? 'Saving…' : 'Confirm & Save'}
            </button>
          </div>
        </section>
      )}

      {!preview && (
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
        </div>
      )}
    </Modal>
  );
}
