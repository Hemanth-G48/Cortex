import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Page } from '../app/Page';
import { PageState } from '../app/PageState';
import { useDocumentTitle } from '../app/useRouteMeta';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Badge, Breadcrumb, Button, EmptyState, ErrorState, LoadingState, SectionHeader, Skeleton, type BreadcrumbItem } from '../design/ui';
import { Info, RefreshCw } from '../design/icons';
import { GapReport } from '../components/courses/GapReport';
import { formatDuration, formatTime, plural } from '../components/courses/courseSource';
import { endpoints } from '../services/api';
import type { KbDomainDetail, KbDomainGapsResponse, KbDomainNode, KbHealth } from '../services/api';
import '../components/courses/courses.css';

/**
 * One domain (a Second Brain folder under a course): its documents, sub-folders and a saved gap analysis.
 * Opening the page never re-runs the analysis; only "Re-analyze" recomputes it.
 */
export const DomainDetail = () => {
  const { courseId, domainId } = useParams<{ courseId: string; domainId: string }>();
  const navigate = useNavigate();
  const folderId = Number(domainId);
  const courseNum = Number(courseId);
  const valid = Number.isInteger(folderId) && folderId > 0;
  const courseLink = courseNum ? `/courses/${courseNum}` : '/courses';

  const domain = useRequest<KbDomainDetail>(['domain', folderId], () => endpoints.kb.folders.get(folderId), { enabled: valid });
  useDocumentTitle(domain.data?.name);
  // Stale-note badges are a bonus signal: a failed health call just means no badges (best-effort).
  const health = useRequest<KbHealth>(['kb', 'health'], () => endpoints.kb.health(), { retry: false, enabled: valid, staleTime: 120_000 });
  const staleIds = useMemo(() => new Set(health.data?.signals?.stale_notes?.document_ids ?? []), [health.data]);

  const [gapsOpen, setGapsOpen] = useState(false);
  const gaps = useRequest<KbDomainGapsResponse>(['domain', folderId, 'gaps'], () => endpoints.kb.folders.gaps(folderId), { enabled: gapsOpen, retry: false });
  const reanalyze = useMutation(() => endpoints.kb.folders.analyzeGaps(folderId), { error: "Couldn't re-analyze" });
  const panelRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (gapsOpen) panelRef.current?.focus(); }, [gapsOpen]);
  const onReanalyze = async () => {
    const res = await reanalyze.mutate();
    if (res.ok) gaps.mutate(() => res.data);
  };

  const courseTitle = domain.data?.course?.title ?? `Course #${courseNum}`;
  const crumbs: BreadcrumbItem[] = [{ label: 'Courses', to: '/courses' }, { label: courseTitle, to: courseLink }];
  // The first backend crumb is the course's own root folder, already shown as the course link.
  const trail = (domain.data?.breadcrumb ?? []).filter((b, i) => !(i === 0 && !b.id && b.name === courseTitle));
  trail.forEach((b, i) => crumbs.push(i < trail.length - 1 && b.id ? { label: b.name, to: `/courses/${courseNum}/domain/${b.id}` } : { label: b.name }));

  if (domain.status === 'loading' && valid) {
    return (
      <Page title="Domain" breadcrumb={<Breadcrumb items={[{ label: 'Courses', to: '/courses' }, { label: courseTitle, to: courseLink }, { label: 'Domain' }]} />}>
        <div className="crs-detail" aria-busy="true"><LoadingState label="Loading domain…" compact /><Skeleton height="10rem" /></div>
      </Page>
    );
  }
  if (!valid || domain.status === 'error' || !domain.data) {
    const missing = domain.error?.status === 404 || !valid;
    return (
      <Page title={missing ? 'Domain not found' : 'Domain'} breadcrumb={<Breadcrumb items={[{ label: 'Courses', to: '/courses' }, { label: courseTitle, to: courseLink }, { label: 'Domain' }]} />}>
        <ErrorState title={missing ? "This domain doesn't exist" : "Couldn't load this domain"} message={missing ? 'Its folder may have been moved or removed.' : domain.error?.userMessage} onRetry={missing ? undefined : domain.reload} retrying={domain.isFetching} />
        <p><Button variant="ghost" onClick={() => navigate(courseLink)}>Back to {courseTitle}</Button></p>
      </Page>
    );
  }

  const d = domain.data;
  return (
    <Page
      title={d.name}
      description={d.description ?? undefined}
      breadcrumb={<Breadcrumb items={crumbs} />}
      actions={<Button aria-expanded={gapsOpen} onClick={() => setGapsOpen((o) => !o)}>{gapsOpen ? 'Hide gap analysis' : 'Gap analysis'}</Button>}
    >
      <div className="crs-detail">
        <p className="crs-facts"><Badge variant="outline" icon={false}>{d.path}</Badge></p>

        {gapsOpen && (
          <section className="crs-section crs-panel" data-testid="domain-gap-analysis-panel" aria-labelledby="crs-dgap-title">
            <div className="crs-panel-row">
              <h2 id="crs-dgap-title" ref={panelRef} tabIndex={-1} className="ds-title-section">{d.name}: gap analysis</h2>
              <Button size="sm" leadingIcon={<RefreshCw size={14} />} loading={reanalyze.isPending} disabled={gaps.status !== 'ready'} onClick={() => void onReanalyze()} title="Recompute this analysis from your latest Second Brain data">Re-analyze</Button>
            </div>
            {gaps.data?.cached && (
              <p className={`crs-result ${(gaps.data.new_notes_since_analysis ?? 0) > 0 ? 'is-warning' : 'is-info'}`} data-testid="domain-gaps-cached-notice">
                <Info size={16} aria-hidden="true" />
                <span>
                  Showing your saved analysis from <strong>{formatTime(gaps.data.analyzed_at)}</strong>; it is reused, not recomputed.
                  {(gaps.data.new_notes_since_analysis ?? 0) > 0
                    ? <> <strong>{plural(gaps.data.new_notes_since_analysis ?? 0, 'new note')}</strong> were added to this folder since. Click <strong>Re-analyze</strong> to refresh.</>
                    : <> Click <strong>Re-analyze</strong> to refresh it from your latest Second Brain data.</>}
                </span>
              </p>
            )}
            <PageState request={gaps} what="the gap analysis" isEmpty={() => false} skeleton={<LoadingState label={`Comparing this folder's notes against ${d.name} target concepts…`} />}>
              {(g) => <GapReport gaps={g} scope={d.name} noun="folder" />}
            </PageState>
          </section>
        )}

        {d.subfolders.length > 0 && (
          <section className="crs-section" data-testid="domain-subfolders">
            <SectionHeader title="Subdomains" description={plural(d.subfolders.length, 'folder')} />
            <ul className="crs-domains">
              {d.subfolders.map((s: KbDomainNode) => (
                <li key={s.id} className="crs-domain">
                  <Link to={`/courses/${courseNum}/domain/${s.id}`} className="crs-domain-name" title={`Open ${s.name}: ${plural(s.doc_count, 'document')}`}>{s.name}</Link>
                  <span className="crs-domain-foot"><Badge icon={false}>{plural(s.doc_count, 'doc')}</Badge></span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="crs-section" data-testid="domain-documents">
          <SectionHeader title="Documents" description={plural(d.documents.length, 'document')} />
          {d.documents.length === 0 ? (
            <EmptyState compact title="No documents in this folder yet" description={<>Add notes under <code>{d.path}/</code> in your Second Brain, then resync the course. They appear here automatically.</>} />
          ) : (
            <ul className="crs-docs">
              {d.documents.map((doc) => (
                <li key={doc.id}>
                  <Link to={`/knowledge-base?doc=${doc.id}`} className="crs-doc-link">
                    <span className="crs-doc-title">{doc.title}{staleIds.has(doc.id) && <> <Badge tone="warning">Stale</Badge></>}</span>
                    <span className="crs-doc-meta">
                      {doc.path_rel && <span>{doc.path_rel}</span>}
                      {doc.char_count > 0 && <span>{doc.char_count.toLocaleString()} chars</span>}
                      {doc.reading_time_seconds ? <span>{formatDuration(doc.reading_time_seconds)} read</span> : null}
                      {doc.quality_score != null && <span>Quality {Math.round(doc.quality_score)}/100</span>}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </Page>
  );
};
