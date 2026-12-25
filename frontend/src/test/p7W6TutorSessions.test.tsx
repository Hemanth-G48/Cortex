import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Tutor } from '../pages/Tutor';
import { endpoints } from '../services/api';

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
      },
      memory: { get: vi.fn() },
    },
    ai: { budget: vi.fn() },
  },
}));

describe('Tutor past sessions (P7 W6)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.memory.get).mockResolvedValue({ items: [] } as never);
    vi.mocked(endpoints.ai.budget).mockResolvedValue({} as never);
    vi.mocked(endpoints.kb.tutor.sessions).mockResolvedValue({ items: [] } as never);
  });

  it('p7_tutor_past_session_chips_distinct', async () => {
    // Same title, different start times: the chips must read differently.
    vi.mocked(endpoints.kb.tutor.sessions).mockResolvedValue({
      items: [
        { id: 1, title: 'Study', message_count: 2, created_at: '2026-12-24T09:05:00+05:30' },
        { id: 2, title: 'Study', message_count: 4, created_at: '2026-12-25T00:30:00+05:30' },
      ],
    } as never);
    render(
      <MemoryRouter initialEntries={['/tutor']}>
        <Tutor />
      </MemoryRouter>,
    );
    const chips = await screen.findAllByRole('button', { name: /Study/ });
    const names = chips.map((c) => c.textContent);
    expect(new Set(names).size).toBe(2);
  });
});
