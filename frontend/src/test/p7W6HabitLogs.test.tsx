import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ConfirmProvider } from '../design/ui';
import { HabitLogs } from '../pages/HabitLogs';
import { endpoints } from '../services/api';

const renderPage = () => render(<MemoryRouter><ConfirmProvider><HabitLogs /></ConfirmProvider></MemoryRouter>);

const setup = () => {
  vi.spyOn(endpoints.habits, 'list').mockResolvedValue([{ id: 1, name: 'Run', color_theme: 'blue' }] as never);
  vi.spyOn(endpoints.habits, 'logs').mockResolvedValue([
    { id: 5, habit_id: 1, date: '2026-12-20', count: 1, completed: true, sort_order: 0 },
  ] as never);
  vi.spyOn(endpoints.habits, 'stats').mockResolvedValue({} as never);
  return vi.spyOn(endpoints.habits, 'deleteLog').mockResolvedValue({ ok: true });
};

describe('HabitLogs (P7 W6)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('p7_destructive_habit_actions_confirm', async () => {
    const del = setup();
    renderPage();
    fireEvent.click(await screen.findByTitle('Delete log'));
    // The app's own confirm dialog asks first; Cancel deletes nothing.
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(del).not.toHaveBeenCalled();
  });

  it('p7_destructive_habit_actions_confirm: deletes after the user confirms', async () => {
    const del = setup();
    renderPage();
    fireEvent.click(await screen.findByTitle('Delete log'));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete log' }));
    await waitFor(() => expect(del).toHaveBeenCalledWith(5));
  });
});
