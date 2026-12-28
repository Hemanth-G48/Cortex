import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import { StudyPlans } from '../pages/StudyPlans';
import { endpoints } from '../services/api';
import { renderE3 } from './e3Harness';

vi.mock('../services/api', () => {
  const saved = [
    {
      id: 1,
      subject: 'Biology Final',
      exam_date: null,
      weeks: [
        { week: 1, topic: 'Cell Biology', tasks: ['Read Ch 1-2', 'Make flashcards'] },
        { week: 2, topic: 'Genetics', tasks: ['Punnett squares'] },
      ],
      created_at: '2026-08-01T00:00:00',
    },
  ];
  const store = [...saved];
  return {
    endpoints: {
      login: vi.fn().mockResolvedValue({
        user: { id: 1, name: 'Alex', current_level: 5, total_xp: 2340, current_streak: 3, avatar: null, avatar_class: 'Wizard', created_at: '2026-01-01', current_weight: null, initial_weight: null, target_weight: null, membership_status: null, next_payment_date: null },
      }),
      studyPlans: {
        list: vi.fn().mockImplementation(() => Promise.resolve([...store])),
        create: vi.fn().mockImplementation((d) => {
          const created = { id: store.length + 1, ...d, created_at: null };
          store.unshift(created);
          return Promise.resolve(created);
        }),
        update: vi.fn().mockImplementation((id, d) => {
          const idx = store.findIndex((p) => p.id === id);
          const updated = { ...store[idx], subject: d.subject, exam_date: d.exam_date ?? null, weeks: d.weeks };
          if (idx >= 0) store[idx] = updated;
          return Promise.resolve(updated);
        }),
        delete: vi.fn().mockResolvedValue({ ok: true }),
      },
      kb: {
        focus: { board: vi.fn().mockResolvedValue({ recommendations: [] }) },
        mastery: vi.fn().mockResolvedValue({ subject_name: null }),
      },
      ai: {
        health: vi.fn().mockResolvedValue({ available: false, mode: 'Offline', model: null, models: [] }),
        studyPlan: vi.fn().mockResolvedValue({
          plan: { subject: 'Physics', exam_date: '2026-06-01', weeks: saved[0].weeks },
          ai_used: false,
        }),
      },
    },
  };
});

vi.mock('../utils/pdfExport', () => ({ exportStudyPlanToPDF: vi.fn().mockResolvedValue(undefined) }));

const renderPlans = () => renderE3(<StudyPlans />, { hub: 'study-planner', tab: 'plans' });
const online = () => vi.mocked(endpoints.ai.health).mockResolvedValue({ available: true, mode: 'openai', model: 'oc/test', models: [] } as never);
const offline = () => vi.mocked(endpoints.ai.health).mockResolvedValue({ available: false, mode: 'Offline', model: null, models: [] } as never);
const BIO = { id: 1, subject: 'Biology Final', exam_date: null, weeks: [{ week: 1, topic: 'Cell Biology', tasks: ['Read Ch 1-2', 'Make flashcards'] }, { week: 2, topic: 'Genetics', tasks: ['Punnett squares'] }], created_at: null };
const CHEM = { id: 2, subject: 'Chemistry Mid', exam_date: null, weeks: [{ week: 1, topic: 'Bonds', tasks: ['Practice'] }], created_at: null };
const pin = (...plans: unknown[]) => vi.mocked(endpoints.studyPlans.list).mockResolvedValue(plans as never);

describe('StudyPlans page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    offline();
    pin(BIO);
  });

  it('renders the seeded plan with week cards', async () => {
    renderPlans();
    expect(await screen.findByRole('heading', { name: 'Biology Final' })).toBeInTheDocument();
    expect(screen.getByText('Cell Biology')).toBeInTheDocument();
    expect(screen.getByText('Genetics')).toBeInTheDocument();
    expect(screen.getByText('Read Ch 1-2')).toBeInTheDocument();
    expect(screen.getByText('Week 1')).toBeInTheDocument();
  });

  it('loads each source once on mount (no duplicate list request)', async () => {
    renderPlans();
    await screen.findByRole('heading', { name: 'Biology Final' });
    expect(endpoints.studyPlans.list).toHaveBeenCalledTimes(1);
    expect(endpoints.ai.health).toHaveBeenCalledTimes(1);
    expect(endpoints.kb.focus.board).toHaveBeenCalledTimes(1);
  });

  it('generates and saves a new plan when AI is on', async () => {
    online();
    vi.mocked(endpoints.ai.studyPlan).mockResolvedValueOnce({ plan: { subject: 'Physics', exam_date: '2026-06-01', weeks: BIO.weeks }, ai_used: true } as never);
    vi.mocked(endpoints.studyPlans.create).mockImplementation(async (d) => {
      const created = { id: 9, ...d, created_at: null } as never;
      pin(created, BIO); // the refetch after create returns the new plan too
      return created;
    });
    renderPlans();
    await screen.findByRole('heading', { name: 'Biology Final' });

    fireEvent.click(screen.getByRole('button', { name: 'New plan' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByPlaceholderText('Subject or topic (e.g. Calculus Final)'), { target: { value: 'Physics' } });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Generate plan' })).toBeEnabled());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Generate plan' }));

    await waitFor(() => expect(endpoints.studyPlans.create).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('heading', { name: 'Physics' })).toBeInTheDocument();
  });

  it('opens the editor and saves changes through update', async () => {
    renderPlans();
    await screen.findByRole('heading', { name: 'Biology Final' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));

    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Botany Final' } });
    fireEvent.change(screen.getByLabelText('Week 1 topic'), { target: { value: 'Plant Cells' } });
    fireEvent.change(screen.getByLabelText('Week 1 tasks'), { target: { value: 'Read Ch 1\n\nDraw a diagram\n' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(endpoints.studyPlans.update).toHaveBeenCalledTimes(1));
    const [savedId, payload] = vi.mocked(endpoints.studyPlans.update).mock.calls[0] as [number, { subject: string; weeks: { week: number; topic: string; tasks: string[] }[] }];
    expect(savedId).toBe(1);
    expect(payload.subject).toBe('Botany Final');
    // Week 1 fields were edited; blank lines dropped.
    expect(payload.weeks[0].topic).toBe('Plant Cells');
    expect(payload.weeks[0].tasks).toEqual(['Read Ch 1', 'Draw a diagram']);
    expect(payload.weeks[0].week).toBe(1);
    // Untouched week keeps its values.
    expect(payload.weeks[1].topic).toBe('Genetics');

    expect(await screen.findByRole('heading', { name: 'Botany Final' })).toBeInTheDocument();
    expect(screen.getByText('Plant Cells')).toBeInTheDocument();
  });

  it('refuses to save an empty subject', async () => {
    renderPlans();
    await screen.findByRole('heading', { name: 'Biology Final' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Subject must not be empty.')).toBeInTheDocument();
    expect(endpoints.studyPlans.update).not.toHaveBeenCalled();
  });

  it('asks for confirmation before deleting a plan, and keeps it on cancel', async () => {
    renderPlans();
    await screen.findByRole('heading', { name: 'Biology Final' });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Delete “Biology Final”?')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(endpoints.studyPlans.delete).not.toHaveBeenCalled();
  });

  it('deletes after confirming and offers Undo that re-creates the plan', async () => {
    const { toast } = renderPlans();
    await screen.findByRole('heading', { name: 'Biology Final' });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(endpoints.studyPlans.delete).toHaveBeenCalledWith(1));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const call = toast.mock.calls.find((c) => String(c[0]).includes('Deleted'));
    expect(call).toBeTruthy();
    const opts = call?.[2] as { action?: { label: string; onAction: () => void } } | undefined;
    expect(opts?.action?.label).toBe('Undo');
    opts?.action?.onAction();
    await waitFor(() => expect(endpoints.studyPlans.create).toHaveBeenCalledWith({ subject: 'Biology Final', exam_date: null, weeks: BIO.weeks }));
  });

  it('exports a PDF through a click-time import', async () => {
    const { exportStudyPlanToPDF } = await import('../utils/pdfExport');
    renderPlans();
    await screen.findByRole('heading', { name: 'Biology Final' });
    fireEvent.click(screen.getByRole('button', { name: 'Export PDF' }));
    await waitFor(() => expect(exportStudyPlanToPDF).toHaveBeenCalledWith('Biology Final', null, BIO.weeks));
  });

  it('shows the empty state with a create action when there are no plans', async () => {
    pin();
    renderPlans();
    expect(await screen.findByText('No study plans yet')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'New plan' }).length).toBeGreaterThan(0);
  });

  it('shows a retry when the list fails to load', async () => {
    vi.mocked(endpoints.studyPlans.list).mockRejectedValueOnce(new Error('API 500: boom'));
    renderPlans();
    expect(await screen.findByRole('button', { name: /retry/i })).toBeInTheDocument();
    expect(screen.queryByText(/API 500/)).not.toBeInTheDocument();
  });
});

describe('FN-08 StudyPlans offline sample and draft', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    offline();
    pin(BIO);
  });

  it('p7_study_plan_sample_not_persisted', async () => {
    renderPlans();
    await screen.findByRole('heading', { name: 'Biology Final' });
    fireEvent.click(screen.getByRole('button', { name: 'New plan' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByPlaceholderText('Subject or topic (e.g. Calculus Final)'), { target: { value: 'Physics' } });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Generate sample' })).toBeEnabled());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Generate sample' }));

    await waitFor(() => expect(screen.getByText(/Sample preview/)).toBeInTheDocument());
    expect(endpoints.studyPlans.create).not.toHaveBeenCalled();
  });

  it('p7_study_plan_switch_with_draft_asks_confirm', async () => {
    pin(BIO, CHEM);
    renderPlans();
    const rail = await screen.findByRole('navigation', { name: 'Your study plans' });

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const subjectInput = screen.getByLabelText('Subject') as HTMLInputElement;
    const other = subjectInput.value === 'Biology Final' ? 'Chemistry Mid' : 'Biology Final';
    fireEvent.change(subjectInput, { target: { value: 'Edited draft' } });
    fireEvent.click(within(rail).getByRole('button', { name: new RegExp(other) }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Discard unsaved changes?')).toBeInTheDocument();
    // Declined: the unsaved draft stays open.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByDisplayValue('Edited draft')).toBeInTheDocument();
  });
});
