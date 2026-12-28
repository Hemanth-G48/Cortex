import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { BookGapReader } from '../pages/BookGapReader';
import { ToastProvider } from '../components/shared/Toast';
import { ConfirmProvider } from '../design/ui';
import { bookGapApi } from '../services/api';
import type { BookGapTopic, BookGapItem } from '../services/api';

vi.mock('../services/api', () => ({
  bookGapApi: {
    overview: vi.fn(),
    dashboard: vi.fn(),
    items: vi.fn(),
    queue: vi.fn(),
    analyze: vi.fn(),
    analyzeTopic: vi.fn(),
    addTopicToBrain: vi.fn(),
    setStatus: vi.fn(),
  },
}));

const overview = (fileUrl: string | null) => ({
  books: [
    {
      book_id: 1,
      title: 'Clean Code',
      author: null,
      file_url: fileUrl,
      analyzed: true,
      total_concepts: 2,
      known: 0,
      partial: 0,
      unknown: 2,
      recommended_pct: 100,
    },
  ],
  total_concepts: 2,
  total_known: 0,
  total_partial: 0,
  total_unknown: 2,
  learned_concepts: 0,
  recommended_minutes: 30,
});

const topic = (over: Partial<BookGapTopic> = {}): BookGapTopic => ({
  id: 11,
  book_id: 1,
  title: 'Meaningful Names',
  level: 1,
  parent_title: null,
  page_start: 5,
  page_end: 9,
  status: 'UNKNOWN',
  match_source: null,
  second_brain_match: null,
  confidence: 0,
  deep_status: 'NOT_ANALYZED',
  deep_result: null,
  analyzed_at: null,
  ...over,
} as BookGapTopic);

const item: BookGapItem = {
  id: 21,
  book_id: 1,
  deep_topic_id: 11,
  concept: 'intention-revealing names',
  display_name: 'Intention-revealing names',
  chapter: 'Meaningful Names',
  section: null,
  page_start: 6,
  page_end: 6,
  snippet: null,
  why: 'Names should say what they do.',
  status: 'UNKNOWN',
  my_status: 'UNKNOWN',
  knowledge_level: 0,
} as unknown as BookGapItem;

const setup = (opts: { fileUrl: string | null; topics?: BookGapTopic[]; queue?: BookGapItem[]; deepAnalyzed?: number }) => {
  vi.mocked(bookGapApi.overview).mockResolvedValue(overview(opts.fileUrl) as never);
  vi.mocked(bookGapApi.dashboard).mockResolvedValue({
    analysis: {
      book_id: 1, status: 'ANALYZED', total_pages: 10, chapters: 1, total_concepts: 1,
      known: 0, partial: 0, unknown: 1, needs_review: 0, deep_analyzed: opts.deepAnalyzed ?? 0, historical: 0,
      recommended_pages: 10, recommended_pct: 100, analyzed_at: null, errors: [],
    },
    chapters: [],
    topics: opts.topics ?? [topic()],
  } as never);
  vi.mocked(bookGapApi.queue).mockResolvedValue({ items: opts.queue ?? [] } as never);
  return render(
    <ToastProvider>
      <ConfirmProvider>
        <MemoryRouter initialEntries={['/book-gaps/1']}>
          <Routes>
            <Route path="/book-gaps/:bookId" element={<BookGapReader />} />
          </Routes>
        </MemoryRouter>
      </ConfirmProvider>
    </ToastProvider>,
  );
};

describe('FN-19 BookGap reader', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('p7_book_gap_item_opens_detail_modal', async () => {
    setup({ fileUrl: 'https://example.com/clean.pdf', queue: [item] });

    fireEvent.click(await screen.findByRole('tab', { name: /Deep gaps/ }));
    // "Open page 6" only exists inside the detail dialog.
    expect(screen.queryByRole('button', { name: 'Open page 6' })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Intention-revealing names' }));

    expect(await screen.findByRole('button', { name: 'Open page 6' })).toBeInTheDocument();
  });

  it('p7_book_gap_deep_status_reverts_on_failure', async () => {
    vi.mocked(bookGapApi.analyzeTopic).mockRejectedValueOnce(new Error('500'));
    // Deep analysis is offered on topics already matched in the Second Brain (not gap topics).
    setup({ fileUrl: 'https://example.com/clean.pdf', topics: [topic({ status: 'KNOWN' })] });

    fireEvent.click(await screen.findByRole('button', { name: 'Analyze Knowledge Gap' }));

    expect((await screen.findAllByText(/Deep analysis failed/)).length).toBeGreaterThan(0);
    // The optimistic ANALYZING marker is rolled back, so the topic can be retried.
    expect(screen.getByRole('button', { name: 'Analyze Knowledge Gap' })).toBeEnabled();
    expect(screen.queryByText(/Analyzing this topic/)).not.toBeInTheDocument();
  });

  it('p7_bookgap_toast_uses_provider_live_region', async () => {
    vi.mocked(bookGapApi.analyzeTopic).mockRejectedValueOnce(new Error('500'));
    setup({ fileUrl: 'https://example.com/clean.pdf', topics: [topic({ status: 'KNOWN' })] });

    fireEvent.click(await screen.findByRole('button', { name: 'Analyze Knowledge Gap' }));

    await screen.findAllByText(/Deep analysis failed/);
    // SH-03: the message is in the app toast region (a live region), not a page-local span.
    // F2: the toast reads "<prefix>: <server message>" (useMutation), so the colon replaces the old full stop.
    expect(document.querySelector('.toast-container')).toHaveTextContent('Deep analysis failed:');
  });

  it('p7_book_gap_read_disabled_without_file', async () => {
    setup({ fileUrl: null, queue: [item] });

    fireEvent.click(await screen.findByRole('tab', { name: /Deep gaps/ }));
    expect(await screen.findByRole('button', { name: 'Read in book' })).toBeDisabled();
  });

  // F2: the detail view used to also call the unused `items` endpoint; each read is now made once.
  it('reads the overview, dashboard and queue once each and never the unused items endpoint', async () => {
    setup({ fileUrl: 'https://example.com/clean.pdf', queue: [item] });
    await screen.findByRole('tab', { name: /Deep gaps/ });
    expect(bookGapApi.overview).toHaveBeenCalledTimes(1);
    expect(bookGapApi.dashboard).toHaveBeenCalledTimes(1);
    expect(bookGapApi.queue).toHaveBeenCalledTimes(1);
    expect(bookGapApi.items).not.toHaveBeenCalled();
  });

  // F2: re-analysing replaces the deep results, so it asks first (the old page did it silently).
  it('asks before re-analysing a book that already has deep results', async () => {
    setup({ fileUrl: 'https://example.com/clean.pdf', deepAnalyzed: 2 });
    vi.mocked(bookGapApi.analyze).mockResolvedValue({} as never);

    fireEvent.click(await screen.findByRole('button', { name: 'Re-analyse TOC' }));
    expect(bookGapApi.analyze).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Re-analyse' }));
    await waitFor(() => expect(bookGapApi.analyze).toHaveBeenCalledTimes(1));
  });
});
