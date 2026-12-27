/**
 * Behaviour of the refactored Knowledge Base page: what it polls and when,
 * filters kept in the URL, the `?doc=` deep link, error and empty states, and
 * keyboard access. Basic rendering is covered by knowledgeBase.test.tsx.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import { useLocation } from 'react-router-dom';
import { KnowledgeBase } from '../pages/KnowledgeBase';
import { usePolling } from '../hooks/usePolling';
import { renderSb } from './renderSecondBrain';
import { ApiError } from '../data/errors';

const api = vi.hoisted(() => {
  const source = {
    id: 1,
    user_id: 1,
    name: 'Obsidian Vault',
    source_type: 'vault_folder',
    root_path: '/home/me/vault',
    enabled: true,
    sync_type: 'none',
    sync_source_path: null,
    last_scanned_at: '2026-08-05T10:00:00',
    files_seen: 4,
    files_added: 2,
    files_changed: 1,
    files_removed: 0,
    created_at: '2026-08-01T00:00:00',
    document_count: 3,
  };
  const doc = {
    id: 10,
    user_id: 1,
    source_id: 1,
    path_rel: 'notes/hello.md',
    title: 'hello',
    doc_type: 'md',
    content_hash: 'abc123def456',
    char_count: 1200,
    frontmatter: null,
    outline: [],
    metadata: {},
    ocr_used: false,
    needs_ocr: false,
    status: 'unchanged',
    last_error: null,
    doc_date: null,
    created_at: '2026-08-05T10:00:00',
    updated_at: '2026-08-05T10:00:00',
    indexed_at: '2026-08-05T10:00:00',
    chunk_count: 2,
  };
  const job = (status: string) => ({
    id: 5,
    job_type: 'scan',
    status,
    total_items: 4,
    processed_items: status === 'done' ? 4 : 1,
    error: null,
    summary: null,
    created_at: '2026-08-05T10:00:00',
    finished_at: null,
  });
  return {
    source,
    doc,
    job,
    sourcesList: vi.fn(),
    documentsList: vi.fn(),
    documentsGet: vi.fn(),
    jobsList: vi.fn(),
    stats: vi.fn(),
    searchRun: vi.fn(),
    scan: vi.fn(),
  };
});

vi.mock('../services/api', () => ({
  downloadAsFile: vi.fn(),
  endpoints: {
    kb: {
      sources: {
        list: api.sourcesList,
        scan: api.scan,
        update: vi.fn().mockResolvedValue(api.source),
        remove: vi.fn().mockResolvedValue({ ok: true, deleted_documents: 0 }),
        syncStatus: vi.fn().mockResolvedValue({ last_scanned_at: null, sync_type: 'none', cursor: {} }),
        validate: vi.fn().mockResolvedValue(null),
      },
      documents: {
        list: api.documentsList,
        get: api.documentsGet,
        remove: vi.fn().mockResolvedValue({ ok: true }),
        chunks: vi.fn().mockResolvedValue([
          { id: 1, document_id: 10, seq: 0, content: 'chunk text', char_start: 0, char_end: 10, heading_path: 'Intro', token_estimate: 2 },
        ]),
        versions: vi.fn().mockResolvedValue([]),
        links: vi.fn().mockResolvedValue({ document_id: 10, concepts: [], related: [] }),
        reindex: vi.fn().mockResolvedValue({}),
      },
      jobs: { list: api.jobsList },
      stats: api.stats,
      search: { run: api.searchRun },
      tags: { forDocument: vi.fn().mockResolvedValue({ document_id: 10, tags: [], applied: [] }) },
      citations: { forDocument: vi.fn().mockResolvedValue({ items: [], total: 0 }) },
      connect: { suggestions: vi.fn().mockResolvedValue({ items: [], contradiction_hints: [] }) },
      duplicates: { list: vi.fn().mockResolvedValue({ items: [], total: 0, method: 'embedding' }) },
      automation: { jobs: vi.fn().mockResolvedValue({ jobs: [] }) },
      summaries: {
        get: vi.fn().mockResolvedValue({
          document_id: 10,
          cached: false,
          summary: { content: 'S', key_points: [], definitions: [], open_questions: [] },
        }),
      },
      mindmap: { get: vi.fn().mockResolvedValue({ id: 'root', label: 'Root', concepts: [], children: [] }) },
      quality: { document: vi.fn().mockResolvedValue({ document_id: 10, issues: [], suggestions: [] }) },
    },
  },
}));

const Location = () => <output data-testid="location">{useLocation().search}</output>;

// The library is a hub tab: it renders inside the hub's Page (header actions) at `?tab=library` plus the given params.
const renderPage = (url = '/knowledge-base') =>
  renderSb(
    <>
      <KnowledgeBase />
      <Location />
    </>,
    'library',
    url.split('?')[1],
  );

const search = () => screen.getByTestId('location').textContent ?? '';

beforeEach(() => {
  vi.clearAllMocks();
  api.sourcesList.mockResolvedValue({ items: [api.source], total: 1 });
  api.documentsList.mockResolvedValue({ items: [api.doc], total: 1, page: 1, page_size: 100 });
  api.documentsGet.mockResolvedValue(api.doc);
  api.jobsList.mockResolvedValue({ items: [], total: 0 });
  api.stats.mockResolvedValue({
    document_count: 1,
    chunk_count: 2,
    embedding_count: 2,
    embedded_documents: 1,
    tag_count: 0,
    concept_count: 0,
    edge_count: 0,
    duplicate_count: 0,
    dirty_documents: 0,
  });
  api.searchRun.mockResolvedValue({ items: [], total: 0, page: 1, page_size: 100, mode: 'hybrid' });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Knowledge Base polling', () => {
  const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
  const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  it('does not poll while no job is active', async () => {
    vi.useFakeTimers();
    renderPage();
    await settle();
    expect(api.jobsList).toHaveBeenCalledTimes(1);

    await advance(10_000);

    expect(api.jobsList).toHaveBeenCalledTimes(1);
    expect(api.sourcesList).toHaveBeenCalledTimes(1);
    expect(api.documentsList).toHaveBeenCalledTimes(1);
  });

  it('polls only the jobs endpoint while a job runs, then refreshes everything once', async () => {
    vi.useFakeTimers();
    api.jobsList.mockResolvedValue({ items: [api.job('running')], total: 1 });
    renderPage();
    await settle();

    await advance(4_500); // three job ticks

    expect(api.jobsList).toHaveBeenCalledTimes(4);
    expect(api.sourcesList).toHaveBeenCalledTimes(1);
    expect(api.stats).toHaveBeenCalledTimes(1);
    expect(api.documentsList).toHaveBeenCalledTimes(1);
    // The sources grid stays on screen while the job is polled.
    expect(screen.getByText('/home/me/vault')).toBeInTheDocument();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();

    api.jobsList.mockResolvedValue({ items: [api.job('done')], total: 1 });
    await advance(1_500);
    await settle();

    expect(api.sourcesList).toHaveBeenCalledTimes(2);
    expect(api.documentsList).toHaveBeenCalledTimes(2);

    const jobCalls = api.jobsList.mock.calls.length;
    await advance(6_000);
    expect(api.jobsList).toHaveBeenCalledTimes(jobCalls); // polling stopped
  });

  it('refreshes in the background once a minute', async () => {
    vi.useFakeTimers();
    renderPage();
    await settle();

    await advance(60_000);

    expect(api.sourcesList).toHaveBeenCalledTimes(2);
    expect(api.documentsList).toHaveBeenCalledTimes(2);
  });
});

describe('usePolling', () => {
  const setHidden = (hidden: boolean) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    document.dispatchEvent(new Event('visibilitychange'));
  };

  afterEach(() => setHidden(false));

  it('skips ticks while the tab is hidden and catches up once when it returns', () => {
    vi.useFakeTimers();
    const tick = vi.fn();
    renderHook(() => usePolling(tick, 1000));

    vi.advanceTimersByTime(2000);
    expect(tick).toHaveBeenCalledTimes(2);

    setHidden(true);
    vi.advanceTimersByTime(5000);
    expect(tick).toHaveBeenCalledTimes(2);

    setHidden(false);
    expect(tick).toHaveBeenCalledTimes(3);
  });

  it('does nothing when disabled', () => {
    vi.useFakeTimers();
    const tick = vi.fn();
    renderHook(() => usePolling(tick, 1000, false));
    vi.advanceTimersByTime(5000);
    expect(tick).not.toHaveBeenCalled();
  });
});

describe('Knowledge Base URL state', () => {
  it('restores filters from the URL', async () => {
    renderPage('/knowledge-base?source=1&status=failed');

    await waitFor(() =>
      expect(api.documentsList).toHaveBeenCalledWith(
        expect.objectContaining({ source_id: 1, status: 'failed' }),
      ),
    );
    await waitFor(() => expect(screen.getByLabelText('Filter by source')).toHaveValue('1'));
    expect(screen.getByLabelText('Filter by status')).toHaveValue('failed');
  });

  it('ignores malformed filter values', async () => {
    renderPage('/knowledge-base?source=abc&status=nonsense&doc=-4');

    await waitFor(() => expect(api.documentsList).toHaveBeenCalled());
    expect(api.documentsList).toHaveBeenCalledWith(
      expect.objectContaining({ source_id: undefined, status: undefined }),
    );
    expect(api.documentsGet).not.toHaveBeenCalled();
  });

  it('writes filter changes to the URL and refetches', async () => {
    renderPage();
    await screen.findByText('hello');

    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'changed' } });

    await waitFor(() => expect(search()).toContain('status=changed'));
    await waitFor(() =>
      expect(api.documentsList).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'changed' })),
    );
  });

  it('opens the document named by ?doc= and keeps other parameters', async () => {
    renderPage('/knowledge-base?doc=10&status=unchanged');

    const dialog = await screen.findByRole('dialog', { name: 'hello' });
    expect(api.documentsGet).toHaveBeenCalledWith(10);
    // Chunks load with the Content tab; the drawer opens on Overview.
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Content' }));
    expect(await within(dialog).findByText('chunk text')).toBeInTheDocument();
    expect(search()).toContain('status=unchanged');
  });

  it('drops ?doc= when the document cannot be loaded', async () => {
    api.documentsGet.mockRejectedValue(new Error('404'));
    renderPage('/knowledge-base?doc=999');

    await waitFor(() => expect(search()).not.toContain('doc='));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText(/Document #999 could not be opened/)).toBeInTheDocument();
  });
});

describe('Knowledge Base search', () => {
  it('searches on submit, lists each document once and opens a hit by id', async () => {
    const hit = (chunk: number) => ({
      chunk_id: chunk,
      document_id: 10,
      title: 'hello',
      source_path: 'notes/hello.md',
      doc_type: 'md',
      snippet: 'a <mark>firewall</mark> passage',
      char_start: 0,
      char_end: 20,
      doc_date: null,
    });
    api.searchRun.mockResolvedValue({ items: [hit(1), hit(2)], total: 2, page: 1, page_size: 100, mode: 'hybrid' });
    renderPage('/knowledge-base?source=1');
    await screen.findByText('hello');

    fireEvent.change(screen.getByLabelText('Search documents'), { target: { value: 'firewall' } });
    fireEvent.submit(screen.getByLabelText('Search documents').closest('form')!);

    await waitFor(() =>
      expect(api.searchRun).toHaveBeenCalledWith('firewall', expect.objectContaining({ source_id: 1 })),
    );
    expect(search()).toContain('q=firewall');
    expect(await screen.findByText('a firewall passage')).toBeInTheDocument();
    expect(screen.getByText('1 document match “firewall”')).toBeInTheDocument();
    expect(screen.getByLabelText('Filter by status')).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'hello' }));

    await screen.findByRole('dialog', { name: 'hello' });
    expect(api.documentsGet).toHaveBeenCalledWith(10);
  });

  it('does not show the previous list under the new search while it loads', async () => {
    let finish: (value: unknown) => void = () => {};
    api.searchRun.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    renderPage();
    await screen.findByText('hello');

    fireEvent.change(screen.getByLabelText('Search documents'), { target: { value: 'firewall' } });
    fireEvent.submit(screen.getByLabelText('Search documents').closest('form')!);

    expect(await screen.findByText('Loading documents…')).toBeInTheDocument();
    expect(screen.queryByText('hello')).not.toBeInTheDocument();
    expect(screen.queryByText(/match “firewall”/)).not.toBeInTheDocument();

    await act(async () => finish({ items: [], total: 0, page: 1, page_size: 100, mode: 'hybrid' }));
    expect(await screen.findByText('No matches')).toBeInTheDocument();
  });

  it('does not repeat a search in the background (each request is logged as a search)', async () => {
    vi.useFakeTimers();
    renderPage('/knowledge-base?q=firewall');
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    expect(api.searchRun).toHaveBeenCalledTimes(1);

    await act(async () => void (await vi.advanceTimersByTimeAsync(180_000)));

    expect(api.searchRun).toHaveBeenCalledTimes(1);
    expect(api.sourcesList.mock.calls.length).toBeGreaterThan(1); // the overview still refreshes
  });

  it('says so when a search matches nothing, and clears back to the list', async () => {
    renderPage('/knowledge-base?q=zzz');

    expect(await screen.findByText('No matches')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));

    await screen.findByText('hello');
    expect(search()).not.toContain('q=');
  });
});

describe('Knowledge Base states', () => {
  it('shows an error with retry when documents fail to load, not an empty vault', async () => {
    api.documentsList.mockRejectedValueOnce(new ApiError({ kind: 'http', status: 400, detail: 'server down', message: 'API 400: server down' }));
    renderPage();

    // Scoped to the Documents section: the Intelligence panel can show its own error on this page.
    const alert = within(await screen.findByRole('region', { name: 'Documents' })).getByRole('alert');
    expect(alert).toHaveTextContent('server down');
    expect(alert).toHaveTextContent(/Couldn.t load documents/);
    expect(screen.queryByText('No documents')).not.toBeInTheDocument();

    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('hello')).toBeInTheDocument();
    expect(screen.queryByText(/Couldn.t load documents/)).not.toBeInTheDocument();
  });

  it('shows an error with retry when sources fail to load', async () => {
    api.sourcesList.mockRejectedValueOnce(new ApiError({ kind: 'http', status: 400, detail: 'offline', message: 'API 400: offline' }));
    renderPage();

    const alert = await screen.findByText(/offline/);
    expect(screen.queryByText('No knowledge sources')).not.toBeInTheDocument();

    fireEvent.click(within(alert.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('/home/me/vault')).toBeInTheDocument();
  });

  it('offers to clear filters when they match nothing', async () => {
    api.documentsList.mockImplementation(async (params: { status?: string }) =>
      params?.status ? { items: [], total: 0 } : { items: [api.doc], total: 1 },
    );
    renderPage('/knowledge-base?status=failed');

    expect(await screen.findByText('No documents match these filters')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));

    expect(await screen.findByText('hello')).toBeInTheDocument();
    expect(search()).not.toContain('status=');
  });

  it('says when the list is cut off', async () => {
    api.documentsList.mockResolvedValue({ items: [api.doc], total: 1572, page: 1, page_size: 100 });
    renderPage();

    // Pages of 50 with a pager (the old list silently stopped at 100).
    expect(await screen.findByText(/of 1,572 documents/)).toBeInTheDocument();
  });
});

describe('Knowledge Base keyboard and dialog behaviour', () => {
  it('opens a document from its title button and closes on Escape, restoring focus', async () => {
    renderPage();
    const title = await screen.findByRole('button', { name: 'hello' });
    title.focus();

    fireEvent.click(title); // what Enter or Space does on a button

    const dialog = await screen.findByRole('dialog', { name: 'hello' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toContainElement(document.activeElement as HTMLElement); // focus moves into the drawer
    expect(search()).toContain('doc=10');
    expect(api.documentsGet).not.toHaveBeenCalled(); // opened from the list's copy

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(search()).not.toContain('doc=');
    expect(screen.getByRole('button', { name: 'hello' })).toHaveFocus();
  });

  it('keeps Tab inside the dialog', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Import' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Import an arXiv paper/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Import arXiv paper' });
    const input = within(dialog).getByLabelText(/arXiv ID or URL/);
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });

    cancel.focus(); // last enabled control: Import is disabled while the box is empty
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(input).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(cancel).toHaveFocus();
  });

  it('gives icon-only buttons accessible names', async () => {
    renderPage();
    await screen.findByText('hello');

    expect(screen.getByRole('button', { name: 'Reindex hello' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete hello' })).toBeInTheDocument();
    // Source actions (including Remove) sit in one named menu.
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Obsidian Vault' }));
    expect(await screen.findByRole('menuitem', { name: /Remove source/ })).toBeInTheDocument();
  });

  it('scans a folder from the single scan control', async () => {
    api.scan.mockResolvedValue({ job: api.job('done'), summary: { added: 2, changed: 1, duplicates_found: 0 } });
    renderPage();
    await screen.findByText('/home/me/vault');
    expect(screen.getAllByRole('button', { name: /Scan now/ })).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'More actions for Obsidian Vault' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Scan a folder/ }));
    fireEvent.change(await screen.findByLabelText('Folder'), { target: { value: 'security' } });
    fireEvent.click(screen.getByRole('button', { name: 'Scan folder' }));

    await waitFor(() => expect(api.scan).toHaveBeenCalledWith(1, 'security'));
    expect(await screen.findByText(/Scan of “security” — 2 added, 1 changed/)).toBeInTheDocument();
  });

  it('opens the Clip Web Page dialog from the toolbar and cancels it', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Import' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Clip a web page/ }));

    const dialog = await screen.findByRole('dialog', { name: 'Clip web page' });
    expect(within(dialog).getByLabelText('Page URL')).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});
