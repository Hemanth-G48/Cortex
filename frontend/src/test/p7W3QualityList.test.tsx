import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QualityList } from '../pages/QualityList';
import { ApiError } from '../data/errors';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    kb: { quality: { list: vi.fn() } },
  },
}));

vi.mock('../components/NotificationsBell', () => ({
  NotificationsBell: () => null,
}));

const renderPage = () => render(<MemoryRouter><QualityList /></MemoryRouter>);

describe('QualityList page load state (W3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.quality.list).mockReset();
  });

  it('p7_quality_failed_load_not_empty', async () => {
    vi.mocked(endpoints.kb.quality.list)
      .mockRejectedValueOnce(new ApiError({ kind: 'http', status: 400, detail: 'down', message: 'API 400: down' }))
      .mockResolvedValueOnce({
        items: [{
          document_id: 4, title: 'Cells', doc_type: 'md', score: 40, suggestions: 0,
          // No components: the missing scores must read as unknown, not 0%.
          components: undefined,
        }],
      } as never);

    renderPage();

    // A failed load must not be presented as "No notes yet".
    expect(await screen.findByText("Couldn't load notes")).toBeInTheDocument();
    expect(screen.queryByText('No notes yet')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Cells')).toBeInTheDocument();
    // Missing component scores show an em dash, not a fabricated 0%.
    expect(screen.getAllByText(/—/).length).toBeGreaterThan(0);
    expect(screen.queryByText('0%')).not.toBeInTheDocument();
  });
});
