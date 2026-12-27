import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Projects } from '../pages/Projects';
import { endpoints } from '../services/api';

const project = { id: 1, name: 'Alpha', description: null, status: 'In progress', deadline: null };

const mockLoad = (summaries: unknown) => {
  vi.spyOn(endpoints.projects, 'list').mockResolvedValue([project] as never);
  vi.spyOn(endpoints.projects, 'summaries').mockImplementation(summaries as never);
};

describe('Projects (P7 W6)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('p7_project_card_progress_from_tasks', async () => {
    mockLoad(() =>
      Promise.resolve({ 1: { total_tasks: 4, incomplete_tasks: 1, days_to_go: null, deadline_status: 'none' } }),
    );
    render(<MemoryRouter><Projects /></MemoryRouter>);
    expect(await screen.findByText('3 of 4 tasks done')).toBeInTheDocument();
  });

  it('p7_projects_link_opens_vault_with_project', async () => {
    mockLoad(() => Promise.resolve({}));
    render(<MemoryRouter><Projects /></MemoryRouter>);
    const link = await screen.findByRole('link', { name: 'Alpha' });
    expect(link).toHaveAttribute('href', '/projects?tab=board&project=1');
  });
});
