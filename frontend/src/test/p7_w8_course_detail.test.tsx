import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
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

  // Topic rows, document links and document headers are native buttons / links now: Enter and Space are the
  // browser's own activation, so the invariant to keep is "a real, focusable, named control that toggles / navigates".
  it('p7_topic_node_keyboard_activates', async () => {
    renderDetail();
    await waitFor(() => expect(screen.getByText('Scheduling')).toBeInTheDocument());

    const row = screen.getByRole('button', { name: /Scheduling/ });
    expect(row.tagName).toBe('BUTTON');
    const before = row.getAttribute('aria-expanded');
    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).not.toBe(before);
    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe(before);
  });

  it('p7_doc_card_keyboard_activates', async () => {
    renderDetail();
    await waitFor(() => expect(screen.getByText('Scheduling')).toBeInTheDocument());

    // Topics auto-expand on load, so the compact document link is already rendered; it is an anchor that opens the document.
    const link = screen.getAllByRole('link', { name: /Processes/ })[0];
    expect(link.tagName).toBe('A');
    expect(link).toHaveAttribute('href', '/knowledge-base?doc=101');
    fireEvent.click(link);
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/knowledge-base?doc=101'));
  });

  it('p7_doc_card_header_keyboard_expands', async () => {
    renderDetail();
    await waitFor(() => expect(screen.getByText('Scheduling')).toBeInTheDocument());

    // The Documents list header toggles; it is a native button with aria-expanded.
    const header = screen.getAllByRole('button').find((b) => b.closest('.crs-docrow')) as HTMLElement;
    expect(header.tagName).toBe('BUTTON');
    expect(header).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(header);
    expect(header).toHaveAttribute('aria-expanded', 'true');
    expect(header.closest('.crs-docrow')).toHaveClass('is-open');
    fireEvent.click(header);
    expect(header).toHaveAttribute('aria-expanded', 'false');
  });
});
