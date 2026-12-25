import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Courses } from '../pages/Courses';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    courses: {
      list: vi.fn(),
      syncStatus: vi.fn(),
      syncKb: vi.fn(),
      resources: vi.fn(),
    },
    classroom: { courses: vi.fn() },
    kb: { stats: vi.fn() },
  },
}));

vi.mock('../components/NotificationsBell', () => ({
  NotificationsBell: () => null,
}));

const renderPage = () => render(<MemoryRouter><Courses /></MemoryRouter>);

describe('Courses page load state and result notice (phase 7, F-C)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.courses.list).mockReset();
    vi.mocked(endpoints.courses.syncStatus).mockReset();
    vi.mocked(endpoints.courses.syncKb).mockReset();
    vi.mocked(endpoints.classroom.courses).mockReset();
    vi.mocked(endpoints.courses.syncStatus).mockResolvedValue({
      sources: 0,
      documents: 0,
      course_tags: 0,
      course_folders: 0,
      last_sync: null,
      google: { configured: false, connected: false, email: null },
    } as never);
    vi.mocked(endpoints.courses.resources).mockResolvedValue([] as never);
    vi.mocked(endpoints.kb.stats).mockResolvedValue({ document_count: 3 } as never);
  });

  it('p7_courses_failed_load_not_empty', async () => {
    vi.mocked(endpoints.courses.list)
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce([
        { id: 1, title: 'Operating Systems', image_url: null, user_id: 1, credits: 3, source_type: 'manual', status: 'In progress', current_assignment: 0, total_assignments: 0, next_exam: null, total_exams: 0 },
      ] as never);

    renderPage();

    // A failed load must not be presented as an empty list.
    expect(await screen.findByText('Could not load courses')).toBeInTheDocument();
    expect(screen.queryByText(/No courses yet/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Operating Systems')).toBeInTheDocument();
    expect(screen.queryByText('Could not load courses')).not.toBeInTheDocument();
  });

  it('still shows "No courses yet" when the list genuinely has no items', async () => {
    vi.mocked(endpoints.courses.list).mockResolvedValue([] as never);
    renderPage();
    expect(await screen.findByText(/No courses yet/)).toBeInTheDocument();
    expect(screen.queryByText('Could not load courses')).not.toBeInTheDocument();
  });

  it('p7_courses_result_notice_matches_kind', async () => {
    vi.mocked(endpoints.courses.list).mockResolvedValue([] as never);
    vi.mocked(endpoints.courses.syncKb).mockRejectedValueOnce(new Error('Sync failed on the server'));
    vi.mocked(endpoints.classroom.courses).mockResolvedValueOnce({ courses: [], source: 'mock' } as never);

    renderPage();
    await screen.findByText(/No courses yet/);

    // A failed KB sync is an error, so it must not use the info colour.
    fireEvent.click(screen.getByRole('button', { name: /Sync from Second Brain/ }));
    expect(await screen.findByText('Sync failed on the server')).toHaveClass('notice-error');

    // The mock Classroom result is informational.
    fireEvent.click(screen.getByRole('button', { name: /Sync Google Classroom/ }));
    expect(await screen.findByText(/nothing was imported/)).toHaveClass('notice-info');
  });

  it('p7_courses_result_notice_success_for_kb_sync', async () => {
    vi.mocked(endpoints.courses.list).mockResolvedValue([] as never);
    vi.mocked(endpoints.courses.syncKb).mockResolvedValueOnce({ created: 1, updated: 0, removed: 0, course_tags: 1, course_folders: 0 } as never);

    renderPage();
    await screen.findByText(/No courses yet/);
    fireEvent.click(screen.getByRole('button', { name: /Sync from Second Brain/ }));
    expect(await screen.findByText(/Second Brain synced/)).toHaveClass('notice-success');
  });
});
