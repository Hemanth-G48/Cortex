import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { CourseDetail } from '../pages/CourseDetail';
import { endpoints } from '../services/api';
import type { CourseContentResponse } from '../services/api';

vi.mock('../components/kb/KnowledgeGraphCanvas', () => ({
  KnowledgeGraphCanvas: () => <div data-testid="subject-graph">graph</div>,
}));

vi.mock('../components/NotificationsBell', () => ({
  NotificationsBell: () => null,
}));

vi.mock('../services/api', () => ({
  endpoints: {
    courses: {
      content: vi.fn(),
      gaps: vi.fn(),
      analyzeGaps: vi.fn(),
      resync: vi.fn(),
      gapHistory: vi.fn(),
    },
  },
}));

const doc = {
  id: 101,
  title: 'Processes',
  doc_type: 'md',
  path_rel: 'os/processes.md',
  char_count: 500,
  outline: null,
  tags: [],
  wikilinks: [],
  quality_score: null,
  reading_time_seconds: null,
  author: null,
  created_at: null,
  updated_at: null,
};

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
    kb_document_count: 1,
    description: null,
    color: '#8b5cf6',
  },
  second_brain: {
    document_count: 1,
    documents: [doc],
    topics: [{ id: 't0', name: 'Scheduling', level: 1, documents: [doc], children: [] }],
    unorganized_documents: [],
    concepts: [],
    graph: { nodes: [], edges: [], truncated: false, total_nodes: 0, total_edges: 0 },
  },
  classroom: { linked: false, google_id: null, course_url: null, assignments: [], total_assignments: 0 },
} as unknown as CourseContentResponse;

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location">{loc.pathname + loc.search}</div>;
}

const renderDetail = () =>
  render(
    <MemoryRouter initialEntries={['/courses/1']}>
      <Routes>
        <Route path="/courses/:id" element={<CourseDetail />} />
        <Route path="*" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );

describe('W8 accessibility: keyboard activation of clickable cards and topics', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.courses.content).mockResolvedValue(content);
  });

  it('p7_topic_node_keyboard_activates', async () => {
    renderDetail();
    await waitFor(() => expect(screen.getByText('Scheduling')).toBeInTheDocument());

    const row = screen.getByText('Scheduling').closest('.course-topic-row') as HTMLElement;
    expect(row).toHaveAttribute('role', 'button');
    expect(row).toHaveAttribute('tabindex', '0');

    const before = row.getAttribute('aria-expanded');
    fireEvent.keyDown(row, { key: 'Enter' });
    expect(row.getAttribute('aria-expanded')).not.toBe(before);
    fireEvent.keyDown(row, { key: ' ' });
    expect(row.getAttribute('aria-expanded')).toBe(before);
  });

  it('p7_doc_card_keyboard_activates', async () => {
    renderDetail();
    await waitFor(() => expect(screen.getByText('Scheduling')).toBeInTheDocument());

    // Topics auto-expand on load, so the compact card is already rendered.
    // Compact card inside the topic: Enter opens the document, as a click does.
    const miniCard = document.querySelector('.course-doc-mini') as HTMLElement;
    expect(miniCard).toHaveAttribute('role', 'button');
    fireEvent.keyDown(miniCard, { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/knowledge-base?doc=101'));
  });

  it('p7_doc_card_header_keyboard_expands', async () => {
    renderDetail();
    await waitFor(() => expect(screen.getByText('Scheduling')).toBeInTheDocument());

    // The Documents section card header toggles on Enter and Space.
    const header = document.querySelector('.document-card-header') as HTMLElement;
    expect(header).toHaveAttribute('role', 'button');
    expect(header).toHaveAttribute('tabindex', '0');
    const card = header.closest('.document-card') as HTMLElement;
    fireEvent.keyDown(header, { key: 'Enter' });
    expect(card).toHaveClass('document-card-expanded');
    fireEvent.keyDown(header, { key: ' ' });
    expect(card).not.toHaveClass('document-card-expanded');
  });
});
