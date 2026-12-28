import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Courses } from '../pages/Courses';
import { CourseDetail } from '../pages/CourseDetail';
import { ConfirmProvider } from '../design/ui';
import { ToastContext } from '../hooks/ToastContext';
import { endpoints } from '../services/api';
import type { CourseContentResponse } from '../services/api';
import { renderE3 } from './e3Harness';

vi.mock('../components/shared/KnowledgeGraphCanvas', () => ({
  KnowledgeGraphCanvas: () => <div data-testid="subject-graph">graph</div>,
}));

vi.mock('../services/api', () => ({
  endpoints: {
    courses: {
      list: vi.fn(),
      syncStatus: vi.fn(),
      syncKb: vi.fn(),
      resources: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      content: vi.fn(),
    },
    classroom: { courses: vi.fn() },
    kb: { health: vi.fn() },
  },
}));

const status = { sources: 1, documents: 2, course_tags: 1, course_folders: 0, last_sync: null, google: { configured: true, connected: true, email: null } };
const os = {
  id: 1,
  title: 'Operating Systems',
  description: 'Processes and memory',
  status: 'In progress',
  color: null,
  source_type: 'kb_tag',
  current_assignment: 1,
  total_assignments: 4,
  kb_document_count: 3,
};

const renderTab = () => renderE3(<Courses />, { hub: 'courses', tab: 'courses' });

const openCardMenu = async (item: 'Edit' | 'Delete') => {
  fireEvent.click(await screen.findByRole('button', { name: 'More actions for Operating Systems' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(endpoints.courses.list).mockResolvedValue([os] as never);
  vi.mocked(endpoints.courses.syncStatus).mockResolvedValue(status as never);
  vi.mocked(endpoints.courses.resources).mockResolvedValue([] as never);
});

describe('FE-I3 F-02 courses edit and delete', () => {
  it('edits a course from its card: dialog pre-filled, PUT sent, toast and refetch', async () => {
    vi.mocked(endpoints.courses.update).mockResolvedValue({ ...os, title: 'Operating Systems II' } as never);
    const { toast } = renderTab();
    await screen.findByText('Operating Systems');

    await openCardMenu('Edit');
    const dialog = await screen.findByRole('dialog', { name: 'Edit course' });
    expect(within(dialog).getByLabelText(/Course name/)).toHaveValue('Operating Systems');
    fireEvent.change(within(dialog).getByLabelText(/Course name/), { target: { value: '  Operating Systems II ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(endpoints.courses.update).toHaveBeenCalledWith(1, { title: 'Operating Systems II' }));
    expect(endpoints.courses.create).not.toHaveBeenCalled();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Updated “Operating Systems II”', 'success', undefined));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(endpoints.courses.list).toHaveBeenCalledTimes(2));
  });

  it('asks for a course name before saving an edit', async () => {
    renderTab();
    await screen.findByText('Operating Systems');
    await openCardMenu('Edit');
    const dialog = await screen.findByRole('dialog', { name: 'Edit course' });
    fireEvent.change(within(dialog).getByLabelText(/Course name/), { target: { value: '   ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByText('Give the course a name.')).toBeInTheDocument();
    expect(endpoints.courses.update).not.toHaveBeenCalled();
  });

  it('deletes a course only after a ConfirmDialog and offers Undo that re-creates it', async () => {
    vi.mocked(endpoints.courses.delete).mockResolvedValue({ ok: true } as never);
    vi.mocked(endpoints.courses.create).mockResolvedValue(os as never);
    const { toast } = renderTab();
    await screen.findByText('Operating Systems');

    await openCardMenu('Delete');
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(endpoints.courses.delete).not.toHaveBeenCalled();

    await openCardMenu('Delete');
    const confirm = await screen.findByRole('dialog');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(endpoints.courses.delete).toHaveBeenCalledWith(1));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith('Deleted “Operating Systems”', 'success', expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) })),
    );

    const undo = toast.mock.calls.find((c) => c[0] === 'Deleted “Operating Systems”')?.[2].action.onAction as () => void;
    undo();
    await waitFor(() =>
      expect(endpoints.courses.create).toHaveBeenCalledWith(expect.objectContaining({ title: 'Operating Systems', description: 'Processes and memory', status: 'In progress' })),
    );
  });
});

const content = {
  course: { ...os, id: 1, user_id: 1, credits: 3 },
  second_brain: { document_count: 0, documents: [], topics: [], unorganized_documents: [], concepts: [], domains: [], graph: null },
  classroom: { linked: false, google_id: null, course_url: null, assignments: [], total_assignments: 0 },
} as unknown as CourseContentResponse;

const renderDetail = () => {
  const toast = vi.fn();
  render(
    <ToastContext.Provider value={{ toasts: [], toast, dismiss: () => {} }}>
      <ConfirmProvider>
        <MemoryRouter initialEntries={['/courses/1']}>
          <Routes>
            <Route path="/courses/:id" element={<CourseDetail />} />
            <Route path="/courses" element={<p>Courses list</p>} />
          </Routes>
        </MemoryRouter>
      </ConfirmProvider>
    </ToastContext.Provider>,
  );
  return { toast };
};

describe('FE-I3 F-02 course detail edit and delete', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.courses.content).mockResolvedValue(content as never);
    vi.mocked(endpoints.kb.health).mockResolvedValue({ signals: { stale_notes: { document_ids: [] } } } as never);
  });

  it('edits the course from the detail header and reloads its content', async () => {
    vi.mocked(endpoints.courses.update).mockResolvedValue({ ...os, title: 'Operating Systems II' } as never);
    const { toast } = renderDetail();
    await screen.findByRole('heading', { level: 1, name: 'Operating Systems' });

    fireEvent.click(screen.getByRole('button', { name: 'Edit Operating Systems' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit course' });
    fireEvent.change(within(dialog).getByLabelText(/Course name/), { target: { value: 'Operating Systems II' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(endpoints.courses.update).toHaveBeenCalledWith(1, { title: 'Operating Systems II' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Updated “Operating Systems II”', 'success', undefined));
    await waitFor(() => expect(endpoints.courses.content).toHaveBeenCalledTimes(2));
  });

  it('deletes after a ConfirmDialog, returns to Courses and offers Undo', async () => {
    vi.mocked(endpoints.courses.delete).mockResolvedValue({ ok: true } as never);
    vi.mocked(endpoints.courses.create).mockResolvedValue(os as never);
    const { toast } = renderDetail();
    await screen.findByRole('heading', { level: 1, name: 'Operating Systems' });

    fireEvent.click(screen.getByRole('button', { name: 'Delete Operating Systems' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(endpoints.courses.delete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete Operating Systems' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(endpoints.courses.delete).toHaveBeenCalledWith(1));
    expect(await screen.findByText('Courses list')).toBeInTheDocument();
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith('Deleted “Operating Systems”', 'success', expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) })),
    );
    const undo = toast.mock.calls.find((c) => c[0] === 'Deleted “Operating Systems”')?.[2].action.onAction as () => void;
    undo();
    await waitFor(() => expect(endpoints.courses.create).toHaveBeenCalledWith(expect.objectContaining({ title: 'Operating Systems' })));
  });
});
