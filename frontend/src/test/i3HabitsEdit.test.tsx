import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { HabitTracker } from '../pages/HabitTracker';
import { endpoints } from '../services/api';
import { renderE3 } from './e3Harness';

vi.mock('../services/api', () => ({
  endpoints: {
    habits: {
      list: vi.fn(),
      today: vi.fn(),
      logToday: vi.fn().mockResolvedValue({}),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      archive: vi.fn(),
      unarchive: vi.fn(),
    },
    kb: { today: { overview: vi.fn().mockResolvedValue(null) } },
  },
}));

const base = {
  id: 1,
  name: 'Read',
  description: 'Read a chapter',
  frequency: 'daily',
  target_count: 1,
  current_streak: 2,
  longest_streak: 5,
  user_id: 1,
  color_theme: 'blue',
  is_archived: false,
  habit_type: 'good',
  xp_reward: 30,
  xp_penalty: 20,
  image_url: null,
  days_caught: 0,
  goal: null,
  heatmap_data: null,
};

const renderPage = () => renderE3(<HabitTracker />, { hub: 'habits' });

const openEdit = async () => {
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'More actions for Read' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
  return screen.findByRole('dialog', { name: 'Edit habit' });
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(endpoints.habits.list).mockResolvedValue([base] as never);
  vi.mocked(endpoints.habits.today).mockResolvedValue([
    { id: 1, name: 'Read', habit_type: 'good', xp_reward: 30, xp_penalty: 20, image_url: null, current_streak: 2, days_caught: 0, log_today: false, xp_today: 0, status: null },
  ] as never);
});

describe('FE-I3 F-01 habit edit', () => {
  it('offers Edit in the habit menu and pre-fills name, frequency and target', async () => {
    const dialog = await openEdit();
    expect(within(dialog).getByLabelText(/Name/)).toHaveValue('Read');
    expect(within(dialog).getByLabelText('Description')).toHaveValue('Read a chapter');
    expect(within(dialog).getByLabelText('Repeats')).toHaveValue('daily');
    expect(within(dialog).getByLabelText('Target count')).toHaveValue(1);
    expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeInTheDocument();
  });

  it('saves the edits through PUT /api/habits/{id} with the full fresh record and refetches', async () => {
    vi.mocked(endpoints.habits.update).mockResolvedValue({ ...base, name: 'Read more', frequency: 'weekly', target_count: 3 } as never);
    const { toast } = renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'More actions for Read' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit habit' });

    fireEvent.change(within(dialog).getByLabelText(/Name/), { target: { value: '  Read more ' } });
    fireEvent.change(within(dialog).getByLabelText('Repeats'), { target: { value: 'weekly' } });
    fireEvent.change(within(dialog).getByLabelText('Target count'), { target: { value: '3' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(endpoints.habits.update).toHaveBeenCalledTimes(1));
    expect(endpoints.habits.update).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        name: 'Read more',
        description: 'Read a chapter',
        frequency: 'weekly',
        target_count: 3,
        habit_type: 'good',
        current_streak: 2,
        longest_streak: 5,
        is_archived: false,
        color_theme: 'blue',
        xp_reward: 30,
        xp_penalty: 20,
        days_caught: 0,
      }),
    );
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Updated “Read more”', 'success', undefined));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // One GET on mount, one fresh GET before the PUT (partial-PUT guard), one refetch after it.
    await waitFor(() => expect(endpoints.habits.list).toHaveBeenCalledTimes(3));
  });

  it('rejects an empty name or a target below 1 before calling the server', async () => {
    const dialog = await openEdit();
    fireEvent.change(within(dialog).getByLabelText(/Name/), { target: { value: '   ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByText('Enter a name for the habit.')).toBeInTheDocument();
    expect(endpoints.habits.update).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText(/Name/), { target: { value: 'Read' } });
    fireEvent.change(within(dialog).getByLabelText('Target count'), { target: { value: '0' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByText('Enter a target of 1 or more.')).toBeInTheDocument();
    expect(endpoints.habits.update).not.toHaveBeenCalled();
  });
});
