import type { ReactNode } from 'react';
import { Badge } from '../../design/ui';
import type { Subject } from '../../services/api';
import './curriculum.css';

interface SubjectCardProps {
  subject: Subject;
  onClick?: () => void;
  footer?: ReactNode;
}

/** Catalog card for a subject, clickable into the subject page. */
export const SubjectCard = ({ subject, onClick, footer }: SubjectCardProps) => {
  const body = (
    <>
      <span className="sj-card-head">
        <span className="sj-card-title">{subject.name}</span>
        <Badge icon={false} variant="outline">{subject.code}</Badge>
      </span>
      <span className="sj-meta">
        {subject.semester != null && <span className="sj-meta-item">Semester {subject.semester}</span>}
        <span className="sj-meta-item">{subject.credits} credits</span>
        <span className="sj-meta-item">{subject.unit_count} units</span>
      </span>
      {subject.description && <span className="sj-card-desc">{subject.description}</span>}
      {footer}
    </>
  );
  return onClick ? (
    <button type="button" className="sj-card" onClick={onClick}>{body}</button>
  ) : (
    <div className="sj-card">{body}</div>
  );
};
