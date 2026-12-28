import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { endpoints, type IntelRecommendationItem } from '../../services/api';
import { useRecommendations, errorMessage, readableTitle, routeForRecommendation } from '../../hooks/useIntel';
import { Badge, Button } from '../../design/ui';
import { SectionFrame } from './SectionFrame';

// Callers: pages/Today.tsx (full view). The same list also feeds NextUpCard, Phase10Panel and
// the Overview summary card through useRecommendations (R5, one source).

const pct = (v: number) => `${Math.round(v * 100)}%`;
const DOMAIN_LABEL: Record<string, string> = {
  study: 'Study', revisit: 'Revisit', read: 'Read', practice: 'Practice',
  deadline: 'Deadline', project: 'Project', workload: 'Workload',
};

export const PrioritiesSection = ({ limit = 5 }: { limit?: number }) => {
  const navigate = useNavigate();
  const rec = useRecommendations(limit);
  const [startingId, setStartingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const items = rec.data ?? [];

  // Accept/Start logs the acceptance, then opens the page for the action.
  const start = async (item: IntelRecommendationItem) => {
    setStartingId(item.id);
    setLocalError(null);
    try {
      await endpoints.kb.recommendations.feedback(item.id, 'accept');
      navigate(routeForRecommendation(item));
    } catch (e) {
      setLocalError(`Could not start “${readableTitle(item.title)}”. ${errorMessage(e, 'Try again.')}`);
    } finally {
      setStartingId(null);
    }
  };

  const dismiss = (item: IntelRecommendationItem) => {
    setNotice(null);
    void rec.dismiss(item).then(() => setNotice(`Dismissed “${readableTitle(item.title)}”. It stays hidden until its evidence changes.`));
  };

  const allDismissed = rec.status === 'ok' && items.length === 0 && rec.dismissed.length > 0;
  const error = rec.actionError ?? localError;

  return (
    <SectionFrame
      testId="today-priorities"
      title="Today's priorities"
      sub="Recommended actions, each with the reason it was picked"
      status={rec.status}
      hasData={rec.data !== null}
      isEmpty={items.length === 0}
      emptyText={
        allDismissed
          ? 'All current recommendations are dismissed. Restore one below to see it again.'
          : 'Nothing to prioritise yet: no study, deadline or project evidence to rank.'
      }
      onRetry={rec.reload}
      footer={
        <>
          {error && <p role="alert" className="md-note is-error">{error}</p>}
          {notice && <p role="status" className="md-note">{notice}</p>}
          {rec.dismissed.length > 0 && (
            <div>
              <div className="md-label">Dismissed, hidden until their evidence changes ({rec.dismissed.length})</div>
              <ul className="md-list">
                {rec.dismissed.map((d) => (
                  <li key={d.id} className="md-row">
                    <span className="md-row-main">{readableTitle(d.title)}</span>
                    <Button size="sm" variant="ghost" aria-label={`Restore ${readableTitle(d.title)}`} onClick={() => void rec.restore(d.id)}>
                      Restore
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      }
    >
      <ol className="md-list">
        {items.map((item) => (
          <li key={item.id} data-testid={`rec-${item.id}`} className="md-item">
            <div className="md-item-head">
              <Badge tone="primary" icon={false}>{DOMAIN_LABEL[item.domain] ?? item.domain}</Badge>
              <strong className="md-item-title">{readableTitle(item.title)}</strong>
              <Badge tone="info" icon={false}>Priority {pct(item.priority)}</Badge>
            </div>
            <div className="md-item-line">
              <span className="md-meta">Why: </span>{item.reason_text}
            </div>
            {/* Repeated evidence, estimate and confidence lines collapse by default; the reason stays visible. */}
            <details className="md-more">
              <summary className="md-more-toggle">Evidence and estimate</summary>
              <ul className="md-ul">
                {item.evidence.map((ev) => (
                  <li key={ev.source}>
                    Evidence: {ev.label}
                    {ev.as_of ? ` · as of ${ev.as_of.slice(0, 10)}` : ''}
                    {ev.freshness !== 'fresh' && <span className="md-stale"> ({ev.freshness})</span>}
                  </li>
                ))}
              </ul>
              <div className="md-meta">Expected benefit (estimate): {item.expected_benefit.text}</div>
              <div className="md-item-meta">
                <span>≈ {item.estimated_minutes} min</span>
                {item.deadline && <span>Deadline {item.deadline.slice(0, 10)}</span>}
                <span>Confidence {pct(item.confidence)}</span>
                <span>Expires {item.expires_at.slice(0, 10)}</span>
              </div>
            </details>
            <div className="md-item-actions">
              <Button
                size="sm"
                variant="primary"
                aria-label={`Start ${readableTitle(item.title)}`}
                disabled={startingId === item.id}
                onClick={() => void start(item)}
              >
                {startingId === item.id ? 'Starting…' : 'Accept & start'}
              </Button>
              <Button size="sm" variant="ghost" aria-label={`Dismiss ${readableTitle(item.title)}`} onClick={() => dismiss(item)}>
                Dismiss
              </Button>
            </div>
          </li>
        ))}
      </ol>
    </SectionFrame>
  );
};
