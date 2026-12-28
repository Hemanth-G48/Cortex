import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ConfirmProvider } from '../design/ui';
import { ToastContext } from '../hooks/ToastContext';
import { Browse } from '../pages/Browse';
import { Subjects } from '../pages/Subjects';
import { SubjectWorkspace } from '../pages/SubjectWorkspace';
import { Unit } from '../pages/Unit';
import { endpoints } from '../services/api';

// FE-E2 behaviour: one request per source, filters and selection in the URL, destructive topic actions
// behind a confirm, undo for a removed dependency.
vi.mock('../services/api', () => ({
  endpoints: {
    subjects: {
      list: vi.fn(),
      get: vi.fn(),
      topics: { list: vi.fn(), reject: vi.fn(), merge: vi.fn() },
      timeBudget: vi.fn(),
      dependencies: { get: vi.fn(), add: vi.fn(), remove: vi.fn() },
    },
    kb: { autoSubjects: { preview: vi.fn(), detect: vi.fn() } },
    curriculum: { institutions: vi.fn(), programs: vi.fn(), subjects: vi.fn(), unit: vi.fn(), subject: vi.fn() },
    materials: { list: vi.fn() },
    quizzes: { history: vi.fn() },
  },
}));
vi.mock('../components/shared/mastery/MasteryMap', () => ({ MasteryMap: () => null }));
vi.mock('../components/subject/ReviewStrategyCard', () => ({ ReviewStrategyCard: () => null }));
vi.mock('../components/shared/quiz/QuizHistory', () => ({ QuizHistory: () => null }));
vi.mock('../components/curriculum/MaterialUpload', () => ({ MaterialUpload: () => null }));

const api = endpoints as unknown as {
  subjects: {
    list: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn>; timeBudget: ReturnType<typeof vi.fn>;
    topics: { list: ReturnType<typeof vi.fn>; reject: ReturnType<typeof vi.fn>; merge: ReturnType<typeof vi.fn> };
    dependencies: { get: ReturnType<typeof vi.fn>; add: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> };
  };
  kb: { autoSubjects: { preview: ReturnType<typeof vi.fn> } };
  curriculum: Record<'institutions' | 'programs' | 'subjects' | 'unit' | 'subject', ReturnType<typeof vi.fn>>;
  materials: { list: ReturnType<typeof vi.fn> };
};

const toast = vi.fn();
const wrap = (ui: React.ReactNode, entry: string, path = '*') =>
  render(
    <ToastContext.Provider value={{ toasts: [], toast, dismiss: () => {} }}>
      <ConfirmProvider>
        <MemoryRouter initialEntries={[entry]}>
          <Routes><Route path={path} element={ui} /></Routes>
        </MemoryRouter>
      </ConfirmProvider>
    </ToastContext.Provider>,
  );

const profile = (id: number, title: string, status = 'confirmed', semester: string | null = null) =>
  ({ id, status, semester, topics_count: 0, units_count: 0, curriculum_subject_id: null, parsed: { title, credits: 3, units: [], grading: null } });
const topic = (id: number, name: string) =>
  ({ id, subject_id: 7, unit_id: null, name, normalized_name: name, bloom_level: null, difficulty: 'M', difficulty_confidence: 0.5, first_pass_mins: 10, review_mins: 5, mastery_mins: 20, outcomes: [], status: 'pending' });

beforeEach(() => {
  vi.resetAllMocks();
  api.kb.autoSubjects.preview.mockResolvedValue(null);
});

describe('FE-E2 Subjects', () => {
  it('loads the list once and filters by status without another request', async () => {
    api.subjects.list.mockResolvedValue({ items: [profile(1, 'Biology', 'confirmed'), profile(2, 'Chemistry', 'proposed')], total: 2 });
    wrap(<Subjects />, '/subjects');
    expect(await screen.findByText('Biology')).toBeInTheDocument();
    expect(screen.getByText('Chemistry')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'proposed' } });
    await waitFor(() => expect(screen.queryByText('Biology')).not.toBeInTheDocument());
    expect(screen.getByText('Chemistry')).toBeInTheDocument();
    expect(api.subjects.list).toHaveBeenCalledTimes(1);
  });
});

describe('FE-E2 Browse', () => {
  it('requests each level once and the programs of the clicked institution only', async () => {
    api.curriculum.institutions.mockResolvedValue([
      { id: 1, name: 'North Uni', short_name: 'NU', description: null, is_active: true, created_at: null },
      { id: 2, name: 'South Uni', short_name: 'SU', description: null, is_active: true, created_at: null },
    ]);
    api.curriculum.programs.mockResolvedValue([]);
    wrap(<Browse />, '/subjects?tab=catalogue');
    fireEvent.click(await screen.findByRole('button', { name: /South Uni/ }));

    await waitFor(() => expect(api.curriculum.programs).toHaveBeenCalledWith(2));
    expect(api.curriculum.programs).toHaveBeenCalledTimes(1);
    expect(api.curriculum.institutions).toHaveBeenCalledTimes(1);
  });
});

describe('FE-E2 Subject workspace', () => {
  beforeEach(() => {
    api.subjects.get.mockResolvedValue(profile(7, 'Algorithms'));
    api.subjects.timeBudget.mockResolvedValue({ pacing_multiplier: 1 });
    api.subjects.topics.list.mockResolvedValue({ items: [topic(1, 'Sorting'), topic(2, 'Graphs')] });
  });

  it('asks before rejecting a topic and does nothing when cancelled', async () => {
    wrap(<SubjectWorkspace />, '/subjects/profiles/7?section=topics', '/subjects/profiles/:id');
    const card = await screen.findByRole('article', { name: 'Sorting' });
    fireEvent.click(within(card).getByRole('button', { name: 'Reject' }));

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.subjects.topics.reject).not.toHaveBeenCalled();

    api.subjects.topics.reject.mockResolvedValue({ ok: true, topic: topic(1, 'Sorting') });
    fireEvent.click(within(card).getByRole('button', { name: 'Reject' }));
    fireEvent.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: 'Reject topic' }));
    await waitFor(() => expect(api.subjects.topics.reject).toHaveBeenCalledWith(7, 1));
  });

  it('asks before merging two topics', async () => {
    api.subjects.topics.merge.mockResolvedValue({ ok: true });
    wrap(<SubjectWorkspace />, '/subjects/profiles/7?section=topics', '/subjects/profiles/:id');
    const card = await screen.findByRole('article', { name: 'Sorting' });
    fireEvent.change(within(card).getByLabelText('Merge this topic into…'), { target: { value: '2' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Merge' }));
    fireEvent.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: 'Merge topics' }));
    await waitFor(() => expect(api.subjects.topics.merge).toHaveBeenCalledWith(7, 1, 2));
  });

  it('removes a dependency with an Undo that adds the same edge back', async () => {
    api.subjects.dependencies.get.mockResolvedValue({
      subject_id: 7,
      topics: [{ id: 1, name: 'Sorting' }, { id: 2, name: 'Graphs' }],
      edges: [{ id: 9, prereq_topic_id: 1, postreq_topic_id: 2, weight: 1, provenance: 'manual' }],
    });
    api.subjects.dependencies.remove.mockResolvedValue({ ok: true });
    api.subjects.dependencies.add.mockResolvedValue({ ok: true });
    wrap(<SubjectWorkspace />, '/subjects/profiles/7?section=dependencies', '/subjects/profiles/:id');

    fireEvent.click(await screen.findByRole('button', { name: /Remove dependency Sorting/ }));
    await waitFor(() => expect(api.subjects.dependencies.remove).toHaveBeenCalledWith(9));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Dependency removed', 'success', expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) })));
    const undo = toast.mock.calls.find((c) => c[0] === 'Dependency removed')?.[2].action.onAction as () => void;
    undo();
    await waitFor(() => expect(api.subjects.dependencies.add).toHaveBeenCalledWith(7, 1, 2));
  });
});

describe('FE-E2 Unit', () => {
  it('fetches the unit, its subject and its materials once each', async () => {
    api.curriculum.unit.mockResolvedValue({ id: 3, subject_id: 1, unit_number: 1, name: 'Arrays', description: null, is_active: true, created_at: null });
    api.curriculum.subject.mockResolvedValue({ id: 1, program_id: 1, name: 'Data Structures', code: 'CS201', semester: 2, credits: 4, description: null, is_active: true, unit_count: 1, created_at: null });
    api.materials.list.mockResolvedValue({ items: [], total: 0, page: 1, page_size: 20 });
    wrap(<Unit />, '/units/3', '/units/:id');

    expect(await screen.findByText('No materials yet')).toBeInTheDocument();
    expect(api.curriculum.unit).toHaveBeenCalledTimes(1);
    expect(api.curriculum.subject).toHaveBeenCalledTimes(1);
    expect(api.materials.list).toHaveBeenCalledTimes(1);
  });
});
