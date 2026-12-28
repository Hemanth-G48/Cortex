import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useLocation } from 'react-router-dom';
import { Notes } from '../pages/Notes';
import { VaultSearch } from '../pages/VaultSearch';
import { renderSb } from './renderSecondBrain';

const api = vi.hoisted(() => ({
  notes: [{ id: 1, title: 'Evil', content: '<img src=x onerror=alert(1)> **bold**', course_id: 0, created_date: '2026-07-01', pinned: false, updated_at: null }],
  searchRun: vi.fn(),
}));

vi.mock('../services/api', () => ({
  endpoints: {
    notes: { list: vi.fn().mockResolvedValue(api.notes), create: vi.fn(), update: vi.fn(), delete: vi.fn(), pin: vi.fn() },
    courses: { list: vi.fn().mockResolvedValue([]) },
    kb: { search: { run: api.searchRun, feedback: vi.fn().mockResolvedValue({}) } },
  },
}));

const Location = () => <output data-testid="location">{useLocation().search}</output>;

beforeEach(() => {
  vi.clearAllMocks();
  api.searchRun.mockResolvedValue({ items: [], total: 0, page: 1, page_size: 10, mode: 'hybrid', original_query: 'x', expanded_query: 'x' });
});

describe('Second Brain tabs', () => {
  it('Search keeps the hub tab in the URL while it writes its own parameters', async () => {
    renderSb(<><VaultSearch /><Location /></>, 'search');
    fireEvent.change(screen.getByLabelText('Search query'), { target: { value: 'firewall' } });
    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('q=firewall'));
    expect(screen.getByTestId('location').textContent).toContain('tab=search');
    expect(screen.getByTestId('location').textContent).toContain('mode=hybrid');
  });

  it('Notes preview escapes HTML in the note text', async () => {
    renderSb(<Notes />, 'notes');
    await screen.findByDisplayValue('Evil');
    fireEvent.click(screen.getByRole('tab', { name: 'Preview' }));
    const preview = await screen.findByText('bold', { selector: 'strong' });
    expect(preview.closest('.sb-md')!.querySelector('img')).toBeNull();
    expect(preview.closest('.sb-md')!.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('Notes warns before closing the page with unsaved edits, and not otherwise', async () => {
    renderSb(<Notes />, 'notes');
    const title = await screen.findByDisplayValue('Evil');
    const clean = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);

    fireEvent.change(title, { target: { value: 'Edited' } });
    const dirty = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
  });
});
