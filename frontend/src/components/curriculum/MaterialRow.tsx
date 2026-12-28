import { Badge } from '../../design/ui';
import { endpoints } from '../../services/api';
import type { Material } from '../../services/api';
import { formatBytes } from '../../utils/format';
import './curriculum.css';

interface MaterialRowProps {
  material: Material;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** One row of the material library: file type, name, size and counts, download link. */
export const MaterialRow = ({ material }: MaterialRowProps) => {
  const ext = material.file_type?.toLowerCase() ?? '';
  return (
    <div className="sj-material">
      <span className="sj-material-type"><Badge icon={false} variant="outline">{ext ? ext.toUpperCase() : 'FILE'}</Badge></span>
      <div className="sj-material-main">
        <span className="sj-material-title" title={material.title}>{material.title}</span>
        <span className="sj-meta">
          <span className="sj-meta-item">{formatBytes(material.file_size)}</span>
          <span className="sj-meta-item">{plural(material.download_count, 'download')}</span>
          <span className="sj-meta-item">{plural(material.view_count, 'view')}</span>
        </span>
      </div>
      <a
        className="ds-btn ds-btn-secondary ds-btn-sm"
        href={endpoints.materials.downloadUrl(material.id)}
        download={material.original_file_name}
        aria-label={`Download ${material.title}`}
      >
        <span className="ds-btn-label">Download</span>
      </a>
    </div>
  );
};
