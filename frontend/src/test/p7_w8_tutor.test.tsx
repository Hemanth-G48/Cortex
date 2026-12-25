import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Tutor } from '../pages/Tutor';
import { endpoints } from '../services/api';

const CHAT_RESPONSE = {
  session_id: 42,
  answer: 'Grounded answer [source: doc0.md]',
  sources: [],
  empty_retrieval: false,
  ai_used: true,
};

// The page streams through the SSE hook; here the hook delegates to the plain chat call.
vi.mock('../hooks/useTutorStream', async () => {
  const api = await import('../services/api');
  return {
    streamTutorTurn: (body: unknown) => api.endpoints.kb.tutor.chat(body as never),
  };
});

vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      tutor: {
        chat: vi.fn(),
        doubt: vi.fn(),
        sessions: vi.fn(),
        transcript: vi.fn(),
        delete: vi.fn(),
      },
      memory: { get: vi.fn() },
    },
    ai: { budget: vi.fn() },
  },
}));

describe('W8 accessibility: AI Tutor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.tutor.sessions).mockResolvedValue({ items: [] });
    vi.mocked(endpoints.kb.memory.get).mockResolvedValue({ items: [] } as never);
    vi.mocked(endpoints.ai.budget).mockResolvedValue({ today: 0, limit: 20, remaining: 20 });
  });

  it('p7_tutor_answers_announced', async () => {
    vi.mocked(endpoints.kb.tutor.chat).mockResolvedValue(CHAT_RESPONSE as never);
    render(
      <MemoryRouter>
        <Tutor />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByPlaceholderText(/Explain linear regression/), { target: { value: 'Explain gradients' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    // Completed answers sit in a polite live region, so screen readers announce them.
    const answer = await screen.findByText('Grounded answer [source: doc0.md]');
    expect(answer.closest('[aria-live]')).toHaveAttribute('aria-live', 'polite');
  });

  it('p7_toggles_expose_pressed_state', async () => {
    render(
      <MemoryRouter>
        <Tutor />
      </MemoryRouter>,
    );

    // The five mode buttons form a toggle group; the selected one is pressed.
    const modeButtons = screen.getAllByRole('button').filter((b) => b.hasAttribute('aria-pressed'));
    expect(modeButtons).toHaveLength(5);
    expect(modeButtons[0]).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(modeButtons[1]);
    expect(modeButtons[0]).toHaveAttribute('aria-pressed', 'false');
    expect(modeButtons[1]).toHaveAttribute('aria-pressed', 'true');
  });
});
