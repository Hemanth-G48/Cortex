import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Flashcards } from '../pages/Flashcards';
import { Interview } from '../pages/Interview';
import { ConfirmProvider } from '../design/ui';
import { resetPracticeSessions } from '../components/shared/practice/sessionStore';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => {
  const deck = {
    id: 1, name: 'Cells', course_id: null, created_at: null, card_count: 2,
    cards: [
      { id: 11, deck_id: 1, front: 'Powerhouse?', back: 'Mitochondria', difficulty: 'basic', streak: 0, next_review: null, created_at: null },
      { id: 12, deck_id: 1, front: 'Gate?', back: 'Membrane', difficulty: 'basic', streak: 0, next_review: null, created_at: null },
    ],
  };
  return {
    downloadAsFile: vi.fn(),
    endpoints: {
      flashcards: {
        list: vi.fn().mockResolvedValue([deck]),
        get: vi.fn().mockResolvedValue(deck),
        dueCounts: vi.fn().mockResolvedValue({ counts: { 1: 2 } }),
        delete: vi.fn().mockResolvedValue({ ok: true }),
        review: vi.fn().mockResolvedValue({ ok: true, schedule: { interval_days: 3 } }),
      },
      notes: { list: vi.fn().mockResolvedValue([]) },
      ai: { health: vi.fn().mockResolvedValue({ available: false, model: null }) },
      kb: { interview: { start: vi.fn(), answer: vi.fn(), finish: vi.fn() } },
    },
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  resetPracticeSessions();
});

describe('G2 Flashcards', () => {
  it('requests each list once on mount and does not load notes until Generate opens', async () => {
    render(<Flashcards />);
    await screen.findByText('Cells');
    expect(endpoints.flashcards.list).toHaveBeenCalledTimes(1);
    expect(endpoints.flashcards.dueCounts).toHaveBeenCalledTimes(1);
    expect(endpoints.notes.list).not.toHaveBeenCalled();
    expect(screen.getByText('2 due')).toBeInTheDocument();
  });

  it('asks before deleting a deck and only deletes on confirm', async () => {
    render(<ConfirmProvider><Flashcards /></ConfirmProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Cells' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(endpoints.flashcards.delete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete Cells' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete deck' }));
    await waitFor(() => expect(endpoints.flashcards.delete).toHaveBeenCalledWith(1));
  });

  it('flips with Space and grades with a number key', async () => {
    render(<Flashcards />);
    fireEvent.click(await screen.findByRole('button', { name: 'Study Cells' }));
    await screen.findByText('Powerhouse?');
    fireEvent.keyDown(window, { key: ' ' });
    expect(await screen.findByText('Mitochondria')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: '3' });
    await waitFor(() => expect(endpoints.flashcards.review).toHaveBeenCalledWith(1, 11, 3));
    expect(await screen.findByText(/Good: next review in 3d/)).toBeInTheDocument();
  });

  it('keeps the open deck when the tab remounts', async () => {
    const { unmount } = render(<Flashcards />);
    fireEvent.click(await screen.findByRole('button', { name: 'Study Cells' }));
    await screen.findByText('Powerhouse?');
    unmount();
    render(<Flashcards />);
    expect(await screen.findByText('Powerhouse?')).toBeInTheDocument();
  });
});

describe('G2 Interview', () => {
  it('keeps a running interview and its answer text when the tab remounts', async () => {
    vi.mocked(endpoints.kb.interview.start).mockResolvedValue({
      session: { id: 5, skill: 'SQL', level: 'intermediate', questions: [{ question: 'What is an index?' }], answers: {}, total_score: 0, status: 'in_progress', created_at: null },
    } as never);
    const { unmount } = render(<ConfirmProvider><Interview /></ConfirmProvider>);
    fireEvent.change(screen.getByPlaceholderText(/Machine Learning Foundations/), { target: { value: 'SQL' } });
    fireEvent.click(screen.getByRole('button', { name: /Start interview/ }));
    await screen.findByText('What is an index?');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A lookup structure.' } });
    unmount();

    render(<ConfirmProvider><Interview /></ConfirmProvider>);
    expect(await screen.findByText('What is an index?')).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('A lookup structure.');
    expect(endpoints.kb.interview.start).toHaveBeenCalledTimes(1);
  });
});
