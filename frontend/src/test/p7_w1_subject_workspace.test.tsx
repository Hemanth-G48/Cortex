import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SubjectWorkspace } from '../pages/SubjectWorkspace';
import { endpoints } from '../services/api';
import { ToastContext } from '../hooks/ToastContext';

vi.mock('../components/shared/mastery/MasteryMap', () => ({ MasteryMap: () => null }));
vi.mock('../components/subject/ReviewStrategyCard', () => ({ ReviewStrategyCard: () => null }));

vi.mock('../services/api', () => ({
  endpoints: {
    subjects: {
      get: vi.fn(),
      dependencies: { get: vi.fn(), generate: vi.fn(), add: vi.fn(), remove: vi.fn() },
      roadmap: { get: vi.fn(), generate: vi.fn() },
    },
    kb: { adapt: { roadmap: vi.fn() } },
  },
}));

const profile = {
  id: 7,
  status: 'confirmed',
  semester: null,
  topics_count: 2,
  curriculum_subject_id: null,
  parsed: { title: 'Algorithms', credits: 3, units: [], grading: null },
} as never;

const graph = {
  topics: [
    { id: 1, name: 'Sorting' },
    { id: 2, name: 'Graphs' },
  ],
  edges: [],
};

const toast = vi.fn();

const renderAt = (tab: 'dependencies' | 'roadmap') => {
  vi.mocked(endpoints.subjects.get).mockResolvedValue(profile);
  vi.mocked(endpoints.subjects.dependencies.get).mockResolvedValue(graph as never);
  render(
    <ToastContext.Provider value={{ toasts: [], toast, dismiss: () => {} }}>
      <MemoryRouter initialEntries={['/subjects/7']}>
        <Routes>
          <Route path="/subjects/:id" element={<SubjectWorkspace />} />
        </Routes>
      </MemoryRouter>
    </ToastContext.Provider>,
  );
  return screen.findByRole('tab', { name: new RegExp(tab === 'dependencies' ? 'Dependencies' : 'Roadmap') }).then((b) => fireEvent.click(b));
};

describe('FN-20 SubjectWorkspace recovery and roadmap state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('p7_dependency_controls_recover_after_error', async () => {
    vi.mocked(endpoints.subjects.dependencies.generate).mockRejectedValueOnce(new Error('network down'));
    await renderAt('dependencies');

    const seed = await screen.findByRole('button', { name: /Seed from syllabus/ });
    fireEvent.click(seed);

    // A failed call surfaces as an error toast with the standard prefix (it used to be raw inline text).
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringContaining("Couldn't seed dependencies"), 'error', expect.anything()));
    // A failed call must not leave the shared busy flag set and the controls stuck disabled.
    await waitFor(() => expect(screen.getByRole('button', { name: /Seed from syllabus/ })).toBeEnabled());
  });

  it('p7_roadmap_has_no_uncontrolled_checkboxes', async () => {
    vi.mocked(endpoints.subjects.roadmap.get).mockResolvedValue({
      roadmap: {
        id: 1, subject_id: 7, version: 1, status: 'active', created_at: null,
        plan: { weekly_budget_minutes: 300, weeks: [{ week: 1, est_mins: 120, topics: ['Sorting'] }] },
      },
    } as never);
    await renderAt('roadmap');

    expect(await screen.findByText('Sorting')).toBeInTheDocument();
    // Roadmap status is read-only until topic progress exists (D-P7-13): no fake checkboxes.
    expect(document.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
  });

  it('p7_roadmap_load_failure_is_not_empty_state', async () => {
    vi.mocked(endpoints.subjects.roadmap.get).mockRejectedValue(new Error('500'));
    await renderAt('roadmap');

    expect(await screen.findByRole('alert')).toHaveTextContent(/Couldn't load your roadmap/);
    expect(screen.queryByText('No roadmap yet')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});
