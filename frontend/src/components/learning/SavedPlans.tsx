import { Badge, Button } from '../../design/ui';
import { Trash2 } from '../../design/icons';
import type { LearningPlanSummary } from '../../services/api';
import { fmtDate, plural } from './helpers';

interface Props {
  plans: LearningPlanSummary[];
  onOpen: (id: number) => void;
  onDelete: (plan: LearningPlanSummary) => void;
}

export const SavedPlans = ({ plans, onOpen, onDelete }: Props) => (
  <ul className="lp-saved" aria-label="Saved learning plans">
    {plans.map((p) => (
      <li key={p.id} className="lp-saved-item">
        <Badge tone={p.status === 'generated' ? 'success' : 'warning'}>
          {p.status === 'discovered' ? 'source only' : p.engine === 'ai' ? 'AI' : 'deterministic'}
        </Badge>
        {p.source?.paths_discovered ? (
          <Badge tone="info" icon={false}>{plural(p.source.paths_discovered, 'path')}</Badge>
        ) : null}
        <button type="button" className="lp-saved-open" onClick={() => onOpen(p.id)}>{p.goal}</button>
        <span className="lp-hint">{fmtDate(p.created_at)}</span>
        <Button size="sm" variant="ghost" leadingIcon={<Trash2 size={14} />} aria-label={`Delete plan ${p.goal}`} onClick={() => onDelete(p)}>
          Delete
        </Button>
      </li>
    ))}
  </ul>
);
