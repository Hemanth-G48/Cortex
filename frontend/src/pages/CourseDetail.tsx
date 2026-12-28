import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Page } from '../app/Page';
import { usePageActions } from '../app/pageContext';
import { PageState } from '../app/PageState';
import { useDocumentTitle } from '../app/useRouteMeta';
import { invalidate } from '../data/cache';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Badge, Breadcrumb, Button, EmptyState, ErrorState, LoadingState, SectionHeader, Skeleton, StatCard, Table, useConfirm, useToast, type Column } from '../design/ui';
import { CircleAlert, CircleCheck, Info, RefreshCw } from '../design/icons';
import { CourseDialog } from '../components/courses/CourseDialog';
import { ErrorBoundary } from '../components/shared/ErrorBoundary';
import { GapHistoryView } from '../components/shared/GapAnalysisComponents';
import { KIND_COLORS } from '../components/shared/graphConstants';
import { DocumentRow } from '../components/courses/DocumentRow';
import { GapReport } from '../components/courses/GapReport';
import { DocLink, TopicNodeView } from '../components/courses/TopicTree';
import { formatDate, formatDuration, formatTime, plural, SOURCE_LABEL, sourceOf, statusTone } from '../components/courses/courseSource';
import { endpoints } from '../services/api';
import type { CourseClassroomAssignment, CourseContentResponse, CourseGapsResponse, GapHistoryResponse, KbHealth } from '../services/api';
import '../components/courses/courses.css';

// The graph pulls in sigma and graphology: load it only when a course page is opened.
const KnowledgeGraphCanvas = lazy(() => import('../components/shared/KnowledgeGraphCanvas').then((m) => ({ default: m.KnowledgeGraphCanvas })));

type Result = { kind: 'success' | 'info' | 'error'; text: string };
const RESULT_ICON = { success: CircleCheck, info: Info, error: CircleAlert } as const;

/** One course: its Second Brain content, gap analysis, Classroom assignments and details. */
export const CourseDetail = () => {
  const { id } = useParams<{ id: string }>();
  const courseId = Number(id);
  const valid = Number.isInteger(courseId) && courseId > 0;
  const navigate = useNavigate();

  const content = useRequest<CourseContentResponse>(['course', courseId, 'content'], () => endpoints.courses.content(courseId), { enabled: valid });
  useDocumentTitle(content.data?.course.title);

  // One stable <Page> for every state: the h1 node created while loading is the same node
  // route-change focus landed on, so the loaded record never drops focus back to body.
  const missing = !valid || content.error?.status === 404;
  const failed = !valid || content.status === 'error' || !content.data;
  const loading = content.status === 'loading' && valid;
  const loaded = !loading && !failed ? content.data : undefined;
  const title = failed ? (missing ? 'Course not found' : 'Course') : loaded?.course.title ?? 'Course';
  const breadcrumb = <Breadcrumb items={[{ label: 'Courses', to: '/courses' }, { label: failed ? 'Course' : title }]} />;

  return (
    <Page title={title} description={loaded?.course.description ?? undefined} breadcrumb={breadcrumb}>
      {loading ? (
        <div className="crs-detail" aria-busy="true"><LoadingState label="Loading course details…" compact /><Skeleton height="5rem" /><Skeleton height="12rem" /></div>
      ) : failed ? (
        <>
          <ErrorState
            title={missing ? "This course doesn't exist" : "Couldn't load this course"}
            message={missing ? 'It may have been removed by a sync.' : content.error?.userMessage}
            onRetry={missing ? undefined : content.reload}
            retrying={content.isFetching}
          />
          <p><Button variant="ghost" onClick={() => navigate('/courses')}>Back to Courses</Button></p>
        </>
      ) : loaded ? (
        <CourseBody courseId={courseId} data={loaded} setData={(d) => content.mutate(() => d)} reload={content.reload} />
      ) : null}
    </Page>
  );
};

interface BodyProps { courseId: number; data: CourseContentResponse; setData: (d: CourseContentResponse) => void; reload: () => void }

const CourseBody = ({ courseId, data, setData, reload }: BodyProps) => {
  const navigate = useNavigate();
  const { toast } = useToast();
  const confirm = useConfirm();
  const { course, second_brain: sb, classroom } = data;
  const documents = sb.documents;
  const topics = sb.topics;
  const concepts = sb.concepts;
  const domains = sb.domains ?? [];

  // Edit/delete this course from its header; a deletion returns to the Courses tab and offers Undo.
  const [editing, setEditing] = useState(false);
  const remove = useMutation(() => endpoints.courses.delete(courseId), {
    invalidate: [['courses'], ['grades']],
    success: () => `Deleted “${course.title}”`,
    error: "Couldn't delete the course",
    undo: () => endpoints.courses.create({ title: course.title, description: course.description ?? null, status: course.status, color: course.color ?? null }),
  });
  const askDelete = async () => {
    const ok = await confirm({
      title: `Delete “${course.title}”?`,
      message: 'The course and its grades are removed. You can undo right after.',
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (!ok) return;
    const res = await remove.mutate();
    if (res.ok) navigate('/courses');
  };

  // Stale-note badges are a bonus signal: a failed health call just means no badges (best-effort).
  const health = useRequest<KbHealth>(['kb', 'health'], () => endpoints.kb.health(), { retry: false, staleTime: 120_000 });
  const staleIds = useMemo(() => new Set(health.data?.signals?.stale_notes?.document_ids ?? []), [health.data]);

  // Topics start expanded at the top level on the very first render only: a later reload never undoes a collapse.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(topics.map((t) => t.id)));
  const [openDoc, setOpenDoc] = useState<number | null>(null);
  const toggleTopic = (tid: string) => setExpanded((p) => { const n = new Set(p); if (n.has(tid)) n.delete(tid); else n.add(tid); return n; });

  // Gap analysis: opening reads the saved analysis (the server computes it once on the very first request); only Re-analyze recomputes.
  const [gapsOpen, setGapsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const gaps = useRequest<CourseGapsResponse>(['course', courseId, 'gaps'], () => endpoints.courses.gaps(courseId), { enabled: gapsOpen, retry: false });
  const history = useRequest<GapHistoryResponse>(['course', courseId, 'gap-history'], () => endpoints.courses.gapHistory(courseId), { enabled: gapsOpen && historyOpen, retry: false });
  const reanalyze = useMutation(() => endpoints.courses.analyzeGaps(courseId), { error: "Couldn't re-analyze" });
  const panelRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (gapsOpen) panelRef.current?.focus(); }, [gapsOpen]);
  // A fresh analysis records a snapshot: an open history list must refetch.
  const afterAnalysis = () => invalidate(['course', courseId, 'gap-history']);
  const onReanalyze = async () => {
    const res = await reanalyze.mutate();
    if (res.ok) { gaps.mutate(() => res.data); afterAnalysis(); }
  };

  // Resync pulls Second Brain (and Classroom when linked). A course removed by the sync leaves a dead page: say so, then go back.
  const [result, setResult] = useState<Result | null>(null);
  const leaveTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(leaveTimer.current), []);
  const resync = useMutation(() => endpoints.courses.resync(courseId), { error: "Couldn't resync" });
  const onResync = async () => {
    setResult(null);
    const res = await resync.mutate();
    if (!res.ok) { setResult({ kind: 'error', text: res.error.userMessage }); return; }
    const r = res.data;
    invalidate(['courses']);
    if (r.course_removed) {
      const text = 'This course was removed by the resync (its `course:` tag no longer resolves). Taking you back to Courses…';
      setResult({ kind: 'info', text });
      toast(text, 'info');
      leaveTimer.current = window.setTimeout(() => navigate('/courses'), 1600);
      return;
    }
    if (r.content) setData(r.content);
    let text = `Second Brain synced: ${r.kb.created} created, ${r.kb.updated} updated, ${r.kb.removed} removed.`;
    if (r.classroom && !r.classroom.error) text += ` Google Classroom: ${r.classroom.courses ?? 0} course(s), ${r.classroom.assignments ?? 0} assignment(s)${r.classroom.source === 'mock' ? ' (offline demo)' : ''}.`;
    else if (r.classroom?.error) text += ` Classroom sync failed: ${r.classroom.error}`;
    setResult({ kind: 'success', text });
    toast('Resync finished', 'success');
  };

  const totalReading = documents.reduce((a, d) => a + (d.reading_time_seconds || 0), 0);
  const scored = documents.filter((d) => d.quality_score != null);
  const avgQuality = scored.length ? Math.round(scored.reduce((a, d) => a + (d.quality_score || 0), 0) / scored.length) : null;

  // Subject knowledge graph, guarded so a malformed payload degrades to an empty graph.
  const graphNodes = useMemo(() => (sb.graph?.nodes ?? []).map((n) => ({ id: n.id, label: n.label, kind: n.kind, doc_type: n.doc_type ?? null, status: n.status ?? null, degree: n.degree ?? 0, color: KIND_COLORS[n.kind] ?? KIND_COLORS.document })), [sb.graph]);
  const graphEdges = useMemo(() => (sb.graph?.edges ?? []).map((e) => ({ source: e.source, target: e.target, relation: e.relation, weight: e.weight, provenance: e.provenance })), [sb.graph]);

  const source = sourceOf(course);
  const ResultIcon = result ? RESULT_ICON[result.kind] : null;
  const assignmentColumns: Column<CourseClassroomAssignment>[] = [
    { id: 'title', header: 'Assignment', cell: (a) => <div className="crs-cell"><span className="crs-cell-title">{a.title}</span>{a.description && <span className="crs-cell-sub">{a.description}</span>}</div> },
    { id: 'due', header: 'Due', width: '9rem', cell: (a) => formatDate(a.due_date) },
    { id: 'status', header: 'Status', width: '9rem', cell: (a) => <Badge tone={statusTone(a.status)}>{a.status}</Badge> },
  ];
  const accent = course.color ? ({ '--crs-accent': course.color } as CSSProperties) : undefined;

  usePageActions(
    <>
      <Button aria-label={`Edit ${course.title}`} onClick={() => setEditing(true)} disabled={remove.isPending}>Edit</Button>
      <Button variant="ghost" aria-label={`Delete ${course.title}`} onClick={() => void askDelete()} loading={remove.isPending} disabled={resync.isPending}>Delete</Button>
      <Button aria-expanded={gapsOpen} onClick={() => setGapsOpen((o) => !o)} disabled={resync.isPending}>{gapsOpen ? 'Hide gap analysis' : 'Gap analysis'}</Button>
      <Button variant="primary" leadingIcon={<RefreshCw size={16} />} onClick={() => void onResync()} loading={resync.isPending} disabled={reanalyze.isPending}>{resync.isPending ? 'Resyncing…' : 'Resync'}</Button>
    </>,
  );

  return (
    // A render failure in ANY section (graph, topic tree, ...) must never blank the whole page.
    <ErrorBoundary
      resetKey={course.id}
      fallback={(_e, reset) => (
        <>
          <ErrorState title="Something went wrong" message="The course page hit an unexpected error while rendering." onRetry={reset} />
          <p><Button variant="ghost" onClick={() => navigate('/courses')}>Back to Courses</Button></p>
        </>
      )}
    >
        <div className="crs-detail">
          <div className="crs-facts">
            <Badge tone={statusTone(course.status)}>{course.status}</Badge>
            <Badge variant="outline" icon={false}>{SOURCE_LABEL[source]}</Badge>
          </div>
          {result && ResultIcon && (
            <p className={`crs-result is-${result.kind}`} data-testid="resync-message"><ResultIcon size={16} aria-hidden="true" /><span>{result.text}</span></p>
          )}

          <div className="crs-stats">
            <StatCard label="Assignments" value={`${course.current_assignment}/${course.total_assignments}`} />
            <StatCard label="Documents" value={documents.length} />
            <StatCard label="Topics" value={topics.length} />
            {totalReading > 0 && <StatCard label="Reading time" value={formatDuration(totalReading)} />}
            {avgQuality != null && <StatCard label="Avg quality" value={`${avgQuality}/100`} />}
          </div>

          {gapsOpen && (
            <section className="crs-section crs-panel" data-testid="gap-analysis-panel" aria-labelledby="crs-gap-title">
              <div className="crs-panel-row">
                <div>
                  <h2 id="crs-gap-title" ref={panelRef} tabIndex={-1} className="ds-title-section">Gap analysis</h2>
                </div>
                <div className="crs-actions">
                  <Button size="sm" leadingIcon={<RefreshCw size={14} />} loading={reanalyze.isPending} disabled={gaps.status !== 'ready'} onClick={() => void onReanalyze()} title="Recompute this analysis from your latest Second Brain data">Re-analyze</Button>
                  <Button size="sm" variant="ghost" aria-expanded={historyOpen} onClick={() => setHistoryOpen((o) => !o)}>{historyOpen ? 'Hide history' : 'History'}</Button>
                </div>
              </div>
              {gaps.data?.cached && (
                <p className={`crs-result ${(gaps.data.new_notes_since_analysis ?? 0) > 0 ? 'is-warning' : 'is-info'}`} data-testid="gaps-cached-notice">
                  <Info size={16} aria-hidden="true" />
                  <span>
                    Showing your saved analysis from <strong>{formatTime(gaps.data.analyzed_at)}</strong>; it is reused, not recomputed.
                    {(gaps.data.new_notes_since_analysis ?? 0) > 0
                      ? <> <strong>{plural(gaps.data.new_notes_since_analysis ?? 0, 'new note')}</strong> were added to this subject since. Click <strong>Re-analyze</strong> to refresh.</>
                      : <> Click <strong>Re-analyze</strong> to refresh it from your latest Second Brain data.</>}
                  </span>
                </p>
              )}
              {historyOpen && (
                <PageState request={history} what="analysis history" isEmpty={() => false} skeleton={<LoadingState label="Loading analysis history…" compact />}>
                  {(h) => <GapHistoryView snapshots={h.history ?? []} />}
                </PageState>
              )}
              <PageState
                request={gaps}
                what="the gap analysis"
                isEmpty={() => false}
                skeleton={<LoadingState label="Comparing your Second Brain evidence against this subject's target concepts…" />}
              >
                {(g) => (g.gaps ? <GapReport gaps={g} scope={course.title} noun="subject" /> : <LegacyGaps gaps={g} />)}
              </PageState>
            </section>
          )}

          <section className="crs-section" aria-label="Second Brain content">
            <SectionHeader title="Second Brain" description={`${plural(documents.length, 'document')} · ${plural(concepts.length, 'concept')}`} />

            {domains.length > 0 && (
              <div className="crs-sub" data-testid="domains-grid">
                <SectionHeader level={3} title="Domains" description={`${plural(domains.length, 'folder')} in your Second Brain. Open one for its documents and gap analysis.`} />
                <ul className="crs-domains">
                  {domains.map((d) => (
                    <li key={d.id} className="crs-domain">
                      <Link to={`/courses/${course.id}/domain/${d.id}`} className="crs-domain-name" title={`Open ${d.name}: ${plural(d.doc_count, 'document')}`}>{d.name}</Link>
                      {d.description && <span className="crs-domain-desc">{d.description}</span>}
                      <span className="crs-domain-foot"><Badge icon={false}>{plural(d.doc_count, 'doc')}</Badge><span>Gap analysis</span></span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="crs-sub">
              <SectionHeader level={3} title="Topics & Subtopics" description={plural(topics.length, 'topic')} />
              {topics.length === 0 ? (
                <EmptyState compact title="No topics yet" description={<>Add notes under a <code>course:{course.title}</code> tag or in the subject's vault folder, then resync. Topics come from the notes' headings.</>} />
              ) : (
                <div className="crs-tree">
                  <ul className="crs-topic-list">
                    {topics.map((t) => <TopicNodeView key={t.id} node={t} expanded={expanded} onToggle={toggleTopic} />)}
                  </ul>
                </div>
              )}
            </div>

            {sb.unorganized_documents.length > 0 && (
              <div className="crs-sub">
                <SectionHeader level={3} title="Notes without headings" description={plural(sb.unorganized_documents.length, 'note')} />
                <ul className="crs-docs">
                  {sb.unorganized_documents.map((d) => <li key={d.id}><DocLink doc={d} /></li>)}
                </ul>
              </div>
            )}

            {concepts.length > 0 && (
              <div className="crs-sub">
                <SectionHeader level={3} title="Related concepts" description={plural(concepts.length, 'concept')} />
                <ul className="crs-concepts">
                  {concepts.map((c) => (
                    <li key={c.concept_id} className="crs-concept" title={c.definition ?? ''}>
                      <span>{c.name}</span>
                      <span className="crs-concept-count">{plural(c.document_count, 'doc')}</span>
                      {c.sources.length > 0 && <Link to={`/knowledge-base?doc=${c.sources[0].document_id}`} className="crs-link">{c.sources[0].title}</Link>}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="crs-sub">
              <SectionHeader level={3} title="Knowledge graph" description={`${plural(graphNodes.length, 'node')} · ${plural(graphEdges.length, 'edge')}`} />
              {/* Keyed on the data so a successful resync (new payload, same course id) lets the graph recover. */}
              <ErrorBoundary
                resetKey={`${course.id}:${sb.graph?.total_nodes ?? 0}:${sb.graph?.total_edges ?? 0}`}
                fallback={(_e, reset) => <ErrorState compact title="The knowledge graph failed to render" message="The rest of the course is unaffected." onRetry={reset} />}
              >
                <div className="crs-graph">
                  <Suspense fallback={<Skeleton height="26rem" />}>
                    <KnowledgeGraphCanvas nodes={graphNodes} edges={graphEdges} height={420} onNodeClick={(n) => { if (n.id.startsWith('doc:')) navigate(`/knowledge-base?doc=${parseInt(n.id.slice(4), 10)}`); }} />
                  </Suspense>
                </div>
              </ErrorBoundary>
            </div>

            <div className="crs-sub">
              <SectionHeader level={3} title="Documents" description={plural(documents.length, 'document')} />
              {documents.length === 0 ? (
                <EmptyState compact title="No documents found" description={<>Tag Second Brain notes with <code>course:{course.title}</code> or keep them in the subject's vault folder, then resync.</>} />
              ) : (
                <ul className="crs-docs">
                  {documents.map((d) => <DocumentRow key={d.id} doc={d} open={openDoc === d.id} stale={staleIds.has(d.id)} onToggle={() => setOpenDoc(openDoc === d.id ? null : d.id)} />)}
                </ul>
              )}
            </div>
          </section>

          <section className="crs-section">
            <SectionHeader title="Google Classroom" description={`${plural(classroom.assignments.length, 'assignment')}${classroom.linked ? ' · linked' : ''}`} />
            {classroom.assignments.length === 0 ? (
              <EmptyState
                compact
                title="No assignments synced for this course"
                description={classroom.linked ? 'This course is linked to Google Classroom. Resync to pull its latest assignments (needs a live Classroom connection).' : 'This course has no Classroom link. Connect Google Classroom and sync its courses to fill this in.'}
              />
            ) : (
              <Table caption="Classroom assignments" columns={assignmentColumns} rows={classroom.assignments} rowKey={(a) => a.id} density="comfortable" />
            )}
            {classroom.course_url && <a className="crs-link" href={classroom.course_url} target="_blank" rel="noopener noreferrer">Open in Google Classroom<span className="ds-sr-only"> (opens in a new tab)</span></a>}
            <p className="crs-hint">Classroom sync pulls courses and assignments. Materials and announcements are not synced yet: use the Classroom link for the full course stream.</p>
          </section>

          <section className="crs-section">
            <SectionHeader title="Course information" />
            <dl className="crs-info" style={accent}>
              {course.color && (<><dt>Accent</dt><dd><span className="crs-swatch" aria-hidden="true" />{course.color}</dd></>)}
              <dt>Source</dt><dd>{SOURCE_LABEL[source]}</dd>
              {course.curriculum_subject_id != null && (<><dt>Subject</dt><dd><Link className="crs-link" to={`/subjects/${course.curriculum_subject_id}`}>Open subject</Link></dd></>)}
              <dt>Study</dt>
              <dd><Link className="crs-link" to="/practice">Practice</Link><Link className="crs-link" to="/study-plans">Study plans</Link><Link className="crs-link" to="/exams">Exams</Link></dd>
              {course.google_id && (<><dt>Google ID</dt><dd>{course.google_id}</dd></>)}
              {course.classroom_url && (<><dt>Classroom</dt><dd><a className="crs-link" href={course.classroom_url} target="_blank" rel="noopener noreferrer">Open in Google Classroom<span className="ds-sr-only"> (opens in a new tab)</span></a></dd></>)}
              <dt>Second Brain documents</dt><dd>{course.kb_document_count ?? documents.length}</dd>
              {course.kb_tag_id && (<><dt>Second Brain tag</dt><dd>#{course.kb_tag_id}</dd></>)}
            </dl>
          </section>
        </div>
        <CourseDialog open={editing} course={course} onClose={() => setEditing(false)} onSaved={() => reload()} />
    </ErrorBoundary>
  );
};

/** Older backends return thin topic and concept gaps instead of the actionable engine. */
const LegacyGaps = ({ gaps }: { gaps: CourseGapsResponse }) => {
  const topicGaps = gaps.topics.filter((g) => g.is_gap).sort((a, b) => a.coverage - b.coverage);
  const conceptGaps = gaps.concepts ?? [];
  return (
    <div className="crs-gap">
      <p className="crs-hint">Based on {gaps.document_count} Second Brain document(s) for this subject.</p>
      {topicGaps.length > 0 && (
        <section className="crs-gap-block">
          <SectionHeader level={3} title={`Topics with thin coverage (${topicGaps.length})`} description={`Topics below ${Math.round(gaps.threshold * 100)}% document coverage.`} />
          <ul className="crs-docs">
            {topicGaps.slice(0, 20).map((g) => (
              <li key={g.normalized} className="crs-weight"><span>{g.topic}</span><span className="crs-doc-meta"><span>{plural(g.documents, 'doc')}</span><span>{Math.round(g.coverage * 100)}%</span></span></li>
            ))}
          </ul>
        </section>
      )}
      <section className="crs-gap-block">
        <SectionHeader level={3} title={`Concept-level gaps (${conceptGaps.length})`} />
        {conceptGaps.length === 0 ? (
          <p className="crs-hint">No concept gaps detected for this subject.</p>
        ) : (
          <ul className="crs-docs">
            {conceptGaps.slice(0, 20).map((g) => (
              <li key={g.concept_id} className="crs-weight" title={g.definition ?? ''}>
                <span>{g.concept}</span>
                <span className="crs-doc-meta"><span>{g.evidence.quiz_errors} errors</span><span>{g.evidence.retrieval_misses} misses</span><span>strength {Math.round(g.evidence.strength * 100)}%</span></span>
              </li>
            ))}
          </ul>
        )}
      </section>
      {gaps.classroom.total > 0 && (
        <section className="crs-gap-block">
          <SectionHeader level={3} title={`Classroom signals (${gaps.classroom.pending} pending of ${gaps.classroom.total})`} />
          <ul className="crs-docs">
            {gaps.classroom.assignments.filter((a) => a.status !== 'Completed').slice(0, 10).map((a) => (
              <li key={a.id} className="crs-weight"><span>{a.title}</span><span className="crs-doc-meta"><span>{a.status}</span><span>due {formatDate(a.due_date)}</span></span></li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
};
