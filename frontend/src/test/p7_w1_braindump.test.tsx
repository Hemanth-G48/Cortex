import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { BrainDumpWidget } from '../components/BrainDumpWidget';

const h = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn() }));

vi.mock('../services/api', () => ({
  brainDumpApi: { get: h.get, save: h.save },
  endpoints: { kb: { sources: { list: vi.fn().mockResolvedValue({ items: [] }) } } },
}));

const renderWidget = () =>
  render(
    <MemoryRouter>
      <BrainDumpWidget />
    </MemoryRouter>,
  );

describe('FN-01 BrainDumpWidget', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('p7_braindump_load_failure_blocks_overwrite', async () => {
    h.get.mockRejectedValueOnce(new Error('network down'));
    renderWidget();

    await waitFor(() => expect(screen.getByText(/Error/)).toBeInTheDocument());
    const textarea = screen.getByPlaceholderText(/Dump your thoughts/);
    expect(textarea).toBeDisabled();
    expect(h.save).not.toHaveBeenCalled();

    // A successful reload restores editing with the saved content.
    h.get.mockResolvedValueOnce({ content: 'saved dump', linked_document_id: null });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(screen.getByPlaceholderText(/Dump your thoughts/)).toBeEnabled());
    expect(screen.getByPlaceholderText(/Dump your thoughts/)).toHaveValue('saved dump');
  });

  it('p7_braindump_flushes_on_unmount', async () => {
    h.get.mockResolvedValue({ content: '', linked_document_id: null });
    h.save.mockResolvedValue({ content: 'draft thought' });
    const { unmount } = renderWidget();

    await waitFor(() => expect(screen.getByText(/Synced/)).toBeInTheDocument());
    fireEvent.change(screen.getByPlaceholderText(/Dump your thoughts/), {
      target: { value: 'draft thought' },
    });
    // Unmount inside the 700 ms debounce window: the pending save must still go out.
    unmount();

    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.save).toHaveBeenCalledWith('draft thought');
  });
});
