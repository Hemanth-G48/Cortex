import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { Writer } from '../pages/Writer';
import { ApiError } from '../data/errors';
import { readCss } from './cssTokens';
import { renderSb } from './renderSecondBrain';
import { endpoints } from '../services/api';
import { writerApi } from '../services/api/endpoints/writer';
import type {
  WriterDraft,
  WriterDraftSummary,
  WriterEditProposal,
  WriterHunk,
  WriterOptions,
  WriterRevisionSummary,
} from '../services/api/types/writer';

vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      documents: {
        list: vi.fn(),
      },
    },
  },
}));

vi.mock('../services/api/endpoints/writer', () => ({
  writerApi: {
    options: vi.fn(),
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    proposeEdit: vi.fn(),
    getEdit: vi.fn(),
    acceptEdit: vi.fn(),
    rejectEdit: vi.fn(),
    revisions: vi.fn(),
    revision: vi.fn(),
    restoreRevision: vi.fn(),
  },
}));

const documentsList = endpoints.kb.documents.list as unknown as ReturnType<typeof vi.fn>;
const api = writerApi as unknown as Record<string, ReturnType<typeof vi.fn>>;

const PRESETS = [
  { key: 'clarity', label: 'Clarity', description: 'Clarify.' },
  { key: 'grammar', label: 'Grammar', description: 'Fix grammar.' },
  { key: 'shorten', label: 'Shorten', description: 'Shorten.' },
  { key: 'expand', label: 'Expand', description: 'Expand.' },
  { key: 'simplify', label: 'Simplify', description: 'Simplify.' },
  { key: 'structure', label: 'Structure', description: 'Restructure.' },
  { key: 'tone', label: 'Tone', description: 'Adjust tone.' },
  { key: 'technical_precision', label: 'Technical precision', description: 'Precise terms.' },
];

const OPTIONS: WriterOptions = {
  purposes: [
    { key: 'study_notes', label: 'Study notes', description: 'Structured notes.' },
    { key: 'summary', label: 'Summary', description: 'A concise summary.' },
  ],
  lengths: [
    { key: 'short', label: 'Short', description: 'Brief.', min_words: 250, max_words: 400 },
    { key: 'medium', label: 'Medium', description: 'Standard.', min_words: 700, max_words: 1100 },
    { key: 'long', label: 'Long', description: 'Long-form.', min_words: 1500, max_words: 2200 },
  ],
  default_purpose: 'study_notes',
  default_length: 'medium',
  max_sources: 10,
  max_source_chars: 60000,
  max_instructions: 2000,
  edit_presets: PRESETS,
};

const DOCS = [{ id: 11, title: 'Cell Biology', status: 'new', path_rel: 'cell.md' }];

const makeDraft = (overrides: Partial<WriterDraft> = {}): WriterDraft => ({
  id: 1,
  content_hash: 'hash-base',
  title: 'Cell draft',
  purpose: 'study_notes',
  length: 'medium',
  instructions: 'Focus on definitions.',
  content: '# Cell draft\n\nCells are the unit of life [note:11].',
  previous_content: null,
  ai_generated: true,
  generator: 'ai',
  client_request_id: 'req-1',
  source_document_ids: [11],
  sources: [{ id: 11, title: 'Cell Biology', path_rel: 'cell.md', char_count: 120 }],
  grounding: {
    cited_source_ids: [11],
    uncited_source_ids: [],
    invalid_citations: [],
    grounded: true,
    fully_cited: true,
    elaboration_markers: 0,
    warnings: [],
  },
  created_at: '2026-12-15T10:00:00',
  updated_at: '2026-12-15T10:00:00',
  ...overrides,
});

const makeSummary = (overrides: Partial<WriterDraftSummary> = {}): WriterDraftSummary => {
  const draft = makeDraft();
  return {
    id: draft.id,
    content_hash: draft.content_hash,
    title: draft.title,
    purpose: draft.purpose,
    length: draft.length,
    instructions: draft.instructions,
    ai_generated: draft.ai_generated,
    generator: draft.generator,
    client_request_id: draft.client_request_id,
    source_document_ids: draft.source_document_ids,
    sources: draft.sources,
    grounding: draft.grounding,
    created_at: draft.created_at,
    updated_at: draft.updated_at,
    ...overrides,
  };
};

const makeHunk = (overrides: Partial<WriterHunk> = {}): WriterHunk => ({
  id: 'h0-aaaaaaaaaa',
  kind: 'replace',
  old_start_line: 1,
  old_end_line: 1,
  new_start_line: 1,
  new_end_line: 1,
  old_lines: ['Alpha line'],
  new_lines: ['Alpha revised'],
  old_text: 'Alpha line',
  new_text: 'Alpha revised',
  context_before: [],
  context_after: [],
  removed_citations: [],
  added_citations: [],
  removes_elaboration: false,
  qualifier_warnings: [],
  ...overrides,
});

const HUNKS: WriterHunk[] = [
  makeHunk({ id: 'h0-aaaaaaaaaa' }),
  makeHunk({
    id: 'h1-bbbbbbbbbb',
    kind: 'insert',
    old_start_line: 3,
    old_end_line: 2,
    new_start_line: 3,
    new_end_line: 3,
    old_lines: [],
    new_lines: ['Added line'],
    old_text: '',
    new_text: 'Added line',
  }),
];

const makeProposal = (overrides: Partial<WriterEditProposal> = {}): WriterEditProposal => ({
  id: 7,
  draft_id: 1,
  status: 'pending',
  scope: 'document',
  selection_start: null,
  selection_end: null,
  base_content_hash: 'hash-base',
  proposed_content_hash: 'hash-new',
  instruction: 'Improve this',
  preset: 'clarity',
  changed: true,
  hunks: HUNKS,
  warnings: [],
  created_at: '2026-12-15T10:05:00',
  ...overrides,
});

const makeRevision = (overrides: Partial<WriterRevisionSummary> = {}): WriterRevisionSummary => ({
  id: 5,
  draft_id: 1,
  origin: 'initial',
  content_hash: 'hash-old',
  char_count: 42,
  proposal_id: null,
  created_at: '2026-12-15T10:00:00',
  ...overrides,
});

const httpError = (status: number, detail: string) =>
  new ApiError({ kind: 'http', status, detail, method: 'POST', message: `API ${status}: ${detail}` });

// Vitest turns CSS imports into an empty string, so the stylesheet is read directly.
const WRITER_CSS = readCss('../components/writer/writer.css');
const cssRule = (selector: string): string => {
  const at = WRITER_CSS.indexOf(`${selector} {`);
  if (at < 0) throw new Error(`No rule for ${selector} in writer.css`);
  return WRITER_CSS.slice(at, WRITER_CSS.indexOf('}', at));
};

const openDraft = async (draft: WriterDraft = makeDraft()) => {
  api.list.mockResolvedValue([makeSummary()]);
  api.get.mockResolvedValue(draft);
  renderSb(<Writer />, 'writer');
  await waitFor(() => expect(screen.getByRole('button', { name: /Cell draft/ })).toBeInTheDocument());
  fireEvent.click(screen.getByRole('button', { name: /Cell draft/ }));
  await waitFor(() => expect(screen.getByLabelText('Draft content')).toHaveValue(draft.content));
};

const proposePreset = async (presetLabel: string = 'Clarity') => {
  const presetButton = screen.getByRole('button', { name: presetLabel });
  if (presetButton.getAttribute('aria-pressed') !== 'true') {
    fireEvent.click(presetButton);
  }
  fireEvent.click(screen.getByRole('button', { name: 'Propose edit' }));
};

describe('Writer edit with a diff', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    documentsList.mockResolvedValue({ items: DOCS, total: DOCS.length, page: 1, page_size: 50 });
    api.options.mockResolvedValue(OPTIONS);
    api.list.mockResolvedValue([]);
    api.get.mockResolvedValue(makeDraft());
    api.create.mockResolvedValue(makeDraft());
    api.update.mockImplementation((id: number, data: Partial<WriterDraft>) =>
      Promise.resolve(
        makeDraft({
          id,
          title: data.title ?? 'Cell draft',
          content: data.content ?? makeDraft().content,
          content_hash: 'hash-saved',
        }),
      ),
    );
    api.remove.mockResolvedValue({ ok: true });
    api.proposeEdit.mockResolvedValue(makeProposal());
    api.getEdit.mockResolvedValue(makeProposal());
    api.acceptEdit.mockImplementation((_draftId: number, _proposalId: number, data: { hunk_ids: string[] }) =>
      Promise.resolve({
        draft: makeDraft({ content: 'Accepted content', content_hash: 'hash-accepted' }),
        applied_hunk_ids: data.hunk_ids,
        warnings: [],
        revision_id: 9,
      }),
    );
    api.rejectEdit.mockResolvedValue({ ok: true, status: 'rejected' });
    api.revisions.mockResolvedValue([]);
    api.restoreRevision.mockResolvedValue(
      makeDraft({ content: 'Restored content', content_hash: 'hash-restored' }),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders presets from options, controls Propose state, shows loading, and sends document payload with base_content_hash', async () => {
    await openDraft();
    for (const preset of PRESETS) {
      expect(screen.getByRole('button', { name: preset.label })).toBeInTheDocument();
    }
    const propose = screen.getByRole('button', { name: 'Propose edit' });
    expect(propose).toBeDisabled();
    expect(screen.getByText('Choose a preset or enter an instruction.')).toBeInTheDocument();

    // Selecting a preset enables Propose; toggling it off disables again.
    fireEvent.click(screen.getByRole('button', { name: 'Clarity' }));
    expect(screen.getByRole('button', { name: 'Clarity' })).toHaveAttribute('aria-pressed', 'true');
    expect(propose).not.toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Clarity' }));
    expect(propose).toBeDisabled();
    // Typing an instruction alone also enables it.
    fireEvent.change(screen.getByLabelText('Edit instruction'), { target: { value: 'Tighten it' } });
    expect(propose).not.toBeDisabled();
    fireEvent.change(screen.getByLabelText('Edit instruction'), { target: { value: '' } });
    expect(propose).toBeDisabled();

    let resolvePropose!: (value: WriterEditProposal) => void;
    api.proposeEdit.mockImplementation(
      () =>
        new Promise<WriterEditProposal>((resolve) => {
          resolvePropose = resolve;
        }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Clarity' }));
    fireEvent.click(propose);
    const busy = await screen.findByRole('button', { name: 'Proposing edit…' });
    // A loading Button is aria-disabled (it keeps focus) rather than natively disabled.
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    expect(busy).toHaveAttribute('aria-busy', 'true');
    await waitFor(() => expect(api.proposeEdit).toHaveBeenCalledTimes(1));
    expect(api.proposeEdit).toHaveBeenCalledWith(1, {
      instruction: null,
      preset: 'clarity',
      scope: 'document',
      base_content_hash: 'hash-base',
    });
    resolvePropose(makeProposal());
    await waitFor(() => expect(screen.getByText('Proposed edit')).toBeInTheDocument());
    expect(screen.getByLabelText('Include change 1')).toBeChecked();
    expect(screen.getByLabelText('Include change 2')).toBeChecked();
  });

  it('uses the fallback preset list when options fails', async () => {
    api.options.mockRejectedValueOnce(new Error('API 503: offline'));
    await openDraft();
    for (const preset of PRESETS) {
      expect(screen.getByRole('button', { name: preset.label })).toBeInTheDocument();
    }
    const propose = screen.getByRole('button', { name: 'Propose edit' });
    expect(propose).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Technical precision' }));
    expect(propose).not.toBeDisabled();
  });

  it('blocks proposing while the draft has unsaved local edits and resumes after saving', async () => {
    await openDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Clarity' }));
    const propose = screen.getByRole('button', { name: 'Propose edit' });
    expect(propose).not.toBeDisabled();

    fireEvent.change(screen.getByLabelText('Draft content'), { target: { value: 'Local unsaved edit.' } });
    expect(screen.getByTestId('edit-dirty-warning')).toHaveTextContent(
      'Save your changes before proposing an AI edit.',
    );
    expect(propose).toBeDisabled();
    fireEvent.click(propose);
    expect(api.proposeEdit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.update).toHaveBeenCalledWith(1, {
        title: 'Cell draft',
        content: 'Local unsaved edit.',
        base_content_hash: 'hash-base',
      }),
    );
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Propose edit' })).not.toBeDisabled();
  });

  it('tracks a textarea selection and sends selection offsets and selected_text', async () => {
    const draft = makeDraft();
    await openDraft(draft);
    expect(screen.queryByRole('button', { name: /Selected text/ })).not.toBeInTheDocument();
    const textarea = screen.getByLabelText('Draft content') as HTMLTextAreaElement;
    const start = draft.content.indexOf('Cells');
    const end = start + 'Cells are'.length;
    textarea.setSelectionRange(start, end);
    fireEvent.keyUp(textarea);
    const scopeButton = screen.getByRole('button', { name: `Selected text (${end - start} chars)` });
    fireEvent.click(scopeButton);
    expect(scopeButton).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Clarity' }));
    api.proposeEdit.mockResolvedValueOnce(
      makeProposal({
        scope: 'selection',
        selection_start: start,
        selection_end: end,
        instruction: null,
        preset: 'clarity',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Propose edit' }));
    await waitFor(() => expect(api.proposeEdit).toHaveBeenCalledTimes(1));
    expect(api.proposeEdit).toHaveBeenCalledWith(1, {
      instruction: null,
      preset: 'clarity',
      scope: 'selection',
      selection_start: start,
      selection_end: end,
      selected_text: draft.content.slice(start, end),
      base_content_hash: draft.content_hash,
    });
    await waitFor(() => expect(screen.getByTestId('writer-proposal')).toBeInTheDocument());
    expect(screen.getByTestId('writer-proposal')).toHaveTextContent('Selected text');
  });

  it('renders unmistakable additions and deletions with signs, aria labels, warnings, checkboxes and 1366-safe styles', async () => {
    const warnedHunk = makeHunk({
      id: 'h0-warned0000',
      old_lines: ['Beta may help [note:11].'],
      new_lines: ['Beta helps.'],
      old_text: 'Beta may help [note:11].',
      new_text: 'Beta helps.',
      removed_citations: [11],
      qualifier_warnings: ["removed qualifier: 'may'"],
    });
    api.proposeEdit.mockResolvedValueOnce(
      makeProposal({
        hunks: [warnedHunk],
        warnings: [
          'Change 1 removes source attribution [note:11]. Accepting it requires explicit acknowledgement.',
          "Change 1: removed qualifier: 'may'.",
        ],
      }),
    );
    await openDraft();
    await proposePreset('Clarity');
    const proposalBox = await screen.findByTestId('writer-proposal');
    expect(proposalBox).toHaveTextContent('+1');
    expect(proposalBox).toHaveTextContent('-1');

    const removed = screen.getByLabelText('Removed lines');
    const added = screen.getByLabelText('Added lines');
    expect(removed).toHaveTextContent('- Beta may help [note:11].');
    expect(added).toHaveTextContent('+ Beta helps.');
    expect(removed).toHaveAttribute('data-testid', 'removed-h0-warned0000');
    expect(added).toHaveAttribute('data-testid', 'added-h0-warned0000');
    // Not colour alone: signs and labels above, plus distinct tokens for background and left border.
    // F2: the old test read inline styles; the same invariants now live in writer.css, so they are read from it.
    const removedRule = cssRule('.wr-diff-removed');
    const addedRule = cssRule('.wr-diff-added');
    expect(removedRule).toContain('border-left');
    expect(removedRule).toContain('var(--ds-danger)');
    expect(addedRule).toContain('var(--ds-success)');
    expect(removedRule).toContain('var(--ds-danger-subtle)');
    expect(addedRule).toContain('var(--ds-success-subtle)');
    // 1366px-safe monospace blocks: pre-wrap lines, shrinkable boxes, horizontal scroll inside the block.
    const preRule = cssRule('.wr-diff pre, pre.wr-diff');
    expect(preRule).toContain('white-space: pre-wrap');
    expect(preRule).toContain('min-width: 0');
    expect(cssRule('.wr-diff')).toContain('overflow-x: auto');
    expect(cssRule('.wr-diff')).toContain('min-width: 0');
    expect(removed.querySelector('pre')).not.toBeNull();
    expect(added.querySelector('pre')).not.toBeNull();
    expect(removed).not.toHaveAttribute('style');
    expect(added).not.toHaveAttribute('style');

    // Hunk checkbox and warnings are visible.
    expect(screen.getByLabelText('Include change 1')).toBeChecked();
    expect(screen.getByTestId('proposal-warnings')).toHaveTextContent('source attribution [note:11]');
    expect(screen.getByTestId('proposal-warnings')).toHaveTextContent("removed qualifier: 'may'");
    expect(screen.getByLabelText('Change 1 warnings')).toHaveTextContent('Removes source attribution: [note:11]');
  });

  it('Accept all sends every hunk id, shows applying state, and updates the editor from the returned draft', async () => {
    let resolveAccept!: (value: {
      draft: WriterDraft;
      applied_hunk_ids: string[];
      warnings: string[];
      revision_id: number | null;
    }) => void;
    api.acceptEdit.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAccept = resolve;
        }),
    );
    await openDraft();
    await proposePreset();
    await screen.findByTestId('writer-proposal');
    fireEvent.click(screen.getByRole('button', { name: 'Accept all' }));
    const applying = await screen.findByRole('button', { name: 'Applying…' });
    expect(applying).toHaveAttribute('aria-disabled', 'true');
    expect(applying).toHaveAttribute('aria-busy', 'true');
    await waitFor(() => expect(api.acceptEdit).toHaveBeenCalledTimes(1));
    expect(api.acceptEdit).toHaveBeenCalledWith(1, 7, {
      hunk_ids: ['h0-aaaaaaaaaa', 'h1-bbbbbbbbbb'],
      acknowledge_attribution_removal: false,
    });
    resolveAccept({
      draft: makeDraft({ content: 'Accepted all content', content_hash: 'hash-accepted' }),
      applied_hunk_ids: ['h0-aaaaaaaaaa', 'h1-bbbbbbbbbb'],
      warnings: [],
      revision_id: 9,
    });
    await waitFor(() => expect(screen.getByLabelText('Draft content')).toHaveValue('Accepted all content'));
    expect(await screen.findByText('Accepted 2 of 2 changes and saved.')).toBeInTheDocument();
    expect(screen.queryByTestId('writer-proposal')).not.toBeInTheDocument();
  });

  it('Accept selected sends only checked hunk ids; Reject and Discard leave content unchanged', async () => {
    await openDraft();
    const original = makeDraft().content;
    await proposePreset();
    await screen.findByTestId('writer-proposal');
    fireEvent.click(screen.getByLabelText('Include change 2'));
    expect(screen.getByLabelText('Include change 2')).not.toBeChecked();
    api.acceptEdit.mockResolvedValueOnce({
      draft: makeDraft({ content: 'Accepted selected content', content_hash: 'hash-accepted' }),
      applied_hunk_ids: ['h0-aaaaaaaaaa'],
      warnings: [],
      revision_id: 9,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Accept selected' }));
    await waitFor(() => expect(api.acceptEdit).toHaveBeenCalledTimes(1));
    expect(api.acceptEdit).toHaveBeenCalledWith(1, 7, {
      hunk_ids: ['h0-aaaaaaaaaa'],
      acknowledge_attribution_removal: false,
    });
    await waitFor(() => expect(screen.getByLabelText('Draft content')).toHaveValue('Accepted selected content'));
    expect(await screen.findByText('Accepted 1 of 2 changes and saved.')).toBeInTheDocument();

    // Reject all on a fresh proposal leaves content unchanged.
    api.proposeEdit.mockResolvedValueOnce(makeProposal());
    await proposePreset();
    await screen.findByTestId('writer-proposal');
    fireEvent.click(screen.getByRole('button', { name: 'Reject all' }));
    await waitFor(() => expect(api.rejectEdit).toHaveBeenCalledWith(1, 7));
    await waitFor(() => expect(screen.queryByTestId('writer-proposal')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Draft content')).toHaveValue('Accepted selected content');
    expect(await screen.findByText(/Proposed edit rejected/)).toBeInTheDocument();

    // Discard proposal is local only (no API call).
    api.proposeEdit.mockResolvedValueOnce(makeProposal());
    await proposePreset();
    await screen.findByTestId('writer-proposal');
    const acceptCallsBefore = api.acceptEdit.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Discard proposal' }));
    expect(screen.queryByTestId('writer-proposal')).not.toBeInTheDocument();
    expect(await screen.findByText('Proposal discarded.')).toBeInTheDocument();
    expect(screen.getByLabelText('Draft content')).toHaveValue('Accepted selected content');
    expect(api.acceptEdit.mock.calls.length).toBe(acceptCallsBefore);
    expect(original).not.toBe('Accepted selected content');
  });

  it('keeps the proposal and draft intact on accept failure, and disables accept on stale 409', async () => {
    await openDraft();
    const original = makeDraft().content;
    await proposePreset();
    await screen.findByTestId('writer-proposal');

    // A 500 detail is not shown to people (ApiError.userMessage); the toast says what failed and offers Retry.
    api.acceptEdit.mockRejectedValueOnce(httpError(500, 'The accepted edit could not be saved. The draft is unchanged.'));
    fireEvent.click(screen.getByRole('button', { name: 'Accept all' }));
    expect(await screen.findByText(/Could not apply the edit/)).toBeInTheDocument();
    expect(screen.getByTestId('writer-proposal')).toBeInTheDocument();
    expect(screen.getByLabelText('Draft content')).toHaveValue(original);
    expect(screen.getByRole('button', { name: 'Accept all' })).not.toBeDisabled();

    api.acceptEdit.mockRejectedValueOnce(
      httpError(409, 'This draft changed since you loaded it. Reload the latest version and try again.'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Accept all' }));
    expect(await screen.findByText(/changed since you loaded/)).toBeInTheDocument();
    expect(screen.getByTestId('proposal-stale-warning')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accept all' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Accept selected' })).toBeDisabled();
    expect(screen.getByLabelText('Draft content')).toHaveValue(original);
  });

  it('asks for explicit attribution-removal acknowledgement and resends with acknowledge_attribution_removal=true', async () => {
    const hunk = makeHunk({
      id: 'h0-removed000',
      old_lines: ['Fact [note:11].'],
      new_lines: ['Fact.'],
      removed_citations: [11],
    });
    api.proposeEdit.mockResolvedValueOnce(makeProposal({ hunks: [hunk] }));
    api.acceptEdit
      .mockRejectedValueOnce(
        httpError(
          409,
          'Accepting these changes removes source attribution [note:11]. Set acknowledge_attribution_removal=true to confirm removing it. The draft was not changed.',
        ),
      )
      .mockResolvedValueOnce({
        draft: makeDraft({ content: 'Fact.', content_hash: 'hash-attributed' }),
        applied_hunk_ids: ['h0-removed000'],
        warnings: ['Removed source attribution [note:11] (accepted explicitly).'],
        revision_id: 10,
      });
    await openDraft();
    await proposePreset();
    await screen.findByTestId('writer-proposal');
    fireEvent.click(screen.getByRole('button', { name: 'Accept all' }));
    await waitFor(() => expect(screen.getByTestId('attribution-warning')).toBeInTheDocument());
    expect(screen.getByTestId('attribution-warning')).toHaveTextContent('[note:11]');
    // Asking for the acknowledgement is a prompt, not a failure: no error toast.
    expect(screen.queryByText(/Could not apply the edit/)).not.toBeInTheDocument();
    const ackBox = screen.getByLabelText('I understand this removes source attribution');
    expect(ackBox).not.toBeChecked();
    const confirmButton = screen.getByRole('button', { name: 'Accept anyway' });
    expect(confirmButton).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Accept all' })).toBeDisabled();

    fireEvent.click(ackBox);
    expect(confirmButton).not.toBeDisabled();
    fireEvent.click(confirmButton);
    await waitFor(() => expect(api.acceptEdit).toHaveBeenCalledTimes(2));
    expect(api.acceptEdit.mock.calls[1]).toEqual([
      1,
      7,
      { hunk_ids: ['h0-removed000'], acknowledge_attribution_removal: true },
    ]);
    await waitFor(() => expect(screen.getByLabelText('Draft content')).toHaveValue('Fact.'));
    expect(screen.queryByTestId('writer-proposal')).not.toBeInTheDocument();
    expect(await screen.findByText('Accepted 1 of 1 changes and saved.')).toBeInTheDocument();
  });

  it('locks acceptance with a warning after local edits and marks the proposal stale after saving new content', async () => {
    await openDraft();
    await proposePreset();
    await screen.findByTestId('writer-proposal');
    fireEvent.change(screen.getByLabelText('Draft content'), { target: { value: 'Edited after proposal' } });
    expect(screen.getByTestId('accept-dirty-warning')).toHaveTextContent(
      'You have unsaved local edits. Save or discard them before accepting this proposal.',
    );
    expect(screen.getByRole('button', { name: 'Accept all' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Accept selected' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(screen.getByTestId('proposal-stale-warning')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accept all' })).toBeDisabled();
    expect(screen.getByLabelText('Draft content')).toHaveValue('Edited after proposal');
  });

  it('shows a no-changes notice and leaves the draft unchanged when changed=false', async () => {
    api.proposeEdit.mockResolvedValueOnce({
      id: null,
      draft_id: 1,
      status: 'no_changes',
      scope: 'document',
      selection_start: null,
      selection_end: null,
      base_content_hash: 'hash-base',
      proposed_content_hash: 'hash-base',
      instruction: null,
      preset: 'clarity',
      changed: false,
      hunks: [],
      warnings: [],
      created_at: '2026-12-15T10:05:00',
    });
    await openDraft();
    await proposePreset();
    expect(await screen.findByText('The AI proposed no changes to this draft.')).toBeInTheDocument();
    expect(screen.queryByTestId('writer-proposal')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Draft content')).toHaveValue(makeDraft().content);
  });

  it('loads version history lazily, confirms restores with base_content_hash, and refreshes content', async () => {
    api.revisions.mockResolvedValue([
      makeRevision({ id: 5, origin: 'accepted_edit', char_count: 42 }),
      makeRevision({ id: 4, origin: 'initial', char_count: 40 }),
    ]);
    await openDraft();
    expect(api.revisions).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Show history' }));
    await waitFor(() => expect(api.revisions).toHaveBeenCalledWith(1));
    const list = await screen.findByLabelText('Version history');
    expect(list).toHaveTextContent('accepted_edit');
    expect(list).toHaveTextContent('initial');
    expect(screen.getByTestId('revision-5')).toHaveTextContent('42 chars');

    // Restoring goes through the app's ConfirmDialog (no native window.confirm).
    fireEvent.click(screen.getByRole('button', { name: 'Restore revision 4' }));
    expect(await screen.findByRole('dialog', { name: 'Restore this version?' })).toBeInTheDocument();
    expect(api.restoreRevision).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Restore version' }));
    await waitFor(() =>
      expect(api.restoreRevision).toHaveBeenCalledWith(1, 4, { base_content_hash: 'hash-base' }),
    );
    await waitFor(() => expect(screen.getByLabelText('Draft content')).toHaveValue('Restored content'));
    expect(await screen.findByText('Version restored.')).toBeInTheDocument();
  });

  it('blocks restore while dirty and keeps content on restore failure', async () => {
    api.revisions.mockResolvedValue([makeRevision({ id: 5, origin: 'initial' })]);
    await openDraft();
    const original = makeDraft().content;
    fireEvent.click(screen.getByRole('button', { name: 'Show history' }));
    await screen.findByLabelText('Version history');
    fireEvent.change(screen.getByLabelText('Draft content'), { target: { value: 'Dirty local content' } });
    expect(screen.getByTestId('restore-dirty-warning')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restore revision 5' })).toBeDisabled();
    expect(api.restoreRevision).not.toHaveBeenCalled();

    // Revert the local edit, then exercise a failing restore.
    fireEvent.change(screen.getByLabelText('Draft content'), { target: { value: original } });
    api.restoreRevision.mockRejectedValueOnce(
      httpError(409, 'The revision could not be restored. Your draft is unchanged; try again.'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Restore revision 5' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Restore version' }));
    expect(await screen.findByText(/could not be restored/)).toBeInTheDocument();
    expect(screen.getByLabelText('Draft content')).toHaveValue(original);
  });
});
