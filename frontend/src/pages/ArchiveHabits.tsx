import { Link } from 'react-router-dom';
import { Badge, Button, LoadingState, Skeleton } from '../design/ui';
import { PageState } from '../app/PageState';
import { useArchivedHabits, useHabitActions } from '../components/habits/habitData';
import '../components/habits/habits.css';

const ArchivedSkeleton = () => (
  <div className="hb-page" aria-busy="true">
    <LoadingState label="Loading archived habits…" compact />
    <div className="hb-arch-list">{[0, 1].map((i) => <Skeleton key={i} height="8rem" />)}</div>
  </div>
);

/** Archived tab: habits taken off the daily list. Restore one (with Undo) or delete it for good. */
export const ArchiveHabits = () => {
  const archived = useArchivedHabits();
  const actions = useHabitActions();

  return (
    <div className="hb-page">
      <PageState
        request={archived}
        what="archived habits"
        skeleton={<ArchivedSkeleton />}
        empty={{ title: 'No archived habits', description: 'Habits you archive from the Today tab are kept here with their history.' }}
      >
        {(list) => (
          <ul className="hb-arch-list">
            {list.map((h) => (
              <li key={h.id} className="hb-panel hb-arch-card">
                <div className="hb-arch-head">
                  <h2 className="ds-title-card">{h.name}</h2>
                  <Badge tone="neutral" icon={false}>Archived</Badge>
                </div>
                {h.description && <p className="hb-note">{h.description}</p>}
                {/* Defect #49: why it was archived, with a link to the vault note behind an automatic archive. */}
                {h.archived_reason && (
                  <p className="hb-arch-reason">
                    {h.archived_reason}
                    {h.archived_document_id != null && (
                      <>
                        {' · '}
                        <Link className="hb-link" to="/knowledge-base">view source note</Link>
                      </>
                    )}
                  </p>
                )}
                <div className="hb-arch-actions">
                  <Button variant="secondary" size="sm" disabled={actions.busy} onClick={() => void actions.restore(h)} aria-label={`Unarchive ${h.name}`}>
                    Unarchive
                  </Button>
                  <Button variant="danger" size="sm" disabled={actions.busy} onClick={() => void actions.remove(h)} aria-label={`Delete ${h.name}`}>
                    Delete
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </PageState>
    </div>
  );
};
