import { Link } from 'react-router-dom';
import { Badge, Tag } from '../../design/ui';
import { ChevronDown, ChevronRight } from '../../design/icons';
import type { CourseDocument } from '../../services/api';
import { formatDuration, formatTime } from './courseSource';
import './courses.css';

interface Props {
  doc: CourseDocument;
  open: boolean;
  stale: boolean;
  onToggle: () => void;
}

/** A document in the full list: a disclosure button, and its outline, tags and links when open. */
export const DocumentRow = ({ doc, open, stale, onToggle }: Props) => {
  const Caret = open ? ChevronDown : ChevronRight;
  return (
    <li className={`crs-docrow${open ? ' is-open' : ''}`}>
      <button type="button" className="crs-docrow-head" aria-expanded={open} onClick={onToggle}>
        <Caret size={16} aria-hidden="true" />
        <span className="crs-docrow-main">
          <span className="crs-doc-title">{doc.title}</span>
          <span className="crs-doc-meta">
            {doc.path_rel && <span>{doc.path_rel}</span>}
            {doc.char_count > 0 && <span>{doc.char_count.toLocaleString()} chars</span>}
            {doc.reading_time_seconds ? <span>{formatDuration(doc.reading_time_seconds)} read</span> : null}
            {doc.quality_score != null && <span>Quality {Math.round(doc.quality_score * 100)}%</span>}
            {doc.author && <span>By {doc.author}</span>}
            {doc.updated_at && <span>Updated {formatTime(doc.updated_at)}</span>}
          </span>
        </span>
        {stale && <Badge tone="warning">Stale</Badge>}
      </button>
      {open && (
        <div className="crs-docrow-body">
          {doc.outline && doc.outline.length > 0 && (
            <div>
              <h4 className="crs-mini-title">Outline</h4>
              <ul className="crs-outline">
                {doc.outline.map((item, i) => <li key={i} className={`is-level-${Math.min(item.level, 4)}`}>{item.text}</li>)}
              </ul>
            </div>
          )}
          {doc.tags && doc.tags.length > 0 && (
            <div>
              <h4 className="crs-mini-title">Tags</h4>
              <div className="crs-tags">{doc.tags.map((t, i) => <Tag key={`${t}-${i}`}>{t}</Tag>)}</div>
            </div>
          )}
          {doc.wikilinks && doc.wikilinks.length > 0 && (
            <div>
              <h4 className="crs-mini-title">Linked notes</h4>
              <div className="crs-tags">{doc.wikilinks.map((t, i) => <Tag key={`${t}-${i}`}>{t}</Tag>)}</div>
            </div>
          )}
          <Link to={`/knowledge-base?doc=${doc.id}`} className="crs-link">Open in Second Brain</Link>
        </div>
      )}
    </li>
  );
};
