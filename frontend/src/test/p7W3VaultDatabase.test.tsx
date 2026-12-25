import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { VaultDatabase } from '../pages/VaultDatabase';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    vault: {
      database: vi.fn(),
      databaseRows: vi.fn(),
    },
    kb: { stats: vi.fn() },
  },
}));

const renderPage = () => render(<MemoryRouter><VaultDatabase /></MemoryRouter>);

describe('VaultDatabase page load state (W3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.vault.database).mockReset();
    vi.mocked(endpoints.vault.databaseRows).mockResolvedValue([] as never);
    vi.mocked(endpoints.kb.stats).mockResolvedValue({ document_count: 1 } as never);
  });

  it('p7_vault_database_failed_load_visible', async () => {
    vi.mocked(endpoints.vault.database)
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce({ documents: 3 } as never);

    renderPage();

    // A failed count load is an error with Retry, not "Loading…" forever.
    expect(await screen.findByText('Could not load table counts')).toBeInTheDocument();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('documents')).toBeInTheDocument();
  });
});
