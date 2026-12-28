import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { GapAnalysis } from '../pages/GapAnalysis';
import { ApiError } from '../data/errors';
import { endpoints } from '../services/api';
import type { GapAnalysisResponse, GapGoalInfo } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      gaps: {
        domains: vi.fn(),
        goal: vi.fn(),
        analyzeGoal: vi.fn(),
        goalHistory: vi.fn(),
      },
    },
  },
}));

const goals: GapGoalInfo[] = [
  { key: 'ctf', title: 'Cybersecurity CTF', description: 'CTF.', domains: ['Web Security'] },
];

const gapNamed = (name: string) => ({
  name,
  level: 'Not Found' as const,
  priority: 'Low' as const,
  skill: 'Skill',
  domain: 'Web Security',
  importance: 1,
  why: 'Why.',
  prerequisites: [],
  blocked: false,
  learn: [],
  practice: [],
  next: null,
  sources: [],
  related_known: [],
  evidence: { strength: 0, exposure: 0, mentions: 0, documents: 0, quiz_errors: 0, retrieval_misses: 0 },
});

// One gap is the "next" item and is shown separately; 24 others are listed.
const gaps = Array.from({ length: 25 }, (_, i) => gapNamed(`G${i}`));

const report = (allGaps: ReturnType<typeof gapNamed>[]): GapAnalysisResponse => ({
  goal: 'Cybersecurity CTF',
  goal_key: 'ctf',
  domain: null,
  summary: { text: 'Summary.', priorities: [], strong_areas: [] },
  strengths: [],
  gaps: allGaps,
  path: [],
  next: allGaps[0],
  coverage: { known: 0, gaps: allGaps.length, total: allGaps.length, percent: 0 },
  domain_breakdown: [],
}) as unknown as GapAnalysisResponse;

const renderPage = () => render(<MemoryRouter><GapAnalysis /></MemoryRouter>);

describe('GapAnalysis page load state (W3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.gaps.domains).mockResolvedValue({ goals } as never);
    vi.mocked(endpoints.kb.gaps.goalHistory).mockResolvedValue([] as never);
  });

  it('p7_gap_analysis_error_has_retry', async () => {
    vi.mocked(endpoints.kb.gaps.goal)
      .mockRejectedValueOnce(new ApiError({ kind: 'http', status: 400, detail: 'Analysis unavailable', message: 'API 400: Analysis unavailable' }))
      .mockRejectedValueOnce(new ApiError({ kind: 'http', status: 400, detail: 'Analysis unavailable', message: 'API 400: Analysis unavailable' }));

    renderPage();

    expect(await screen.findByText('Analysis unavailable')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    // Retry runs the same analysis again.
    await waitFor(() => expect(endpoints.kb.gaps.goal).toHaveBeenCalledTimes(2));
  });

  it('p7_gap_analysis_count_matches_list', async () => {
    vi.mocked(endpoints.kb.gaps.goal).mockResolvedValue(report(gaps) as never);

    renderPage();

    // 24 gaps are listed (the "next" one is excluded): the heading counts what is listed.
    expect(await screen.findByText(/Knowledge gaps \(24\)/)).toBeInTheDocument();
    expect(screen.getByText('Showing the top 20 of 24.')).toBeInTheDocument();
    expect(screen.getByText('G1')).toBeInTheDocument();
    expect(screen.queryByText('G21')).not.toBeInTheDocument();
  });
});
