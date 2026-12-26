import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { Flashcards } from '../pages/Flashcards';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  downloadAsFile: vi.fn(),
  endpoints: {
    flashcards: { list: vi.fn().mockResolvedValue([]), dueCounts: vi.fn().mockResolvedValue({ counts: {} }) },
    notes: { list: vi.fn().mockResolvedValue([]) },
    ai: { health: vi.fn().mockResolvedValue({ available: false, model: null }) },
  },
}));

describe('PERF-2 Flashcards requests', () => {
  it('p7_flashcards_no_refetch_on_focus', async () => {
    render(<Flashcards />);
    await waitFor(() => expect(endpoints.flashcards.dueCounts).toHaveBeenCalledTimes(1));
    const before = {
      list: vi.mocked(endpoints.flashcards.list).mock.calls.length,
      notes: vi.mocked(endpoints.notes.list).mock.calls.length,
      due: vi.mocked(endpoints.flashcards.dueCounts).mock.calls.length,
    };
    // Switching back to the tab fires window focus; it must not re-request the three lists.
    fireEvent.focus(window);
    await new Promise((r) => setTimeout(r, 50));
    expect(vi.mocked(endpoints.flashcards.list).mock.calls.length).toBe(before.list);
    expect(vi.mocked(endpoints.notes.list).mock.calls.length).toBe(before.notes);
    expect(vi.mocked(endpoints.flashcards.dueCounts).mock.calls.length).toBe(before.due);
    expect(screen.queryByText(/error/i)).toBeNull();
  });
});
