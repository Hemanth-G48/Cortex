import { useState } from 'react';
import { Badge, Button } from '../../design/ui';
import '../curriculum/curriculum.css';

interface SummaryProps {
  title?: string;
  content: string;
  keyPoints?: string[];
  cached?: boolean;
}

/** Collapsible summary viewer: key points plus the content body. */
export const Summary = ({ title = 'Summary', content, keyPoints = [], cached }: SummaryProps) => {
  const [open, setOpen] = useState(true);

  return (
    <div className={`sj-summary${cached ? ' is-cached' : ''}`} role="region" aria-label={title}>
      <div className="sj-panel-head">
        <div className="sj-row">
          <strong className="sj-subtitle">{title}</strong>
          {cached && <Badge tone="info" icon={false}>cached</Badge>}
        </div>
        <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? 'Collapse' : 'Expand'}
        </Button>
      </div>

      {open && (
        <>
          {keyPoints.length > 0 && (
            <ul className="sj-summary-points">
              {keyPoints.map((k, i) => <li key={i}>{k}</li>)}
            </ul>
          )}
          {content && <div className="sj-summary-body">{content}</div>}
        </>
      )}
    </div>
  );
};
