import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Header } from '../components/layout/Header';
import { endpoints } from '../services/api';
import type { KbDocument } from '../services/api';
import { writerApi } from '../services/api/endpoints/writer';
import type {
  WriterDraft,
  WriterDraftSummary,
  WriterEditPreset,
  WriterEditProposal,
  WriterEditRequest,
  WriterHunk,
  WriterLength,
  WriterLengthOption,
  WriterOptions,
  WriterPurposeOption,
  WriterRevisionSummary,
} from '../services/api/types/writer';
import { confirmDelete } from '../utils/confirm';

// Fallbacks keep the form usable if GET /api/writer/options is unreachable;
// the server mapping is authoritative whenever it responds.
const FALLBACK_PURPOSES: WriterPurposeOption[] = [
  { key: 'study_notes', label: 'Study notes', description: 'Structured notes to study from.' },
  { key: 'summary', label: 'Summary', description: 'A concise summary of the main points.' },
  { key: 'report', label: 'Report', description: 'A formal report organised by theme.' },
  { key: 'essay', label: 'Essay', description: 'A reasoned essay with an argument.' },
  { key: 'technical_documentation', label: 'Technical documentation', description: 'Precise technical documentation.' },
  { key: 'project_documentation', label: 'Project documentation', description: 'Objectives, scope and decisions.' },
  { key: 'revision_material', label: 'Revision material', description: 'Exam-focused revision notes.' },
];

const FALLBACK_LENGTHS: WriterLengthOption[] = [
  { key: 'short', label: 'Short', description: 'A focused brief document.', min_words: 250, max_words: 400 },
  { key: 'medium', label: 'Medium', description: 'A standard-length document.', min_words: 700, max_words: 1100 },
  { key: 'long', label: 'Long', description: 'A thorough, long-form document.', min_words: 1500, max_words: 2200 },
];

const FALLBACK_EDIT_PRESETS: WriterEditPreset[] = [
  { key: 'clarity', label: 'Clarity', description: 'Improve clarity and flow without changing meaning or facts.' },
  { key: 'grammar', label: 'Grammar', description: 'Fix grammar, spelling and punctuation.' },
  { key: 'shorten', label: 'Shorten', description: 'Make the text more concise without dropping facts or citations.' },
  { key: 'expand', label: 'Expand', description: 'Elaborate on existing points without inventing facts.' },
  { key: 'simplify', label: 'Simplify', description: 'Use simpler words and shorter sentences.' },
  { key: 'structure', label: 'Structure', description: 'Improve organisation, headings and ordering.' },
  { key: 'tone', label: 'Tone', description: 'Make the tone consistent and appropriate.' },
  { key: 'technical_precision', label: 'Technical precision', description: 'Use precise terminology and exact definitions.' },
];

const DEFAULT_LENGTH: WriterLength = 'medium';

const mutedPreStyle: CSSProperties = {
  margin: '0.3rem 0 0',
  padding: '0.25rem 0.4rem',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: '0.76rem',
  color: 'var(--text-muted)',
  whiteSpace: 'pre-wrap',
  overflowX: 'auto',
  minWidth: 0,
};

const hunkRangeLabel = (hunk: WriterHunk): string => {
  if (hunk.old_start_line > hunk.old_end_line) return `insert at line ${hunk.old_start_line}`;
  if (hunk.old_start_line === hunk.old_end_line) return `line ${hunk.old_start_line}`;
  return `lines ${hunk.old_start_line}-${hunk.old_end_line}`;
};

const isWriterLength = (value: string): value is WriterLength =>
  value === 'short' || value === 'medium' || value === 'long';

const formatError = (err: unknown): string => {
  const raw = err instanceof Error ? err.message : String(err);
  // The shared API client prefixes errors with "API <status>: "; show the
  // server's actionable detail to the owner.
  return raw.replace(/^API \d+:\s*/, '') || 'Something went wrong.';
};

const newRequestId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2)}`;
};

const safeFilename = (title: string): string =>
  title.replace(/[^A-Za-z0-9._ -]+/g, '_').replace(/^[ ._]+|[ ._]+$/g, '').slice(0, 80) || 'draft';

const buildMarkdown = (title: string, content: string): string => {
  if (content.trimStart().startsWith('#')) {
    return content.endsWith('\n') ? content : `${content}\n`;
  }
  return `# ${title}\n\n${content}`.trimEnd() + '\n';
};

const downloadMarkdown = (title: string, content: string): void => {
  const text = buildMarkdown(title, content);
  const filename = `${safeFilename(title)}.md`;
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
  const link = document.createElement('a');
  link.download = filename;
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const url = URL.createObjectURL(blob);
    link.href = url;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  } else {
    link.href = `data:text/markdown;charset=utf-8,${encodeURIComponent(text)}`;
    link.click();
  }
};

export const Writer = () => {
  const [options, setOptions] = useState<WriterOptions | null>(null);
  const [drafts, setDrafts] = useState<WriterDraftSummary[]>([]);
  const [draftsLoading, setDraftsLoading] = useState(true);
  // A failed drafts list is an error with Retry, not an empty list (W3 load-state pattern).
  const [draftsError, setDraftsError] = useState(false);
  const [notes, setNotes] = useState<KbDocument[]>([]);
  const [notesLoading, setNotesLoading] = useState(true);
  const [notesError, setNotesError] = useState<string | null>(null);
  const [noteSearch, setNoteSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [selectedTitles, setSelectedTitles] = useState<Record<number, string>>({});

  const [title, setTitle] = useState('');
  const [purpose, setPurpose] = useState('study_notes');
  const [length, setLength] = useState<WriterLength>(DEFAULT_LENGTH);
  const [instructions, setInstructions] = useState('');

  const [active, setActive] = useState<WriterDraft | null>(null);
  const [content, setContent] = useState('');
  const [loadingDraft, setLoadingDraft] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Feature 4b — edit with a diff + version history.
  const [editPreset, setEditPreset] = useState<string | null>(null);
  const [editInstruction, setEditInstruction] = useState('');
  const [editScope, setEditScope] = useState<'document' | 'selection'>('document');
  const [selectedRange, setSelectedRange] = useState<{ start: number; end: number } | null>(null);
  const [proposal, setProposal] = useState<WriterEditProposal | null>(null);
  const [checkedHunks, setCheckedHunks] = useState<Record<string, boolean>>({});
  const [proposing, setProposing] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [proposalStale, setProposalStale] = useState(false);
  const [attributionNeeded, setAttributionNeeded] = useState(false);
  const [attributionMessage, setAttributionMessage] = useState<string | null>(null);
  const [attributionChecked, setAttributionChecked] = useState(false);
  const [pendingAckHunks, setPendingAckHunks] = useState<string[]>([]);
  const [revisions, setRevisions] = useState<WriterRevisionSummary[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<number | null>(null);

  // One idempotency key per generate intent: retrying after a network error
  // returns the draft the server may already have saved instead of creating a
  // duplicate. Cleared on success and whenever the form changes.
  const requestIdRef = useRef<string | null>(null);

  const dirty = active !== null && content !== active.content;
  const titleDirty = active !== null && title.trim() !== active.title;
  const canSave = active !== null && (dirty || titleDirty) && !saving;
  // Any unsaved edit, title included, must block navigation that would discard it.
  const anyDirty = dirty || titleDirty;

  const purposeOptions = options?.purposes ?? FALLBACK_PURPOSES;
  const lengthOptions = options?.lengths ?? FALLBACK_LENGTHS;
  const maxSources = options?.max_sources ?? 10;
  const maxInstructions = options?.max_instructions ?? 2000;
  const editPresets = options?.edit_presets ?? FALLBACK_EDIT_PRESETS;
  const selectedLength = selectedRange ? selectedRange.end - selectedRange.start : 0;
  const hasEditInput = editInstruction.trim().length > 0 || editPreset !== null;
  const addedCount = proposal ? proposal.hunks.reduce((n, h) => n + h.new_lines.length, 0) : 0;
  const removedCount = proposal ? proposal.hunks.reduce((n, h) => n + h.old_lines.length, 0) : 0;
  const checkedCount = proposal
    ? proposal.hunks.filter((h) => checkedHunks[h.id] !== false).length
    : 0;
  const acceptDisabled =
    !proposal ||
    proposal.id === null ||
    dirty ||
    proposalStale ||
    accepting ||
    rejecting ||
    proposing;

  const purposeLabel = useMemo(() => {
    const map: Record<string, string> = {};
    for (const p of purposeOptions) map[p.key] = p.label;
    return (key: string) => map[key] ?? key;
  }, [purposeOptions]);

  const lengthLabel = useMemo(() => {
    const map: Record<string, string> = {};
    for (const l of lengthOptions) map[l.key] = l.label;
    return (key: string) => map[key] ?? key;
  }, [lengthOptions]);

  const loadDrafts = useCallback(async () => {
    setDraftsLoading(true);
    setDraftsError(false);
    try {
      const rows = await writerApi.list();
      setDrafts(rows);
    } catch {
      setDraftsError(true);
    } finally {
      setDraftsLoading(false);
    }
  }, []);

  const loadOptions = useCallback(async () => {
    try {
      const data = await writerApi.options();
      setOptions(data);
      setPurpose((cur) => cur || data.default_purpose);
      setLength((cur) => (cur && isWriterLength(cur) ? cur : data.default_length));
    } catch {
      // Keep the built-in fallback options; the page stays usable.
    }
  }, []);

  const loadNotes = useCallback(async (q: string) => {
    setNotesLoading(true);
    setNotesError(null);
    try {
      const res = await endpoints.kb.documents.list({ q: q.trim() || undefined, page_size: 50 });
      setNotes((res.items ?? []).filter((d) => d.status !== 'deleted'));
    } catch (err) {
      setNotesError(formatError(err));
      setNotes([]);
    } finally {
      setNotesLoading(false);
    }
  }, []);

  const loadRevisions = useCallback(async (draftId?: number) => {
    const id = draftId ?? active?.id;
    if (!id) return;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const rows = await writerApi.revisions(id);
      setRevisions(rows);
    } catch (err) {
      setHistoryError(formatError(err));
    } finally {
      setHistoryLoading(false);
    }
  }, [active?.id]);

  const clearProposal = () => {
    setProposal(null);
    setCheckedHunks({});
    setProposalStale(false);
    setAttributionNeeded(false);
    setAttributionMessage(null);
    setAttributionChecked(false);
    setPendingAckHunks([]);
  };

  const resetHistory = () => {
    setRevisions([]);
    setHistoryOpen(false);
    setHistoryError(null);
    setHistoryLoading(false);
    setRestoringId(null);
  };

  useEffect(() => {
    void loadDrafts();
    void loadOptions();
    void loadNotes('');
  }, [loadDrafts, loadOptions, loadNotes]);

  useEffect(() => {
    if (!anyDirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [anyDirty]);

  const touchForm = () => {
    requestIdRef.current = null;
  };

  const noteTitle = (doc: KbDocument): string => doc.title || doc.path_rel || `Note ${doc.id}`;

  const toggleNote = (doc: KbDocument) => {
    touchForm();
    if (selectedIds.includes(doc.id)) {
      setSelectedIds((ids) => ids.filter((id) => id !== doc.id));
      return;
    }
    if (selectedIds.length >= maxSources) {
      setError(`You can select up to ${maxSources} notes for one draft.`);
      return;
    }
    setSelectedIds((ids) => [...ids, doc.id]);
    setSelectedTitles((titles) => ({ ...titles, [doc.id]: noteTitle(doc) }));
  };

  const removeNote = (id: number) => {
    touchForm();
    setSelectedIds((ids) => ids.filter((x) => x !== id));
  };

  const resetEditor = () => {
    setActive(null);
    setContent('');
    setTitle('');
    setPurpose(options?.default_purpose ?? 'study_notes');
    setLength(options?.default_length ?? DEFAULT_LENGTH);
    setInstructions('');
    setSelectedIds([]);
    setSelectedTitles({});
    requestIdRef.current = null;
    clearProposal();
    resetHistory();
    setEditPreset(null);
    setEditInstruction('');
    setEditScope('document');
    setSelectedRange(null);
  };

  const startNew = () => {
    if (anyDirty && !window.confirm('Discard unsaved changes in the current draft?')) return;
    setError(null);
    setNotice(null);
    resetEditor();
  };

  const applyDraft = (draft: WriterDraft) => {
    setActive(draft);
    setContent(draft.content);
    setTitle(draft.title);
    setPurpose(draft.purpose);
    setLength(isWriterLength(draft.length) ? draft.length : DEFAULT_LENGTH);
    setInstructions(draft.instructions ?? '');
    setSelectedIds(draft.source_document_ids ?? []);
    const titles: Record<number, string> = {};
    for (const source of draft.sources ?? []) titles[source.id] = source.title;
    setSelectedTitles(titles);
    clearProposal();
    resetHistory();
    setEditScope('document');
    setSelectedRange(null);
  };

  const openDraft = async (id: number) => {
    if (active?.id === id) return;
    if (anyDirty && !window.confirm('Discard unsaved changes in the current draft?')) return;
    setLoadingDraft(true);
    setError(null);
    setNotice(null);
    try {
      const draft = await writerApi.get(id);
      applyDraft(draft);
      requestIdRef.current = null;
    } catch (err) {
      setError(formatError(err));
    } finally {
      setLoadingDraft(false);
    }
  };

  const generate = async () => {
    if (generating) return;
    if (!title.trim()) {
      setError('Give your draft a title.');
      return;
    }
    if (selectedIds.length === 0) {
      setError('Select at least one note to draft from.');
      return;
    }
    if (anyDirty && !window.confirm('Discard unsaved changes in the current draft?')) return;

    setGenerating(true);
    setError(null);
    setNotice(null);
    const requestId = requestIdRef.current ?? newRequestId();
    requestIdRef.current = requestId;
    try {
      const draft = await writerApi.create({
        title: title.trim(),
        source_document_ids: selectedIds,
        purpose,
        length,
        instructions: instructions.trim() ? instructions.trim() : null,
        client_request_id: requestId,
      });
      requestIdRef.current = null;
      applyDraft(draft);
      setNotice(
        draft.ai_generated
          ? 'Draft generated. Review the sources and edit it before saving changes.'
          : 'Plain draft created without AI — it collects your selected notes. Edit it as you like.',
      );
      await loadDrafts();
    } catch (err) {
      // Keep the form and selected notes so the owner can retry; the request
      // id is reused, so a draft that was actually saved is not duplicated.
      setError(formatError(err));
    } finally {
      setGenerating(false);
    }
  };

  const saveDraft = async () => {
    if (!active || saving) return;
    if (!title.trim()) {
      setError('Give your draft a title.');
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await writerApi.update(active.id, {
        title: title.trim(),
        content,
        base_content_hash: active.content_hash,
      });
      setActive(updated);
      setContent(updated.content);
      setTitle(updated.title);
      if (proposal && updated.content_hash !== proposal.base_content_hash) {
        // Saving local content changed the draft after the proposal was made.
        setProposalStale(true);
      }
      setNotice('Saved.');
      await loadDrafts();
      if (historyOpen) await loadRevisions(updated.id);
    } catch (err) {
      // Content stays in the editor and remains dirty so nothing is lost.
      setError(formatError(err));
    } finally {
      setSaving(false);
    }
  };

  const deleteDraft = async () => {
    if (!active || deleting) return;
    if (!confirmDelete('this draft')) return;
    setDeleting(true);
    setError(null);
    setNotice(null);
    try {
      await writerApi.remove(active.id);
      resetEditor();
      setNotice('Draft deleted.');
      await loadDrafts();
    } catch (err) {
      setError(formatError(err));
    } finally {
      setDeleting(false);
    }
  };

  const captureSelection = (el: HTMLTextAreaElement) => {
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    if (start < end) {
      setSelectedRange({ start, end });
    } else {
      setSelectedRange(null);
      if (editScope === 'selection') setEditScope('document');
    }
  };

  const proposeEdit = async () => {
    if (!active || proposing || dirty) return;
    if (!hasEditInput) {
      setError('Choose a preset or enter an instruction for the AI edit.');
      return;
    }
    const scope = editScope === 'selection' && selectedRange ? 'selection' : 'document';
    const payload: WriterEditRequest = {
      instruction: editInstruction.trim() ? editInstruction.trim() : null,
      preset: editPreset,
      scope,
      base_content_hash: active.content_hash,
    };
    if (scope === 'selection' && selectedRange) {
      payload.selection_start = selectedRange.start;
      payload.selection_end = selectedRange.end;
      payload.selected_text = active.content.slice(selectedRange.start, selectedRange.end);
    }
    setProposing(true);
    setError(null);
    setNotice(null);
    setAttributionNeeded(false);
    setAttributionMessage(null);
    try {
      const result = await writerApi.proposeEdit(active.id, payload);
      if (!result.changed || result.id === null) {
        clearProposal();
        setNotice('The AI proposed no changes to this draft.');
        return;
      }
      const nextChecked: Record<string, boolean> = {};
      for (const hunk of result.hunks) nextChecked[hunk.id] = true;
      setProposal(result);
      setCheckedHunks(nextChecked);
      setProposalStale(false);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setProposing(false);
    }
  };

  const handleAcceptError = (err: unknown, attempted: string[]) => {
    const raw = err instanceof Error ? err.message : String(err);
    const detail = formatError(err);
    if (raw.includes('API 409')) {
      if (/changed since you loaded/i.test(detail)) {
        setProposalStale(true);
        setError(detail);
      } else if (/already applied|was rejected|no longer matches|integrity check/i.test(detail)) {
        setProposalStale(true);
        setError(detail);
      } else if (/source attribution|acknowledge_attribution_removal/i.test(detail)) {
        setAttributionNeeded(true);
        setAttributionChecked(false);
        setPendingAckHunks(attempted);
        setAttributionMessage(detail);
      } else {
        setError(detail);
      }
    } else {
      setError(detail);
    }
  };

  const acceptProposal = async (hunkIds: string[], acknowledge = false) => {
    if (!active || !proposal || proposal.id === null) return;
    if (accepting || rejecting || dirty || proposalStale) return;
    if (hunkIds.length === 0) {
      setError('Select at least one change to accept.');
      return;
    }
    const total = proposal.hunks.length;
    setAccepting(true);
    setError(null);
    setNotice(null);
    setAttributionNeeded(false);
    setAttributionMessage(null);
    try {
      const result = await writerApi.acceptEdit(active.id, proposal.id, {
        hunk_ids: hunkIds,
        acknowledge_attribution_removal: acknowledge,
      });
      const applied = result.applied_hunk_ids?.length ?? hunkIds.length;
      setActive(result.draft);
      setContent(result.draft.content);
      setTitle(result.draft.title);
      setPurpose(result.draft.purpose);
      setLength(isWriterLength(result.draft.length) ? result.draft.length : DEFAULT_LENGTH);
      setInstructions(result.draft.instructions ?? '');
      setSelectedIds(result.draft.source_document_ids ?? []);
      const titles: Record<number, string> = {};
      for (const source of result.draft.sources ?? []) titles[source.id] = source.title;
      setSelectedTitles(titles);
      clearProposal();
      setSelectedRange(null);
      setEditScope('document');
      setNotice(`Accepted ${applied} of ${total} changes and saved.`);
      await loadDrafts();
      if (historyOpen) await loadRevisions(result.draft.id);
    } catch (err) {
      handleAcceptError(err, hunkIds);
    } finally {
      setAccepting(false);
    }
  };

  const acceptAll = () => {
    if (!proposal) return;
    void acceptProposal(proposal.hunks.map((hunk) => hunk.id));
  };

  const acceptSelected = () => {
    if (!proposal) return;
    const ids = proposal.hunks
      .filter((hunk) => checkedHunks[hunk.id] !== false)
      .map((hunk) => hunk.id);
    if (ids.length === 0) {
      setError('Select at least one change to accept.');
      return;
    }
    void acceptProposal(ids);
  };

  const confirmAttributionAccept = () => {
    if (!attributionChecked || pendingAckHunks.length === 0) return;
    void acceptProposal(pendingAckHunks, true);
  };

  const rejectProposal = async () => {
    if (!active || !proposal || proposal.id === null || rejecting) return;
    setRejecting(true);
    setError(null);
    setNotice(null);
    try {
      await writerApi.rejectEdit(active.id, proposal.id);
      clearProposal();
      setNotice('Proposed edit rejected. The draft is unchanged.');
    } catch (err) {
      setError(formatError(err));
    } finally {
      setRejecting(false);
    }
  };

  const toggleHistory = async () => {
    if (!active) return;
    if (historyOpen) {
      setHistoryOpen(false);
      return;
    }
    setHistoryOpen(true);
    await loadRevisions(active.id);
  };

  const restoreRevision = async (revisionId: number) => {
    if (!active || restoringId !== null) return;
    if (anyDirty) {
      setError('Save or discard your changes before restoring a revision.');
      return;
    }
    if (!window.confirm('Restore this version? The current draft content will be replaced.')) return;
    setRestoringId(revisionId);
    setError(null);
    setNotice(null);
    try {
      const updated = await writerApi.restoreRevision(active.id, revisionId, {
        base_content_hash: active.content_hash,
      });
      applyDraft(updated);
      setHistoryOpen(true);
      setNotice('Version restored.');
      await loadDrafts();
      await loadRevisions(updated.id);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setRestoringId(null);
    }
  };

  const selectedTitle = (id: number): string => selectedTitles[id] ?? `Note ${id}`;
  const grounding = active?.grounding ?? {};
  const warnings = grounding.warnings ?? [];

  return (
    <div className="page-section">
      <Header title="Writer" />
      <p style={{ color: 'var(--text-secondary)', marginBottom: '1rem' }}>
        Draft a longer document from your Second Brain notes, then edit and keep it. Your source notes are never changed.
      </p>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '320px minmax(0, 1fr)',
          gap: '1rem',
          alignItems: 'start',
        }}
      >
        {/* ----- Saved drafts ----- */}
        <aside className="card" style={{ padding: '1rem' }} aria-label="Saved drafts">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
            <h2 style={{ margin: 0, fontSize: '1rem' }}>Your drafts</h2>
            <button type="button" className="btn btn-primary btn-sm" onClick={startNew}>
              New draft
            </button>
          </div>
          {draftsLoading ? (
            <p style={{ color: 'var(--text-muted)', marginTop: '0.75rem' }}>Loading drafts…</p>
          ) : draftsError ? (
            <p style={{ color: 'var(--danger)', marginTop: '0.75rem' }}>
              Could not load your drafts.{' '}
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void loadDrafts()}>Retry</button>
            </p>
          ) : drafts.length === 0 ? (
            <p style={{ color: 'var(--text-muted)', marginTop: '0.75rem' }}>
              No drafts yet. Pick notes and generate your first draft.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', marginTop: '0.75rem' }}>
              {drafts.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => void openDraft(d.id)}
                  aria-pressed={active?.id === d.id}
                  className={`btn btn-sm ${active?.id === d.id ? 'btn-primary' : 'btn-ghost'}`}
                  style={{ textAlign: 'left', display: 'block', width: '100%' }}
                >
                  <span style={{ display: 'block', fontWeight: 600 }}>{d.title}</span>
                  <span style={{ display: 'block', fontSize: '0.72rem', opacity: 0.85 }}>
                    {purposeLabel(d.purpose)} · {lengthLabel(d.length)}
                    {d.ai_generated ? ' · AI' : ' · Plain (no AI)'}
                  </span>
                </button>
              ))}
            </div>
          )}
        </aside>

        {/* ----- Composer + editor ----- */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: '1rem', minWidth: 0 }}>
          {error && (
            <div
              className="card"
              role="alert"
              data-testid="writer-error"
              style={{ padding: '0.75rem 1rem', borderColor: 'var(--danger)', color: 'var(--danger)' }}
            >
              {error}
            </div>
          )}
          {notice && (
            <div
              className="card"
              role="status"
              data-testid="writer-notice"
              style={{ padding: '0.75rem 1rem', borderColor: 'var(--info)', color: 'var(--info)' }}
            >
              {notice}
            </div>
          )}

          <div className="card" style={{ padding: '1rem' }}>
            <h2 style={{ marginTop: 0, fontSize: '1rem' }}>{active ? 'Edit draft' : 'New draft'}</h2>

            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 220px', gap: '0.75rem' }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                Title
                <input
                  aria-label="Title"
                  type="text"
                  value={title}
                  maxLength={300}
                  placeholder="e.g. Cell Biology revision notes"
                  onChange={(e) => {
                    setTitle(e.target.value);
                    touchForm();
                  }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                Purpose
                <select
                  aria-label="Purpose"
                  value={purpose}
                  onChange={(e) => {
                    setPurpose(e.target.value);
                    touchForm();
                  }}
                >
                  {purposeOptions.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div style={{ marginTop: '0.75rem' }}>
              <span style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '0.3rem' }}>
                Length
              </span>
              <div role="group" aria-label="Length" style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                {lengthOptions.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    className={`btn btn-sm ${length === opt.key ? 'btn-primary' : 'btn-ghost'}`}
                    aria-pressed={length === opt.key}
                    title={opt.description}
                    onClick={() => {
                      setLength(opt.key);
                      touchForm();
                    }}
                  >
                    {opt.label}
                    <span style={{ opacity: 0.75, marginLeft: '0.3rem', fontSize: '0.68rem' }}>
                      {opt.min_words}-{opt.max_words}w
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <label
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '0.3rem',
                marginTop: '0.75rem',
                fontSize: '0.8rem',
                color: 'var(--text-secondary)',
              }}
            >
              Instructions (optional)
              <textarea
                aria-label="Instructions"
                value={instructions}
                maxLength={maxInstructions}
                rows={2}
                placeholder="e.g. Focus on definitions and worked examples; keep it exam-focused."
                onChange={(e) => {
                  setInstructions(e.target.value);
                  touchForm();
                }}
              />
            </label>

            {/* ----- Note picker ----- */}
            <div style={{ marginTop: '1rem' }}>
              <h3 style={{ margin: '0 0 0.4rem', fontSize: '0.9rem' }}>
                Source notes{' '}
                <span style={{ color: 'var(--text-muted)', fontSize: '0.75rem', fontWeight: 400 }}>
                  ({selectedIds.length}/{maxSources} selected)
                </span>
              </h3>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void loadNotes(noteSearch);
                }}
                style={{ display: 'flex', gap: '0.4rem' }}
              >
                <input
                  aria-label="Search notes"
                  type="text"
                  value={noteSearch}
                  placeholder="Search your Second Brain notes…"
                  onChange={(e) => setNoteSearch(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button type="submit" className="btn btn-ghost btn-sm">
                  Search
                </button>
              </form>

              {selectedIds.length > 0 && (
                <div
                  aria-label="Selected notes"
                  style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginTop: '0.5rem' }}
                >
                  {selectedIds.map((id) => (
                    <span key={id} className="badge badge-info" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                      {selectedTitle(id)}
                      <button
                        type="button"
                        aria-label={`Remove ${selectedTitle(id)}`}
                        onClick={() => removeNote(id)}
                        style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer', padding: 0 }}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <div
                style={{
                  marginTop: '0.5rem',
                  maxHeight: '190px',
                  overflowY: 'auto',
                  border: '1px solid var(--border)',
                  borderRadius: '8px',
                  padding: '0.35rem 0.55rem',
                }}
              >
                {notesLoading ? (
                  <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>Searching notes…</span>
                ) : notesError ? (
                  <span style={{ color: 'var(--danger)', fontSize: '0.8rem' }}>{notesError}</span>
                ) : notes.length === 0 ? (
                  <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>
                    No notes found in your Second Brain.
                  </span>
                ) : (
                  notes.map((doc) => (
                    <label
                      key={doc.id}
                      style={{ display: 'flex', gap: '0.45rem', alignItems: 'center', padding: '0.25rem 0', fontSize: '0.82rem' }}
                    >
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(doc.id)}
                        onChange={() => toggleNote(doc)}
                        aria-label={`Select ${noteTitle(doc)}`}
                      />
                      <span>{noteTitle(doc)}</span>
                    </label>
                  ))
                )}
              </div>
            </div>

            <div style={{ marginTop: '0.9rem', display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void generate()}
                disabled={generating}
                aria-busy={generating}
              >
                {generating ? 'Generating…' : 'Generate draft'}
              </button>
            </div>
          </div>

          {/* ----- Editable result ----- */}
          {active && (
            <div className="card" style={{ padding: '1rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <h2 style={{ margin: 0, fontSize: '1rem' }}>Draft</h2>
                <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                  <span className={`badge ${active.ai_generated ? 'badge-success' : 'badge-warning'}`}>
                    {active.ai_generated ? 'AI-generated' : 'Plain draft — not AI-generated'}
                  </span>
                  <span className="badge badge-info">{purposeLabel(active.purpose)}</span>
                  <span className="badge badge-info">{lengthLabel(active.length)}</span>
                  {grounding.grounded === false && (
                    <span className="badge badge-danger">Not grounded in the selected notes</span>
                  )}
                </div>
              </div>

              {loadingDraft && (
                <p style={{ color: 'var(--text-muted)' }}>Loading draft…</p>
              )}

              <label htmlFor="writer-content" style={{ display: 'block', marginTop: '0.75rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                Draft content (Markdown)
              </label>
              <textarea
                id="writer-content"
                aria-label="Draft content"
                value={content}
                onChange={(e) => {
                  setContent(e.target.value);
                  setSelectedRange(null);
                  if (editScope === 'selection') setEditScope('document');
                }}
                onSelect={(e) => captureSelection(e.currentTarget)}
                onClick={(e) => captureSelection(e.currentTarget)}
                onKeyUp={(e) => captureSelection(e.currentTarget)}
                rows={22}
                style={{
                  width: '100%',
                  marginTop: '0.3rem',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  fontSize: '0.85rem',
                  lineHeight: 1.55,
                  resize: 'vertical',
                }}
              />

              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.75rem', alignItems: 'center' }}>
                <button type="button" className="btn btn-primary" onClick={() => void saveDraft()} disabled={!canSave}>
                  {saving ? 'Saving…' : 'Save'}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => downloadMarkdown(title.trim() || active.title, content)}
                >
                  Download .md
                </button>
                <button type="button" className="btn btn-ghost" onClick={() => void deleteDraft()} disabled={deleting}>
                  {deleting ? 'Deleting…' : 'Delete'}
                </button>
                {dirty && <span style={{ color: 'var(--warning)', fontSize: '0.78rem' }}>Unsaved changes</span>}
              </div>

              {/* ----- Edit with AI (Feature 4b) ----- */}
              <div
                data-testid="writer-edit-panel"
                aria-label="Edit with AI panel"
                style={{ marginTop: '1rem', borderTop: '1px solid var(--border)', paddingTop: '0.9rem', minWidth: 0 }}
              >
                <h3 style={{ margin: '0 0 0.3rem', fontSize: '0.9rem' }}>Edit with AI</h3>
                <p style={{ margin: '0 0 0.5rem', color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
                  Choose a preset or describe the edit. The AI returns replacement text; Cortex computes the diff from your saved draft.
                </p>
                <div
                  role="group"
                  aria-label="Edit presets"
                  style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginBottom: '0.6rem' }}
                >
                  {editPresets.map((preset) => (
                    <button
                      key={preset.key}
                      type="button"
                      className={`btn btn-sm ${editPreset === preset.key ? 'btn-primary' : 'btn-ghost'}`}
                      aria-pressed={editPreset === preset.key}
                      title={preset.description}
                      onClick={() => setEditPreset((cur) => (cur === preset.key ? null : preset.key))}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  Edit instruction (optional)
                  <textarea
                    aria-label="Edit instruction"
                    value={editInstruction}
                    maxLength={maxInstructions}
                    rows={2}
                    placeholder="e.g. Make the second paragraph more concise."
                    onChange={(e) => setEditInstruction(e.target.value)}
                  />
                </label>
                <div style={{ marginTop: '0.6rem' }}>
                  <span style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '0.3rem' }}>
                    Applying to
                  </span>
                  <div role="group" aria-label="Edit scope" style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className={`btn btn-sm ${editScope === 'document' ? 'btn-primary' : 'btn-ghost'}`}
                      aria-pressed={editScope === 'document'}
                      onClick={() => setEditScope('document')}
                    >
                      Whole document
                    </button>
                    {selectedRange && (
                      <button
                        type="button"
                        className={`btn btn-sm ${editScope === 'selection' ? 'btn-primary' : 'btn-ghost'}`}
                        aria-pressed={editScope === 'selection'}
                        onClick={() => setEditScope('selection')}
                      >
                        Selected text ({selectedLength} chars)
                      </button>
                    )}
                  </div>
                </div>
                {dirty && (
                  <p data-testid="edit-dirty-warning" style={{ margin: '0.5rem 0 0', fontSize: '0.78rem', color: 'var(--warning)' }}>
                    Save your changes before proposing an AI edit.
                  </p>
                )}
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginTop: '0.7rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void proposeEdit()}
                    disabled={!hasEditInput || proposing || dirty || !active}
                    aria-busy={proposing}
                  >
                    {proposing ? 'Proposing edit…' : 'Propose edit'}
                  </button>
                  {!hasEditInput && !dirty && (
                    <span style={{ color: 'var(--text-muted)', fontSize: '0.76rem' }}>
                      Choose a preset or enter an instruction.
                    </span>
                  )}
                </div>
              </div>

              {/* ----- Proposed diff (Feature 4b) ----- */}
              {proposal && (
                <div
                  data-testid="writer-proposal"
                  style={{ marginTop: '1rem', padding: '0.85rem', border: '1px solid var(--info)', borderRadius: '8px', minWidth: 0 }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <h3 style={{ margin: 0, fontSize: '0.9rem' }}>Proposed edit</h3>
                    <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' }}>
                      <span className="badge badge-info">
                        {proposal.scope === 'selection'
                          ? `Selected text (${(proposal.selection_end ?? 0) - (proposal.selection_start ?? 0)} chars)`
                          : 'Whole document'}
                      </span>
                      <span className="badge badge-success" aria-label="Added lines count">+{addedCount}</span>
                      <span className="badge badge-danger" aria-label="Removed lines count">-{removedCount}</span>
                    </div>
                  </div>
                  {proposal.warnings.length > 0 && (
                    <ul
                      data-testid="proposal-warnings"
                      aria-label="Proposal warnings"
                      role="status"
                      style={{ color: 'var(--warning)', fontSize: '0.78rem', margin: '0.5rem 0 0', paddingLeft: '1.1rem' }}
                    >
                      {proposal.warnings.map((warning, index) => (
                        <li key={index}>{warning}</li>
                      ))}
                    </ul>
                  )}
                  {dirty && (
                    <p data-testid="accept-dirty-warning" role="status" style={{ color: 'var(--warning)', fontSize: '0.78rem', margin: '0.5rem 0 0' }}>
                      You have unsaved local edits. Save or discard them before accepting this proposal.
                    </p>
                  )}
                  {proposalStale && (
                    <p data-testid="proposal-stale-warning" role="status" style={{ color: 'var(--warning)', fontSize: '0.78rem', margin: '0.5rem 0 0' }}>
                      This proposal is out of date. Discard it and propose a new edit from the current draft.
                    </p>
                  )}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', marginTop: '0.7rem', minWidth: 0 }}>
                    {proposal.hunks.map((hunk, index) => {
                      const checked = checkedHunks[hunk.id] !== false;
                      return (
                        <div
                          key={hunk.id}
                          data-testid={`hunk-${hunk.id}`}
                          style={{ border: '1px solid var(--border)', borderRadius: '8px', padding: '0.55rem 0.65rem', minWidth: 0 }}
                        >
                          <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8rem', fontWeight: 600 }}>
                            <input
                              type="checkbox"
                              aria-label={`Include change ${index + 1}`}
                              checked={checked}
                              onChange={(e) =>
                                setCheckedHunks((cur) => ({ ...cur, [hunk.id]: e.target.checked }))
                              }
                            />
                            <span>
                              Change {index + 1} · {hunk.kind} · {hunkRangeLabel(hunk)}
                            </span>
                          </label>
                          {hunk.context_before.length > 0 && (
                            <pre aria-label="Context before" style={mutedPreStyle}>
                              {hunk.context_before.map((line) => `  ${line}`).join('\n')}
                            </pre>
                          )}
                          {hunk.kind !== 'insert' && (
                            <div
                              aria-label="Removed lines"
                              data-testid={`removed-${hunk.id}`}
                              style={{
                                marginTop: '0.35rem',
                                background: 'rgba(232, 73, 109, 0.14)',
                                borderLeft: '3px solid var(--danger)',
                                borderRadius: '4px',
                                minWidth: 0,
                                overflowX: 'auto',
                              }}
                            >
                              <pre
                                style={{
                                  margin: 0,
                                  padding: '0.4rem 0.55rem',
                                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                                  fontSize: '0.8rem',
                                  lineHeight: 1.5,
                                  whiteSpace: 'pre-wrap',
                                  overflowX: 'auto',
                                  minWidth: 0,
                                  color: 'var(--danger)',
                                }}
                              >
                                {hunk.old_lines.length > 0
                                  ? hunk.old_lines.map((line) => `- ${line}`).join('\n')
                                  : '- '}
                              </pre>
                            </div>
                          )}
                          {hunk.kind !== 'delete' && (
                            <div
                              aria-label="Added lines"
                              data-testid={`added-${hunk.id}`}
                              style={{
                                marginTop: '0.35rem',
                                background: 'var(--success-muted)',
                                borderLeft: '3px solid var(--success)',
                                borderRadius: '4px',
                                minWidth: 0,
                                overflowX: 'auto',
                              }}
                            >
                              <pre
                                style={{
                                  margin: 0,
                                  padding: '0.4rem 0.55rem',
                                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                                  fontSize: '0.8rem',
                                  lineHeight: 1.5,
                                  whiteSpace: 'pre-wrap',
                                  overflowX: 'auto',
                                  minWidth: 0,
                                  color: 'var(--success)',
                                }}
                              >
                                {hunk.new_lines.length > 0
                                  ? hunk.new_lines.map((line) => `+ ${line}`).join('\n')
                                  : '+ '}
                              </pre>
                            </div>
                          )}
                          {hunk.context_after.length > 0 && (
                            <pre aria-label="Context after" style={mutedPreStyle}>
                              {hunk.context_after.map((line) => `  ${line}`).join('\n')}
                            </pre>
                          )}
                          {(hunk.removed_citations.length > 0 ||
                            hunk.removes_elaboration ||
                            hunk.qualifier_warnings.length > 0) && (
                            <ul
                              aria-label={`Change ${index + 1} warnings`}
                              style={{ color: 'var(--warning)', fontSize: '0.75rem', margin: '0.4rem 0 0', paddingLeft: '1.1rem' }}
                            >
                              {hunk.removed_citations.length > 0 && (
                                <li>
                                  Removes source attribution:{' '}
                                  {hunk.removed_citations.map((id) => `[note:${id}]`).join(', ')}
                                </li>
                              )}
                              {hunk.removes_elaboration && <li>Removes an [elaboration] marker.</li>}
                              {hunk.qualifier_warnings.map((warning, i) => (
                                <li key={i}>{warning}</li>
                              ))}
                            </ul>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {attributionNeeded && (
                    <div
                      role="alert"
                      data-testid="attribution-warning"
                      style={{
                        marginTop: '0.7rem',
                        padding: '0.6rem',
                        border: '1px solid var(--warning)',
                        borderRadius: '8px',
                        color: 'var(--warning)',
                        fontSize: '0.8rem',
                      }}
                    >
                      <p style={{ margin: '0 0 0.4rem' }}>
                        {attributionMessage ?? 'Accepting these changes removes source attribution.'}
                      </p>
                      <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                        <input
                          type="checkbox"
                          aria-label="I understand this removes source attribution"
                          checked={attributionChecked}
                          onChange={(e) => setAttributionChecked(e.target.checked)}
                        />
                        I understand this removes source attribution
                      </label>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        style={{ marginTop: '0.5rem' }}
                        disabled={!attributionChecked || accepting || pendingAckHunks.length === 0}
                        onClick={() => confirmAttributionAccept()}
                      >
                        {accepting ? 'Applying…' : 'Accept anyway'}
                      </button>
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.75rem' }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => acceptAll()}
                      disabled={acceptDisabled || attributionNeeded}
                      aria-busy={accepting}
                    >
                      {accepting ? 'Applying…' : 'Accept all'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => acceptSelected()}
                      disabled={acceptDisabled || attributionNeeded || checkedCount === 0}
                      aria-busy={accepting}
                    >
                      Accept selected
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => void rejectProposal()}
                      disabled={rejecting || accepting}
                      aria-busy={rejecting}
                    >
                      {rejecting ? 'Rejecting…' : 'Reject all'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        clearProposal();
                        setNotice('Proposal discarded.');
                      }}
                    >
                      Discard proposal
                    </button>
                  </div>
                </div>
              )}

              {/* ----- Sources & grounding ----- */}
              <div style={{ marginTop: '1rem' }}>
                <h3 style={{ margin: '0 0 0.3rem', fontSize: '0.9rem' }}>Sources used</h3>
                {active.sources.length === 0 ? (
                  <p style={{ color: 'var(--text-muted)', fontSize: '0.8rem', margin: 0 }}>No source notes recorded.</p>
                ) : (
                  <ul aria-label="Source notes" style={{ margin: 0, paddingLeft: '1.1rem', fontSize: '0.82rem' }}>
                    {active.sources.map((source) => (
                      <li key={source.id}>
                        {source.title}{' '}
                        <span style={{ color: 'var(--text-muted)' }}>
                          (note {source.id}{source.char_count ? `, ${source.char_count.toLocaleString()} chars` : ''})
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {(grounding.cited_source_ids?.length || grounding.uncited_source_ids?.length) ? (
                  <p style={{ color: 'var(--text-secondary)', fontSize: '0.78rem', margin: '0.4rem 0 0' }}>
                    Cited by the draft: {grounding.cited_source_ids?.length ? grounding.cited_source_ids.join(', ') : 'none'}
                    {grounding.uncited_source_ids?.length
                      ? ` · Not cited: ${grounding.uncited_source_ids.join(', ')}`
                      : ''}
                    {grounding.elaboration_markers
                      ? ` · ${grounding.elaboration_markers} elaboration marker(s) [elaboration]`
                      : ''}
                  </p>
                ) : null}
                {warnings.length > 0 && (
                  <ul
                    aria-label="Grounding warnings"
                    data-testid="writer-warnings"
                    style={{ color: 'var(--warning)', fontSize: '0.78rem', margin: '0.4rem 0 0', paddingLeft: '1.1rem' }}
                  >
                    {warnings.map((w, index) => (
                      <li key={index}>{w}</li>
                    ))}
                  </ul>
                )}
              </div>

              {/* ----- Version history (Feature 4b) ----- */}
              <div style={{ marginTop: '1rem', borderTop: '1px solid var(--border)', paddingTop: '0.9rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <h3 style={{ margin: 0, fontSize: '0.9rem' }}>Version history</h3>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => void toggleHistory()}
                    aria-expanded={historyOpen}
                  >
                    {historyOpen ? 'Hide history' : 'Show history'}
                  </button>
                </div>
                {historyOpen && (
                  <div style={{ marginTop: '0.6rem' }}>
                    {dirty && (
                      <p
                        data-testid="restore-dirty-warning"
                        style={{ color: 'var(--warning)', fontSize: '0.78rem', margin: '0 0 0.4rem' }}
                      >
                        Save or discard your changes before restoring a revision.
                      </p>
                    )}
                    {historyLoading ? (
                      <p style={{ color: 'var(--text-muted)', fontSize: '0.8rem', margin: 0 }}>Loading history…</p>
                    ) : historyError ? (
                      <p
                        role="alert"
                        data-testid="history-error"
                        style={{ color: 'var(--danger)', fontSize: '0.8rem', margin: 0 }}
                      >
                        {historyError}
                      </p>
                    ) : revisions.length === 0 ? (
                      <p style={{ color: 'var(--text-muted)', fontSize: '0.8rem', margin: 0 }}>
                        No earlier versions yet.
                      </p>
                    ) : (
                      <ul
                        aria-label="Version history"
                        style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '0.4rem' }}
                      >
                        {revisions.map((rev) => (
                          <li
                            key={rev.id}
                            data-testid={`revision-${rev.id}`}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              gap: '0.5rem',
                              alignItems: 'center',
                              flexWrap: 'wrap',
                              border: '1px solid var(--border)',
                              borderRadius: '8px',
                              padding: '0.45rem 0.6rem',
                              fontSize: '0.78rem',
                            }}
                          >
                            <span>
                              <strong>{rev.origin}</strong> · {rev.char_count.toLocaleString()} chars
                              {rev.created_at ? ` · ${rev.created_at}` : ''}
                            </span>
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              aria-label={`Restore revision ${rev.id}`}
                              disabled={dirty || restoringId !== null}
                              onClick={() => void restoreRevision(rev.id)}
                            >
                              {restoringId === rev.id ? 'Restoring…' : 'Restore'}
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
