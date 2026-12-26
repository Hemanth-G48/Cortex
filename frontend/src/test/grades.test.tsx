import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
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
        create: vi.fn().mockResolvedValue({}),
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
        create: vi.fn().mockResolvedValue({}),
        createWeight: vi.fn().mockResolvedValue({}),
        deleteWeight: vi.fn().mockResolvedValue({ ok: true }),
      },
    },
  };
});

describe('Grades page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the cumulative GPA and course cards', async () => {
    render(<Grades />);

    await waitFor(() => expect(screen.getByText('3.70')).toBeInTheDocument());

    // Course cards with letters + percentages
    expect(screen.getAllByText('Computer Science').length).toBeGreaterThan(0);
    expect(screen.getByText('A')).toBeInTheDocument();
    expect(screen.getByText('A-')).toBeInTheDocument();
    expect(screen.getByText(/93% · 3 credits/)).toBeInTheDocument();
    // Ungraded course shows a placeholder
    expect(screen.getAllByText('Algorithms').length).toBeGreaterThan(0);
    expect(screen.getByText(/No grades yet/)).toBeInTheDocument();
  });

  it('shows the grade predictor result', async () => {
    render(<Grades />);
    await waitFor(() => expect(screen.getByText('101.7%')).toBeInTheDocument());
    expect(screen.getByText('Not achievable — aim higher now!')).toBeInTheDocument();
  });

  it('opens the Add Course modal and submits', async () => {
    render(<Grades />);
    await waitFor(() => expect(screen.getByText('3.70')).toBeInTheDocument());

    fireEvent.click(screen.getByText('＋ Add Course'));
    expect(screen.getByText('Add Course', { selector: 'h2' })).toBeInTheDocument();

    const nameInput = screen.getByPlaceholderText('e.g. AP Biology');
    fireEvent.change(nameInput, { target: { value: 'Chemistry' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Course' }));

    await waitFor(() => {
      expect(screen.queryByText('Add Course', { selector: 'h2' })).not.toBeInTheDocument();
    });
  });

  it('opens the weights modal', async () => {
    render(<Grades />);
    await waitFor(() => expect(screen.getByText('3.70')).toBeInTheDocument());

    const weightButtons = screen.getAllByText('⚖ Weights');
    fireEvent.click(weightButtons[0]);

    expect(screen.getByText('Weighted Categories')).toBeInTheDocument();
    expect(screen.getByText(/no weighted categories/i)).toBeInTheDocument();
  });
});

describe('FN-04 Grades data integrity', () => {
  const openAddGradeFor = async (courseIndex: number) => {
    render(<Grades />);
    await waitFor(() => expect(screen.getByText('3.70')).toBeInTheDocument());
    fireEvent.click(screen.getAllByRole('button', { name: '＋ Grade' })[courseIndex]);
    return screen.getByText('Add Grade', { selector: 'h2' }).closest('.modal') as HTMLElement;
  };
  const numberInput = (modal: HTMLElement, label: string) =>
    within(modal).getByText(label).closest('div')!.querySelector('input') as HTMLInputElement;

  it('p7_grades_load_does_not_write_weights', async () => {
    vi.mocked(endpoints.enrollment.summary).mockResolvedValueOnce({
      subjects: [
        { name: 'Computer Science', credits: 3 },
        { name: 'OOP', credits: 4 },
      ],
    } as never);
    render(<Grades />);
    await waitFor(() => expect(screen.getByText('3.70')).toBeInTheDocument());
    expect(endpoints.grades.createWeight).not.toHaveBeenCalled();
  });

  it('p7_grades_weight_suggestion_needs_explicit_accept', async () => {
    vi.mocked(endpoints.enrollment.summary).mockResolvedValue({
      subjects: [
        { name: 'Computer Science', credits: 3 },
        { name: 'OOP', credits: 4 },
      ],
    } as never);
    render(<Grades />);
    await waitFor(() => expect(screen.getByText('3.70')).toBeInTheDocument());
    fireEvent.click(screen.getAllByRole('button', { name: '⚖ Weights' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Use suggestion' }));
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
    const modal = await openAddGradeFor(0);
    fireEvent.change(numberInput(modal, 'Points possible'), { target: { value: '10' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Add Grade' }));

    expect(endpoints.grades.create).not.toHaveBeenCalled();
    expect(within(modal).getByRole('alert')).toHaveTextContent(/blank/i);
  });

  it('p7_grade_save_failure_visible', async () => {
    vi.mocked(endpoints.grades.create).mockRejectedValueOnce(new Error('500'));
    const modal = await openAddGradeFor(0);
    fireEvent.change(numberInput(modal, 'Points earned'), { target: { value: '8' } });
    fireEvent.change(numberInput(modal, 'Points possible'), { target: { value: '10' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Add Grade' }));

    await waitFor(() => expect(within(modal).getByRole('alert')).toHaveTextContent(/Could not save/));
  });
});

describe('DS-1 Grades dialogs use the shared Modal', () => {
  const open = async () => {
    render(<Grades />);
    await waitFor(() => expect(screen.getByText('3.70')).toBeInTheDocument());
  };

  it('p7_grades_add_course_modal_contract', async () => {
    await open();
    await expectModalContract(screen.getByRole('button', { name: '＋ Add Course' }), 'Add Course');
  });

  it('p7_grades_add_grade_modal_contract', async () => {
    await open();
    await expectModalContract(screen.getAllByRole('button', { name: '＋ Grade' })[0], 'Add Grade');
  });

  it('p7_grades_weights_modal_contract', async () => {
    await open();
    await expectModalContract(screen.getAllByRole('button', { name: '⚖ Weights' })[0], 'Weighted Categories');
  });

  // F-11: the Add Grade fields were label text with no association, so screen readers got no name.
  it('p7_h2_add_grade_fields_have_accessible_names', async () => {
    await open();
    fireEvent.click(screen.getAllByRole('button', { name: '＋ Grade' })[0]);
    const modal = screen.getByText('Add Grade', { selector: 'h2' }).closest('.modal') as HTMLElement;
    expect(within(modal).getByRole('textbox', { name: 'Assignment name' })).toBeTruthy();
    expect(within(modal).getByRole('spinbutton', { name: 'Points earned' })).toBeTruthy();
    expect(within(modal).getByRole('spinbutton', { name: 'Points possible' })).toBeTruthy();
  });
});
