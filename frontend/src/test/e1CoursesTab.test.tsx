import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Courses } from '../pages/Courses';
import { endpoints } from '../services/api';
import { renderE3 } from './e3Harness';

vi.mock('../services/api', () => ({
  endpoints: {
    courses: { list: vi.fn(), syncStatus: vi.fn(), syncKb: vi.fn(), resources: vi.fn(), create: vi.fn() },
    classroom: { courses: vi.fn() },
  },
}));

const status = { sources: 1, documents: 2, course_tags: 1, course_folders: 0, last_sync: null, google: { configured: true, connected: true, email: null } };
const os = { id: 1, title: 'Operating Systems', source_type: 'kb_tag', status: 'In progress', current_assignment: 1, total_assignments: 4, kb_document_count: 3 };

const renderTab = () => renderE3(<Courses />, { hub: 'courses', tab: 'courses' });

describe('E1 Courses tab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.courses.list).mockResolvedValue([os] as never);
    vi.mocked(endpoints.courses.syncStatus).mockResolvedValue(status as never);
    vi.mocked(endpoints.courses.resources).mockResolvedValue([] as never);
  });

  it('loads each of the list, the sync status and the resources once on mount', async () => {
    renderTab();
    await screen.findByText('Operating Systems');
    expect(endpoints.courses.list).toHaveBeenCalledTimes(1);
    expect(endpoints.courses.syncStatus).toHaveBeenCalledTimes(1);
    expect(endpoints.courses.resources).toHaveBeenCalledTimes(1);
  });

  it('makes the course title the one link of its card, to the detail page', async () => {
    renderTab();
    const link = await screen.findByRole('link', { name: /Operating Systems/ });
    expect(link).toHaveAttribute('href', '/courses/1');
  });

  it('adds a course by name and refreshes the list', async () => {
    vi.mocked(endpoints.courses.create).mockResolvedValue({ id: 2, title: 'Chemistry' } as never);
    const { toast } = renderTab();
    await screen.findByText('Operating Systems');
    fireEvent.click(screen.getByRole('button', { name: 'New course' }));
    const dialog = await screen.findByRole('dialog', { name: 'New course' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add course' }));
    expect(await within(dialog).findByText('Give the course a name.')).toBeInTheDocument();
    expect(endpoints.courses.create).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText(/Course name/), { target: { value: '  Chemistry ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add course' }));
    await waitFor(() => expect(endpoints.courses.create).toHaveBeenCalledWith({ title: 'Chemistry' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Added “Chemistry”', 'success', undefined));
    await waitFor(() => expect(endpoints.courses.list).toHaveBeenCalledTimes(2));
  });

  it('offers the create action in the empty state', async () => {
    vi.mocked(endpoints.courses.list).mockResolvedValue([] as never);
    renderTab();
    expect(await screen.findByText('No courses yet')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'New course' }).length).toBeGreaterThanOrEqual(2);
  });
});
