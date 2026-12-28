import { Badge } from '../../design/ui';
import type { Program } from '../../services/api';
import './curriculum.css';

interface ProgramCardProps {
  program: Program;
  selected?: boolean;
  onClick?: () => void;
}

/** Catalog card for a program (degree course) under an institution. */
export const ProgramCard = ({ program, selected, onClick }: ProgramCardProps) => (
  <button type="button" className="sj-card" aria-pressed={!!selected} onClick={onClick}>
    <span className="sj-card-head">
      <span className="sj-card-title">{program.name}</span>
      <Badge icon={false} variant="outline">{program.code}</Badge>
    </span>
    <span className="sj-card-sub">{program.duration} semesters</span>
    {program.description && <span className="sj-card-desc">{program.description}</span>}
  </button>
);
