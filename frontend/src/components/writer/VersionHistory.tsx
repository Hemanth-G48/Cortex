import { Button, Skeleton } from '../../design/ui';
import type { UseRequestResult } from '../../data/useRequest';
import type { WriterRevisionSummary } from '../../services/api/types/writer';

interface VersionHistoryProps {
  open: boolean;
  onToggle: () => void;
  revisions: UseRequestResult<WriterRevisionSummary[]>;
  dirty: boolean;
  restoringId: number | null;
  onRestore: (id: number) => void;
}

/** Earlier versions of the open draft. Fetched only while the section is open. */
export const VersionHistory = ({ open, onToggle, revisions, dirty, restoringId, onRestore }: VersionHistoryProps) => (
  <section className="wr-section" aria-labelledby="wr-history-h">
    <div className="wr-head">
      <h3 className="wr-h3" id="wr-history-h">Version history</h3>
      <Button size="sm" variant="ghost" aria-expanded={open} onClick={onToggle}>
        {open ? 'Hide history' : 'Show history'}
      </Button>
    </div>
    {open && (
      <div className="wr-history">
        {dirty && (
          <p className="wr-warn" data-testid="restore-dirty-warning">Save or discard your changes before restoring a revision.</p>
        )}
        {revisions.status === 'loading' ? (
          <div aria-busy="true" className="wr-skeleton"><Skeleton height="2.5rem" /><Skeleton height="2.5rem" /></div>
        ) : revisions.status === 'error' || !revisions.data ? (
          <div className="wr-error-row" role="alert" data-testid="history-error">
            <span>{revisions.error?.userMessage ?? 'Could not load the version history.'}</span>
            <Button size="sm" variant="secondary" onClick={revisions.reload}>Retry</Button>
          </div>
        ) : revisions.data.length === 0 ? (
          <p className="wr-muted">No earlier versions yet. Each save and accepted edit adds one.</p>
        ) : (
          <ul className="wr-revisions" aria-label="Version history">
            {revisions.data.map((rev) => (
              <li key={rev.id} className="wr-revision" data-testid={`revision-${rev.id}`}>
                <span>
                  <strong>{rev.origin}</strong> · {rev.char_count.toLocaleString()} chars
                  {rev.created_at ? ` · ${rev.created_at}` : ''}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={`Restore revision ${rev.id}`}
                  loading={restoringId === rev.id}
                  disabled={dirty || restoringId !== null}
                  onClick={() => onRestore(rev.id)}
                >
                  {restoringId === rev.id ? 'Restoring…' : 'Restore'}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    )}
  </section>
);
