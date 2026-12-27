import { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import { brainDumpApi, endpoints, type KbSource } from '../services/api';
import { Button, Field, Input, Select, Textarea } from '../design/ui';
import { Check, CircleAlert, LoaderCircle } from '../design/icons';
import './dashboard/dash.css';

interface BrainDumpWidgetProps {
  className?: string;
}

/**
 * Phase 4 (Idea 40): the brain-dump textarea stays a dead-simple autosaving
 * widget, but every save also upserts a *draft* KbDocument on the backend.
 * When a draft exists we show an additive "File as note" card offering
 * title / source / tags plus AI section splitting for long dumps.
 */
export const BrainDumpWidget = ({ className = '' }: BrainDumpWidgetProps) => {
  const [content, setContent] = useState('');
  const [status, setStatus] = useState<'idle' | 'saving' | 'synced' | 'error'>('idle');
  const [linkedDocId, setLinkedDocId] = useState<number | null>(null);
  const [sources, setSources] = useState<KbSource[]>([]);
  const [fileTitle, setFileTitle] = useState('');
  const [fileTags, setFileTags] = useState('');
  const [fileSourceId, setFileSourceId] = useState<string>('');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filedId, setFiledId] = useState<number | null>(null);
  // A failed load leaves the saved dump unknown: editing stays off until a reload succeeds,
  // so a keystroke cannot overwrite it.
  const [loadFailed, setLoadFailed] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Latest value still waiting for the debounce; flushed on unmount.
  const pendingRef = useRef<string | null>(null);
  const isMountedRef = useRef(true);

  const load = useCallback(async () => {
    try {
      const res = await brainDumpApi.get();
      if (isMountedRef.current) {
        setContent(res.content ?? '');
        setLinkedDocId(res.linked_document_id ?? null);
        setLoadFailed(false);
        setStatus('synced');
      }
    } catch {
      if (isMountedRef.current) {
        setLoadFailed(true);
        setStatus('error');
      }
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Sources for the "file into a source" select — only needed once a draft exists.
  useEffect(() => {
    if (linkedDocId == null) return;
    endpoints.kb.sources
      .list()
      .then((r) => {
        if (isMountedRef.current) setSources(r.items);
      })
      .catch(() => {
        // best-effort: the select then only offers "No source (standalone)"
      });
  }, [linkedDocId]);

  const debouncedSave = useCallback((value: string) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setStatus('saving');
    pendingRef.current = value;
    timerRef.current = setTimeout(async () => {
      pendingRef.current = null;
      try {
        const res = await brainDumpApi.save(value);
        if (isMountedRef.current) {
          setStatus('synced');
          const nextLinked = res.linked_document_id ?? null;
          setLinkedDocId(nextLinked);
          // A *new* draft supersedes a previously filed note — reveal its filing
          // card again instead of keeping the stale "Filed" banner.
          setFiledId((prev) => (prev != null && (nextLinked == null || nextLinked !== prev) ? null : prev));
        }
      } catch {
        if (isMountedRef.current) setStatus('error');
      }
    }, 700);
  }, []);

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const val = e.target.value;
      setContent(val);
      debouncedSave(val);
    },
    [debouncedSave],
  );

  useEffect(() => {
    // StrictMode (dev) mounts → unmounts → remounts every component. The
    // cleanup below flips this ref off, so it MUST be flipped back on here —
    // otherwise the async load in the sibling effect resolves against a
    // permanently-false guard and the saved dump never renders.
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
      // Unmounted inside the debounce window: send the pending value now.
      // Nothing is mounted to show an error on, so a failed flush stays silent.
      if (pendingRef.current !== null) {
        void brainDumpApi.save(pendingRef.current).catch(() => {
          // best-effort: the page is gone, there is nowhere to show the failure
        });
      }
      pendingRef.current = null;
    };
  }, []);

  const flash = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 3500);
  };

  const fileAsNote = async () => {
    if (linkedDocId == null) return;
    setBusy('file');
    try {
      const tags = fileTags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      const title = fileTitle.trim() || (content.split('\n')[0] || 'Brain dump').slice(0, 80);
      await endpoints.kb.documents.file(linkedDocId, {
        title,
        source_id: fileSourceId ? Number(fileSourceId) : null,
        tags,
      });
      setFiledId(linkedDocId);
      setNotice(null);
      flash('Filed as a note ✓');
    } catch (e) {
      flash(`File failed: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const splitSections = async () => {
    if (linkedDocId == null) return;
    setBusy('split');
    try {
      const res = await endpoints.kb.documents.split(linkedDocId);
      flash(
        res.sections_applied > 0
          ? `Split into ${res.sections_applied} section${res.sections_applied === 1 ? '' : 's'} ✓ — file it when ready`
          : 'No sections to split — add headings or more paragraphs.',
      );
      // Splitting does NOT file the doc — it stays a draft, so keep the filing card open.
    } catch (e) {
      flash(`Split failed: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const statusIcon = status === 'synced' ? <Check size={14} aria-hidden="true" />
    : status === 'saving' ? <LoaderCircle size={14} className="ds-spin" aria-hidden="true" />
      : status === 'error' ? <CircleAlert size={14} aria-hidden="true" /> : null;
  const statusLabel = status === 'synced' ? 'Synced' : status === 'saving' ? 'Saving…' : status === 'error' ? 'Error' : '';

  return (
    <section className={`md-card ${className}`.trim()} aria-label="Brain dump">
      <div className="md-card-head">
        <div>
          <h2 className="md-card-title">Brain dump</h2>
          <p className="md-card-sub">Autosaves to your vault</p>
        </div>
        <span className="md-meta md-save-status" role="status">{statusIcon} {statusLabel}</span>
      </div>
      <Textarea
        aria-label="Brain dump notes"
        className="md-textarea"
        value={content}
        onChange={handleChange}
        disabled={loadFailed}
        placeholder="Dump your thoughts here…"
        rows={6}
      />
      {loadFailed && (
        <div className="md-card-foot">
          <Button size="sm" variant="secondary" onClick={() => void load()}>Retry</Button>
        </div>
      )}

      {/* Phase 4 (Idea 40): draft → note filing card */}
      {filedId != null ? (
        <div className="md-callout is-info">
          Filed as a note.
          <Link className="md-link" to={`/knowledge-base?doc=${filedId}`}> Open it →</Link>
        </div>
      ) : linkedDocId != null ? (
        <div className="md-callout is-info">
          <div className="md-callout-title">
            File as note{content.length > 600 ? ' · split long dumps into sections' : ''}
          </div>
          <div className="md-form">
            <Field label="Note title" hideLabel>
              <Input placeholder="Note title (default: first line)" value={fileTitle} onChange={(e) => setFileTitle(e.target.value)} />
            </Field>
            <div className="md-form-row">
              <Field label="Source" hideLabel>
                <Select value={fileSourceId} onChange={(e) => setFileSourceId(e.target.value)}>
                  <option value="">No source (standalone)</option>
                  {sources.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Tags" hideLabel>
                <Input placeholder="tags, comma, separated" value={fileTags} onChange={(e) => setFileTags(e.target.value)} />
              </Field>
            </div>
            {notice && <p role="status" className="md-note">{notice}</p>}
            <div className="md-card-foot">
              <Button size="sm" variant="primary" disabled={busy !== null} onClick={() => void fileAsNote()}>
                {busy === 'file' ? 'Filing…' : 'File as note'}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy !== null || content.length < 200}
                title={content.length < 200 ? 'Needs ~200+ characters to split' : 'AI-assisted section splitting'}
                onClick={() => void splitSections()}
              >
                {busy === 'split' ? 'Splitting…' : 'Split sections'}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
};
