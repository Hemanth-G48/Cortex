import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { ReviewQueuePanel } from '../components/shared/practice/ReviewQueuePanel';
import { QuestionImportModal } from '../components/shared/practice/QuestionImportModal';
import { endpoints } from '../services/api';

// GAP-05: the review queue rates or checks a due mistake without showing its answer, and the
// import dialog previews a file before saving, then commits once with a request id.
vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      practice: {
        review: {
          queue: vi.fn(),
          rate: vi.fn(),
          analytics: vi.fn(),
        },
        import: {
          templateUrl: '/api/kb/practice/import/template',
          preview: vi.fn(),
          commit: vi.fn(),
        },
      },
    },
  },
}));

const due = {
  question_id: 11,
  question: {
    id: 11, topic_id: 7, topic_name: 'Cells', question: 'Which organelle makes ATP?',
    question_type: 'choice', options: ['Nucleus', 'Mitochondria'], bloom_level: 'Understand',
    difficulty: 'E',
  },
  due_at: '2026-12-16T00:00:00',
  interval_days: 0,
  ease: 2.5,
  lapses: 1,
  review_count: 0,
};

const review = {
  queue: vi.mocked(endpoints.kb.practice.review.queue),
  rate: vi.mocked(endpoints.kb.practice.review.rate),
  analytics: vi.mocked(endpoints.kb.practice.review.analytics),
};
const importApi = {
  preview: vi.mocked(endpoints.kb.practice.import.preview),
  commit: vi.mocked(endpoints.kb.practice.import.commit),
};

describe('ReviewQueuePanel (GAP-05)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    review.analytics.mockResolvedValue({
      active: 1, due: 1, released: 0, reviews: 0, by_rating: { again: 0, hard: 0, good: 0, easy: 0 },
    });
  });

  it('shows the due question with its options but never an answer key', async () => {
    review.queue.mockResolvedValue({ items: [due], count: 1 });
    render(<ReviewQueuePanel topicId={7} />);

    expect(await screen.findByText('Which organelle makes ATP?')).toBeInTheDocument();
    expect(screen.getByText('Mitochondria')).toBeInTheDocument();
    expect(screen.queryByText(/correct_answer|answer:/i)).toBeNull();
    expect(review.queue).toHaveBeenCalledWith(7);
  });

  it('rates a due item, sends a request id, and removes the item from the queue', async () => {
    review.queue.mockResolvedValue({ items: [due], count: 1 });
    review.rate.mockResolvedValue({
      question_id: 11, rating: 'good', status: 'active', due_at: null, interval_days: 3,
      ease: 2.5, review_count: 1, lapses: 1,
    });
    render(<ReviewQueuePanel topicId={7} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Good' }));

    await waitFor(() => expect(review.rate).toHaveBeenCalledTimes(1));
    const [qid, body] = review.rate.mock.calls[0];
    expect(qid).toBe(11);
    expect(body).toEqual({ rating: 'good', request_id: expect.any(String) });
    expect(await screen.findByRole('status')).toHaveTextContent('Scheduled again in 3 days.');
    expect(screen.queryByText('Which organelle makes ATP?')).toBeNull();
  });

  it('checks a typed answer on the server instead of grading it in the browser', async () => {
    review.queue.mockResolvedValue({ items: [due], count: 1 });
    review.rate.mockResolvedValue({
      question_id: 11, rating: 'again', status: 'active', due_at: null, interval_days: 0.0069,
      ease: 2.3, review_count: 1, lapses: 1,
    });
    render(<ReviewQueuePanel topicId={7} />);

    fireEvent.change(await screen.findByLabelText(/Your answer to: Which organelle/), {
      target: { value: 'Nucleus' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check answer' }));

    await waitFor(() => expect(review.rate).toHaveBeenCalled());
    expect(review.rate.mock.calls[0][1]).toEqual({ answer: 'Nucleus', request_id: expect.any(String) });
  });
});

describe('QuestionImportModal (GAP-05)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('previews a file, then imports the valid questions with one request id', async () => {
    importApi.preview.mockResolvedValue({
      rows: 3, valid: 2, invalid: 1, duplicates: 0,
      errors: [{ row: 4, message: 'The answer must be exactly one of the options.' }],
      preview: [],
    });
    importApi.commit.mockResolvedValue({
      batch_id: 1, created: 2, skipped: 0, error_count: 1, errors: [], replayed: false,
    });
    const onImported = vi.fn();
    render(<QuestionImportModal topicId={7} onImported={onImported} onClose={() => {}} />);

    const file = new File(['question\nQ\n'], 'bank.csv', { type: 'text/csv' });
    fireEvent.change(screen.getByLabelText('Question file'), { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));

    expect(await screen.findByText('2 ready · 0 already in the bank or repeated · 1 need fixing')).toBeInTheDocument();
    expect(screen.getByText(/Row 4: The answer must be exactly one of the options./)).toBeInTheDocument();
    expect(importApi.preview).toHaveBeenCalledWith(file, 7);
    expect(importApi.commit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Import 2 questions' }));

    await waitFor(() => expect(importApi.commit).toHaveBeenCalledTimes(1));
    const [sent, topic, requestId] = importApi.commit.mock.calls[0];
    expect(sent).toBe(file);
    expect(topic).toBe(7);
    expect(typeof requestId).toBe('string');
    expect(await screen.findByText(/Added 2, skipped 0, 1 rows need fixing\./)).toBeInTheDocument();
    expect(onImported).toHaveBeenCalled();
  });

  it('does not offer to import when nothing is valid', async () => {
    importApi.preview.mockResolvedValue({
      rows: 1, valid: 0, invalid: 1, duplicates: 0,
      errors: [{ row: 2, message: 'The question is empty.' }], preview: [],
    });
    render(<QuestionImportModal topicId={7} onImported={() => {}} onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('Question file'), {
      target: { files: [new File(['x'], 'bad.csv', { type: 'text/csv' })] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText(/0 ready/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import 0 questions' })).toBeDisabled();
  });
});
