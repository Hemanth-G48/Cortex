import { Badge } from '../../design/ui';

interface Resource {
  id: string;
  title: string;
  type: string;
  /** Authoritative vault document type (defect #26): preferred for the label. */
  doc_type?: string | null;
  /** A web address opens in a new tab; anything else (a folder path) is shown as text, never as a dead link. */
  url: string | null;
  description?: string;
}

const isWeb = (url: string | null): url is string => !!url && /^https?:\/\//i.test(url);

const TYPE_LABEL: Record<string, string> = { folder: 'Folder', classroom: 'Classroom', link: 'Link', code: 'Code', md: 'Markdown', pdf: 'PDF', txt: 'Text', docx: 'Document' };
const labelOf = (r: Resource) => TYPE_LABEL[r.doc_type ?? r.type] ?? TYPE_LABEL[r.type] ?? 'Resource';

/** One academic resource: a link when it has a web address, otherwise a plain row with its location. */
export const ResourceCard = ({ resource }: { resource: Resource }) => {
  const body = (
    <>
      <span className="crs-resource-title">{resource.title}</span>
      {resource.description && <span className="crs-resource-desc">{resource.description}</span>}
      {!isWeb(resource.url) && resource.url && <span className="crs-resource-path" title={resource.url}>{resource.url}</span>}
    </>
  );
  return (
    <li className="crs-resource">
      <Badge variant="outline" icon={false}>{labelOf(resource)}</Badge>
      {isWeb(resource.url) ? (
        <a className="crs-resource-body crs-resource-link" href={resource.url} target="_blank" rel="noopener noreferrer">
          {body}<span className="ds-sr-only"> (opens in a new tab)</span>
        </a>
      ) : (
        <div className="crs-resource-body">{body}</div>
      )}
    </li>
  );
};

export type { Resource };
