import { useEffect, useMemo, useRef, useState } from 'react';
import { usePageActions } from '../app/pageContext';
import { Button, useConfirm, useToast } from '../design/ui';
import { Plus } from '../design/icons';
import { invalidate } from '../data/cache';
import { toApiError, type ApiError } from '../data/errors';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { endpoints } from '../services/api';
import type { KbDocument } from '../services/api';
import { writerApi } from '../services/api/endpoints/writer';
import type {
  WriterDraft,
  WriterEditAcceptResult,
  WriterEditProposal,
  WriterEditRequest,
  WriterLength,
} from '../services/api/types/writer';
import { Composer } from '../components/writer/Composer';
import { DraftEditor } from '../components/writer/DraftEditor';
import { DraftList } from '../components/writer/DraftList';
import { ProposalDiff } from '../components/writer/ProposalDiff';
import { VersionHistory } from '../components/writer/VersionHistory';
import {
  ATTRIBUTION_DETAIL,
  DEFAULT_LENGTH,
  DRAFTS_KEY,
  FALLBACK_EDIT_PRESETS,
  FALLBACK_LENGTHS,
  FALLBACK_PURPOSES,
  REVISIONS_KEY,
  STALE_DETAIL,
  downloadMarkdown,
  isWriterLength,
  newRequestId,
  noteTitle,
} from '../components/writer/writerShared';
import '../components/writer/writer.css';

type AcceptOutcome =
  | { kind: 'applied'; result: WriterEditAcceptResult; total: number }
  | { kind: 'attribution'; detail: string; hunkIds: string[] };

// AI-provider failures come back as 502/503 with an actionable detail ("The AI provider is unavailable: …")
// that ApiError.userMessage hides for 5xx. Show it next to the form, where the retry is (CR-F2-6).
const providerDetail = (e: ApiError): string | null => ((e.status === 502 || e.status === 503) && e.detail ? e.detail : null);

const DISCARD = {
  title: 'Discard unsaved changes?',
  message: 'The open draft has edits that were not saved. They are lost if you continue.',
  confirmLabel: 'Discard changes',
  tone: 'danger',
} as const;

/**
 * Writer tab (`/knowledge-base?tab=writer`): draft a document from Second Brain notes, edit it, propose
 * AI edits as a diff, and keep a version history. Reads go through useRequest, every write through
 * useMutation (success and error toasts carry the server message). Unsaved edits are guarded by a
 * confirm before switching drafts and by `beforeunload`; there is no in-app route blocker because the
 * app uses BrowserRouter (see CR-F2-5).
 */
export const Writer = () => {
  const confirm = useConfirm();
  const { toast } = useToast();

  const options = useRequest(['writer', 'options'], () => writerApi.options(), { staleTime: 5 * 60_000 });
  const drafts = useRequest(DRAFTS_KEY, () => writerApi.list());
  const [noteSearch, setNoteSearch] = useState('');
  const [noteQuery, setNoteQuery] = useState('');
  const notes = useRequest<KbDocument[]>(
    ['writer', 'notes', noteQuery],
    () => endpoints.kb.documents.list({ q: noteQuery.trim() || undefined, page_size: 50 }).then((res) => (res.items ?? []).filter((d) => d.status !== 'deleted')),
    { keepPreviousData: true },
  );

  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [selectedTitles, setSelectedTitles] = useState<Record<number, string>>({});
  const [title, setTitle] = useState('');
  const [purpose, setPurpose] = useState('study_notes');
  const [length, setLength] = useState<WriterLength>(DEFAULT_LENGTH);
  const [instructions, setInstructions] = useState('');

  const [active, setActive] = useState<WriterDraft | null>(null);
  const [content, setContent] = useState('');
  // Form-level problems the owner can fix (missing title, too many notes). Server outcomes are toasts.
  const [error, setError] = useState<string | null>(null);

  const [editPreset, setEditPreset] = useState<string | null>(null);
  const [editInstruction, setEditInstruction] = useState('');
  const [editScope, setEditScope] = useState<'document' | 'selection'>('document');
  const [selectedRange, setSelectedRange] = useState<{ start: number; end: number } | null>(null);
  const [proposal, setProposal] = useState<WriterEditProposal | null>(null);
  const [checkedHunks, setCheckedHunks] = useState<Record<string, boolean>>({});
  const [proposalStale, setProposalStale] = useState(false);
  const [attributionNeeded, setAttributionNeeded] = useState(false);
  const [attributionMessage, setAttributionMessage] = useState<string | null>(null);
  const [attributionChecked, setAttributionChecked] = useState(false);
  const [pendingAckHunks, setPendingAckHunks] = useState<string[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [restoringId, setRestoringId] = useState<number | null>(null);

  // One idempotency key per generate intent: retrying after a network error returns the draft the
  // server may already have saved instead of creating a duplicate. Cleared on success and whenever
  // the form changes.
  const requestIdRef = useRef<string | null>(null);
  const touchForm = () => {
    requestIdRef.current = null;
  };

  const revisions = useRequest(
    active ? [...REVISIONS_KEY, active.id] : null,
    () => writerApi.revisions(active?.id ?? 0),
    { enabled: historyOpen && active !== null },
  );

  const dirty = active !== null && content !== active.content;
  const titleDirty = active !== null && title.trim() !== active.title;
  const canSave = active !== null && (dirty || titleDirty);
  // Any unsaved edit, title included, must block navigation that would discard it.
  const anyDirty = dirty || titleDirty;

  const opts = options.data;
  const purposeOptions = opts?.purposes ?? FALLBACK_PURPOSES;
  const lengthOptions = opts?.lengths ?? FALLBACK_LENGTHS;
  const maxSources = opts?.max_sources ?? 10;
  const maxInstructions = opts?.max_instructions ?? 2000;
  const editPresets = opts?.edit_presets ?? FALLBACK_EDIT_PRESETS;
  const hasEditInput = editInstruction.trim().length > 0 || editPreset !== null;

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

  useEffect(() => {
    if (!anyDirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [anyDirty]);

  // ---- writes --------------------------------------------------------------------------------
  // Payloads are written out at the call so the API contract audit can read the keys sent.
  const open = useMutation((id: number) => writerApi.get(id), { error: 'Could not open the draft' });
  const generate = useMutation(
    (v: { title: string; ids: number[]; purpose: string; length: WriterLength; instructions: string | null; requestId: string }) =>
      writerApi.create({
        title: v.title,
        source_document_ids: v.ids,
        purpose: v.purpose,
        length: v.length,
        instructions: v.instructions,
        client_request_id: v.requestId,
      }),
    {
      invalidate: [DRAFTS_KEY],
      error: 'Could not generate the draft',
      success: (d) => (d.ai_generated
        ? 'Draft generated. Review the sources and edit it before saving changes.'
        : 'Plain draft created without AI — it collects your selected notes. Edit it as you like.'),
    },
  );
  const save = useMutation(
    (v: { id: number; title: string; content: string; hash: string }) =>
      writerApi.update(v.id, { title: v.title, content: v.content, base_content_hash: v.hash }),
    { invalidate: [DRAFTS_KEY, REVISIONS_KEY], success: 'Saved.', error: 'Could not save the draft' },
  );
  const remove = useMutation((id: number) => writerApi.remove(id), { invalidate: [DRAFTS_KEY], success: 'Draft deleted.', error: 'Could not delete the draft' });
  const propose = useMutation((v: { id: number; payload: WriterEditRequest }) => writerApi.proposeEdit(v.id, v.payload), {
    error: 'Could not propose an edit',
    success: (r) => (!r.changed || r.id === null ? 'The AI proposed no changes to this draft.' : 'Edit proposed. Review the changes below.'),
  });
  const accept = useMutation(
    async (v: { draftId: number; proposalId: number; hunkIds: string[]; acknowledge: boolean; total: number }): Promise<AcceptOutcome> => {
      try {
        const result = await writerApi.acceptEdit(v.draftId, v.proposalId, {
          hunk_ids: v.hunkIds,
          acknowledge_attribution_removal: v.acknowledge,
        });
        return { kind: 'applied', result, total: v.total };
      } catch (e) {
        const err = toApiError(e);
        // Not a failure: the server asks the owner to acknowledge removing source attribution.
        if (err.status === 409 && ATTRIBUTION_DETAIL.test(err.detail ?? '')) {
          return { kind: 'attribution', detail: err.detail ?? '', hunkIds: v.hunkIds };
        }
        throw e;
      }
    },
    { error: 'Could not apply the edit' },
  );
  const reject = useMutation((v: { draftId: number; proposalId: number }) => writerApi.rejectEdit(v.draftId, v.proposalId), {
    success: 'Proposed edit rejected. The draft is unchanged.',
    error: 'Could not reject the edit',
  });
  const restore = useMutation(
    (v: { id: number; revisionId: number; hash: string }) => writerApi.restoreRevision(v.id, v.revisionId, { base_content_hash: v.hash }),
    { invalidate: [DRAFTS_KEY, REVISIONS_KEY], success: 'Version restored.', error: 'Could not restore the version' },
  );

  // ---- local state helpers -------------------------------------------------------------------
  const clearProposal = () => {
    setProposal(null);
    setCheckedHunks({});
    setProposalStale(false);
    setAttributionNeeded(false);
    setAttributionMessage(null);
    setAttributionChecked(false);
    setPendingAckHunks([]);
  };

  const resetEditor = () => {
    setActive(null);
    setContent('');
    setTitle('');
    setPurpose(opts?.default_purpose ?? 'study_notes');
    setLength(opts?.default_length ?? DEFAULT_LENGTH);
    setInstructions('');
    setSelectedIds([]);
    setSelectedTitles({});
    requestIdRef.current = null;
    clearProposal();
    setHistoryOpen(false);
    setEditPreset(null);
    setEditInstruction('');
    setEditScope('document');
    setSelectedRange(null);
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
    setHistoryOpen(false);
    setEditScope('document');
    setSelectedRange(null);
  };

  // Switching or starting a draft replaces the open editor; unsaved edits need an explicit OK.
  const discardOk = async () => !anyDirty || confirm(DISCARD);

  const startNew = async () => {
    if (!(await discardOk())) return;
    setError(null);
    resetEditor();
  };
  usePageActions(
    <Button variant="primary" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={() => void startNew()}>
      New draft
    </Button>,
  );

  const openDraft = async (id: number) => {
    if (active?.id === id) return;
    if (!(await discardOk())) return;
    setError(null);
    const r = await open.mutate(id);
    if (r.ok) {
      applyDraft(r.data);
      requestIdRef.current = null;
    }
  };

  const toggleNote = (doc: KbDocument) => {
    touchForm();
    setError(null);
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

  const generateDraft = async () => {
    if (generate.isPending) return;
    if (!title.trim()) {
      setError('Give your draft a title.');
      return;
    }
    if (selectedIds.length === 0) {
      setError('Select at least one note to draft from.');
      return;
    }
    if (!(await discardOk())) return;
    setError(null);
    const requestId = requestIdRef.current ?? newRequestId();
    requestIdRef.current = requestId;
    const r = await generate.mutate({
      title: title.trim(),
      ids: selectedIds,
      purpose,
      length,
      instructions: instructions.trim() ? instructions.trim() : null,
      requestId,
    });
    if (r.ok) {
      requestIdRef.current = null;
      applyDraft(r.data);
    } else {
      setError(providerDetail(r.error));
    }
    // On failure the form and selected notes stay; Retry reuses the same request id, so a draft the
    // server did save is returned instead of duplicated.
  };

  const saveDraft = async () => {
    if (!active || save.isPending) return;
    if (!title.trim()) {
      setError('Give your draft a title.');
      return;
    }
    setError(null);
    const r = await save.mutate({ id: active.id, title: title.trim(), content, hash: active.content_hash });
    // On failure the content stays in the editor and remains dirty, so nothing is lost.
    if (!r.ok) return;
    setActive(r.data);
    setContent(r.data.content);
    setTitle(r.data.title);
    // Saving local content changed the draft after the proposal was made.
    if (proposal && r.data.content_hash !== proposal.base_content_hash) setProposalStale(true);
  };

  const deleteDraft = async () => {
    if (!active || remove.isPending) return;
    const ok = await confirm({
      title: 'Delete this draft?',
      message: 'The draft and its version history are removed. This cannot be undone.',
      confirmLabel: 'Delete draft',
      tone: 'danger',
    });
    if (!ok) return;
    setError(null);
    const r = await remove.mutate(active.id);
    if (r.ok) resetEditor();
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

  const editContent = (value: string) => {
    setContent(value);
    setSelectedRange(null);
    if (editScope === 'selection') setEditScope('document');
  };

  const proposeEdit = async () => {
    if (!active || propose.isPending || dirty) return;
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
    setError(null);
    setAttributionNeeded(false);
    setAttributionMessage(null);
    const r = await propose.mutate({ id: active.id, payload });
    if (!r.ok) {
      setError(providerDetail(r.error));
      return;
    }
    if (!r.data.changed || r.data.id === null) {
      clearProposal();
      return;
    }
    const nextChecked: Record<string, boolean> = {};
    for (const hunk of r.data.hunks) nextChecked[hunk.id] = true;
    setProposal(r.data);
    setCheckedHunks(nextChecked);
    setProposalStale(false);
  };

  const acceptProposal = async (hunkIds: string[], acknowledge = false) => {
    if (!active || !proposal || proposal.id === null) return;
    if (accept.isPending || reject.isPending || dirty || proposalStale) return;
    if (hunkIds.length === 0) {
      setError('Select at least one change to accept.');
      return;
    }
    setError(null);
    setAttributionNeeded(false);
    setAttributionMessage(null);
    const r = await accept.mutate({ draftId: active.id, proposalId: proposal.id, hunkIds, acknowledge, total: proposal.hunks.length });
    if (!r.ok) {
      setError(providerDetail(r.error));
      // 409: the draft or the proposal moved on, so this proposal can no longer be applied.
      if (r.error.status === 409 && STALE_DETAIL.test(r.error.detail ?? '')) setProposalStale(true);
      return;
    }
    if (r.data.kind === 'attribution') {
      setAttributionNeeded(true);
      setAttributionChecked(false);
      setPendingAckHunks(r.data.hunkIds);
      setAttributionMessage(r.data.detail);
      return;
    }
    const { result, total } = r.data;
    const applied = result.applied_hunk_ids?.length ?? hunkIds.length;
    applyDraft(result.draft);
    invalidate(DRAFTS_KEY);
    invalidate(REVISIONS_KEY);
    toast(`Accepted ${applied} of ${total} changes and saved.`, 'success');
  };

  const acceptSelected = () => {
    if (!proposal) return;
    const ids = proposal.hunks.filter((h) => checkedHunks[h.id] !== false).map((h) => h.id);
    if (ids.length === 0) {
      setError('Select at least one change to accept.');
      return;
    }
    void acceptProposal(ids);
  };

  const rejectProposal = async () => {
    if (!active || !proposal || proposal.id === null || reject.isPending) return;
    setError(null);
    const r = await reject.mutate({ draftId: active.id, proposalId: proposal.id });
    if (r.ok) clearProposal();
  };

  const restoreRevision = async (revisionId: number) => {
    if (!active || restoringId !== null) return;
    if (anyDirty) {
      setError('Save or discard your changes before restoring a revision.');
      return;
    }
    const ok = await confirm({
      title: 'Restore this version?',
      message: 'The current draft content will be replaced. Your current version stays in the history.',
      confirmLabel: 'Restore version',
    });
    if (!ok) return;
    setError(null);
    setRestoringId(revisionId);
    const r = await restore.mutate({ id: active.id, revisionId, hash: active.content_hash });
    setRestoringId(null);
    if (r.ok) {
      applyDraft(r.data);
      setHistoryOpen(true);
    }
  };

  const selectedTitle = (id: number): string => selectedTitles[id] ?? `Note ${id}`;
  const selectedChars = selectedRange ? selectedRange.end - selectedRange.start : 0;
  const acceptDisabled = !proposal || proposal.id === null || dirty || proposalStale || accept.isPending || reject.isPending || propose.isPending;

  return (
    <div className="wr">
      <DraftList
        drafts={drafts}
        activeId={active?.id ?? null}
        busy={open.isPending}
        purposeLabel={purposeLabel}
        lengthLabel={lengthLabel}
        onOpen={(id) => void openDraft(id)}
      />

      <div className="wr-main">
        {error && (
          <div className="wr-alert" role="alert" data-testid="writer-error">
            {error}
          </div>
        )}

        <Composer
          editing={active !== null}
          title={title}
          onTitle={(v) => { setTitle(v); touchForm(); }}
          purpose={purpose}
          onPurpose={(v) => { setPurpose(v); touchForm(); }}
          length={length}
          onLength={(v) => { setLength(v); touchForm(); }}
          instructions={instructions}
          onInstructions={(v) => { setInstructions(v); touchForm(); }}
          purposeOptions={purposeOptions}
          lengthOptions={lengthOptions}
          maxSources={maxSources}
          maxInstructions={maxInstructions}
          notes={notes}
          noteSearch={noteSearch}
          onNoteSearch={setNoteSearch}
          onRunSearch={() => setNoteQuery(noteSearch)}
          selectedIds={selectedIds}
          selectedTitle={selectedTitle}
          onToggleNote={toggleNote}
          onRemoveNote={(id) => { touchForm(); setSelectedIds((ids) => ids.filter((x) => x !== id)); }}
          generating={generate.isPending}
          onGenerate={() => void generateDraft()}
        />

        {active && (
          <DraftEditor
            active={active}
            content={content}
            onContent={editContent}
            onSelect={captureSelection}
            dirty={dirty}
            canSave={canSave && !save.isPending}
            saving={save.isPending}
            deleting={remove.isPending}
            loading={open.isPending}
            onSave={() => void saveDraft()}
            onDownload={() => downloadMarkdown(title.trim() || active.title, content)}
            onDelete={() => void deleteDraft()}
            purposeLabel={purposeLabel(active.purpose)}
            lengthLabel={lengthLabel(active.length)}
            presets={editPresets}
            preset={editPreset}
            onPreset={setEditPreset}
            instruction={editInstruction}
            onInstruction={setEditInstruction}
            maxInstructions={maxInstructions}
            scope={editScope}
            onScope={setEditScope}
            selectedChars={selectedChars}
            hasSelection={selectedRange !== null}
            hasEditInput={hasEditInput}
            proposing={propose.isPending}
            onPropose={() => void proposeEdit()}
            proposal={proposal && (
              <ProposalDiff
                proposal={proposal}
                checked={checkedHunks}
                onCheck={(id, value) => setCheckedHunks((cur) => ({ ...cur, [id]: value }))}
                dirty={dirty}
                stale={proposalStale}
                attributionNeeded={attributionNeeded}
                attributionMessage={attributionMessage}
                attributionChecked={attributionChecked}
                onAttributionChecked={setAttributionChecked}
                canAcceptAnyway={pendingAckHunks.length > 0}
                onAcceptAnyway={() => { if (attributionChecked && pendingAckHunks.length > 0) void acceptProposal(pendingAckHunks, true); }}
                accepting={accept.isPending}
                rejecting={reject.isPending}
                acceptDisabled={acceptDisabled}
                onAcceptAll={() => void acceptProposal(proposal.hunks.map((h) => h.id))}
                onAcceptSelected={acceptSelected}
                onReject={() => void rejectProposal()}
                onDiscard={() => { clearProposal(); toast('Proposal discarded.', 'info'); }}
              />
            )}
            history={(
              <VersionHistory
                open={historyOpen}
                onToggle={() => setHistoryOpen((o) => !o)}
                revisions={revisions}
                dirty={dirty}
                restoringId={restoringId}
                onRestore={(id) => void restoreRevision(id)}
              />
            )}
          />
        )}
      </div>
    </div>
  );
};
