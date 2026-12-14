import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { StudyPlans } from '../pages/StudyPlans';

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

describe('StudyPlans page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders the seeded plan with week cards', async () => {
    render(<StudyPlans />);
    await waitFor(() => expect(screen.getAllByText('Biology Final').length).toBeGreaterThan(0));
    expect(screen.getByText('Cell Biology')).toBeInTheDocument();
    expect(screen.getByText('Genetics')).toBeInTheDocument();
    expect(screen.getByText('Read Ch 1-2')).toBeInTheDocument();
    expect(screen.getByText('W1')).toBeInTheDocument();
  });

  it('generates and saves a new plan', async () => {
    render(<StudyPlans />);
    await waitFor(() => expect(screen.getAllByText('Biology Final').length).toBeGreaterThan(0));

    const input = screen.getByPlaceholderText('Subject or topic (e.g. Calculus Final)');
    fireEvent.change(input, { target: { value: 'Physics' } });
    fireEvent.click(screen.getByText('✨ Generate'));

    await waitFor(() => expect(screen.getByText('Physics', { selector: 'h2' })).toBeInTheDocument());
  });

  it('opens the editor and saves changes through update', async () => {
    const { endpoints } = await import('../services/api');
    render(<StudyPlans />);
    await waitFor(() => expect(screen.getAllByText('Biology Final').length).toBeGreaterThan(0));

    // The shared mock store may hold an earlier test's generated plan first;
    // select the Biology plan explicitly.
    const chip = screen.getAllByText('Biology Final').find((el) => el.tagName === 'BUTTON');
    if (chip) fireEvent.click(chip);

    fireEvent.click(screen.getByText('✏️ Edit'));

    const subjectInput = screen.getByLabelText('Subject');
    fireEvent.change(subjectInput, { target: { value: 'Botany Final' } });

    const topicInput = screen.getByLabelText('Week 1 topic');
    fireEvent.change(topicInput, { target: { value: 'Plant Cells' } });

    const tasksInput = screen.getByLabelText('Week 1 tasks');
    fireEvent.change(tasksInput, { target: { value: 'Read Ch 1\n\nDraw a diagram\n' } });

    fireEvent.click(screen.getByText('Save'));

    await waitFor(() => expect(endpoints.studyPlans.update).toHaveBeenCalledTimes(1));
    const [savedId, payload] = (endpoints.studyPlans.update as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(savedId).toBe(1);
    expect(payload.subject).toBe('Botany Final');
    // Week 1 fields were edited; blank lines dropped.
    expect(payload.weeks[0].topic).toBe('Plant Cells');
    expect(payload.weeks[0].tasks).toEqual(['Read Ch 1', 'Draw a diagram']);
    expect(payload.weeks[0].week).toBe(1);
    // Untouched week keeps its values.
    expect(payload.weeks[1].topic).toBe('Genetics');

    await waitFor(() => expect(screen.getByText('Botany Final', { selector: 'h2' })).toBeInTheDocument());
    expect(screen.getByText('Plant Cells')).toBeInTheDocument();
  });

  it('asks for confirmation before deleting a plan', async () => {
    const { endpoints } = await import('../services/api');
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);

    render(<StudyPlans />);
    // Any saved plan works — the subject order depends on earlier tests
    // sharing the mock store, so just wait for a Delete button to appear.
    await waitFor(() => expect(screen.getByText('🗑 Delete')).toBeInTheDocument());

    fireEvent.click(screen.getByText('🗑 Delete'));

    expect(confirmSpy).toHaveBeenCalledWith('Delete this study plan? This cannot be undone.');
    expect(endpoints.studyPlans.delete).not.toHaveBeenCalled();
  });
});
