import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import { renderE3 } from './e3Harness';
import { Grades } from '../pages/Grades';
import { endpoints } from '../services/api';
import { expectModalContract } from './modalContract';

// Mock the whole API module — the page fetches on mount.
vi.mock('../services/api', () => {
  const grades = [
    { id: 1, course_id: 1, assignment_id: null, title: 'HW 1', points_earned: 48, points_possible: 50, category_id: null, date: null },
    { id: 2, course_id: 1, assignment_id: null, title: 'Midterm', points_earned: 138, points_possible: 150, category_id: null, date: null },
    { id: 3, course_id: 2, assignment_id: null, title: 'Quiz', points_earned: 95, points_possible: 100, category_id: null, date: null },
  ];
  return {
    endpoints: {
      kb: { mastery: vi.fn().mockResolvedValue(null) },
      login: vi.fn().mockResolvedValue({
        user: { id: 1, name: 'Alex', current_level: 5, total_xp: 2340, current_streak: 3, avatar: null, avatar_class: 'Wizard', created_at: '2026-01-01', current_weight: null, initial_weight: null, target_weight: null, membership_status: null, next_payment_date: null },
      }),
      courses: {
        list: vi.fn().mockResolvedValue([
          { id: 1, title: 'Computer Science', status: 'In progress', credits: 3, user_id: 1, image_url: null, current_assignment: 0, total_assignments: 0, next_exam: null, total_exams: 0 },
          { id: 2, title: 'OOP', status: 'In progress', credits: 4, user_id: 1, image_url: null, current_assignment: 0, total_assignments: 0, next_exam: null, total_exams: 0 },
        ]),
        create: vi.fn().mockResolvedValue({ id: 9, title: 'Chemistry' }),
      },
      enrollment: {
        summary: vi.fn().mockResolvedValue({ subjects: [] }),
      },
      grades: {
        list: vi.fn().mockResolvedValue(grades),
        gpa: vi.fn().mockResolvedValue({
          gpa: 3.7,
          courses: [
            { course_id: 1, title: 'Computer Science', credits: 3, percentage: 93.0, letter_grade: 'A', gpa: 4.0 },
            { course_id: 2, title: 'OOP', credits: 4, percentage: 90.0, letter_grade: 'A-', gpa: 3.7 },
            { course_id: 3, title: 'Algorithms', credits: 3, percentage: null, letter_grade: null, gpa: null },
          ],
        }),
        weights: vi.fn().mockResolvedValue([]),
        neededOnFinal: vi.fn().mockResolvedValue({ needed_pct: 101.7 }),
        create: vi.fn().mockResolvedValue({ id: 10, title: 'Assignment' }),
        delete: vi.fn().mockResolvedValue({ ok: true }),
        createWeight: vi.fn().mockResolvedValue({}),
        deleteWeight: vi.fn().mockResolvedValue({ ok: true }),
      },
    },
  };
});

// The tab is header-less: its Add grade / New course buttons live in the hub header, so it renders inside Page.
const renderGrades = () => renderE3(<Grades />, { hub: 'courses', tab: 'grades' });
const ready = () => screen.findByText('3.70');

describe('Grades page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the cumulative GPA and the course table', async () => {
    renderGrades();
    await ready();

    expect(screen.getByRole('button', { name: 'Show the grade trend for Computer Science' })).toBeInTheDocument();
    expect(screen.getByText('A')).toBeInTheDocument();
    expect(screen.getByText('A-')).toBeInTheDocument();
    expect(screen.getByText('93%')).toBeInTheDocument();
    // Ungraded course shows a placeholder, never a fake 0.
    expect(screen.getByRole('button', { name: 'Show the grade trend for Algorithms' })).toBeInTheDocument();
    expect(screen.getByText('No grades yet')).toBeInTheDocument();
    // GPA is never carried by colour alone: a label sits next to the figure.
    expect(screen.getByText('Strong')).toBeInTheDocument();
  });

  it('fetches each list once on mount and the per-course weights only on demand', async () => {
    renderGrades();
    await ready();
    expect(endpoints.grades.gpa).toHaveBeenCalledTimes(1);
    expect(endpoints.grades.list).toHaveBeenCalledTimes(1);
    expect(endpoints.courses.list).toHaveBeenCalledTimes(1);
    // The old page fetched weights once per course on mount (87 requests in the audit).
    expect(endpoints.grades.weights).not.toHaveBeenCalled();
  });

  it('shows the grade predictor result', async () => {
    renderGrades();
    await waitFor(() => expect(screen.getByText('101.7%')).toBeInTheDocument());
    expect(screen.getByText('Not achievable. Aim higher now!')).toBeInTheDocument();
    expect(endpoints.grades.neededOnFinal).toHaveBeenCalledWith({ current_pct: 85, final_weight_pct: 30, desired_pct: 90 });
  });

  it('rejects out-of-range predictor input without calling the server again', async () => {
    renderGrades();
    await waitFor(() => expect(screen.getByText('101.7%')).toBeInTheDocument());
    const calls = vi.mocked(endpoints.grades.neededOnFinal).mock.calls.length;
    fireEvent.change(screen.getByLabelText('Current grade (%)'), { target: { value: '140' } });
    expect(await screen.findByText('Use a number from 0 to 100.')).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 400));
    expect(vi.mocked(endpoints.grades.neededOnFinal).mock.calls.length).toBe(calls);
  });

  it('opens the New course dialog and creates the course', async () => {
    renderGrades();
    await ready();

    fireEvent.click(screen.getByRole('button', { name: 'New course' }));
    const dialog = await screen.findByRole('dialog', { name: 'New course' });

    fireEvent.change(within(dialog).getByPlaceholderText('e.g. AP Biology'), { target: { value: 'Chemistry' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add course' }));

    await waitFor(() => expect(endpoints.courses.create).toHaveBeenCalledWith({ title: 'Chemistry' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('asks for a course name before creating', async () => {
    renderGrades();
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'New course' }));
    const dialog = await screen.findByRole('dialog', { name: 'New course' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add course' }));
    expect(await within(dialog).findByText('Give the course a name.')).toBeInTheDocument();
    expect(endpoints.courses.create).not.toHaveBeenCalled();
  });

  it('opens the weights dialog and loads that course\'s categories lazily', async () => {
    renderGrades();
    await ready();

    fireEvent.click(screen.getByRole('button', { name: 'Weights for Computer Science' }));
    const dialog = await screen.findByRole('dialog', { name: 'Weighted categories' });

    expect(await within(dialog).findByText('No weighted categories')).toBeInTheDocument();
    expect(endpoints.grades.weights).toHaveBeenCalledTimes(1);
    expect(endpoints.grades.weights).toHaveBeenCalledWith(1);
  });

  it('deletes a grade only after a ConfirmDialog and offers Undo', async () => {
    const { toast } = renderGrades();
    await ready();

    fireEvent.click(await screen.findByRole('button', { name: 'Delete HW 1' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(endpoints.grades.delete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete HW 1' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(endpoints.grades.delete).toHaveBeenCalledWith(1));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Deleted “HW 1”', 'success', expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) })));
    const undo = toast.mock.calls.find((c) => c[0] === 'Deleted “HW 1”')?.[2].action.onAction as () => void;
    undo();
    await waitFor(() => expect(endpoints.grades.create).toHaveBeenCalledWith(expect.objectContaining({ course_id: 1, title: 'HW 1', points_earned: 48, points_possible: 50 })));
  });
});

describe('FN-04 Grades data integrity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const openAddGradeFor = async (title: string) => {
    renderGrades();
    await ready();
    fireEvent.click(screen.getByRole('button', { name: `Add a grade for ${title}` }));
    return screen.findByRole('dialog', { name: 'Add grade' });
  };
  const numberInput = (dialog: HTMLElement, label: string) => within(dialog).getByRole('spinbutton', { name: new RegExp(label) });

  it('p7_grades_load_does_not_write_weights', async () => {
    vi.mocked(endpoints.enrollment.summary).mockResolvedValueOnce({
      subjects: [
        { name: 'Computer Science', credits: 3 },
        { name: 'OOP', credits: 4 },
      ],
    } as never);
    renderGrades();
    await ready();
    expect(endpoints.grades.createWeight).not.toHaveBeenCalled();
  });

  it('p7_grades_weight_suggestion_needs_explicit_accept', async () => {
    vi.mocked(endpoints.enrollment.summary).mockResolvedValue({
      subjects: [
        { name: 'Computer Science', credits: 3 },
        { name: 'OOP', credits: 4 },
      ],
    } as never);
    renderGrades();
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Weights for Computer Science' }));
    const suggest = await screen.findByRole('button', { name: 'Use suggestion' });
    // Offering the suggestion writes nothing.
    expect(endpoints.grades.createWeight).not.toHaveBeenCalled();
    fireEvent.click(suggest);
    await waitFor(() =>
      expect(endpoints.grades.createWeight).toHaveBeenCalledWith({
        course_id: 1,
        name: 'Computer Science (curriculum credits)',
        weight: 43,
      }),
    );
  });

  afterAll(() => {
    vi.mocked(endpoints.enrollment.summary).mockResolvedValue({ subjects: [] } as never);
  });

  it('p7_grade_blank_points_rejected', async () => {
    const dialog = await openAddGradeFor('Computer Science');
    fireEvent.change(numberInput(dialog, 'Points possible'), { target: { value: '10' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add grade' }));

    expect(endpoints.grades.create).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/blank/i);
  });

  it('p7_grade_save_failure_visible', async () => {
    vi.mocked(endpoints.grades.create).mockRejectedValueOnce(new Error('500'));
    const dialog = await openAddGradeFor('Computer Science');
    fireEvent.change(numberInput(dialog, 'Points earned'), { target: { value: '8' } });
    fireEvent.change(numberInput(dialog, 'Points possible'), { target: { value: '10' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add grade' }));

    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent(/Could not save/));
    // The entry is kept so it can be retried.
    expect(numberInput(dialog, 'Points earned')).toHaveValue(8);
  });

  it('saves a grade to the chosen course', async () => {
    const dialog = await openAddGradeFor('OOP');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Assignment name' }), { target: { value: 'Lab 2' } });
    fireEvent.change(numberInput(dialog, 'Points earned'), { target: { value: '9' } });
    fireEvent.change(numberInput(dialog, 'Points possible'), { target: { value: '10' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add grade' }));
    await waitFor(() => expect(endpoints.grades.create).toHaveBeenCalledWith({ course_id: 2, title: 'Lab 2', points_earned: 9, points_possible: 10, category_id: null }));
  });
});

describe('DS-1 Grades dialogs use the shared Dialog', () => {
  const open = async () => {
    renderGrades();
    await ready();
  };

  it('p7_grades_add_course_modal_contract', async () => {
    await open();
    await expectModalContract(screen.getByRole('button', { name: 'New course' }), 'New course');
  });

  it('p7_grades_add_grade_modal_contract', async () => {
    await open();
    await expectModalContract(screen.getByRole('button', { name: 'Add a grade for Computer Science' }), 'Add grade');
  });

  it('p7_grades_weights_modal_contract', async () => {
    await open();
    await expectModalContract(screen.getByRole('button', { name: 'Weights for Computer Science' }), 'Weighted categories');
  });

  // F-11: the Add grade fields were label text with no association, so screen readers got no name.
  it('p7_h2_add_grade_fields_have_accessible_names', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Add a grade for Computer Science' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add grade' });
    expect(within(dialog).getByRole('textbox', { name: 'Assignment name' })).toBeTruthy();
    expect(within(dialog).getByRole('spinbutton', { name: /Points earned/ })).toBeTruthy();
    expect(within(dialog).getByRole('spinbutton', { name: /Points possible/ })).toBeTruthy();
  });
});
