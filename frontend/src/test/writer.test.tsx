import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { Writer } from '../pages/Writer';
import { ApiError } from '../data/errors';
import { renderSb } from './renderSecondBrain';
import { endpoints } from '../services/api';
import { writerApi } from '../services/api/endpoints/writer';
import type { WriterDraft, WriterDraftSummary, WriterOptions } from '../services/api/types/writer';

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

const OPTIONS: WriterOptions = {
  purposes: [
    { key: 'study_notes', label: 'Study notes', description: 'Structured notes.' },
    { key: 'summary', label: 'Summary', description: 'A concise summary.' },
    { key: 'report', label: 'Report', description: 'A formal report.' },
    { key: 'essay', label: 'Essay', description: 'A reasoned essay.' },
    { key: 'technical_documentation', label: 'Technical documentation', description: 'Technical docs.' },
    { key: 'project_documentation', label: 'Project documentation', description: 'Project docs.' },
    { key: 'revision_material', label: 'Revision material', description: 'Revision notes.' },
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
  edit_presets: [
    { key: 'clarity', label: 'Clarity', description: 'Clarify.' },
    { key: 'grammar', label: 'Grammar', description: 'Fix grammar.' },
    { key: 'shorten', label: 'Shorten', description: 'Shorten.' },
    { key: 'expand', label: 'Expand', description: 'Expand.' },
    { key: 'simplify', label: 'Simplify', description: 'Simplify.' },
    { key: 'structure', label: 'Structure', description: 'Restructure.' },
    { key: 'tone', label: 'Tone', description: 'Adjust tone.' },
    { key: 'technical_precision', label: 'Technical precision', description: 'Precise terms.' },
  ],
};

const DOCS = [
  { id: 11, title: 'Cell Biology', status: 'new', path_rel: 'cell.md' },
  { id: 12, title: 'Genetics', status: 'new', path_rel: 'genetics.md' },
];

const makeDraft = (overrides: Partial<WriterDraft> = {}): WriterDraft => ({
  id: 1,
  content_hash: 'hash-cell-draft',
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

// The real client throws ApiError (status + server detail), which is what the toasts and the 409 handling read.
const httpError = (status: number, detail: string) =>
  new ApiError({ kind: 'http', status, detail, method: 'POST', message: `API ${status}: ${detail}` });

const fillFormAndSelect = () => {
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Cell draft' } });
  fireEvent.click(screen.getByLabelText('Select Cell Biology'));
};

describe('Writer page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    documentsList.mockResolvedValue({ items: DOCS, total: DOCS.length, page: 1, page_size: 50 });
    api.options.mockResolvedValue(OPTIONS);
    api.list.mockResolvedValue([]);
    api.get.mockResolvedValue(makeDraft());
    api.create.mockResolvedValue(makeDraft());
    api.update.mockImplementation((id: number, data: { title?: string; content?: string }) =>
      Promise.resolve(makeDraft({ id, title: data.title ?? 'Cell draft', content: data.content ?? makeDraft().content })),
    );
    api.remove.mockResolvedValue({ ok: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders the note picker, purposes and Medium default length', async () => {
    renderSb(<Writer />, 'writer');
    await waitFor(() => expect(screen.getByLabelText('Select Cell Biology')).toBeInTheDocument());

    const purpose = screen.getByLabelText('Purpose') as HTMLSelectElement;
    expect(purpose.value).toBe('study_notes');
    expect(Array.from(purpose.options).map((o) => o.value)).toEqual(OPTIONS.purposes.map((p) => p.key));

    const medium = screen.getByRole('button', { name: /^Medium/ });
    expect(medium).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /^Short/ })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: /^Long/ })).toHaveAttribute('aria-pressed', 'false');
  });

  it('searches notes and refuses more than ten selections', async () => {
    const many = Array.from({ length: 11 }, (_, i) => ({
      id: 100 + i,
      title: `Note ${i + 1}`,
      status: 'new',
      path_rel: `note-${i}.md`,
    }));
    documentsList.mockResolvedValue({ items: many, total: many.length, page: 1, page_size: 50 });
    renderSb(<Writer />, 'writer');
    await waitFor(() => expect(screen.getByLabelText('Select Note 1')).toBeInTheDocument());

    for (let i = 1; i <= 10; i++) {
      fireEvent.click(screen.getByLabelText(`Select Note ${i}`));
    }
    fireEvent.click(screen.getByLabelText('Select Note 11'));

    await waitFor(() => expect(screen.getByTestId('writer-error')).toHaveTextContent(/up to 10 notes/));
    expect(screen.getByLabelText('Select Note 11')).not.toBeChecked();
    expect(screen.getByText('(10/10 selected)')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search notes'), { target: { value: 'cell' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(documentsList).toHaveBeenLastCalledWith({ q: 'cell', page_size: 50 }));
  });

  it('generates a draft with the chosen purpose, length, instructions and loading state', async () => {
    let resolveCreate!: (draft: WriterDraft) => void;
    api.create.mockImplementation(
      () =>
        new Promise<WriterDraft>((resolve) => {
          resolveCreate = resolve;
        }),
    );
    renderSb(<Writer />, 'writer');
    await waitFor(() => expect(screen.getByLabelText('Select Cell Biology')).toBeInTheDocument());

    fillFormAndSelect();
    fireEvent.change(screen.getByLabelText('Purpose'), { target: { value: 'summary' } });
    fireEvent.click(screen.getByRole('button', { name: /^Long/ }));
    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Keep it exam-focused' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate draft' }));

    // A loading Button is aria-disabled (it keeps focus) rather than natively disabled.
    expect(await screen.findByRole('button', { name: 'Generating…' })).toHaveAttribute('aria-disabled', 'true');
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    const payload = api.create.mock.calls[0][0];
    expect(payload).toMatchObject({
      title: 'Cell draft',
      source_document_ids: [11],
      purpose: 'summary',
      length: 'long',
      instructions: 'Keep it exam-focused',
    });
    expect(typeof payload.client_request_id).toBe('string');
    expect(payload.client_request_id.length).toBeGreaterThan(4);

    resolveCreate(
      makeDraft({
        title: 'Cell draft',
        purpose: 'summary',
        length: 'long',
        content: '# Summary\n\nShort fact [note:11].',
      }),
    );

    await waitFor(() => expect(screen.getByLabelText('Draft content')).toHaveValue('# Summary\n\nShort fact [note:11].'));
    expect(screen.getByText('AI-generated')).toBeInTheDocument();
    expect(await screen.findByText(/Draft generated/)).toBeInTheDocument();
    const sources = screen.getByLabelText('Source notes');
    expect(sources).toHaveTextContent('Cell Biology');
    expect(sources).toHaveTextContent('note 11');
  });

  it('shows an actionable error, keeps the form, and reuses the request id on retry', async () => {
    api.create.mockRejectedValueOnce(httpError(503, 'The AI provider is unavailable: Mock is down.'));
    renderSb(<Writer />, 'writer');
    await waitFor(() => expect(screen.getByLabelText('Select Cell Biology')).toBeInTheDocument());

    fillFormAndSelect();
    fireEvent.click(screen.getByRole('button', { name: 'Generate draft' }));

    await waitFor(() =>
      expect(screen.getByTestId('writer-error')).toHaveTextContent(
        'The AI provider is unavailable: Mock is down.',
      ),
    );
    expect(screen.getByLabelText('Title')).toHaveValue('Cell draft');
    expect(screen.getByLabelText('Select Cell Biology')).toBeChecked();
    expect(screen.queryByLabelText('Draft content')).not.toBeInTheDocument();

    const firstRequestId = api.create.mock.calls[0][0].client_request_id;
    api.create.mockResolvedValueOnce(makeDraft());
    fireEvent.click(screen.getByRole('button', { name: 'Generate draft' }));
    await waitFor(() => expect(screen.getByLabelText('Draft content')).toBeInTheDocument());
    expect(api.create.mock.calls[1][0].client_request_id).toBe(firstRequestId);
  });

  it('shows the plain-draft label and grounding warnings for a non-AI draft', async () => {
    api.create.mockResolvedValueOnce(
      makeDraft({
        ai_generated: false,
        generator: 'fallback',
        content: '> **Plain draft — not AI-generated.** AI is turned off.\n\n## Cell Biology [note:11]',
        grounding: {
          cited_source_ids: [11],
          uncited_source_ids: [],
          invalid_citations: [],
          grounded: true,
          fully_cited: true,
          elaboration_markers: 0,
          warnings: ['This draft was not written by AI; it collects the selected notes.'],
        },
      }),
    );
    renderSb(<Writer />, 'writer');
    await waitFor(() => expect(screen.getByLabelText('Select Cell Biology')).toBeInTheDocument());
    fillFormAndSelect();
    fireEvent.click(screen.getByRole('button', { name: 'Generate draft' }));

    await waitFor(() => expect(screen.getByLabelText('Draft content')).toBeInTheDocument());
    expect(screen.getByText('Plain draft — not AI-generated')).toBeInTheDocument();
    expect(screen.getByTestId('writer-warnings')).toHaveTextContent('not written by AI');
    expect(await screen.findByText(/without AI/)).toBeInTheDocument();
  });

  it('flags a draft that cites none of the selected notes', async () => {
    api.list.mockResolvedValue([makeSummary({ grounding: { grounded: false, warnings: ['The draft does not cite any selected note.'] } })]);
    api.get.mockResolvedValue(
      makeDraft({
        grounding: {
          cited_source_ids: [],
          uncited_source_ids: [11],
          invalid_citations: [999],
          grounded: false,
          fully_cited: false,
          elaboration_markers: 1,
          warnings: ['The draft does not cite any selected note.'],
        },
      }),
    );
    renderSb(<Writer />, 'writer');
    await waitFor(() => expect(screen.getByRole('button', { name: /Cell draft/ })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Cell draft/ }));

    await waitFor(() => expect(screen.getByLabelText('Draft content')).toBeInTheDocument());
    expect(screen.getByText('Not grounded in the selected notes')).toBeInTheDocument();
    expect(screen.getByTestId('writer-warnings')).toHaveTextContent('does not cite any selected note');
    expect(screen.getByText(/Not cited: 11/)).toBeInTheDocument();
  });

  it('opens a saved draft, edits it and saves through the update endpoint', async () => {
    api.list.mockResolvedValue([makeSummary()]);
    renderSb(<Writer />, 'writer');
    await waitFor(() => expect(screen.getByRole('button', { name: /Cell draft/ })).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Cell draft/ }));
    await waitFor(() => expect(screen.getByLabelText('Draft content')).toHaveValue(makeDraft().content));

    const saveButton = screen.getByRole('button', { name: 'Save' });
    expect(saveButton).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Draft content'), { target: { value: 'Edited content.' } });
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    expect(saveButton).not.toBeDisabled();
    fireEvent.click(saveButton);

    await waitFor(() =>
      expect(api.update).toHaveBeenCalledWith(1, {
        title: 'Cell draft',
        content: 'Edited content.',
        base_content_hash: makeDraft().content_hash,
      }),
    );
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(screen.getByLabelText('Draft content')).toHaveValue('Edited content.');
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
  });

  it('keeps a failed save editable and shows the error', async () => {
    api.list.mockResolvedValue([makeSummary()]);
    api.update.mockRejectedValueOnce(httpError(400, 'The draft could not be saved.'));
    renderSb(<Writer />, 'writer');
    await waitFor(() => expect(screen.getByRole('button', { name: /Cell draft/ })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Cell draft/ }));
    await waitFor(() => expect(screen.getByLabelText('Draft content')).toHaveValue(makeDraft().content));

    fireEvent.change(screen.getByLabelText('Draft content'), { target: { value: 'Unsaved edit.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText(/Could not save the draft: The draft could not be saved\./)).toBeInTheDocument();
    expect(screen.getByLabelText('Draft content')).toHaveValue('Unsaved edit.');
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
  });

  it('preserves unsaved edits when discarding is cancelled, then resets when confirmed', async () => {
    api.list.mockResolvedValue([makeSummary()]);
    renderSb(<Writer />, 'writer');
    await waitFor(() => expect(screen.getByRole('button', { name: /Cell draft/ })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Cell draft/ }));
    await waitFor(() => expect(screen.getByLabelText('Draft content')).toHaveValue(makeDraft().content));

    fireEvent.change(screen.getByLabelText('Draft content'), { target: { value: 'My unsaved edit.' } });
    // Discarding goes through the app's ConfirmDialog (no native window.confirm).
    fireEvent.click(screen.getByRole('button', { name: 'New draft' }));
    expect(await screen.findByRole('dialog', { name: 'Discard unsaved changes?' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Draft content')).toHaveValue('My unsaved edit.');

    fireEvent.click(screen.getByRole('button', { name: 'New draft' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(screen.queryByLabelText('Draft content')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Title')).toHaveValue('');
  });

  it('deletes a draft only after confirmation', async () => {
    api.list.mockResolvedValue([makeSummary()]);
    renderSb(<Writer />, 'writer');
    await waitFor(() => expect(screen.getByRole('button', { name: /Cell draft/ })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Cell draft/ }));
    await waitFor(() => expect(screen.getByLabelText('Draft content')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByRole('dialog', { name: 'Delete this draft?' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.remove).not.toHaveBeenCalled();

    api.list.mockResolvedValue([]);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete draft' }));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith(1));
    expect(await screen.findByText('Draft deleted.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Draft content')).not.toBeInTheDocument();
  });

  it('downloads the draft as Markdown in the browser', async () => {
    api.list.mockResolvedValue([makeSummary()]);
    const createUrl = vi.fn(() => 'blob:mock');
    const revokeUrl = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createUrl, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeUrl, configurable: true });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    renderSb(<Writer />, 'writer');
    await waitFor(() => expect(screen.getByRole('button', { name: /Cell draft/ })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Cell draft/ }));
    await waitFor(() => expect(screen.getByLabelText('Draft content')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Download .md' }));
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeUrl).toHaveBeenCalledWith('blob:mock');
  });

  // F2: every read goes through useRequest, so the tab makes each GET exactly once on mount.
  it('reads options, drafts and notes once each on mount', async () => {
    renderSb(<Writer />, 'writer');
    await waitFor(() => expect(screen.getByLabelText('Select Cell Biology')).toBeInTheDocument());
    expect(api.options).toHaveBeenCalledTimes(1);
    expect(api.list).toHaveBeenCalledTimes(1);
    expect(documentsList).toHaveBeenCalledTimes(1);
  });

  it('saves with Ctrl+S only when there are unsaved changes', async () => {
    api.list.mockResolvedValue([makeSummary()]);
    renderSb(<Writer />, 'writer');
    fireEvent.click(await screen.findByRole('button', { name: /Cell draft/ }));
    const editor = await screen.findByLabelText('Draft content');
    await waitFor(() => expect(editor).toHaveValue(makeDraft().content));

    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    expect(api.update).not.toHaveBeenCalled();

    fireEvent.change(editor, { target: { value: 'Changed.' } });
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
  });
});
