import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Workflows } from '../pages/Workflows';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      focus: {
        board: vi.fn().mockResolvedValue({ subjects: [], recommendations: [], at_risk_count: 0, exam_approaching: [], total_subjects: 0 }),
        start: vi.fn(),
      },
      healthAudit: {
        audit: vi.fn().mockRejectedValue(new Error('audit down')),
        rescan: vi.fn(),
        dismissMissing: vi.fn(),
        resolveOutdated: vi.fn(),
        archiveDuplicate: vi.fn(),
      },
    },
  },
}));

const renderPage = () =>
  render(
    <MemoryRouter>
      <Workflows />
    </MemoryRouter>,
  );

describe('FN-11 Workflows audit state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.healthAudit.audit).mockRejectedValue(new Error('audit down'));
  });

  it('p7_workflows_failed_audit_is_not_healthy', async () => {
    renderPage();
    // GET requests retry once on their own (400 ms), so allow for both attempts.
    await screen.findByRole('alert', {}, { timeout: 3000 });

    expect(screen.queryByText(/Nothing missing/)).not.toBeInTheDocument();
    expect(screen.queryByText(/looks healthy/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Missing notes/)).not.toBeInTheDocument();
  });

  it('p7_workflows_error_uses_error_style', async () => {
    renderPage();
    // G3: the failed audit is the shared ErrorState (role=alert) instead of the old `notice-error` box.
    const alert = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(alert).toHaveClass('ds-error');
    expect(alert).toHaveTextContent(/Couldn't load the vault health audit/);
    expect(alert).not.toHaveTextContent(/API \d+/);

    // Retry reloads the audit.
    vi.mocked(endpoints.kb.healthAudit.audit).mockResolvedValueOnce({
      health: { score: 90, orphans: 0, stale_notes: 0, unindexed_files: 0 },
      counts: { missing_notes: 0, outdated_notes: 0, duplicates: 0, low_quality: 0 },
      sections: { missing_notes: [], outdated_notes: [], duplicates: [], low_quality: [] },
    } as never);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText(/Nothing missing/)).toBeInTheDocument(), { timeout: 3000 });
  });
});
