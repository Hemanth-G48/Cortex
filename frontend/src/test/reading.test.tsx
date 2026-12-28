import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { Reading } from '../pages/Reading';
import { bookApi } from '../services/api';
import { expectModalContract } from './modalContract';
import { renderSb } from './renderSecondBrain';

vi.mock('../services/api', () => {
  const books = [
    {
      id: 1,
      title: 'The Pragmatic Programmer',
      author: 'David Thomas',
      category: 'reading' as const,
      cover_url: null,
      file_url: 'https://example.com/pragmatic.pdf',
      created_at: '2026-08-01T00:00:00',
    },
    {
      id: 2,
      title: 'Design Patterns',
      author: 'Gang of Four',
      category: 'finished' as const,
      cover_url: null,
      file_url: null,
      created_at: '2026-07-15T00:00:00',
    },
  ];
  return {
    endpoints: {
      login: vi.fn().mockResolvedValue({ user: null }),
    },
    bookApi: {
      list: vi.fn().mockResolvedValue({ items: books, total: 2, page: 1, page_size: 20 }),
      create: vi.fn().mockResolvedValue(books[0]),
      update: vi.fn().mockResolvedValue(books[0]),
      remove: vi.fn().mockResolvedValue({ ok: true }),
      insights: vi.fn().mockResolvedValue({
        total: 2,
        finished: 1,
        reading: 1,
        want: 0,
        completion_pct: 50,
        per_author: { 'David Thomas': 1, 'Gang of Four': 1 },
      }),
      uploadFile: vi.fn().mockResolvedValue({ url: 'https://example.com/uploaded.pdf', filename: 'test.pdf' }),
    },
  };
});

describe('Reading page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders book titles', async () => {
    renderSb(<Reading />, 'reading');
    await waitFor(() => expect(screen.getByText('The Pragmatic Programmer')).toBeInTheDocument());
    expect(screen.getByText('Design Patterns')).toBeInTheDocument();
  });

  // F2: the Reading tab's own tab bar became status filter buttons (aria-pressed) with counts from the insights.
  it('renders the status filters', async () => {
    renderSb(<Reading />, 'reading');
    await waitFor(() => expect(screen.getByText('The Pragmatic Programmer')).toBeInTheDocument());
    const filters = screen.getByRole('group', { name: 'Filter by status' });
    expect(within(filters).getByRole('button', { name: /^All/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(filters).getByRole('button', { name: /^Reading/ })).toBeInTheDocument();
    expect(within(filters).getByRole('button', { name: /^Finished/ })).toBeInTheDocument();
    expect(within(filters).getByRole('button', { name: /^Want to read/ })).toBeInTheDocument();
  });

  // F2: the insights are a labelled region of stat cards, not an emoji-titled block.
  it('renders the insights section', async () => {
    renderSb(<Reading />, 'reading');
    const region = await screen.findByRole('region', { name: 'Reading insights' });
    expect(within(region).getByText('Books')).toBeInTheDocument();
    expect(within(region).getByText('Completion')).toBeInTheDocument();
    expect(within(region).getByText('50%')).toBeInTheDocument();
  });

  it('fetches the shelf and the insights once each on mount', async () => {
    renderSb(<Reading />, 'reading');
    await waitFor(() => expect(screen.getByText('The Pragmatic Programmer')).toBeInTheDocument());
    expect(bookApi.list).toHaveBeenCalledTimes(1);
    expect(bookApi.insights).toHaveBeenCalledTimes(1);
  });
});

describe('DS-1 Reading dialogs use the shared Modal', () => {
  it('p7_reading_add_book_modal_contract', async () => {
    renderSb(<Reading />, 'reading');
    await waitFor(() => expect(screen.getByText('The Pragmatic Programmer')).toBeInTheDocument());
    await expectModalContract(screen.getByRole('button', { name: 'Add book' }), 'Add book');
  });

  it('p7_reading_upload_modal_contract', async () => {
    renderSb(<Reading />, 'reading');
    await waitFor(() => expect(screen.getByText('The Pragmatic Programmer')).toBeInTheDocument());
    await expectModalContract(screen.getByRole('button', { name: 'Upload PDF' }), 'Upload PDF');
  });
});
