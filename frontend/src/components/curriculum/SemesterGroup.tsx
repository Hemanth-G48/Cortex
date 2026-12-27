import type { ReactNode } from 'react';
import type { Subject } from '../../services/api';
import { SubjectCard } from './SubjectCard';
import './curriculum.css';

interface SemesterGroupProps {
  label: string;
  subjects: Subject[];
  onOpenSubject?: (id: number) => void;
  renderSubject?: (subject: Subject) => ReactNode;
}

/** A semester heading plus its subject cards. */
export const SemesterGroup = ({ label, subjects, onOpenSubject, renderSubject }: SemesterGroupProps) => (
  <section aria-label={label} className="sj-semester">
    <h3 className="sj-semester-title">{label}</h3>
    <div className="sj-cards">
      {subjects.map((s) =>
        renderSubject ? (
          <div key={s.id}>{renderSubject(s)}</div>
        ) : (
          <SubjectCard key={s.id} subject={s} onClick={() => onOpenSubject?.(s.id)} />
        ),
      )}
    </div>
  </section>
);
