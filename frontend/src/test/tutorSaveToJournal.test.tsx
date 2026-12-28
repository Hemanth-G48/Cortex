import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { renderTutor } from './renderTutor';
import { endpoints } from '../services/api';
import { ApiError } from '../data/errors';

vi.mock('../hooks/useTutorStream', () => ({ streamTutorTurn: vi.fn() }));

vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      tutor: {
        chat: vi.fn(),
        doubt: vi.fn(),
        sessions: vi.fn(),
        transcript: vi.fn(),
        delete: vi.fn(),
        saveToJournal: vi.fn(),
      },
      memory: { get: vi.fn() },
    },
    ai: { budget: vi.fn() },
  },
}));

const SESSION = { id: 5, title: 'Linear regression', message_count: 2, created_at: '2026-12-25T09:00:00+05:30' };

async function openSavedSession() {
  vi.mocked(endpoints.kb.tutor.sessions).mockResolvedValue({ items: [SESSION] } as never);
  vi.mocked(endpoints.kb.tutor.transcript).mockResolvedValue({
    session: { id: 5, created_at: null, updated_at: null },
    items: [
      { id: 1, role: 'user', content: 'What is regression?', sources: [], mode: 'chat', steps: null, created_at: null },
      { id: 2, role: 'assistant', content: 'It predicts a number.', sources: [], mode: 'chat', steps: null, created_at: null },
    ],
  } as never);
  renderTutor(['/tutor']);
  fireEvent.click(await screen.findByRole('button', { name: /Linear regression/ }));
  await screen.findByText('It predicts a number.');
}

describe('Tutor: save session to Learning Journal (F1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.memory.get).mockResolvedValue({ items: [] } as never);
    vi.mocked(endpoints.ai.budget).mockResolvedValue({} as never);
  });

  it('calls the save endpoint for the open session and reports creation', async () => {
    await openSavedSession();
    vi.mocked(endpoints.kb.tutor.saveToJournal).mockResolvedValue({ id: 9, created: true } as never);

    fireEvent.click(screen.getByRole('button', { name: 'Save to journal' }));

    await waitFor(() => expect(endpoints.kb.tutor.saveToJournal).toHaveBeenCalledWith(5));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved to your Learning Journal.');
  });

  it('says an existing entry was refreshed on a repeat save', async () => {
    await openSavedSession();
    vi.mocked(endpoints.kb.tutor.saveToJournal).mockResolvedValue({ id: 9, created: false } as never);

    fireEvent.click(screen.getByRole('button', { name: 'Save to journal' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Updated your Learning Journal entry for this session.');
  });

  it('shows a busy state and blocks a second click while saving', async () => {
    await openSavedSession();
    let finish: (v: unknown) => void = () => {};
    vi.mocked(endpoints.kb.tutor.saveToJournal).mockReturnValue(new Promise((r) => { finish = r; }) as never);

    fireEvent.click(screen.getByRole('button', { name: 'Save to journal' }));

    const busy = await screen.findByRole('button', { name: 'Saving…' });
    expect(busy).toBeDisabled();
    finish({ id: 9, created: true });
    await screen.findByRole('status');
    expect(endpoints.kb.tutor.saveToJournal).toHaveBeenCalledTimes(1);
  });

  it('shows the server message in an error toast with Retry when saving fails', async () => {
    await openSavedSession();
    vi.mocked(endpoints.kb.tutor.saveToJournal).mockRejectedValue(
      new ApiError({ kind: 'http', status: 409, detail: 'Journal is unavailable.', method: 'POST', message: 'API 409: Journal is unavailable.' }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Save to journal' }));

    const toast = await screen.findByText(/Couldn't save to the Learning Journal: Journal is unavailable\./);
    expect(toast).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save to journal' })).not.toBeDisabled();
  });
});
