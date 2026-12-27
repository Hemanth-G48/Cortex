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
      title="Priorities and risk"
      sub="Top three actions and the academic risk count"
      status={status}
      hasData={hasData}
      isEmpty={top.length === 0 && riskCount === 0}
      emptyText="Nothing to prioritise or flag yet."
      onRetry={() => { recommendations.reload(); risk.reload(); }}
      retryLabel="Retry priorities and risk"
      footer={
        <p className="md-note">
          <Link className="md-link" to="/today">Open My Day for actions and risk details →</Link>
        </p>
      }
    >
      <p data-testid="dashboard-risk-count" className="md-body">
        Academic risk flagged: <strong className="md-strong">{riskCount}</strong>
      </p>
      <ol className="md-ul">
        {top.map((item) => (
          <li key={item.id}>
            <strong className="md-strong">{item.title}</strong> <span className="md-meta">· {item.reason_text}</span>
          </li>
        ))}
      </ol>
    </SectionFrame>
  );
};
