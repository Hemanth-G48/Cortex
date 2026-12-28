import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { renderInHub } from './renderInHub';
import { Journal } from '../pages/Journal';
import { endpoints, moodApi } from '../services/api';

describe('Journal (P7 W6)', () => {
  beforeEach(() => {
    // 00:30 on 25 Dec in IST. In UTC this instant is still 24 Dec.
    vi.stubEnv('TZ', 'Asia/Calcutta');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-25T00:30:00+05:30'));
    vi.spyOn(endpoints.journal, 'list').mockResolvedValue([]);
    vi.spyOn(moodApi, 'analytics').mockResolvedValue({ distribution: [] } as never);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('p7_journal_entry_date_is_local', async () => {
    const create = vi.spyOn(endpoints.journal, 'create').mockResolvedValue({} as never);
    renderInHub(<Journal />, { hub: 'life', tab: 'journal' });
    fireEvent.click(await screen.findByRole('button', { name: 'New entry' }));
    fireEvent.change(screen.getByPlaceholderText("What's on your mind?"), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save entry' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0]).toMatchObject({ date: '2026-12-25' });
  });
});
