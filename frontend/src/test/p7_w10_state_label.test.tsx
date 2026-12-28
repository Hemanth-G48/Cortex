import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { StateLabel } from '../components/shared/mastery/StateLabel';
import { MasteryMap } from '../components/shared/mastery/MasteryMap';
import { Today } from '../pages/Today';
import { endpoints } from '../services/api';

// P6-INT-2: the six-state label with its reason string, on Today and the subject mastery map.
vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      today: { overview: vi.fn() },
      mastery: { overview: vi.fn(), setKnowledgeType: vi.fn(), clearOverride: vi.fn(), override: vi.fn() },
      sessions: { start: vi.fn(), complete: vi.fn(), pomodoro: vi.fn() },
    },
    characters: { get: vi.fn().mockResolvedValue({ level: 1, xp: 0 }) },
    leaderboard: { list: vi.fn().mockResolvedValue(null) },
  },
  dayApi: { plan: vi.fn(), review: vi.fn(), reviews: vi.fn().mockResolvedValue([]), updateReview: vi.fn() },
  dailyScheduleApi: { toggle: vi.fn() },
}));

const REASON = '2 observed results on 2 days from 2 items; confidence 0.40: developing.';

describe('StateLabel (P6-INT-2)', () => {
  it('p6_ui_state_label_shows_reason: shows the label and its reason sentence', () => {
    render(<StateLabel state="developing" reason={REASON} />);
    expect(screen.getByText('Developing')).toBeInTheDocument();
    expect(screen.getByText(REASON)).toBeInTheDocument();
  });

  it('renders nothing for a missing or unknown state (older backend)', () => {
    const { container, rerender } = render(<StateLabel state={undefined} reason={REASON} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<StateLabel state="made_up_state" reason={REASON} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('State labels on Today and the subject mastery map (P6-INT-2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('p7_state_label_shows_reason: a Today next action shows its state and reason', async () => {
    vi.mocked(endpoints.kb.today.overview).mockResolvedValue({
      date: '2026-12-25', day_name: 'Friday',
      morning: {
        reviews_due: [], schedule: [], deadlines: [], captured_documents: [],
        next_actions: [{
          topic_id: 7, topic_name: 'Derivatives', subject_id: 1, score: 0.6, ready: true, blocked_by: [],
          session_length_mins: 25, reasons: {}, state: 'learning', confidence: 0.5, reason: REASON,
        }],
      },
      evening: { focus_minutes: 0, pomodoros: [], journal: [], daily: {} as never },
      review: null, carry_over: null, captured_today_count: 0,
    } as never);
    render(<MemoryRouter><Today /></MemoryRouter>);
    expect(await screen.findByText('Learning')).toBeInTheDocument();
    expect(screen.getByText(REASON)).toBeInTheDocument();
  });

  it('shows reason_text over reason on a Today next action', async () => {
    vi.mocked(endpoints.kb.today.overview).mockResolvedValue({
      date: '2026-12-25', day_name: 'Friday',
      morning: {
        reviews_due: [], schedule: [], deadlines: [], captured_documents: [],
        next_actions: [{
          topic_id: 7, topic_name: 'Derivatives', subject_id: 1, score: 0.6, ready: true, blocked_by: [],
          session_length_mins: 25, reasons: {}, state: 'learning', confidence: 0.5, reason: REASON,
          reason_text: 'Learning at confidence 0.50, below 0.90: practise to confirm it.',
        }],
      },
      evening: { focus_minutes: 0, pomodoros: [], journal: [], daily: {} as never },
      review: null, carry_over: null, captured_today_count: 0,
    } as never);
    render(<MemoryRouter><Today /></MemoryRouter>);
    expect(await screen.findByText('Learning at confidence 0.50, below 0.90: practise to confirm it.')).toBeInTheDocument();
    expect(screen.queryByText(REASON)).not.toBeInTheDocument();
  });

  it('p7_state_label_shows_reason_in_subject_mastery_map: each objective shows its state and reason', async () => {
    vi.mocked(endpoints.kb.mastery.overview).mockResolvedValue({
      items: [{
        topic_id: 3, topic_name: 'Integrals', subject_id: 9, knowledge_type: 'concept', stage: 'practice',
        next_action: 'practice', mastery_score: 0.5, evidence_count: 2,
        gate: { threshold: 0.8, cleared: false, missing: [], reason: 'legacy gate sentence' },
        override: null, state: 'insufficient_evidence', confidence: 0.2, state_reason: 'Only one day of results.',
      }],
    } as never);
    render(<MasteryMap subjectId={9} />);
    await waitFor(() => expect(screen.getByText('Integrals')).toBeInTheDocument());
    expect(screen.getByText('Insufficient evidence')).toBeInTheDocument();
    expect(screen.getByText('Only one day of results.')).toBeInTheDocument();
  });
});
