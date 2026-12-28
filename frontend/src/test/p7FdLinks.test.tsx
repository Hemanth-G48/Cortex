import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { StudyPlans } from '../pages/StudyPlans';
import { Unit } from '../pages/Unit';
import { CourseDetail } from '../pages/CourseDetail';
import { endpoints } from '../services/api';
import type { CourseContentResponse } from '../services/api';

vi.mock('../components/shared/KnowledgeGraphCanvas', () => ({
  KnowledgeGraphCanvas: () => <div data-testid="subject-graph">graph</div>,
}));

vi.mock('../components/NotificationsBell', () => ({
  NotificationsBell: () => null,
}));

vi.mock('../services/api', () => ({
  endpoints: {
    studyPlans: { list: vi.fn().mockResolvedValue([]) },
    kb: { focus: { board: vi.fn().mockResolvedValue({ recommendations: [] }) } },
    ai: { health: vi.fn().mockResolvedValue({ available: false, model: null }) },
    curriculum: {
      unit: vi.fn().mockResolvedValue({ id: 7, subject_id: 1, unit_number: 1, name: 'Arrays', description: null, is_active: true, created_at: null }),
      subject: vi.fn().mockResolvedValue({ id: 1, name: 'Data Structures', code: 'CS201' }),
    },
    materials: { list: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, page_size: 20 }) },
    quizzes: { history: vi.fn().mockResolvedValue([]) },
    courses: {
      list: vi.fn().mockResolvedValue([]),
      content: vi.fn(),
      gaps: vi.fn(),
      analyzeGaps: vi.fn(),
      resync: vi.fn(),
      gapHistory: vi.fn(),
    },
  },
}));

const content = {
  course: {
    id: 1,
    title: 'Operating Systems',
    image_url: null,
    current_assignment: 0,
    total_assignments: 0,
    next_exam: null,
    total_exams: 0,
    status: 'In progress',
    user_id: 1,
    credits: 3,
    source_type: 'kb_tag',
    kb_tag_id: 42,
    kb_document_count: 0,
    description: null,
    color: '#8b5cf6',
    curriculum_subject_id: 5,
  },
  second_brain: {
    document_count: 0,
    documents: [],
    topics: [],
    unorganized_documents: [],
    concepts: [],
    graph: { nodes: [], edges: [], truncated: false, total_nodes: 0, total_edges: 0 },
  },
  classroom: { linked: false, google_id: null, course_url: null, assignments: [], total_assignments: 0 },
} as unknown as CourseContentResponse;

describe('p7 NAV-4 cross-links (Fd)', () => {
  beforeEach(() => {
    vi.mocked(endpoints.courses.content).mockResolvedValue(content);
  });

  it('p7_study_plan_links_calendar_and_tasks', async () => {
    render(
      <MemoryRouter>
        <StudyPlans />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('link', { name: /Calendar/ })).toHaveAttribute('href', '/calendar');
    expect(screen.getByRole('link', { name: /Tasks/ })).toHaveAttribute('href', '/tasks');
  });

  it('p7_unit_links_practice_and_notes', async () => {
    render(
      <MemoryRouter initialEntries={['/units/7']}>
        <Unit />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('link', { name: 'Practice' })).toHaveAttribute('href', '/practice');
    expect(screen.getByRole('link', { name: 'Notes' })).toHaveAttribute('href', '/knowledge-base');
    expect(screen.getByRole('link', { name: 'Tutor' })).toHaveAttribute('href', '/tutor');
  });

  it('p7_course_links_subjects_and_practice', async () => {
    render(
      <MemoryRouter initialEntries={['/courses/1']}>
        <Routes>
          <Route path="/courses/:id" element={<CourseDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('link', { name: 'Open subject' })).toHaveAttribute('href', '/subjects/5');
    expect(screen.getByRole('link', { name: 'Practice' })).toHaveAttribute('href', '/practice');
    expect(screen.getByRole('link', { name: 'Study plans' })).toHaveAttribute('href', '/study-plans');
    expect(screen.getByRole('link', { name: 'Exams' })).toHaveAttribute('href', '/exams');
  });
});
