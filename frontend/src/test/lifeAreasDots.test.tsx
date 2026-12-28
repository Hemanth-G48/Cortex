import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LifeAreas } from '../pages/LifeAreas';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    lifeAreas: {
      list: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(endpoints.lifeAreas.list).mockResolvedValue([
    { id: 1, name: 'Health', satisfaction_score: 3, goal: null, user_id: 1 },
  ] as never);
});

describe('/life-areas satisfaction dots', () => {
  it('draws unfilled dots in the text-muted token (contrast passes on every theme), not the border token', async () => {
    const { container } = render(<MemoryRouter><LifeAreas /></MemoryRouter>);
    await screen.findByText('Satisfaction: 3/10');
    const dots = [...container.querySelectorAll<HTMLElement>('span')].filter((s) => s.textContent === '●');
    expect(dots).toHaveLength(10);
    const filled = dots.slice(0, 3);
    const empty = dots.slice(3);
    // The colours moved from inline style to classes on design tokens; the token check lives in lifeAreasDotsCss.test.ts.
    filled.forEach((d) => expect(d.className).toBe('lf-dot is-on'));
    empty.forEach((d) => expect(d.className).toBe('lf-dot'));
  });

  it('hides the dot row from assistive technology: the numeric score is already announced in text', async () => {
    const { container } = render(<MemoryRouter><LifeAreas /></MemoryRouter>);
    await screen.findByText('Satisfaction: 3/10');
    const dot = [...container.querySelectorAll<HTMLElement>('span')].find((s) => s.textContent === '●');
    expect(dot?.parentElement?.getAttribute('aria-hidden')).toBe('true');
  });
});
