import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { AcademicResourcesGrid } from '../components/resources/AcademicResourcesGrid';
import { ToastContext } from '../hooks/ToastContext';

vi.mock('../services/api', () => ({
  endpoints: {
    courses: {
      resources: vi.fn(),
    },
  },
}));

import { endpoints } from '../services/api';

const mockResources = endpoints.courses.resources as ReturnType<typeof vi.fn>;

const renderGrid = () => render(<ToastContext.Provider value={{ toasts: [], toast: vi.fn(), dismiss: () => {} }}><AcademicResourcesGrid /></ToastContext.Provider>);

describe('AcademicResourcesGrid', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders fetched resources (KB folders + Classroom links)', async () => {
    mockResources.mockResolvedValue([
      { id: 'sb-1', title: 'OS Notes', type: 'folder', url: '/tmp/os', description: 'local_dir source' },
      { id: 'gc-abc', title: 'Biology', type: 'classroom', url: 'https://classroom.google.com/c/1', description: 'Google Classroom' },
    ]);

    renderGrid();

    await waitFor(() => {
      expect(screen.getByText('OS Notes')).toBeInTheDocument();
    });
    expect(screen.getByText('Biology')).toBeInTheDocument();
    // A web address is a link; a filesystem path is text, never a dead link.
    expect(screen.getByRole('link', { name: /Biology/ })).toHaveAttribute('href', 'https://classroom.google.com/c/1');
    expect(screen.queryByRole('link', { name: /OS Notes/ })).toBeNull();
    expect(screen.getByText('/tmp/os')).toBeInTheDocument();
  });

  // DOCUMENT CHANGE: the old grid invented four static demo cards (Library Portal, Google Scholar...) when
  // the API had nothing. The server's own url "#" placeholders are now dropped and the grid says it is empty.
  it('shows an empty state, not invented demo cards, when the API returns nothing', async () => {
    mockResources.mockResolvedValue([]);

    renderGrid();

    expect(await screen.findByText('No resources yet')).toBeInTheDocument();
    expect(screen.queryByText('Library Portal')).toBeNull();
  });

  it('drops the server placeholder cards (url "#")', async () => {
    mockResources.mockResolvedValue([
      { id: 'd1', title: 'Library Portal', type: 'link', url: '#', description: 'demo' },
      { id: 'sb-2', title: 'Real Notes', type: 'folder', url: '/data/notes' },
    ]);

    renderGrid();

    expect(await screen.findByText('Real Notes')).toBeInTheDocument();
    expect(screen.queryByText('Library Portal')).toBeNull();
  });

  it('shows an error with Retry when the API fails, not demo cards', async () => {
    mockResources.mockRejectedValue(new Error('boom'));

    renderGrid();

    expect(await screen.findByRole('button', { name: /Retry/i })).toBeInTheDocument();
    expect(screen.queryByText('Google Scholar')).toBeNull();
  });
});
