import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { endpoints } from '../../services/api';
import { useRequest } from '../../data/useRequest';
import { Badge } from '../../design/ui';
import './dash.css';

/** Overview widget showing the student's enrolled institution + program. */
export const EnrollmentBadge = () => {
  // Shared key: the enrollment summary is read by Settings and onboarding too (one in-flight request).
  const { data: summary, reload } = useRequest(['enrollment', 'summary'], () => endpoints.enrollment.summary());

  // Refetch on window focus, so enrolling in another tab shows up here.
  useEffect(() => {
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, [reload]);

  if (!summary?.institution_name) {
    return (
      <section className="md-card md-hero" aria-label="Enrollment">
        <div>
          <div className="md-strong">Not enrolled yet</div>
          <div className="md-meta">Pick your institution &amp; program.</div>
        </div>
        <Link className="ds-btn ds-btn-primary ds-btn-sm" to="/complete-profile">Enroll</Link>
      </section>
    );
  }

  return (
    <section className="md-card" aria-label="Enrollment">
      <div className="md-card-head">
        <div className="md-strong">{summary.institution_name}</div>
        <Badge tone="info" icon={false}>{summary.program_name}</Badge>
      </div>
      <div className="md-item-meta">
        <span>{summary.subjects.length} subjects</span>
        <span>{summary.units.length} units</span>
        <span>{summary.material_count} materials</span>
      </div>
      <p className="md-note"><Link className="md-link" to="/subjects?tab=catalogue">Browse catalog →</Link></p>
    </section>
  );
};
