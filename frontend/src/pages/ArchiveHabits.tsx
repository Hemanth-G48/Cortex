import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Header } from '../components/layout/Header';
import { EmptyState } from '../components/shared/EmptyState';
import { useToast } from '../hooks/useToast';
import { endpoints } from '../services/api';
import type { Habit } from '../services/api';
import { confirmDelete } from '../utils/confirm';

export const ArchiveHabits = () => {
  const { toast } = useToast();
  const [habits, setHabits] = useState<Habit[]>([]);
  // A failed load is an error with Retry, not "No archived habits." (W3 load-state pass).
  const [loadError, setLoadError] = useState(false);

  const load = () => {
    setLoadError(false);
    endpoints.habits.list(true).then(setHabits).catch(() => setLoadError(true));
  };

  useEffect(() => { load(); }, []);

  const unarchive = (id: number) =>
    endpoints.habits.unarchive(id)
      .then(() => { toast('Habit restored to active', 'success'); load(); })
      .catch(() => toast('Could not unarchive habit', 'error'));

  const remove = (id: number) => {
    if (!confirmDelete('this habit')) return;
    return endpoints.habits.delete(id)
      .then(() => { toast('Habit deleted', 'info'); load(); })
      .catch(() => toast('Could not delete habit', 'error'));
  };

  return (
    <div>
      <Header title="Archived Habits" />
      <div className="card-grid">
        {loadError ? (
          <EmptyState icon="⚠️" title="Could not load archived habits" message="The archived habits failed to load. Retry to try again." onRetry={load} />
        ) : habits.length === 0 && <div className="vault-muted">No archived habits.</div>}
        {habits.map((h) => (
          <div className="card" key={h.id}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start' }}>
              <h3 style={{ marginBottom: '0.25rem' }}>{h.name}</h3>
              <span className="vault-muted" style={{ fontSize: '0.75rem' }}>Archived</span>
            </div>
            {h.description && <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '0.5rem' }}>{h.description}</p>}
            {/* Defect #49: why it was archived, plus a link to the vault note
                that triggered an automatic archive when one is recorded. */}
            {h.archived_reason && (
              <p className="vault-muted" style={{ fontSize: '0.75rem', marginBottom: '0.5rem' }}>
                📄 {h.archived_reason}
                {h.archived_document_id != null && (
                  <>
                    {' · '}
                    <Link to="/knowledge-base" style={{ color: 'var(--accent)' }}>
                      view source note
                    </Link>
                  </>
                )}
              </p>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn-complete" onClick={() => unarchive(h.id)}>Unarchive</button>
              <button className="btn-complete" onClick={() => remove(h.id)} style={{ background: 'var(--habit-red-solid)', color: '#fff' }}>Delete</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
