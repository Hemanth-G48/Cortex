import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { FlashcardReview } from '../pages/FlashcardReview';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      flashcards: { candidates: vi.fn(), review: vi.fn() },
    },
  },
}));

vi.mock('../components/NotificationsBell', () => ({
  NotificationsBell: () => null,
}));

const renderPage = () => render(<MemoryRouter><FlashcardReview /></MemoryRouter>);

describe('FlashcardReview page load state (W3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.flashcards.candidates).mockReset();
  });

  it('p7_flashcard_review_failed_load_not_empty', async () => {
    vi.mocked(endpoints.kb.flashcards.candidates)
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce({
        items: [{
          id: 3, document_id: 8, question: 'What is mitosis?', answer: 'Cell division.',
          source_chunk_id: null, status: 'pending',
        }],
      } as never);

    renderPage();

    // A failed load must not be presented as "Nothing to review".
    expect(await screen.findByText('Could not load candidates')).toBeInTheDocument();
    expect(screen.queryByText('Nothing to review')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('What is mitosis?')).toBeInTheDocument();
  });
});
