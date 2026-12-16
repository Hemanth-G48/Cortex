import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ReviewStrategyCard } from '../components/subject/ReviewStrategyCard';
import { endpoints } from '../services/api';

// Assumed contract (see W4_TEST_PLAN.md): endpoints.kb.review.strategies(),
// getStrategy({subject_id}) and setStrategy(body) wrap the GET/PUT
// /api/kb/review/strategy routes from architecture §5.4.
vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      review: {
        strategies: vi.fn(),
        getStrategy: vi.fn(),
        setStrategy: vi.fn(),
      },
    },
  },
}));

const presets = {
  items: [
    { id: 'daily-long-term', name: 'Daily Long-term', desired_retention: 0.9, interval_scale: 1.0,
      intervals: { memory: [0, 1, 3, 7], concept: [3, 7], procedure: [3, 7], design: [14, 28] } },
    { id: 'exam-cramming', name: 'Exam Cramming', desired_retention: 0.95, interval_scale: 1.0,
      intervals: { memory: [0, 1, 1, 2], concept: [1, 2, 3], procedure: [1, 2], design: [3, 7] } },
    { id: 'language', name: 'Language', desired_retention: 0.9, interval_scale: 1.0,
      intervals: { memory: [0, 1, 2], concept: [2, 4], procedure: [2, 4], design: [10, 21] } },
    { id: 'science', name: 'Science', desired_retention: 0.85, interval_scale: 1.0,
      intervals: { memory: [1, 3, 7], concept: [5, 12], procedure: [5, 12], design: [21, 45] } },
  ],
};

const globalEffective = {
  binding: null,
  effective: { preset: 'daily-long-term', desired_retention: 0.9, interval_scale: 1.0, source: 'global' },
};

const review = endpoints.kb.review as unknown as {
  strategies: ReturnType<typeof vi.fn>;
  getStrategy: ReturnType<typeof vi.fn>;
  setStrategy: ReturnType<typeof vi.fn>;
};

describe('ReviewStrategyCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    review.strategies.mockResolvedValue(presets);
    review.getStrategy.mockResolvedValue(globalEffective);
    review.setStrategy.mockImplementation((body: Record<string, unknown>) =>
      Promise.resolve({
        binding: { scope: 'subject', scope_id: body.subject_id, preset: body.preset,
          desired_retention: body.desired_retention ?? 0.95, interval_scale: 1.0 },
        effective: { preset: body.preset, desired_retention: body.desired_retention ?? 0.95,
          interval_scale: 1.0, source: 'binding' },
      }),
    );
  });

  it('lists the four presets and the effective strategy for the subject', async () => {
    render(<ReviewStrategyCard subjectId={7} />);

    expect(await screen.findByText(/exam cramming/i)).toBeInTheDocument();
    expect(screen.getByText(/daily long-term/i)).toBeInTheDocument();
    expect(screen.getByText(/language/i)).toBeInTheDocument();
    expect(screen.getByText(/science/i)).toBeInTheDocument();
    expect(review.getStrategy).toHaveBeenCalledWith(expect.objectContaining({ subject_id: 7 }));
  });

  it('saves the chosen preset for the subject', async () => {
    render(<ReviewStrategyCard subjectId={7} />);
    await screen.findByText(/exam cramming/i);

    fireEvent.change(screen.getByRole('combobox', { name: /strategy|preset/i }), {
      target: { value: 'exam-cramming' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() =>
      expect(review.setStrategy).toHaveBeenCalledWith(
        expect.objectContaining({ scope: 'subject', subject_id: 7, preset: 'exam-cramming' }),
      ),
    );
  });

  it('rejects a desired retention outside 0.70–0.99 without calling the API', async () => {
    render(<ReviewStrategyCard subjectId={7} />);
    await screen.findByText(/exam cramming/i);

    fireEvent.change(screen.getByRole('spinbutton', { name: /retention/i }), { target: { value: '0.5' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    expect(await screen.findByText(/0\.70.*0\.99|between 0\.7 and 0\.99/i)).toBeInTheDocument();
    expect(review.setStrategy).not.toHaveBeenCalled();
  });

  it('sends an in-range desired retention with the chosen preset', async () => {
    render(<ReviewStrategyCard subjectId={7} />);
    await screen.findByText(/exam cramming/i);

    fireEvent.change(screen.getByRole('combobox', { name: /strategy|preset/i }), {
      target: { value: 'science' },
    });
    fireEvent.change(screen.getByRole('spinbutton', { name: /retention/i }), { target: { value: '0.95' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() =>
      expect(review.setStrategy).toHaveBeenCalledWith(
        expect.objectContaining({ preset: 'science', desired_retention: 0.95 }),
      ),
    );
  });

  it('shows the error when saving fails', async () => {
    review.setStrategy.mockRejectedValueOnce(new Error('API 422: invalid preset'));
    render(<ReviewStrategyCard subjectId={7} />);
    await screen.findByText(/exam cramming/i);

    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    expect(await screen.findByText(/failed|error|invalid/i)).toBeInTheDocument();
  });
});
