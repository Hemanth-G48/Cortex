import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SubjectWorkspace } from '../pages/SubjectWorkspace';
import { endpoints } from '../services/api';

vi.mock('../components/shared/mastery/MasteryMap', () => ({ MasteryMap: () => null }));
vi.mock('../components/subject/ReviewStrategyCard', () => ({ ReviewStrategyCard: () => null }));

vi.mock('../services/api', () => ({
  endpoints: {
    subjects: {
      get: vi.fn(),
      topics: { list: vi.fn().mockResolvedValue({ items: [] }) },
      timeBudget: vi.fn().mockResolvedValue({ pacing_multiplier: 1 }),
    },
    kb: { adapt: { roadmap: vi.fn() } },
  },
}));

describe('PERF-3 SubjectWorkspace topics filter', () => {
  it('p7_topics_filter_fetches_once', async () => {
    vi.mocked(endpoints.subjects.get).mockResolvedValue({
      id: 7, status: 'confirmed', semester: null, topics_count: 0, curriculum_subject_id: null,
      parsed: { title: 'Algorithms', credits: 3, units: [], grading: null },
    } as never);
    render(
      <MemoryRouter initialEntries={['/subjects/7']}>
        <Routes><Route path="/subjects/:id" element={<SubjectWorkspace />} /></Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('tab', { name: /Topics/ }));
    await waitFor(() => expect(endpoints.subjects.topics.list).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Pending' }));
    await waitFor(() => expect(endpoints.subjects.topics.list).toHaveBeenCalledWith(7, 'pending'));
    await new Promise((r) => setTimeout(r, 50));
    // One click on a filter chip = exactly one more topics request.
    expect(endpoints.subjects.topics.list).toHaveBeenCalledTimes(2);
    // Pacing is per profile, not per filter: one time-budget request however often the filter changes.
    expect(endpoints.subjects.timeBudget).toHaveBeenCalledTimes(1);
  });
});
