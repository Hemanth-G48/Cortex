import { endpoints, type TodayOverview } from '../../services/api';
import { useKeyedSource } from '../../hooks/useDashboardData';
import { StateLabel } from '../shared/mastery/StateLabel';
import { SectionFrame } from './SectionFrame';

// Callers: pages/Today.tsx (full view). Mastery comes from GET /api/kb/mastery; weak topics come
// from the My Day overview's next actions, ranked by the backend's weakness reason. The frontend
// never computes mastery: it shows the backend's score and six-state labels.

export const LearningProgressSection = ({ next }: { next: TodayOverview['morning']['next_actions'] }) => {
  const mastery = useKeyedSource(['kb', 'mastery'], () => Promise.resolve().then(() => endpoints.kb.mastery()));
  const weak = [...next]
    .filter((a) => a.reasons.weakness > 0)
    .sort((a, b) => b.reasons.weakness - a.reasons.weakness)
    .slice(0, 3);
  const hasMastery = mastery.data !== null && mastery.data.topics_total > 0;

  return (
    <SectionFrame
      testId="today-learning"
      title="Learning progress"
      sub="Mastery and weak topics, from backend evidence"
      status={mastery.status}
      hasData={mastery.data !== null}
      isEmpty={!hasMastery && weak.length === 0}
      emptyText="No topics tracked yet. Progress appears once study topics and sessions exist."
      onRetry={mastery.reload}
    >
      {hasMastery && (
        <p data-testid="mastery-score" className="md-body">
          Mastery <strong className="md-strong">{mastery.data?.score_pct}%</strong> across {mastery.data?.topics_total} topic{mastery.data?.topics_total === 1 ? '' : 's'}
          <span className="md-meta"> · from the mastery gate</span>
        </p>
      )}
      {weak.length > 0 && (
        <>
          <div className="md-label">Weak topics</div>
          <ul className="md-list">
            {weak.map((a) => (
              <li key={a.topic_id} className="md-row">
                <div className="md-row-main">
                  <div>{a.topic_name}</div>
                  {a.state && <StateLabel state={a.state} reason={a.reason_text ?? a.reason} />}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </SectionFrame>
  );
};
