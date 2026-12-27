import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { DomainDetail } from '../pages/DomainDetail';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      folders: {
        get: vi.fn(),
        gaps: vi.fn(() => new Promise(() => {})),
        analyzeGaps: vi.fn(),
      },
      health: vi.fn(async () => ({ signals: { stale_notes: { document_ids: [] } } })),
      gaps: { createNote: vi.fn() },
    },
  },
}));

const domain = {
  id: 11,
  name: 'Web Security',
  path: 'Cybersecurity/Web Security',
  depth: 1,
  doc_count: 1,
  description: null,
  status: 'active',
  color: null,
  course: { id: 1, title: 'Cybersecurity' },
  breadcrumb: [{ id: 11, name: 'Web Security', path: 'Cybersecurity/Web Security' }],
  documents: [
    {
      id: 501,
      title: 'SQL Injection',
      doc_type: 'md',
      path_rel: 'Cybersecurity/Web Security/SQL Injection.md',
      char_count: 1200,
      quality_score: null,
      reading_time_seconds: null,
      author: null,
      created_at: null,
      updated_at: null,
    },
  ],
  subfolders: [],
} as never;

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location">{loc.pathname + loc.search}</div>;
}

describe('W8 accessibility: DomainDetail document cards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.folders.get).mockResolvedValue(domain);
  });

  it('p7_doc_card_keyboard_activates', async () => {
    render(
      <MemoryRouter initialEntries={['/courses/1/domain/11']}>
        <Routes>
          <Route path="/courses/:courseId/domain/:domainId" element={<DomainDetail />} />
          <Route path="*" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByText('SQL Injection')).toBeInTheDocument());

    // The card is a real link now: keyboard activation (Enter) is the browser's own behaviour.
    const card = screen.getByRole('link', { name: /SQL Injection/ });
    expect(card.tagName).toBe('A');
    expect(card).toHaveAttribute('href', '/knowledge-base?doc=501');

    fireEvent.click(card);
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/knowledge-base?doc=501'));
  });
});
