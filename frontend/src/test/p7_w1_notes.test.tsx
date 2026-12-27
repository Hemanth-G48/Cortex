import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Notes } from '../pages/Notes';
import { renderSb } from './renderSecondBrain';
import { endpoints } from '../services/api';

const h = vi.hoisted(() => {
  const notes = [
    { id: 1, title: 'Integration Techniques', content: '# U-Substitution', course_id: 1, created_date: '2026-07-01', pinned: true, updated_at: null },
    { id: 2, title: 'BST Notes', content: 'Inorder traversal', course_id: 2, created_date: '2026-07-02', pinned: false, updated_at: null },
  ];
  return { notes };
});

vi.mock('../services/api', () => ({
  endpoints: {
    login: vi.fn().mockResolvedValue({
      user: { id: 1, name: 'Alex', current_level: 5, total_xp: 2340, current_streak: 3, avatar: null, avatar_class: 'Wizard', created_at: '2026-01-01', current_weight: null, initial_weight: null, target_weight: null, membership_status: null, next_payment_date: null },
    }),
    notes: {
      list: vi.fn().mockImplementation(() => Promise.resolve(h.notes.map((n) => ({ ...n })))),
      create: vi.fn(),
      update: vi.fn().mockImplementation((id, d) => Promise.resolve({ id, ...d })),
      delete: vi.fn(),
      pin: vi.fn(),
    },
    courses: {
      list: vi.fn().mockResolvedValue([
        { id: 1, title: 'Computer Science', credits: 3, user_id: 1, image_url: null, current_assignment: 0, total_assignments: 0, next_exam: null, total_exams: 0, status: 'In progress' },
      ]),
    },
  },
}));

describe('FN-02 Notes unsaved edits', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('p7_notes_switch_with_dirty_asks_confirm', async () => {
    renderSb(<Notes />, 'notes');
    await waitFor(() => expect(screen.getByDisplayValue('Integration Techniques')).toBeInTheDocument());

    fireEvent.change(screen.getByDisplayValue('Integration Techniques'), { target: { value: 'Edited title' } });
    fireEvent.click(screen.getByText(/BST Notes/));

    // Declined in the confirm dialog: the unsaved edit stays and the other note does not load.
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByText('Discard unsaved changes?')).not.toBeInTheDocument());
    expect(screen.getByDisplayValue('Edited title')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('BST Notes')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText(/BST Notes/));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(screen.getByDisplayValue('BST Notes')).toBeInTheDocument());
  });

  it('p7_notes_save_failure_shows_error', async () => {
    vi.mocked(endpoints.notes.update).mockRejectedValueOnce(new Error('disk full'));
    renderSb(<Notes />, 'notes');
    await waitFor(() => expect(screen.getByDisplayValue('Integration Techniques')).toBeInTheDocument());

    fireEvent.change(screen.getByDisplayValue('Integration Techniques'), { target: { value: 'Keep me' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/Save failed/));
    expect(screen.getByDisplayValue('Keep me')).toBeInTheDocument();
  });
});
