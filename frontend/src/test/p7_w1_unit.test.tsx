import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useNavigate } from 'react-router-dom';
import { Unit } from '../pages/Unit';
import { endpoints } from '../services/api';

function GoToUnit8() {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate('/units/8')}>Go to unit 8</button>;
}

vi.mock('../services/api', () => ({
  endpoints: {
    kb: { stats: vi.fn().mockResolvedValue({ document_count: 1 }) },
    login: vi.fn().mockResolvedValue({
      user: { id: 1, name: 'Alex', current_level: 1, total_xp: 0, current_streak: 0, avatar: null, avatar_class: null, created_at: '2026-01-01', current_weight: null, initial_weight: null, target_weight: null, membership_status: null, next_payment_date: null },
    }),
    curriculum: {
      subject: vi.fn().mockResolvedValue({
        id: 1, program_id: 10, name: 'Data Structures', code: 'CS201', semester: 2, credits: 4, description: null, is_active: true, unit_count: 1, created_at: null,
      }),
      units: vi.fn().mockResolvedValue([
        { id: 7, subject_id: 1, unit_number: 1, name: 'Arrays', description: 'Memory layout and indexing', is_active: true, created_at: null },
      ]),
      unit: vi.fn().mockResolvedValue({ id: 7, subject_id: 1, unit_number: 1, name: 'Arrays', description: 'Memory layout and indexing', is_active: true, created_at: null }),
    },
    courses: {
      list: vi.fn().mockResolvedValue([
        { id: 1, title: 'Data Structures', image_url: null, current_assignment: 0, total_assignments: 0, next_exam: null, total_exams: 0, status: 'In progress', user_id: 1, credits: 3, curriculum_subject_id: null },
      ]),
      update: vi.fn().mockResolvedValue({ id: 1 }),
    },
    materials: {
      list: vi.fn().mockResolvedValue({
        items: [
          { id: 50, unit_id: 7, title: 'lecture-1.pdf', description: null, file_type: 'pdf', file_url: '/uploads/x.pdf', file_size: 2048, original_file_name: 'lecture-1.pdf', view_count: 3, download_count: 1, is_active: true, extracted_text: null, created_at: '2026-01-01' },
        ],
        total: 1,
        page: 1,
        page_size: 20,
      }),
      upload: vi.fn().mockResolvedValue({ id: 51 }),
      downloadUrl: vi.fn((id: number) => `/api/materials/${id}/download`),
    },
    quizzes: {
      generate: vi.fn().mockResolvedValue({
        id: 9,
        unit_id: 7,
        difficulty: 'medium',
        questions: [
          { question: 'What is 2+2?', options: ['3', '4', '5', '6'], correct_index: 1, explanation: 'Basic addition.' },
          { question: 'Capital of France?', options: ['Berlin', 'Madrid', 'Paris', 'Rome'], correct_index: 2, explanation: 'Geography.' },
        ],
        created_at: null,
      }),
      attempt: vi.fn().mockResolvedValue({
        score: 2,
        total: 2,
        percentage: 100,
        results: [
          { question_index: 0, selected: 1, correct: true, correct_index: 1, explanation: 'Basic addition.' },
          { question_index: 1, selected: 2, correct: true, correct_index: 2, explanation: 'Geography.' },
        ],
        xp_awarded: 25,
      }),
      history: vi.fn().mockResolvedValue([]),
    },
    summaries: {
      generate: vi.fn().mockResolvedValue({ summary: { content: 'Unit summary.', key_points: ['KP'] }, cached: true }),
    },
  },
}));

describe('FN-33 Unit state per topic', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('p7_unit_state_resets_on_topic_change', async () => {
    vi.mocked(endpoints.curriculum.unit).mockImplementation(async (id: number) =>
      ({ id, subject_id: 1, unit_number: id === 7 ? 1 : 2, name: id === 7 ? 'Arrays' : 'Linked Lists', description: null, is_active: true, created_at: null }) as never,
    );
    vi.mocked(endpoints.summaries.generate).mockResolvedValue({
      summary: { content: 'Arrays are contiguous blocks.', key_points: [] },
      cached: false,
    } as never);
    render(
      <MemoryRouter initialEntries={['/units/7']}>
        <GoToUnit8 />
        <Routes>
          <Route path="/units/:id" element={<Unit />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /Generate Summary/ }));
    expect(await screen.findByText('Arrays are contiguous blocks.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Go to unit 8' }));
    await waitFor(() => expect(endpoints.curriculum.unit).toHaveBeenCalledWith(8));
    await screen.findByRole('button', { name: /Generate Summary/ });
    // The summary belonged to the previous topic and must not carry over.
    expect(screen.queryByText('Arrays are contiguous blocks.')).not.toBeInTheDocument();
  });
});
