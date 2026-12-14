import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LearningJournalCard } from '../components/today/LearningJournalCard';
import { dayApi, type DayReview } from '../services/api';

vi.mock('../services/api', () => ({
  dayApi: {
    reviews: vi.fn(),
    updateReview: vi.fn(),
  },
}));

const TODAY = '2026-08-11';

const days: DayReview[] = [
  { date: TODAY, summary: 'Done 1 of 2.', next_focus: 'Finish the essay', learned: 'Streams finally clicked', edited: false, ai_used: false },
  { date: '2026-08-10', summary: 'Done 2 of 2.', next_focus: 'Start essay', learned: '', edited: true, ai_used: false },
];

describe('LearningJournalCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(dayApi.reviews).mockResolvedValue(days);
  });

  it('lists the recent reviews newest first', async () => {
    render(<LearningJournalCard today={TODAY} />);
    await waitFor(() => expect(dayApi.reviews).toHaveBeenCalledWith(7));

    expect(screen.getByTestId(`journal-entry-${TODAY}`)).toHaveTextContent(/Done 1 of 2/);
    expect(screen.getByTestId(`journal-entry-${TODAY}`)).toHaveTextContent(/Finish the essay/);
    expect(screen.getByTestId(`journal-entry-${TODAY}`)).toHaveTextContent(/Streams finally clicked/);
    expect(screen.getByTestId('journal-entry-2026-08-10')).toHaveTextContent(/edited/);
  });

  it("seeds today's editable fields from today's review", async () => {
    render(<LearningJournalCard today={TODAY} />);
    await waitFor(() => expect(screen.getByTestId('journal-save')).not.toBeDisabled());

    expect(screen.getByTestId('journal-next-focus')).toHaveValue('Finish the essay');
    expect(screen.getByTestId('journal-learned')).toHaveValue('Streams finally clicked');
  });

  it('saves the edited next focus and learned note', async () => {
    vi.mocked(dayApi.updateReview).mockResolvedValue({
      ...days[0],
      next_focus: 'Rewrite the intro',
      learned: 'Outlines before paragraphs',
      edited: true,
    });
    render(<LearningJournalCard today={TODAY} />);
    await waitFor(() => expect(screen.getByTestId('journal-save')).not.toBeDisabled());

    fireEvent.change(screen.getByTestId('journal-next-focus'), { target: { value: 'Rewrite the intro' } });
    fireEvent.change(screen.getByTestId('journal-learned'), { target: { value: 'Outlines before paragraphs' } });
    fireEvent.click(screen.getByTestId('journal-save'));

    await waitFor(() =>
      expect(dayApi.updateReview).toHaveBeenCalledWith(TODAY, {
        next_focus: 'Rewrite the intro',
        learned: 'Outlines before paragraphs',
      }),
    );
    expect(await screen.findByText('Journal saved.')).toBeInTheDocument();
    expect(screen.getByTestId(`journal-entry-${TODAY}`)).toHaveTextContent(/Rewrite the intro/);
  });

  it('shows an error when the history fails to load', async () => {
    vi.mocked(dayApi.reviews).mockRejectedValue(new Error('API 500: boom'));
    render(<LearningJournalCard today={TODAY} />);

    await waitFor(() => expect(screen.getByTestId('journal-error')).toHaveTextContent(/API 500: boom/));
    // Form still enabled with blank fields so a transient failure doesn't wedge it.
    expect(screen.getByTestId('journal-save')).not.toBeDisabled();
    expect(screen.getByTestId('journal-next-focus')).toHaveValue('');
  });

  it('shows an error when saving fails', async () => {
    vi.mocked(dayApi.updateReview).mockRejectedValue(new Error('API 422: too long'));
    render(<LearningJournalCard today={TODAY} />);
    await waitFor(() => expect(screen.getByTestId('journal-save')).not.toBeDisabled());

    fireEvent.click(screen.getByTestId('journal-save'));
    await waitFor(() => expect(screen.getByTestId('journal-error')).toHaveTextContent(/API 422: too long/));
    expect(screen.queryByText('Journal saved.')).not.toBeInTheDocument();
  });
});
