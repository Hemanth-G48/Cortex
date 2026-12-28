import { Link } from 'react-router-dom';
import { SectionHeader } from '../../design/ui';
import { useRequest } from '../../data/useRequest';
import { endpoints } from '../../services/api';
import './life.css';

interface RelatedLink {
  to: string;
  title: string;
  sub: string;
}

/**
 * Where the rest of the planner lives. The links are fixed app routes (navigation, not data), but the subtitles
 * come from live account state: the enrolled programme on Goals and the vault's activity on Notes (defect #63).
 */
export const LifeNavigationGrid = () => {
  const enrollment = useRequest(['enrollment', 'summary'], () => endpoints.enrollment.summary(), { staleTime: 30_000 });
  const vault = useRequest(['kb', 'stats'], () => endpoints.kb.stats(), { staleTime: 30_000 });

  const subjects = enrollment.data?.subjects.length ?? 0;
  const signals = (vault.data?.document_count ?? 0) + (vault.data?.concept_count ?? 0);
  const links: RelatedLink[] = [
    {
      to: '/goals',
      title: 'Goals',
      sub: enrollment.data?.program_name
        ? `${enrollment.data.program_name} · ${subjects} subject${subjects === 1 ? '' : 's'}`
        : 'Quarterly goals and progress',
    },
    { to: '/habits', title: 'Habits', sub: 'Build daily routines' },
    { to: '/knowledge-base?tab=notes', title: 'Notes', sub: signals > 0 ? `${signals} live vault signals` : 'Review and reflect' },
    { to: '/calendar', title: 'Calendar', sub: 'Plan your week' },
  ];
  // The goal card leads once a programme is known: it is the link with live account context.
  if (enrollment.data?.program_name) links.sort((a, b) => Number(b.to === '/goals') - Number(a.to === '/goals'));

  return (
    <section aria-label="Related">
      <SectionHeader title="Related" level={2} />
      <ul className="lf-links">
        {links.map((l) => (
          <li key={l.to}>
            <Link to={l.to} className="lf-link">
              <span className="lf-link-title">{l.title}</span>
              <span className="lf-link-sub">{l.sub}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
};
