import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { usePageActions } from '../app/pageContext';
import { PageState } from '../app/PageState';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Badge, Button, FilterBar, SearchInput, Select, SectionHeader, Skeleton, Table, type Column } from '../design/ui';
import { Plus } from '../design/icons';
import { ProfileStatusBadge } from '../components/subject/ProfileStatusBadge';
import { endpoints } from '../services/api';
import type { KbAutoSubjectPreview, SubjectProfile, SubjectProfileStatus } from '../services/api';
import '../components/curriculum/curriculum.css';

const STATUSES: SubjectProfileStatus[] = ['proposed', 'confirmed', 'rejected'];
const STATUS_LABEL: Record<SubjectProfileStatus, string> = { proposed: 'Proposed', confirmed: 'Confirmed', rejected: 'Rejected' };
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** My subjects tab (header-less: the hub's Page owns the h1). Syllabus profiles you imported, with semester and status filters in the URL. */
export const Subjects = () => {
  const [params, setParams] = useSearchParams();
  const semester = params.get('semester') ?? '';
  const status = (STATUSES.find((s) => s === params.get('status')) ?? '') as SubjectProfileStatus | '';
  const q = params.get('q') ?? '';

  // The unfiltered list is the source for the facets, so they never collapse while a filter is active.
  const list = useRequest<{ items: SubjectProfile[]; total: number }>(['subjects'], () => endpoints.subjects.list());
  // best-effort: a vault with no documents yields no suggestions, and a failure here must not hide the list.
  const vault = useRequest<KbAutoSubjectPreview | null>(['kb', 'auto-subjects'], () => endpoints.kb.autoSubjects.preview());
  const detect = useMutation(() => endpoints.kb.autoSubjects.detect(), {
    invalidate: [['kb', 'auto-subjects']],
    success: (r) => `Tagged ${plural(r.tagged, 'document')} from your vault`,
    error: "Couldn't detect subjects",
  });

  const setParam = (key: string, value: string) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    }, { replace: true });
  const clearFilters = () =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      ['q', 'semester', 'status'].forEach((k) => next.delete(k));
      return next;
    }, { replace: true });

  usePageActions(
    <Link className="ds-btn ds-btn-primary ds-btn-md" to="/subjects?tab=import">
      <Plus size={16} aria-hidden="true" />
      <span className="ds-btn-label">Import syllabus</span>
    </Link>,
  );

  const all = useMemo(() => list.data?.items ?? [], [list.data]);
  const semesters = useMemo(() => [...new Set(all.map((i) => i.semester).filter((s): s is string => !!s))].sort((a, b) => a.localeCompare(b)), [all]);
  const counts = useMemo(() => {
    const c: Record<SubjectProfileStatus, number> = { proposed: 0, confirmed: 0, rejected: 0 };
    for (const i of all) c[i.status] = (c[i.status] ?? 0) + 1;
    return c;
  }, [all]);
  const needle = q.trim().toLowerCase();
  const items = useMemo(
    () => all.filter((i) => (!semester || i.semester === semester) && (!status || i.status === status) && (!needle || (i.parsed?.title ?? 'untitled subject').toLowerCase().includes(needle))),
    [all, semester, status, needle],
  );
  const activeCount = [semester, status, q].filter(Boolean).length;

  const columns: Column<SubjectProfile>[] = [
    {
      id: 'subject',
      header: 'Subject',
      cell: (p) => (
        <div className="sj-subject-cell">
          <Link className="sj-subject-link" to={`/subjects/profiles/${p.id}`}>{p.parsed?.title ?? 'Untitled Subject'}</Link>
          <span className="sj-meta">
            <span className="sj-meta-item">{plural(p.parsed?.units.length ?? 0, 'unit')}</span>
            {p.curriculum_subject_id && <span className="sj-meta-item">{plural(p.topics_count, 'topic')}</span>}
          </span>
        </div>
      ),
    },
    { id: 'semester', header: 'Semester', width: '16%', cell: (p) => (p.semester ? <span className="sj-secondary">{p.semester}</span> : <span className="sj-muted">Not set</span>) },
    { id: 'credits', header: 'Credits', width: '90px', numeric: true, cell: (p) => (p.parsed?.credits != null ? p.parsed.credits : <span className="sj-muted">—</span>) },
    { id: 'status', header: 'Status', width: '140px', cell: (p) => <ProfileStatusBadge status={p.status} /> },
    {
      id: 'actions',
      header: <span className="ds-sr-only">Actions</span>,
      headerLabel: 'Actions',
      align: 'end',
      width: '110px',
      cell: (p) => (
        <div className="sj-actions">
          <Link
            className={`ds-btn ${p.status === 'proposed' ? 'ds-btn-primary' : 'ds-btn-secondary'} ds-btn-sm`}
            to={`/subjects/profiles/${p.id}`}
            aria-label={`${p.status === 'proposed' ? 'Review' : 'Open'} ${p.parsed?.title ?? 'Untitled Subject'}`}
          >
            <span className="ds-btn-label">{p.status === 'proposed' ? 'Review' : 'Open'}</span>
          </Link>
        </div>
      ),
    },
  ];

  const suggestions = vault.data?.top_subjects ?? [];

  return (
    <div className="sj">
      <PageState
        request={list}
        what="subjects"
        isEmpty={(d) => d.items.length === 0}
        skeleton={<div className="sj-stack"><Skeleton height="2.25rem" /><Skeleton height="3rem" /><Skeleton height="3rem" /></div>}
        empty={{
          title: 'No subjects yet',
          description: 'Import a syllabus to create your first subject. You review what was parsed before anything is saved.',
          action: <Link className="ds-btn ds-btn-primary ds-btn-md" to="/subjects?tab=import">Import a syllabus</Link>,
        }}
      >
        {() => (
          <>
            <FilterBar
              label="Filter subjects"
              search={<SearchInput data-page-search aria-label="Search subjects" placeholder="Search subjects" value={q} onValueChange={(v) => setParam('q', v)} />}
              activeCount={activeCount}
              onClear={clearFilters}
            >
              <Select aria-label="Semester" value={semester} onChange={(e) => setParam('semester', e.target.value)}>
                <option value="">All semesters</option>
                {semesters.map((s) => <option key={s} value={s}>{s}</option>)}
              </Select>
              <Select aria-label="Status" value={status} onChange={(e) => setParam('status', e.target.value)}>
                <option value="">All statuses</option>
                {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]} ({counts[s]})</option>)}
              </Select>
            </FilterBar>
            <p className="sj-note" role="status">
              {items.length === all.length ? plural(all.length, 'subject') : `${items.length} of ${plural(all.length, 'subject')}`}
              {counts.proposed > 0 && ` · ${counts.proposed} waiting for your review`}
            </p>
            <Table
              caption="Imported subjects"
              columns={columns}
              rows={items}
              rowKey={(p) => p.id}
              empty={
                <div className="sj-stack">
                  <p className="sj-note">No subjects match these filters.</p>
                  <div><Button onClick={clearFilters}>Clear filters</Button></div>
                </div>
              }
            />
          </>
        )}
      </PageState>

      {suggestions.length > 0 && (
        <section className="sj-section" aria-label="Suggested from your vault">
          <SectionHeader
            level={2}
            title="Suggested from your vault"
            description="Subjects found in your Second Brain documents. Detect & tag saves them as tags on those documents."
            actions={<Button loading={detect.isPending} onClick={() => void detect.mutate()}>Detect &amp; tag</Button>}
          />
          <div className="sj-suggest">
            {suggestions.map(([name, count]) => (
              <Badge key={name} icon={false} variant="outline">{`${name} (${count})`}</Badge>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};

export default Subjects;
