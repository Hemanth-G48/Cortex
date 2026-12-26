import { endpoints, type TodayOverview } from '../../services/api';
import { useSource } from '../../hooks/useDashboardData';
import { StateLabel } from '../mastery/StateLabel';
import { SectionFrame } from './SectionFrame';

// Callers: pages/Today.tsx (full view). Mastery comes from GET /api/kb/mastery; weak topics come
// from the Today overview's next actions, ranked by the backend's weakness reason. The frontend
// never computes mastery: it shows the backend's score and six-state labels.

export const LearningProgressSection = ({ next }: { next: TodayOverview['morning']['next_actions'] }) => {
  const mastery = useSource(() => Promise.resolve().then(() => endpoints.kb.mastery()));
  const weak = [...next]
    .filter((a) => a.reasons.weakness > 0)
    .sort((a, b) => b.reasons.weakness - a.reasons.weakness)
    .slice(0, 3);
  const hasMastery = mastery.data !== null && mastery.data.topics_total > 0;

  return (
    <SectionFrame
      testId="today-learning"
      title="📈 Learning progress"
      sub="Mastery and weak topics · backend evidence"
      status={mastery.status}
      hasData={mastery.data !== null}
      isEmpty={!hasMastery && weak.length === 0}
      emptyText="No topics tracked yet. Progress appears once study topics and sessions exist."
      onRetry={mastery.reload}
    >
      {hasMastery && (
        <p data-testid="mastery-score" style={{ fontSize: '0.8rem', margin: '0.2rem 0 0.4rem' }}>
          Mastery <strong>{mastery.data?.score_pct}%</strong> across {mastery.data?.topics_total} topic{mastery.data?.topics_total === 1 ? '' : 's'}
          <span style={{ color: 'var(--text-muted)', fontSize: '0.7rem' }}> · from the mastery gate</span>
        </p>
      )}
      {weak.length > 0 && (
        <>
          <div style={{ fontSize: '0.66rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginTop: '0.4rem' }}>Weak topics</div>
          <ul style={{ listStyle: 'none', margin: '0.2rem 0 0', padding: 0 }}>
            {weak.map((a) => (
              <li key={a.topic_id} style={{ padding: '0.35rem 0', borderBottom: '1px solid var(--border)', fontSize: '0.76rem' }}>
                <div>{a.topic_name}</div>
                {a.state && <StateLabel state={a.state} reason={a.reason_text ?? a.reason} />}
              </li>
            ))}
          </ul>
        </>
      )}
    </SectionFrame>
  );
};
