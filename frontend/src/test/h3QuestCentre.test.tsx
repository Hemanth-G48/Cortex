import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Quests } from '../pages/Quests';
import { Missions } from '../pages/Missions';
import { Rewards } from '../pages/Rewards';
import { WeeklyCalendar } from '../components/rpg/WeeklyCalendar';
import { ToastProvider } from '../components/shared/Toast';
import { ConfirmProvider } from '../design/ui';
import { resetRequestCache } from '../data/testing';
import { endpoints } from '../services/api';
import { renderInHub } from './renderInHub';

vi.mock('../services/api', () => ({
  endpoints: {
    quests: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), complete: vi.fn() },
    missions: { list: vi.fn(), listTasks: vi.fn(), vaultTasks: vi.fn(), delete: vi.fn() },
    rewards: { list: vi.fn(), claimed: vi.fn(), claim: vi.fn() },
    characters: { get: vi.fn() },
    schedule: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    questCentre: { board: vi.fn(), calendar: vi.fn() },
  },
  kbCaptureXpApi: { award: vi.fn().mockResolvedValue({}) },
}));

const wrap = (ui: React.ReactElement) => <ToastProvider><ConfirmProvider>{ui}</ConfirmProvider></ToastProvider>;
const quest = { id: 7, title: 'Run 5k', description: null, category: 'Fitness', priority: 'High', status: 'Not started', xp_reward: 50, due_date: null, created_at: null, updated_at: null };
const mission = { id: 3, title: 'Ship v2', description: null, priority: 'High', status: 'In progress', xp_reward: 200, due_date: null, created_at: null, updated_at: null };

beforeEach(() => {
  vi.clearAllMocks();
  resetRequestCache();
  vi.mocked(endpoints.quests.list).mockResolvedValue([quest] as never);
  vi.mocked(endpoints.missions.list).mockResolvedValue([mission] as never);
  vi.mocked(endpoints.missions.listTasks).mockResolvedValue([] as never);
  vi.mocked(endpoints.missions.vaultTasks).mockResolvedValue({ suggestions: [] } as never);
  vi.mocked(endpoints.rewards.list).mockResolvedValue([{ id: 1, title: 'Movie night', description: null, xp_cost: 80, category: 'Entertainment', is_available: true, claimed_date: null }] as never);
  vi.mocked(endpoints.rewards.claimed).mockResolvedValue([] as never);
  vi.mocked(endpoints.characters.get).mockResolvedValue({ id: 1, xp: 30 } as never);
  vi.mocked(endpoints.questCentre.board).mockResolvedValue({ quests: { open: 1, completed: 0, total: 1, by_status: {} }, missions: { total: 1, by_status: { 'In progress': 1 } }, characters: { total_xp: 30 } } as never);
  vi.mocked(endpoints.questCentre.calendar).mockResolvedValue({ quests_by_date: [], schedule_events: [] } as never);
  vi.mocked(endpoints.schedule.list).mockResolvedValue([] as never);
});

describe('Quests tab (H3)', () => {
  it('loads the list and the board once each on mount', async () => {
    renderInHub(<Quests />, { hub: 'quest-centre', tab: 'quests' });
    await screen.findByText('Run 5k');
    expect(endpoints.quests.list).toHaveBeenCalledTimes(1);
    expect(endpoints.questCentre.board).toHaveBeenCalledTimes(1);
  });

  it('deletes a quest only after the confirm dialog is accepted', async () => {
    vi.mocked(endpoints.quests.delete).mockResolvedValue({ ok: true } as never);
    render(wrap(<MemoryRouter><Quests /></MemoryRouter>));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete quest: Run 5k' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(endpoints.quests.delete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete quest: Run 5k' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(endpoints.quests.delete).toHaveBeenCalledWith(7));
  });

  it('shows a failed list as an error with Retry, never as an empty list', async () => {
    vi.mocked(endpoints.quests.list).mockRejectedValue(new Error('down'));
    renderInHub(<Quests />, { hub: 'quest-centre', tab: 'quests' });
    expect(await screen.findByText(/Couldn't load quests/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});

describe('Missions tab (H3)', () => {
  it('does not fetch subtasks until a mission is expanded', async () => {
    render(wrap(<MemoryRouter><Missions /></MemoryRouter>));
    await screen.findByText('Ship v2');
    expect(endpoints.missions.listTasks).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Show subtasks for Ship v2' }));
    await waitFor(() => expect(endpoints.missions.listTasks).toHaveBeenCalledTimes(1));
  });

  it('matches status tabs and counts case-insensitively against backend status spellings (I2-03)', async () => {
    const seeded = [
      { ...mission, id: 3, title: 'Ship v2', status: 'In Progress' },
      { ...mission, id: 4, title: 'Plan launch', status: 'Not Started' },
    ];
    vi.mocked(endpoints.missions.list).mockResolvedValue(seeded as never);
    vi.mocked(endpoints.questCentre.board).mockResolvedValue({
      quests: { open: 0, completed: 0, total: 0, by_status: {} },
      missions: { total: 2, by_status: { 'In Progress': 1, 'Not Started': 1 } },
    } as never);
    render(wrap(<MemoryRouter><Missions /></MemoryRouter>));
    await screen.findByText('Ship v2');
    expect(screen.getByRole('tab', { name: /^In progress/ })).toHaveTextContent('In progress1');
    expect(screen.getByRole('tab', { name: /^Not started/ })).toHaveTextContent('Not started1');
    fireEvent.click(screen.getByRole('tab', { name: /^In progress/ }));
    expect(screen.getByText('Ship v2')).toBeInTheDocument();
    expect(screen.queryByText('Plan launch')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /^Not started/ }));
    expect(screen.getByText('Plan launch')).toBeInTheDocument();
    expect(screen.queryByText('Ship v2')).not.toBeInTheDocument();
  });
});

describe('Rewards tab (H3)', () => {
  it('does not claim when the confirmation is cancelled', async () => {
    vi.mocked(endpoints.characters.get).mockResolvedValue({ id: 1, xp: 500 } as never);
    render(wrap(<MemoryRouter><Rewards /></MemoryRouter>));
    fireEvent.click(await screen.findByRole('button', { name: 'Claim' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(endpoints.rewards.claim).not.toHaveBeenCalled();
  });

  it('disables Claim with words when the balance is below the cost', async () => {
    render(wrap(<MemoryRouter><Rewards /></MemoryRouter>));
    expect(await screen.findByRole('button', { name: 'Claim' })).toBeDisabled();
    expect(screen.getByText('You need 80 XP and have 30.')).toBeInTheDocument();
  });
});

describe('Weekly planner (H3)', () => {
  it('adds an event through the dialog with validation', async () => {
    vi.mocked(endpoints.schedule.create).mockResolvedValue({} as never);
    render(wrap(<MemoryRouter><WeeklyCalendar /></MemoryRouter>));
    fireEvent.click(await screen.findByRole('button', { name: /^Add event on Monday/ }));
    const submit = () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add event' }));
    submit();
    expect(await screen.findByText('Enter a title for the event.')).toBeInTheDocument();
    expect(endpoints.schedule.create).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Event title'), { target: { value: 'Gym' } });
    submit();
    await waitFor(() => expect(endpoints.schedule.create).toHaveBeenCalledTimes(1));
    expect(vi.mocked(endpoints.schedule.create).mock.calls[0][0]).toMatchObject({ title: 'Gym', day_of_week: 0 });
  });

  it('says so when the schedule fails to load instead of showing an empty week', async () => {
    vi.mocked(endpoints.schedule.list).mockRejectedValue(new Error('down'));
    render(wrap(<MemoryRouter><WeeklyCalendar /></MemoryRouter>));
    expect(await screen.findByText(/Couldn't load schedule/)).toBeInTheDocument();
  });
});
