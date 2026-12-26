import { Link } from 'react-router-dom';
import type { IntelRecommendationItem, IntelRiskList } from '../../services/api';
import type { Source } from '../../hooks/useDashboardData';
import { SectionFrame } from '../today/SectionFrame';

// Callers: pages/Dashboard.tsx (one compact card, decision 13). Reads the Source objects that
// useDashboardData already holds (recommendations top 3, risk), so it adds no fetch of its own.

interface IntelSummaryCardProps {
  recommendations: Source<IntelRecommendationItem[]>;
  risk: Source<IntelRiskList>;
}

export const IntelSummaryCard = ({ recommendations, risk }: IntelSummaryCardProps) => {
  const top = (recommendations.data ?? []).slice(0, 3);
  const riskCount = risk.data?.total ?? risk.data?.items.length ?? 0;
  const status = recommendations.status === 'error' || risk.status === 'error'
    ? 'error'
    : recommendations.status === 'loading' || risk.status === 'loading' ? 'loading' : 'ok';
  const hasData = recommendations.data !== null || risk.data !== null;

  return (
    <SectionFrame
      testId="dashboard-intel"
      title="🎯 Priorities and risk"
      sub="Top three actions · academic risk count"
      status={status}
      hasData={hasData}
      isEmpty={top.length === 0 && riskCount === 0}
      emptyText="Nothing to prioritise or flag yet."
      onRetry={() => { recommendations.reload(); risk.reload(); }}
      retryLabel="Retry priorities and risk"
      footer={
        <Link to="/today" style={{ fontSize: '0.74rem', color: 'var(--accent)', display: 'inline-block', marginTop: '0.5rem' }}>
          Open Today for actions and risk details →
        </Link>
      }
    >
      <p data-testid="dashboard-risk-count" style={{ fontSize: '0.76rem', margin: '0.2rem 0 0.4rem' }}>
        Academic risk flagged: <strong>{riskCount}</strong>
      </p>
      <ol style={{ margin: 0, paddingLeft: '1.1rem', fontSize: '0.76rem' }}>
        {top.map((item) => (
          <li key={item.id} style={{ marginBottom: '0.25rem' }}>
            <strong>{item.title}</strong> <span style={{ color: 'var(--text-secondary)' }}>· {item.reason_text}</span>
          </li>
        ))}
      </ol>
    </SectionFrame>
  );
};
