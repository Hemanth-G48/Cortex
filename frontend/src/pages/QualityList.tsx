import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { PageState } from '../app/PageState';
import { useRequest } from '../data/useRequest';
import { Badge, FilterBar, Pagination, SearchInput, Select, Skeleton, Table, type Column, type SortState, type Tone } from '../design/ui';
import { plural } from '../components/insights/helpers';
import '../components/insights/insights.css';
import { endpoints, type KbQualityItem } from '../services/api';

/** Notes per page: the list is paginated well below the 200-row threshold so a large vault stays fast. */
const PAGE_SIZE = 50;

const BANDS = [
  { id: 'all', label: 'All scores', match: () => true },
  { id: 'low', label: 'Needs work (under 50)', match: (n: number) => n < 50 },
  { id: 'mid', label: 'Fair (50 to 74)', match: (n: number) => n >= 50 && n < 75 },
  { id: 'high', label: 'Good (75 and up)', match: (n: number) => n >= 75 },
];

const verdict = (score: number): { label: string; tone: Tone } =>
  score >= 75 ? { label: 'Good', tone: 'success' } : score >= 50 ? { label: 'Fair', tone: 'warning' } : { label: 'Needs work', tone: 'danger' };

// An unknown component score is "—", never a fabricated 0% (W3 load-state pass).
const fmtPct = (n: number | undefined) => (n === undefined ? '—' : `${Math.round(n * 100)}%`);

const columns: Column<KbQualityItem>[] = [
  {
    id: 'score',
    header: 'Score',
    sortable: true,
    width: '9.5rem',
    cell: (d) => {
      const v = verdict(d.score);
      return (
        <span className="ig-row ig-nowrap">
          <strong className="ig-num">{d.score}</strong>
          <Badge tone={v.tone}>{v.label}</Badge>
        </span>
      );
    },
  },
  {
    id: 'title',
    header: 'Note',
    sortable: true,
    cell: (d) => <Link className="ig-link" to={`/knowledge-base?doc=${d.document_id}`}>{d.title}</Link>,
  },
  { id: 'type', header: 'Type', cell: (d) => d.doc_type.toUpperCase() },
  { id: 'length', header: 'Length', numeric: true, cell: (d) => fmtPct(d.components?.length) },
  { id: 'headings', header: 'Headings', numeric: true, cell: (d) => fmtPct(d.components?.headings) },
  { id: 'links', header: 'Links', numeric: true, cell: (d) => fmtPct(d.components?.links) },
  { id: 'recency', header: 'Recency', numeric: true, cell: (d) => fmtPct(d.components?.recency) },
  { id: 'coverage', header: 'Coverage', numeric: true, cell: (d) => fmtPct(d.components?.coverage) },
  { id: 'suggestions', header: 'Suggestions', numeric: true, cell: (d) => d.suggestions },
];

/** Note quality tab: every vault note scored 0-100, lowest first; filter, sort and page. Header-less hub panel. */
export const QualityList = () => {
  const request = useRequest<KbQualityItem[]>(['insights', 'quality'], async () => (await endpoints.kb.quality.list()).items);
  const [query, setQuery] = useState('');
  const [band, setBand] = useState('all');
  const [sort, setSort] = useState<SortState>({ columnId: 'score', direction: 'asc' });
  const [page, setPage] = useState(1);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const inBand = BANDS.find((b) => b.id === band)?.match ?? (() => true);
    const rows = (request.data ?? []).filter((d) => inBand(d.score) && (!q || d.title.toLowerCase().includes(q)));
    const dir = sort.direction === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => (sort.columnId === 'title' ? a.title.localeCompare(b.title) : a.score - b.score) * dir);
  }, [request.data, query, band, sort]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, pageCount);
  const rows = filtered.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const active = (query.trim() ? 1 : 0) + (band !== 'all' ? 1 : 0);

  return (
    <div className="ig">
      <p className="ig-intro">
        Every vault note scored 0–100 (length · headings · links · recency · concept coverage). Lowest scores first — a great place to find notes worth improving.
      </p>
      <PageState
        request={request}
        what="notes"
        skeleton={<div className="ig-stack"><Skeleton height="2.25rem" /><Skeleton height="2rem" /><Skeleton height="2rem" /><Skeleton height="2rem" /></div>}
        empty={{ title: 'No notes yet', description: 'Scan a source or upload documents in the Second Brain to start scoring note quality.' }}
      >
        {(all) => (
          <>
            <FilterBar
              label="Filter notes"
              search={<SearchInput aria-label="Search notes by title" placeholder="Search notes" value={query} onValueChange={(v) => { setQuery(v); setPage(1); }} />}
              activeCount={active}
              onClear={() => { setQuery(''); setBand('all'); setPage(1); }}
            >
              <Select aria-label="Score band" value={band} onChange={(e) => { setBand(e.target.value); setPage(1); }}>
                {BANDS.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
              </Select>
            </FilterBar>
            <p className="ig-small ig-muted" role="status">
              {filtered.length === all.length ? plural(all.length, 'note') : `${filtered.length} of ${plural(all.length, 'note')}`}
            </p>
            <Table
              caption="Note quality"
              columns={columns}
              rows={rows}
              rowKey={(d) => d.document_id}
              sort={sort}
              onSortChange={(s) => { setSort(s); setPage(1); }}
              density="comfortable"
              empty={<p className="ig-muted ig-small ig-pad">No notes match these filters.</p>}
            />
            <Pagination
              page={current}
              pageCount={pageCount}
              onPageChange={setPage}
              summary={`Showing ${filtered.length === 0 ? 0 : (current - 1) * PAGE_SIZE + 1}–${Math.min(current * PAGE_SIZE, filtered.length)} of ${filtered.length}`}
            />
          </>
        )}
      </PageState>
    </div>
  );
};
