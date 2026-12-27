import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Tasks } from '../pages/Tasks';

vi.mock('../components/taskmanager/TaskList', () => ({
  TaskList: ({ tasks }: { tasks: { id: number; title: string }[] }) => (
    <ul>{tasks.map((t) => <li key={t.id}>{t.title}</li>)}</ul>
  ),
}));

vi.mock('../services/api', () => ({
  endpoints: {
    login: vi.fn().mockResolvedValue({
      user: { id: 1, name: 'Alex', current_level: 5, total_xp: 2340, current_streak: 3, avatar: null, avatar_class: 'Wizard', created_at: '2026-01-01', current_weight: null, initial_weight: null, target_weight: null, membership_status: null, next_payment_date: null },
    }),
    tasks: {
      list: vi.fn().mockResolvedValue([
        { id: 1, title: 'Read chapter 3', status: 'Pending', priority_tag: 'High', subject_tag: null, priority_quadrant: null, due_date: null, user_id: 1, project_id: null },
        { id: 2, title: 'Submit lab', status: 'Completed', priority_tag: 'Low', subject_tag: null, priority_quadrant: null, due_date: null, user_id: 1, project_id: null },
      ]),
    },
    kb: {
      dailyNotes: {
        today: vi.fn().mockResolvedValue({ documents: [{ id: 9, title: 'Capture idea', quality_score: 80 }] }),
      },
    },
  },
}));

const renderPage = () =>
  render(
    <MemoryRouter>
      <Tasks />
    </MemoryRouter>,
  );

const tileValue = (label: string) => screen.getByText(label, { selector: '.ds-stat-label' }).closest('.ds-stat')?.querySelector('.ds-stat-value')?.textContent;

describe('FN-07 Tasks vault captures', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('p7_tasks_vault_capture_no_invented_fields', async () => {
    renderPage();
    await screen.findByText('Capture idea');
    expect(screen.queryByText('In progress')).not.toBeInTheDocument();
  });

  it('p7_tasks_tiles_exclude_vault_captures', async () => {
    renderPage();
    await screen.findByText('Capture idea');
    await waitFor(() => expect(tileValue('Total')).toBe('2'));
    expect(tileValue('Pending')).toBe('1');
    expect(tileValue('Completed')).toBe('1');
  });

  it('p7_tasks_copy_names_no_missing_action', async () => {
    renderPage();
    await screen.findByText('Capture idea');
    expect(screen.queryByText(/promote/i)).not.toBeInTheDocument();
  });
});
