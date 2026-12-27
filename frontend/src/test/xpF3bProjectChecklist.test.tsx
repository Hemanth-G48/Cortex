import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ProjectDetail } from '../components/vault/ProjectDetail';
import { endpoints } from '../services/api';

// XP F3b: the project checklist lists ProjectTask rows and Task rows linked by project_id as one list.
// Each kind toggles through its own route. The two kinds have independent ids, so both can share id 1.
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('../services/api', () => ({
  endpoints: {
    projects: { tasks: vi.fn(), updateTask: vi.fn(), createTask: vi.fn() },
    tasks: { update: vi.fn() },
  },
}));

const mixed = [
  { kind: 'project_task', id: 1, project_id: 7, title: 'Outline', completed: false },
  { kind: 'task', id: 1, project_id: 7, title: 'Draft chapter', completed: true },
];

describe('ProjectDetail checklist (XP F3b)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
    vi.mocked(endpoints.projects.tasks).mockResolvedValue(mixed as never);
    vi.mocked(endpoints.projects.updateTask).mockResolvedValue({} as never);
    vi.mocked(endpoints.tasks.update).mockResolvedValue({} as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lists both kinds in one checklist with their done state', async () => {
    render(<ProjectDetail projectId={7} onClose={() => {}} />);
    await screen.findByText('Outline');
    expect(screen.getByText('Draft chapter')).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: 'Outline' }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole('checkbox', { name: 'Draft chapter' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
  });

  it('renders rows that share an id across kinds without a duplicate-key warning', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<ProjectDetail projectId={7} onClose={() => {}} />);
    await screen.findByText('Outline');
    expect(errors.mock.calls.some((args) => String(args[0]).includes('same key'))).toBe(false);
  });

  it('reopening a linked Task goes through the tasks route, not the project-tasks route', async () => {
    render(<ProjectDetail projectId={7} onClose={() => {}} />);
    await screen.findByText('Draft chapter');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Draft chapter' }));
    await waitFor(() => expect(endpoints.tasks.update).toHaveBeenCalledWith(1, { status: 'Not started' }));
    expect(endpoints.projects.updateTask).not.toHaveBeenCalled();
  });

  it('completing an open linked Task sets status Completed on the tasks route', async () => {
    vi.mocked(endpoints.projects.tasks).mockResolvedValue([
      { kind: 'task', id: 2, project_id: 7, title: 'Read sources', completed: false },
    ] as never);
    render(<ProjectDetail projectId={7} onClose={() => {}} />);
    await screen.findByText('Read sources');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Read sources' }));
    await waitFor(() => expect(endpoints.tasks.update).toHaveBeenCalledWith(2, { status: 'Completed' }));
    expect(endpoints.projects.updateTask).not.toHaveBeenCalled();
  });

  it('toggling a ProjectTask still goes through the project-tasks route', async () => {
    render(<ProjectDetail projectId={7} onClose={() => {}} />);
    await screen.findByText('Outline');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Outline' }));
    await waitFor(() => expect(endpoints.projects.updateTask).toHaveBeenCalledWith(1, { completed: true, project_id: 7 }));
    expect(endpoints.tasks.update).not.toHaveBeenCalled();
  });
});
