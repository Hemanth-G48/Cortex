import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Notes } from '../pages/Notes';
import { renderSb } from './renderSecondBrain';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    notes: {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: 9, title: 'Untitled', content: '', course_id: 1, created_date: '2026-12-25', pinned: false, updated_at: null }),
      update: vi.fn(),
      delete: vi.fn(),
      pin: vi.fn(),
    },
    courses: {
      list: vi.fn().mockResolvedValue([{ id: 1, title: 'Computer Science' }]),
    },
  },
}));

describe('Notes date defaults (PROD-10)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // 00:30 on 25 Dec in India is still 24 Dec in UTC; the default must be the local day.
    vi.stubEnv('TZ', 'Asia/Calcutta');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-25T00:30:00+05:30'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('p7_notes_new_note_date_is_local_day', async () => {
    renderSb(<Notes />, 'notes');
    fireEvent.click(await waitFor(() => screen.getByRole('button', { name: /New note/ })));
    await waitFor(() => expect(endpoints.notes.create).toHaveBeenCalled());
    expect(vi.mocked(endpoints.notes.create).mock.calls[0][0]).toMatchObject({ created_date: '2026-12-25' });
  });
});
