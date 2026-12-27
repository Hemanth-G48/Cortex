import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { endpoints, type IntelRecommendationItem } from '../../services/api';
import { useRecommendations, errorMessage, readableTitle, routeForRecommendation } from '../../hooks/useIntel';
import { SectionFrame } from './SectionFrame';

// Callers: pages/Today.tsx (full view). The same list also feeds NextUpCard, Phase10Panel and
// the Dashboard summary card through useRecommendations (R5, one source).

const pct = (v: number) => `${Math.round(v * 100)}%`;
const DOMAIN_LABEL: Record<string, string> = {
  study: 'Study', revisit: 'Revisit', read: 'Read', practice: 'Practice',
  deadline: 'Deadline', project: 'Project', workload: 'Workload',
};

const cardStyle = { border: '1px solid var(--border)', borderRadius: 10, padding: '0.6rem 0.75rem', marginTop: '0.5rem' };
const metaStyle = { fontSize: '0.7rem', color: 'var(--text-secondary)', display: 'flex', gap: '0.6rem', flexWrap: 'wrap' as const, marginTop: '0.35rem' };
const chip = { fontSize: '0.6rem', fontWeight: 700, textTransform: 'uppercase' as const, letterSpacing: '0.04em', padding: '0.1rem 0.45rem', borderRadius: 999 };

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
      title="🎯 Today's priorities"
      sub="Recommended actions · each shows why"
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
          {error && <p role="alert" style={{ fontSize: '0.74rem', color: 'var(--danger)', margin: '0.4rem 0' }}>{error}</p>}
          {notice && <p role="status" style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', margin: '0.4rem 0' }}>{notice}</p>}
          {rec.dismissed.length > 0 && (
            <div style={{ marginTop: '0.6rem' }}>
              <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                Dismissed, hidden until their evidence changes ({rec.dismissed.length})
              </div>
              {rec.dismissed.map((d) => (
                <div key={d.id} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.75rem', padding: '0.25rem 0' }}>
                  <span style={{ flex: 1 }}>{readableTitle(d.title)}</span>
                  <button type="button" className="btn btn-sm btn-ghost" aria-label={`Restore ${readableTitle(d.title)}`} onClick={() => void rec.restore(d.id)}>
                    Restore
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      }
    >
      <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {items.map((item) => (
          <li key={item.id} data-testid={`rec-${item.id}`} style={cardStyle}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
              <span style={{ ...chip, background: 'var(--accent-muted)', color: 'var(--accent-text)' }}>{DOMAIN_LABEL[item.domain] ?? item.domain}</span>
              <strong style={{ fontSize: '0.8rem', flex: 1 }}>{readableTitle(item.title)}</strong>
              <span style={{ ...chip, background: 'var(--info-muted)', color: 'var(--info)' }}>Priority {pct(item.priority)}</span>
            </div>
            <div style={{ fontSize: '0.75rem', marginTop: '0.3rem' }}>
              <span style={{ color: 'var(--text-muted)' }}>Why: </span>{item.reason_text}
            </div>
            <ul style={{ listStyle: 'none', margin: '0.3rem 0 0', padding: 0, fontSize: '0.7rem', color: 'var(--text-secondary)' }}>
              {item.evidence.map((ev) => (
                <li key={ev.source}>
                  Evidence: {ev.label}
                  {ev.as_of ? ` · as of ${ev.as_of.slice(0, 10)}` : ''}
                  {ev.freshness !== 'fresh' && <span style={{ marginLeft: 6, color: 'var(--warning)' }}>({ev.freshness})</span>}
                </li>
              ))}
            </ul>
            <div style={{ fontSize: '0.7rem', marginTop: '0.3rem' }}>
              Expected benefit (estimate): {item.expected_benefit.text}
            </div>
            <div style={metaStyle}>
              <span>≈ {item.estimated_minutes} min</span>
              {item.deadline && <span>Deadline {item.deadline.slice(0, 10)}</span>}
              <span>Confidence {pct(item.confidence)}</span>
              <span>Expires {item.expires_at.slice(0, 10)}</span>
            </div>
            <div style={{ display: 'flex', gap: '0.4rem', marginTop: '0.5rem' }}>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                aria-label={`Start ${readableTitle(item.title)}`}
                disabled={startingId === item.id}
                onClick={() => void start(item)}
              >
                {startingId === item.id ? 'Starting…' : 'Accept & start'}
              </button>
              <button type="button" className="btn btn-sm btn-ghost" aria-label={`Dismiss ${readableTitle(item.title)}`} onClick={() => dismiss(item)}>
                Dismiss
              </button>
            </div>
          </li>
        ))}
      </ol>
    </SectionFrame>
  );
};
