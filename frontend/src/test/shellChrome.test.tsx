import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ContextType, ReactNode } from 'react';
import { TopBar } from '../components/layout/TopBar';
import { OfflineBanner } from '../components/layout/OfflineBanner';
import { QuickCapture } from '../components/QuickCapture';
import { ShortcutModal } from '../components/ShortcutModal';
import { ConfirmProvider } from '../design/ui';
import { ToastProvider } from '../components/shared/Toast';
import ProfileContext from '../context/ProfileContext';
import { clearCache } from '../data/cache';
import { on } from '../data/events';
import { endpoints, notificationApi } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    courses: { list: vi.fn() },
    enrollment: { summary: vi.fn() },
    tasks: { create: vi.fn() },
    assignments: { create: vi.fn() },
    notes: { create: vi.fn() },
    kb: { jobs: { list: vi.fn() }, health: vi.fn() },
  },
  notificationApi: { list: vi.fn(), markRead: vi.fn(), markAllRead: vi.fn(), remove: vi.fn(), clearAll: vi.fn() },
}));

const profile = { profile: { id: 7, name: 'Alex', current_level: 3, total_xp: 1200, is_admin: false }, loading: false, refresh: async () => {} } as unknown as ContextType<typeof ProfileContext>;
const wrap = (ui: ReactNode) => (
  <ProfileContext.Provider value={profile}>
    <ToastProvider><ConfirmProvider><MemoryRouter>{ui}</MemoryRouter></ConfirmProvider></ToastProvider>
  </ProfileContext.Provider>
);
const note = (over: Record<string, unknown>) => ({ id: 1, title: 'Due soon', body: 'Essay', read: false, ref_type: 'assignment', created_at: '2026-12-28T01:00:00', ...over });
const flush = () => act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });

beforeEach(() => {
  vi.clearAllMocks();
  clearCache();
  vi.mocked(notificationApi.list).mockResolvedValue([note({}), note({ id: 2, title: 'Old', read: true })] as never);
  vi.mocked(endpoints.kb.jobs.list).mockResolvedValue({ items: [{ status: 'running' }, { status: 'queued' }, { status: 'done' }] } as never);
  vi.mocked(endpoints.kb.health).mockResolvedValue({ score: 80 } as never);
  vi.mocked(endpoints.courses.list).mockResolvedValue([{ id: 4, title: 'Algorithms' }] as never);
  vi.mocked(endpoints.enrollment.summary).mockResolvedValue({ subjects: [{ name: 'Maths' }] } as never);
  vi.mocked(endpoints.tasks.create).mockResolvedValue({ id: 1 } as never);
  vi.mocked(endpoints.assignments.create).mockResolvedValue({ id: 1 } as never);
  vi.mocked(endpoints.notes.create).mockResolvedValue({ id: 1 } as never);
});
afterEach(() => vi.useRealTimers());

describe('TopBar', () => {
  it('the search trigger opens the palette and New opens quick capture', async () => {
    const palette = vi.fn();
    const capture = vi.fn();
    const offs = [on('shell:palette', palette), on('shell:capture', capture)];
    render(wrap(<TopBar />));
    fireEvent.click(screen.getByRole('button', { name: 'Search or run a command' }));
    fireEvent.click(screen.getByRole('button', { name: 'New' }));
    expect(palette).toHaveBeenCalled();
    expect(capture).toHaveBeenCalled();
    offs.forEach((o) => o());
    await flush();
  });

  it('the bell counts unread notifications plus shell alerts, and lists newest first', async () => {
    render(wrap(<TopBar />));
    // 1 unread + 1 jobs alert (health 80 is fine)
    const bell = await screen.findByRole('button', { name: 'Notifications, 2 new' });
    fireEvent.click(bell);
    expect(await screen.findByText('2 vault jobs running')).toBeInTheDocument();
    const items = within(screen.getByRole('dialog', { name: 'Notifications' })).getAllByRole('listitem');
    expect(items.map((li) => li.textContent).join(' ')).toMatch(/Due soon.*Old/);
  });

  it('marks one notification read and all read through the API', async () => {
    vi.mocked(notificationApi.markRead).mockResolvedValue({} as never);
    vi.mocked(notificationApi.markAllRead).mockResolvedValue({} as never);
    render(wrap(<TopBar />));
    fireEvent.click(await screen.findByRole('button', { name: /^Notifications/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mark "Due soon" as read' }));
    await waitFor(() => expect(notificationApi.markRead).toHaveBeenCalledWith(1));
    expect(screen.getByRole('button', { name: 'Mark all read' })).toBeDisabled();
  });

  it('Clear all asks first and only then deletes', async () => {
    vi.mocked(notificationApi.clearAll).mockResolvedValue({} as never);
    render(wrap(<TopBar />));
    fireEvent.click(await screen.findByRole('button', { name: /^Notifications/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Clear all' }));
    expect(notificationApi.clearAll).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete all' }));
    await waitFor(() => expect(notificationApi.clearAll).toHaveBeenCalled());
  });

  it('a failed alert poll keeps the last job count (it must never read as no jobs)', async () => {
    vi.useFakeTimers();
    vi.mocked(endpoints.kb.jobs.list).mockResolvedValueOnce({ items: [{ status: 'running' }, { status: 'queued' }] } as never).mockRejectedValue(new Error('poll failed'));
    render(wrap(<TopBar />));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }));
    await flush();
    expect(screen.getByText('2 vault jobs running')).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(screen.getByText('2 vault jobs running')).toBeInTheDocument();
  });

  it('shows an error state with Retry when the list cannot load', async () => {
    vi.mocked(notificationApi.list).mockRejectedValue(new Error('down'));
    render(wrap(<TopBar />));
    fireEvent.click(await screen.findByRole('button', { name: /^Notifications/ }));
    expect(await screen.findByText("Couldn't load notifications")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });

  it('the account menu shows level and XP and the shortcuts button opens the help', async () => {
    const help = vi.fn();
    const off = on('shell:shortcuts', help);
    render(wrap(<TopBar />));
    fireEvent.click(screen.getByRole('button', { name: /Alex, account and appearance/ }));
    expect(await screen.findByText(/Level 3 · 1,200 XP/)).toBeInTheDocument();
    expect(screen.queryByText('Curriculum admin')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }));
    expect(help).toHaveBeenCalled();
    off();
  });
});

describe('OfflineBanner', () => {
  it('appears while offline and says changes cannot be saved', () => {
    render(<OfflineBanner />);
    expect(screen.queryByTestId('offline-banner')).toBeNull();
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(screen.getByTestId('offline-banner')).toHaveTextContent(/can't be saved/);
    act(() => { window.dispatchEvent(new Event('online')); });
    expect(screen.queryByTestId('offline-banner')).toBeNull();
  });
});

describe('QuickCapture', () => {
  const open = (kind?: 'task' | 'assignment' | 'note') => {
    const onClose = vi.fn();
    render(wrap(<QuickCapture open kind={kind} onClose={onClose} />));
    return onClose;
  };

  it('adds a task for the signed-in user and closes', async () => {
    const onClose = open();
    fireEvent.change(screen.getByLabelText(/^Task/), { target: { value: ' Read ch 3 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
    await waitFor(() => expect(endpoints.tasks.create).toHaveBeenCalled());
    expect(endpoints.tasks.create).toHaveBeenCalledWith(expect.objectContaining({ title: 'Read ch 3', user_id: 7, status: 'Not started' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('will not save an empty title', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
    expect(screen.getByText('Give it a title.')).toBeInTheDocument();
    expect(endpoints.tasks.create).not.toHaveBeenCalled();
  });

  it('an assignment needs an explicit due date (no silent default to today)', async () => {
    open('assignment');
    fireEvent.change(screen.getByLabelText(/^Assignment name/), { target: { value: 'Essay' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add assignment' }));
    expect(screen.getByText('An assignment needs a due date.')).toBeInTheDocument();
    expect(endpoints.assignments.create).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/^Due date/), { target: { value: '2027-01-05' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add assignment' }));
    await waitFor(() => expect(endpoints.assignments.create).toHaveBeenCalledWith(expect.objectContaining({ title: 'Essay', due_date: '2027-01-05' })));
  });

  it('a note needs a course and sends it', async () => {
    open('note');
    fireEvent.change(screen.getByLabelText(/^Note title/), { target: { value: 'Heaps' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save note' }));
    expect(screen.getByText('Pick the course this note belongs to.')).toBeInTheDocument();
    await screen.findByRole('option', { name: 'Algorithms' });
    fireEvent.change(screen.getByLabelText(/^Course/), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(endpoints.notes.create).toHaveBeenCalledWith(expect.objectContaining({ title: 'Heaps', course_id: 4 })));
  });

  it('keeps what was typed when the save fails', async () => {
    vi.mocked(endpoints.tasks.create).mockRejectedValue(new Error('boom'));
    const onClose = open();
    fireEvent.change(screen.getByLabelText(/^Task/), { target: { value: 'Keep me' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
    await waitFor(() => expect(endpoints.tasks.create).toHaveBeenCalled());
    await flush();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/^Task/)).toHaveValue('Keep me');
  });
});

describe('ShortcutModal', () => {
  it('lists the map, and Close calls onClose', () => {
    const onClose = vi.fn();
    render(<ShortcutModal open onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
    expect(screen.getByText('Quick capture: task, assignment or note')).toBeInTheDocument();
    expect(screen.getAllByText('Settings').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
  });
});
