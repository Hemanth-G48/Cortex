import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { Practice } from '../pages/Practice';

// GAP-06: the bank asks for the chosen question type and says when the
// questions are template fallbacks rather than model-written ones.
const { generate } = vi.hoisted(() => ({ generate: { current: null as unknown } }));

vi.mock('../services/api', () => ({
  profileApi: { get: vi.fn().mockResolvedValue({ id: 1, name: 'Alex' }) },
  endpoints: {
    subjects: {
      list: vi.fn().mockResolvedValue({
        items: [{ id: 3, status: 'confirmed', parsed: { title: 'Biology' } }],
      }),
      topics: {
        list: vi.fn().mockResolvedValue({
          items: [{ id: 7, name: 'Cells', status: 'confirmed' }],
        }),
      },
    },
    kb: {
      stats: vi.fn().mockResolvedValue({ document_count: 0, total_documents: 0 }),
      practice: {
        questions: vi.fn().mockResolvedValue({ items: [] }),
        generate: vi.fn(async () => generate.current),
      },
    },
  },
}));

describe('Practice question generation (GAP-06)', () => {
  it('asks for the chosen question type and names template fallbacks', async () => {
    generate.current = {
      items: [],
      generated: 5,
      deduped_skipped: true,
      pipeline: {
        mode: 'fallback',
        fallback_reason: 'ai_unavailable',
        stopped_early: null,
        explored_chunks: 0,
        planned: ['numeric'],
        calls: 0,
        repaired: 0,
        rejected: 0,
        duplicates: 0,
        generated: 5,
      },
    };
    render(
      <MemoryRouter>
        <Practice />
      </MemoryRouter>,
    );

    const generateBtn = await screen.findByRole('button', { name: /Generate 5 questions/i });
    await waitFor(() => expect((generateBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.change(screen.getByLabelText('Question type'), { target: { value: 'numeric' } });
    fireEvent.click(generateBtn);

    const { endpoints } = await import('../services/api');
    await waitFor(() => expect(vi.mocked(endpoints.kb.practice.generate)).toHaveBeenCalled());
    expect(vi.mocked(endpoints.kb.practice.generate).mock.calls[0][0]).toEqual({
      topic_id: 7,
      count: 5,
      question_types: ['numeric'],
    });
    expect(await screen.findByRole('status')).toHaveTextContent(/Template questions were used.*ai unavailable/);
  });
});
