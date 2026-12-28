import { PageState } from '../../app/PageState';
import { SectionHeader, Skeleton } from '../../design/ui';
import { useRequest } from '../../data/useRequest';
import { endpoints } from '../../services/api';
import type { AcademicResource } from '../../services/api';
import { ResourceCard } from './ResourceCard';
import type { Resource } from './ResourceCard';
import '../courses/courses.css';

/** The server falls back to four demo cards with url "#" when nothing is derived: those are not resources. */
const isPlaceholder = (r: AcademicResource) => !r.url || r.url === '#';

interface Props {
  /** Fixed list (tests, previews). Without it the grid loads `GET /courses/resources`. */
  resources?: Resource[];
}

/** Resources from your Second Brain sources and Google Classroom. Nothing invented while there are none. */
export const AcademicResourcesGrid = ({ resources }: Props) => {
  const req = useRequest<Resource[]>(
    ['courses', 'resources'],
    () => endpoints.courses.resources().then((rows) => rows.filter((r) => !isPlaceholder(r)).map((r) => ({ id: r.id, title: r.title, type: r.type, doc_type: r.doc_type, url: r.url, description: r.description ?? undefined }))),
    { enabled: !resources },
  );
  const request = resources ? { data: resources, error: null, status: 'ready' as const, isFetching: false, reload: () => {} } : req;

  return (
    <section className="crs-resources" aria-label="Academic resources">
      <SectionHeader title="Academic resources" description="Your Second Brain sources and Google Classroom courses." />
      <PageState
        request={request}
        what="resources"
        skeleton={<Skeleton height="3rem" />}
        empty={{ title: 'No resources yet', description: 'Add a Second Brain source or sync Google Classroom and they show up here.' }}
      >
        {(rows) => (
          <ul className="crs-resource-list">
            {rows.map((r) => <ResourceCard key={r.id} resource={r} />)}
          </ul>
        )}
      </PageState>
    </section>
  );
};
