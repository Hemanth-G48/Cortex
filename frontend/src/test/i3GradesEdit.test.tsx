import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Grades } from '../pages/Grades';
import { endpoints } from '../services/api';
import { renderE3 } from './e3Harness';

vi.mock('../services/api', () => ({
  endpoints: {
    kb: { mastery: vi.fn().mockResolvedValue(null) },
    enrollment: { summary: vi.fn().mockResolvedValue({ subjects: [] }) },
    courses: { list: vi.fn(), create: vi.fn(), update: vi.fn() },
    grades: {
      list: vi.fn(),
      gpa: vi.fn(),
      weights: vi.fn().mockResolvedValue([]),
      neededOnFinal: vi.fn().mockResolvedValue({ needed_pct: 101.7 }),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      createWeight: vi.fn(),
      deleteWeight: vi.fn(),
    },
  },
}));

const grades = [
  { id: 1, course_id: 1, assignment_id: null, title: 'HW 1', points_earned: 48, points_possible: 50, category_id: null, date: null },
  { id: 2, course_id: 1, assignment_id: 12, title: 'Midterm', points_earned: 138, points_possible: 150, category_id: null, date: '2026-12-01' },
];

const renderGrades = () => renderE3(<Grades />, { hub: 'courses', tab: 'grades' });
const ready = () => screen.findByText('3.70');

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(endpoints.grades.list).mockResolvedValue(grades as never);
  vi.mocked(endpoints.grades.gpa).mockResolvedValue({
    gpa: 3.7,
    courses: [
      { course_id: 1, title: 'Computer Science', credits: 3, percentage: 93.0, letter_grade: 'A', gpa: 4.0 },
      { course_id: 2, title: 'OOP', credits: 4, percentage: 90.0, letter_grade: 'A-', gpa: 3.7 },
    ],
  } as never);
  vi.mocked(endpoints.courses.list).mockResolvedValue([
    { id: 1, title: 'Computer Science', status: 'In progress', credits: 3, user_id: 1 },
    { id: 2, title: 'OOP', status: 'In progress', credits: 4, user_id: 1 },
  ] as never);
});

describe('FE-I3 F-03 grade edit', () => {
  it('edits a grade from its row: pre-filled dialog, PUT with every field preserved, toast and refetch', async () => {
    vi.mocked(endpoints.grades.update).mockResolvedValue({ ...grades[1], title: 'Midterm revised' } as never);
    const { toast } = renderGrades();
    await ready();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Midterm' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit grade' });
    expect(within(dialog).getByLabelText(/Course/)).toHaveValue('1');
    expect(within(dialog).getByLabelText('Assignment name')).toHaveValue('Midterm');
    expect(within(dialog).getByRole('spinbutton', { name: /Points earned/ })).toHaveValue(138);
    expect(within(dialog).getByRole('spinbutton', { name: /Points possible/ })).toHaveValue(150);

    fireEvent.change(within(dialog).getByLabelText('Assignment name'), { target: { value: 'Midterm revised' } });
    fireEvent.change(within(dialog).getByRole('spinbutton', { name: /Points earned/ }), { target: { value: '140' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(endpoints.grades.update).toHaveBeenCalledTimes(1));
    expect(endpoints.grades.update).toHaveBeenCalledWith(2, {
      course_id: 1,
      assignment_id: 12,
      title: 'Midterm revised',
      points_earned: 140,
      points_possible: 150,
      category_id: null,
      date: '2026-12-01',
    });
    expect(endpoints.grades.create).not.toHaveBeenCalled();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Updated “Midterm revised”', 'success', undefined));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(endpoints.grades.list).toHaveBeenCalledTimes(2));
  });

  it('keeps the validation on edit: blank points never reach the server', async () => {
    renderGrades();
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Edit HW 1' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit grade' });
    fireEvent.change(within(dialog).getByRole('spinbutton', { name: /Points earned/ }), { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(endpoints.grades.update).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/blank/i);
  });

  it('still creates through the Add grade dialog with the original copy', async () => {
    vi.mocked(endpoints.grades.create).mockResolvedValue({ id: 9, title: 'Lab 2' } as never);
    renderGrades();
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Add a grade for OOP' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add grade' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Assignment name' }), { target: { value: 'Lab 2' } });
    fireEvent.change(within(dialog).getByRole('spinbutton', { name: /Points earned/ }), { target: { value: '9' } });
    fireEvent.change(within(dialog).getByRole('spinbutton', { name: /Points possible/ }), { target: { value: '10' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add grade' }));
    await waitFor(() => expect(endpoints.grades.create).toHaveBeenCalledWith({ course_id: 2, title: 'Lab 2', points_earned: 9, points_possible: 10, category_id: null }));
    expect(endpoints.grades.update).not.toHaveBeenCalled();
  });
});
