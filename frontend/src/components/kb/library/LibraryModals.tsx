import { useId, useState } from 'react';
import { Badge, Button, Dialog, Field, Input } from '../../../design/ui';
import { pathIsUsable, useSourcePathCheck } from '../../../hooks/kb/useKbSources';
import { clipApi } from '../../../services/api/endpoints/clip';
import type { KbClipPreview } from '../../../services/api/types/kb';
import '../secondBrain.css';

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
  const usable = pathIsUsable(check);
  const hasHint = checking || check !== null;

  const submit = async () => {
    if (!usable || !name.trim() || !path.trim()) return;
    if (await onAdd(name.trim(), path.trim())) onClose();
  };

  // Server-validated hint, so a bad path is caught before submitting.
  const hint =
    checking || !check
      ? 'Checking folder…'
      : usable
        ? `${check.document_count} indexable docs (${check.markdown_count} markdown)${check.inside_source ? ` · inside “${check.inside_source.name}”` : ''}`
        : null;
  const warning =
    check && check.already_registered && check.exists ? ` Already registered as “${check.already_registered.name}”.` : '';

  return (
    <Dialog
      open
      title="Register knowledge source"
      description="Point at your Obsidian vault folder or any notes directory on this machine. It must exist on disk."
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" type="submit" form="kb-add-source" loading={busy} disabled={!usable}>{busy ? 'Adding…' : 'Add source'}</Button>
        </>
      }
    >
      <form id="kb-add-source" className="sb-form-grid" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label="Name" required>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="My Obsidian vault" required />
        </Field>
        <Field
          label="Root path"
          required
          help={hasHint && hint ? <span role="status">{hint}{warning}</span> : undefined}
          error={hasHint && !usable && check ? `${check.reason ?? 'This path is not usable.'}${warning}` : undefined}
        >
          <Input value={path} onChange={(e) => setPath(e.target.value)} placeholder="/home/me/Obsidian Vault" required />
        </Field>
      </form>
    </Dialog>
  );
}

interface UploadModalProps {
  busy: boolean;
  onClose: () => void;
  /** Resolves to true when the file was ingested. */
  onUpload: (file: File) => Promise<boolean>;
}

export function UploadModal({ busy, onClose, onUpload }: UploadModalProps) {
  return (
    <Dialog
      open
      title="Upload document"
      description="PDF, DOCX, PPTX, XLSX, TXT or MD (max 10 MB). Duplicate content is deduplicated automatically."
      onClose={onClose}
      busy={busy}
      size="sm"
      footer={<Button onClick={onClose} disabled={busy}>Cancel</Button>}
    >
      <Field label="File" help={busy ? <span role="status">Uploading…</span> : undefined}>
        <Input
          type="file"
          accept=".pdf,.docx,.pptx,.xlsx,.txt,.md"
          disabled={busy}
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
      </Field>
    </Dialog>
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

  const submit = async () => {
    if (!arxivId.trim()) return;
    if (await onImport(arxivId.trim())) onClose();
  };

  return (
    <Dialog
      open
      title="Import arXiv paper"
      description="Paste an arXiv ID or URL. Metadata (title, authors, abstract) is fetched and ingested."
      onClose={onClose}
      busy={busy}
      size="sm"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" type="submit" form="kb-import-paper" loading={busy} disabled={!arxivId.trim()}>{busy ? 'Importing…' : 'Import'}</Button>
        </>
      }
    >
      <form id="kb-import-paper" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label="arXiv ID or URL" required>
          <Input value={arxivId} onChange={(e) => setArxivId(e.target.value)} placeholder="1706.03762 or https://arxiv.org/abs/1706.03762" required />
        </Field>
      </form>
    </Dialog>
  );
}

// ── Clip a web page ─────────────────────────────────────────────────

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
      setPreview(await clipApi.preview(url.trim()));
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
        flash(id ? `Duplicate detected — linked to document #${id} (not saved again)` : 'Duplicate detected: this page is already in your library');
      } else {
        flash(`Clipped “${result.document?.title ?? preview.title}”`);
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
    <Dialog
      open
      title="Clip web page"
      description="Paste a public http:// or https:// page. Cortex fetches it safely, extracts the readable article, and lets you preview before saving it to your Second Brain."
      onClose={onClose}
      busy={busy}
      size="lg"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          {preview && <Button variant="primary" onClick={() => void confirm()} loading={loading === 'confirm'} disabled={busy}>{loading === 'confirm' ? 'Saving…' : 'Confirm & Save'}</Button>}
        </>
      }
    >
      <div className="sb-stack-tight">
        <form className="sb-form-inline" onSubmit={(e) => { e.preventDefault(); void runPreview(); }}>
          <Field label="Page URL">
            <Input
              value={url}
              onChange={(e) => { setUrl(e.target.value); if (error) setError(null); }}
              placeholder="https://example.com/article"
              disabled={busy}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              autoFocus
            />
          </Field>
          <Button type="submit" variant="primary" disabled={busy || !url.trim()}>{loading === 'preview' ? 'Fetching…' : 'Preview'}</Button>
        </form>

        {error && <div id={errorId} role="alert" className="sb-callout sb-error-text">{error}</div>}
        {loading === 'preview' && <p role="status" className="sb-hint">Fetching and extracting the page…</p>}

        {preview && (
          <section aria-label="Clip preview" className="sb-panel sb-stack-tight">
            <h3 className="ds-title-card">{preview.title}</h3>
            <div className="sb-meta"><a className="sb-link" href={preview.source_url} target="_blank" rel="noopener noreferrer">{preview.source_url}</a></div>
            {preview.canonical_url && preview.canonical_url !== preview.source_url && <div className="sb-meta">Canonical: {preview.canonical_url}</div>}
            <div className="sb-meta">
              {preview.length.toLocaleString()} characters{preview.language ? ` · ${preview.language}` : ''} · retrieved {preview.retrieved_at}
            </div>
            {preview.warnings.length > 0 && (
              <ul className="sb-stack-tight">
                {preview.warnings.map((w) => <li key={w}><Badge tone="warning">{w}</Badge></li>)}
              </ul>
            )}
            <div className="sb-pre">{preview.content_preview}</div>
          </section>
        )}
      </div>
    </Dialog>
  );
}
