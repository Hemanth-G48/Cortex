import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { Writer } from '../pages/Writer';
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

describe('FN-27 Writer title guards navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    documentsList.mockResolvedValue({ items: DOCS, total: DOCS.length, page: 1, page_size: 50 });
    api.options.mockResolvedValue(OPTIONS);
    api.list.mockResolvedValue([makeSummary(), makeSummary({ id: 2, title: 'Other draft' })]);
    api.get.mockResolvedValue(makeDraft());
    api.update.mockResolvedValue(makeDraft());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('p7_writer_title_dirty_guards_navigation', async () => {
    renderSb(<Writer />, 'writer');
    await waitFor(() => expect(screen.getByRole('button', { name: /Cell draft/ })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Cell draft/ }));
    await waitFor(() => expect(screen.getByLabelText('Title')).toHaveValue('Cell draft'));

    // Only the title is edited: the content is unchanged, so it is still unsaved work.
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Renamed draft' } });

    // Both ways out of the open draft ask first, through the app's ConfirmDialog (no native window.confirm).
    fireEvent.click(screen.getByRole('button', { name: 'New draft' }));
    expect(await screen.findByRole('dialog', { name: 'Discard unsaved changes?' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Title')).toHaveValue('Renamed draft');

    fireEvent.click(screen.getByRole('button', { name: /Other draft/ }));
    expect(await screen.findByRole('dialog', { name: 'Discard unsaved changes?' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Title')).toHaveValue('Renamed draft');
    expect(api.get).toHaveBeenCalledTimes(1);
  });
});

describe('Writer drafts load state (phase 7, F-C)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    documentsList.mockResolvedValue({ items: DOCS, total: DOCS.length, page: 1, page_size: 50 });
    api.options.mockResolvedValue(OPTIONS);
    api.get.mockResolvedValue(makeDraft());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('p7_writer_failed_drafts_not_empty', async () => {
    api.list
      .mockRejectedValueOnce(new Error('500'))
      .mockResolvedValueOnce([makeSummary()]);
    renderSb(<Writer />, 'writer');

    // A failed drafts list is an error with Retry, not "No drafts yet".
    expect(await screen.findByText(/Couldn't load your drafts/)).toBeInTheDocument();
    expect(screen.queryByText(/No drafts yet/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: /Cell draft/ })).toBeInTheDocument();
    expect(screen.queryByText(/Couldn't load your drafts/)).not.toBeInTheDocument();
  });
});
