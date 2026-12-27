import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { renderTutor } from './renderTutor';
import { endpoints } from '../services/api';
import { streamTutorTurn } from '../hooks/useTutorStream';

vi.mock('../hooks/useTutorStream', () => ({ streamTutorTurn: vi.fn() }));
vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      tutor: { chat: vi.fn(), doubt: vi.fn(), sessions: vi.fn(), transcript: vi.fn(), delete: vi.fn(), saveToJournal: vi.fn() },
      memory: { get: vi.fn() },
      documents: { get: vi.fn() },
    },
    ai: { budget: vi.fn() },
  },
}));

const REPLY = { session_id: 9, answer: 'An answer', sources: [], empty_retrieval: false, ai_used: true, mode: 'chat', steps: [] };
const ask = (text: string) => {
  fireEvent.change(screen.getByRole('textbox', { name: 'Tutor question' }), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
};

describe('AI Tutor panel (F3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.tutor.sessions).mockResolvedValue({ items: [] } as never);
    vi.mocked(endpoints.kb.memory.get).mockResolvedValue({ items: [{ concept: 'Gradients', strength: 0.8 }] } as never);
    vi.mocked(endpoints.ai.budget).mockResolvedValue({ today: 3, limit: 20, remaining: 17 });
  });

  it('loads sessions, memory and budget exactly once on mount', async () => {
    renderTutor();
    await screen.findByText(/Gradients/);
    expect(endpoints.kb.tutor.sessions).toHaveBeenCalledTimes(1);
    expect(endpoints.kb.memory.get).toHaveBeenCalledTimes(1);
    expect(endpoints.ai.budget).toHaveBeenCalledTimes(1);
    expect(endpoints.kb.documents.get).not.toHaveBeenCalled();
  });

  it('shows the strength of what you studied and the AI budget as text', async () => {
    renderTutor();
    expect(await screen.findByText('Gradients · 80%')).toBeInTheDocument();
    expect(screen.getByText(/17 of 20 AI calls left/)).toBeInTheDocument();
  });

  it('a failed sessions request shows an error with Retry, never an empty list', async () => {
    vi.mocked(endpoints.kb.tutor.sessions).mockRejectedValueOnce(new Error('down'));
    renderTutor();
    expect(await screen.findByText("Couldn't load sessions")).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/No saved sessions yet/)).toBeInTheDocument();
  });

  it('shows the question at once and a Stop button that aborts the stream', async () => {
    let signal: AbortSignal | undefined;
    vi.mocked(streamTutorTurn).mockImplementation((_b, opts) => {
      signal = opts?.signal;
      return new Promise((_, reject) => opts?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))) as never;
    });
    renderTutor();
    ask('Explain gradients');
    // The question is in the thread at once (the textarea still holds it too), with a placeholder for the reply.
    const stop = await screen.findByRole('button', { name: 'Stop' });
    expect(screen.getAllByText('Explain gradients').length).toBeGreaterThanOrEqual(2);
    fireEvent.click(stop);
    await waitFor(() => expect(signal?.aborted).toBe(true));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument());
    // Nothing was added to the thread and the question stays in the box.
    expect(screen.getByRole('textbox', { name: 'Tutor question' })).toHaveValue('Explain gradients');
  });

  it('a stream HTTP 404 (raw body) drops the dead session and says so in words', async () => {
    vi.mocked(streamTutorTurn).mockResolvedValueOnce(REPLY as never).mockRejectedValueOnce(new Error('{"detail":"Tutor session not found"}'));
    renderTutor();
    ask('first');
    await screen.findByText('An answer');
    ask('second');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('That session is gone');
    expect(alert).not.toHaveTextContent('{"detail"');
  });

  it('New session clears the conversation without a request', async () => {
    vi.mocked(streamTutorTurn).mockResolvedValue(REPLY as never);
    renderTutor();
    ask('first');
    await screen.findByText('An answer');
    fireEvent.click(screen.getByRole('button', { name: 'New session' }));
    expect(screen.queryByText('An answer')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save to journal' })).not.toBeInTheDocument();
    expect(screen.getByText('Ask your AI tutor')).toBeInTheDocument();
  });

  it('Try an example fills the composer with the mode example', async () => {
    renderTutor();
    fireEvent.click(await screen.findByRole('button', { name: 'Try an example' }));
    expect(screen.getByRole('textbox', { name: 'Tutor question' })).toHaveValue('Explain linear regression and how gradient descent fits it…');
  });
});

