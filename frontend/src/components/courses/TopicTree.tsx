import { Link } from 'react-router-dom';
import { Badge } from '../../design/ui';
import { ChevronDown, ChevronRight } from '../../design/icons';
import type { CourseDocument, CourseTopicNode } from '../../services/api';
import { formatDuration, plural } from './courseSource';
import './courses.css';

/** Link to a document in Second Brain, with its size, reading time and quality. */
export const DocLink = ({ doc }: { doc: CourseDocument }) => (
  <Link to={`/knowledge-base?doc=${doc.id}`} className="crs-doc-link">
    <span className="crs-doc-title">{doc.title}</span>
    <span className="crs-doc-meta">
      {doc.char_count > 0 && <span>{doc.char_count.toLocaleString()} chars</span>}
      {doc.reading_time_seconds ? <span>{formatDuration(doc.reading_time_seconds)} read</span> : null}
      {doc.quality_score != null && <span>Quality {Math.round(doc.quality_score * 100)}%</span>}
    </span>
  </Link>
);

interface Props {
  node: CourseTopicNode;
  expanded: Set<string>;
  onToggle: (id: string) => void;
  /** Vault path of the nearest folder ancestor (folder topics only). */
  folderPath?: string | null;
}

/** One topic: a disclosure button, then its documents and sub-topics. */
export const TopicNodeView = ({ node, expanded, onToggle, folderPath = null }: Props) => {
  const open = expanded.has(node.id);
  const isFolder = node.origin === 'folder';
  // Folder topics show their vault path (Memory / Virtual Memory); heading topics keep the path from the nearest folder.
  const path = isFolder ? (folderPath ? `${folderPath} / ${node.name}` : node.name) : folderPath;
  const Caret = open ? ChevronDown : ChevronRight;
  return (
    <li className="crs-topic">
      <button type="button" className="crs-topic-row" aria-expanded={open} onClick={() => onToggle(node.id)}>
        <Caret size={16} aria-hidden="true" />
        <span className="crs-topic-name">{node.name}</span>
        {isFolder && <Badge variant="outline" icon={false}>Folder</Badge>}
        {isFolder && path && path !== node.name && <span className="crs-topic-path" title={`Vault folder: ${path}`}>{path}</span>}
        <span className="crs-topic-counts">
          <Badge icon={false}>{plural(node.documents.length, 'doc')}</Badge>
          {node.children.length > 0 && <Badge icon={false}>{plural(node.children.length, 'sub')}</Badge>}
        </span>
      </button>
      {open && (
        <div className="crs-topic-body">
          {node.documents.length > 0 && (
            <ul className="crs-doc-list">
              {node.documents.map((d) => <li key={d.id}><DocLink doc={d} /></li>)}
            </ul>
          )}
          {node.children.length > 0 && (
            <ul className="crs-topic-list">
              {node.children.map((c) => <TopicNodeView key={c.id} node={c} expanded={expanded} onToggle={onToggle} folderPath={path} />)}
            </ul>
          )}
        </div>
      )}
    </li>
  );
};
