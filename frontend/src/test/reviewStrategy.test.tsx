import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ReviewStrategyCard } from '../components/subject/ReviewStrategyCard';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      reviewStrategies: vi.fn(),
      reviewStrategy: vi.fn(),
      saveReviewStrategy: vi.fn(),
    },
  },
}));

const catalog = {
  presets: [
    { id: 'daily-long-term', name: 'Daily long-term', description: 'Steady.', desired_retention: 0.9, interval_scale: 1.0 },
    { id: 'exam-cramming', name: 'Exam cramming', description: 'Exam sprint.', desired_retention: 0.95, interval_scale: 0.25 },
    { id: 'language', name: 'Language', description: 'Vocabulary.', desired_retention: 0.9, interval_scale: 0.5 },
    { id: 'science', name: 'Science', description: 'Longer.', desired_retention: 0.85, interval_scale: 1.5 },
  ],
  default: 'daily-long-term',
  bounds: { desired_retention: [0.7, 0.99], interval_scale: [0.1, 3.0] },
};

const defaultView = {
  scope: 'subject',
  scope_id: 7,
  binding: null,
  effective: { preset: 'daily-long-term', desired_retention: 0.9, interval_scale: 1.0, source: 'default' },
};

describe('ReviewStrategyCard (GAP-02)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.reviewStrategies).mockResolvedValue(catalog as never);
    vi.mocked(endpoints.kb.reviewStrategy).mockResolvedValue(defaultView as never);
  });

  it('shows the effective strategy and where it comes from', async () => {
    render(<ReviewStrategyCard subjectId={7} />);

    expect(await screen.findByText(/Currently using daily-long-term from the default/)).toBeInTheDocument();
    expect(endpoints.kb.reviewStrategy).toHaveBeenCalledWith('subject', 7);
    expect(screen.getByLabelText(/Desired retention/)).toHaveValue(0.9);
  });

  it('sets the preset retention and saves the choice', async () => {
    vi.mocked(endpoints.kb.saveReviewStrategy).mockResolvedValue({
      ...defaultView,
      binding: { preset: 'exam-cramming', desired_retention: 0.95, interval_scale: 0.25 },
      effective: { preset: 'exam-cramming', desired_retention: 0.95, interval_scale: 0.25, source: 'subject' },
    } as never);

    render(<ReviewStrategyCard subjectId={7} />);
    await screen.findByText(/Currently using/);
    fireEvent.change(screen.getByLabelText(/Strategy/), { target: { value: 'exam-cramming' } });
    expect(screen.getByLabelText(/Desired retention/)).toHaveValue(0.95);

    fireEvent.click(screen.getByRole('button', { name: 'Save strategy' }));

    await waitFor(() =>
      expect(endpoints.kb.saveReviewStrategy).toHaveBeenCalledWith({
        scope: 'subject',
        scope_id: 7,
        preset: 'exam-cramming',
        desired_retention: 0.95,
      }),
    );
    expect(await screen.findByText(/applies from the next review/)).toBeInTheDocument();
  });

  it('blocks retention outside 0.70-0.99 before calling the API', async () => {
    render(<ReviewStrategyCard subjectId={7} />);
    await screen.findByText(/Currently using/);
    fireEvent.change(screen.getByLabelText(/Desired retention/), { target: { value: '0.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save strategy' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('between 0.7 and 0.99');
    expect(endpoints.kb.saveReviewStrategy).not.toHaveBeenCalled();
  });
});
