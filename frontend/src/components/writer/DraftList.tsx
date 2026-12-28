import { PageState } from '../../app/PageState';
import { Badge, Skeleton } from '../../design/ui';
import type { UseRequestResult } from '../../data/useRequest';
import type { WriterDraftSummary } from '../../services/api/types/writer';

interface DraftListProps {
  drafts: UseRequestResult<WriterDraftSummary[]>;
  activeId: number | null;
  busy: boolean;
  purposeLabel: (key: string) => string;
  lengthLabel: (key: string) => string;
  onOpen: (id: number) => void;
}

/** Saved drafts. Each row is a button that opens the draft; the open one is `aria-current`. */
export const DraftList = ({ drafts, activeId, busy, purposeLabel, lengthLabel, onOpen }: DraftListProps) => (
  <aside className="wr-drafts" aria-label="Saved drafts">
    <h2 className="wr-h2">Your drafts</h2>
    <PageState
      request={drafts}
      what="your drafts"
      empty={{ title: 'No drafts yet', description: 'Pick source notes, then generate your first draft.' }}
      skeleton={<div className="wr-skeleton"><Skeleton height="3rem" /><Skeleton height="3rem" /><Skeleton height="3rem" /></div>}
    >
      {(rows) => (
        <ul className="wr-draft-list">
          {rows.map((d) => (
            <li key={d.id}>
              <button
                type="button"
                className="wr-draft"
                aria-pressed={activeId === d.id}
                aria-current={activeId === d.id ? 'true' : undefined}
                disabled={busy}
                onClick={() => onOpen(d.id)}
              >
                <span className="wr-draft-title">{d.title}</span>
                <span className="wr-draft-meta">
                  {purposeLabel(d.purpose)} · {lengthLabel(d.length)}
                </span>
                <Badge tone={d.ai_generated ? 'success' : 'warning'} icon={false}>
                  {d.ai_generated ? 'AI' : 'Plain (no AI)'}
                </Badge>
              </button>
            </li>
          ))}
        </ul>
      )}
    </PageState>
  </aside>
);
