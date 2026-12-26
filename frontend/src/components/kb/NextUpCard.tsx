import { useNavigate } from 'react-router-dom';
import { useRecommendations, routeForRecommendation } from '../../hooks/useIntel';


// Phase 8 (P8-08, R5): "what to study next" reads the SAME recommendation list as Today and
// Phase10Panel (useRecommendations), so the surfaces cannot disagree.
// `hideWhenEmpty`: render nothing when there is no recommendation or while loading.

interface NextUpCardProps {
  hideWhenEmpty?: boolean;
}

export const NextUpCard = ({ hideWhenEmpty = false }: NextUpCardProps) => {
  const navigate = useNavigate();
  const rec = useRecommendations(5);
  const item = rec.data?.[0] ?? null;

  if (hideWhenEmpty && (rec.status === 'loading' || !item)) {
    return null;
  }

  if (rec.status === 'loading' && !item) {
    return (
      <div className="card" style={{ padding: '1rem' }} role="status">
        <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Finding your next study action…</div>
      </div>
    );
  }

  if (!item) {
    return (
      <div className="card" style={{ padding: '1rem' }}>
        <div style={{ fontSize: '0.8rem', fontWeight: 700, marginBottom: '0.25rem' }}>🎯 Next up</div>
        <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
          {rec.status === 'error'
            ? 'Could not load the next action. '
            : 'Nothing to prioritise yet. Add topics or deadlines to get a next action. '}
          {rec.status === 'error' && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={rec.reload}>Retry</button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="card" style={{ padding: '1rem', borderLeft: '3px solid var(--accent)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
        <span style={{ fontSize: '1.1rem' }}>🎯</span>
        <span style={{ fontSize: '0.8rem', fontWeight: 800, letterSpacing: '0.03em', textTransform: 'uppercase' }}>Next up</span>
        <span style={{ flex: 1 }} />
        <button type="button" className="btn btn-ghost btn-sm" onClick={rec.reload} title="Refresh" aria-label="Refresh next action">↻</button>
      </div>
      <div style={{ fontSize: '1rem', fontWeight: 700 }}>{item.title}</div>
      <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', margin: '0.3rem 0 0.6rem' }}>{item.reason_text}</div>
      <button type="button" className="btn btn-primary btn-sm" onClick={() => navigate(routeForRecommendation(item))}>
        ▶ Start studying
      </button>
    </div>
  );
};
