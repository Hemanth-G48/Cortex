import { Badge } from '../../design/ui';
import type { Institution } from '../../services/api';
import './curriculum.css';

interface InstitutionCardProps {
  institution: Institution;
  selected?: boolean;
  onClick?: () => void;
}

/** Catalog card for an institution in the catalogue drill-down. */
export const InstitutionCard = ({ institution, selected, onClick }: InstitutionCardProps) => (
  <button type="button" className="sj-card" aria-pressed={!!selected} onClick={onClick}>
    <span className="sj-card-head">
      <span className="sj-card-title">{institution.name}</span>
      {institution.is_active ? <Badge tone="success">Active</Badge> : <Badge tone="warning">Pending</Badge>}
    </span>
    <span className="sj-card-sub">{institution.short_name}</span>
    {institution.description && <span className="sj-card-desc">{institution.description}</span>}
  </button>
);
