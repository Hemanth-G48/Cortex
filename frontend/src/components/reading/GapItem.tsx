import { Badge, Button, Dialog } from '../../design/ui';
import type { BookGapItem } from '../../services/api';
import { pageRange } from './bookGapMeta';

type Learn = 'learning' | 'learned' | 'mastered';

/** Five dots plus the number, so the level never rests on the dots alone. */
export const KnowledgeLevel = ({ level }: { level: number }) => (
  <span className="rd-level" role="img" aria-label={`Knowledge level ${level} of 5`}>
    <span className="rd-dots" aria-hidden="true">
      {[1, 2, 3, 4, 5].map((i) => <span key={i} className={`rd-dot${i <= level ? ' is-on' : ''}`} />)}
    </span>
    <span aria-hidden="true">{level}/5</span>
  </span>
);

const Learned = ({ status }: { status: BookGapItem['my_status'] }) =>
  status === 'LEARNED' || status === 'MASTERED' ? <Badge tone="success">{status === 'MASTERED' ? 'Mastered' : 'Learned'}</Badge> : null;

interface GapItemCardProps {
  item: BookGapItem;
  canOpenBook: boolean;
  busy: boolean;
  onOpen: (item: BookGapItem) => void;
  onSelect: (item: BookGapItem) => void;
  onSetStatus: (item: BookGapItem, s: Learn) => void;
}

/** A sub-concept the deep analysis found missing, with its page evidence and the learning-status actions. */
export const GapItemCard = ({ item, canOpenBook, busy, onOpen, onSelect, onSetStatus }: GapItemCardProps) => {
  const done = item.my_status === 'LEARNED' || item.my_status === 'MASTERED';
  const pages = pageRange(item.page_start, item.page_end) ?? 'pages n/a';
  return (
    <li className="rd-gap">
      <div className="rd-topic-head">
        <div className="rd-topic-main">
          <button type="button" className="rd-link-title" onClick={() => onSelect(item)}>{item.display_name}</button>
          <div className="rd-badges">
            <Badge tone="danger">Missing from Second Brain</Badge>
            <Badge icon={false} variant="outline">{pages}</Badge>
            {item.chapter && <Badge icon={false} variant="outline">{item.chapter}</Badge>}
          </div>
        </div>
        <div className="rd-gap-side">
          <KnowledgeLevel level={item.knowledge_level} />
          <span className="rd-note">{item.est_minutes} min</span>
        </div>
      </div>
      {item.why && <p className="rd-why">{item.why}</p>}
      <div className="rd-actions">
        {item.page_start != null && <Button size="sm" variant="primary" disabled={!canOpenBook} onClick={() => onOpen(item)}>Read in book</Button>}
        {done ? <Learned status={item.my_status} /> : (
          <>
            <Button size="sm" variant="secondary" disabled={busy || item.my_status === 'LEARNING'} onClick={() => onSetStatus(item, 'learning')}>
              {item.my_status === 'LEARNING' ? 'Learning' : 'Learn'}
            </Button>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => onSetStatus(item, 'learned')}>Mark learned</Button>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => onSetStatus(item, 'mastered')}>Mastered</Button>
          </>
        )}
      </div>
    </li>
  );
};

interface GapItemDialogProps {
  item: BookGapItem;
  canOpenBook: boolean;
  busy: boolean;
  onClose: () => void;
  onOpen: (item: BookGapItem) => void;
  onSetStatus: (item: BookGapItem, s: Learn) => void;
}

export const GapItemDialog = ({ item, canOpenBook, busy, onClose, onOpen, onSetStatus }: GapItemDialogProps) => {
  const done = item.my_status === 'LEARNED' || item.my_status === 'MASTERED';
  const pages = pageRange(item.page_start, item.page_end);
  return (
    <Dialog
      open
      title={item.display_name}
      onClose={onClose}
      size="md"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Close</Button>
          {item.page_start != null && (
            <Button variant="primary" disabled={!canOpenBook} onClick={() => { onOpen(item); onClose(); }}>Open page {item.page_start}</Button>
          )}
        </>
      }
    >
      <div className="rd-badges">
        <Badge tone="danger">Missing from Second Brain</Badge>
        <KnowledgeLevel level={item.knowledge_level} />
      </div>
      {(item.chapter || pages) && (
        <p className="rd-note">{[item.chapter, pages].filter(Boolean).join(' · ')}</p>
      )}
      {item.why && <p className="rd-why">{item.why}</p>}
      <div className="rd-actions">
        {done ? <Learned status={item.my_status} /> : (
          <>
            <Button variant="secondary" disabled={busy} onClick={() => onSetStatus(item, 'learning')}>Mark as learning</Button>
            <Button variant="secondary" disabled={busy} onClick={() => onSetStatus(item, 'learned')}>Mark as learned</Button>
          </>
        )}
      </div>
    </Dialog>
  );
};
