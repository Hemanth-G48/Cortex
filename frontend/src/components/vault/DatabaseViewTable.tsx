import { useMemo, useState } from 'react';
import { EmptyState, Pagination, SearchInput, Table, type Column, type SortState } from '../../design/ui';
import type { DatabaseRow } from '../../services/api/types/vault';

/** Rows rendered at once (the 200-row rule from the architecture, kept well under it). */
export const DB_PAGE_SIZE = 100;

const columns: Column<DatabaseRow>[] = [
  { id: 'table', header: 'Table', sortable: true, cell: (r) => r.table },
  { id: 'id', header: 'ID', sortable: true, numeric: true, cell: (r) => r.id },
  { id: 'label', header: 'Label', sortable: true, cell: (r) => r.label },
  { id: 'status', header: 'Status', sortable: true, cell: (r) => r.status },
  { id: 'count', header: 'Count', sortable: true, numeric: true, cell: (r) => r.count },
];

const compare = (a: DatabaseRow, b: DatabaseRow, id: string): number => {
  const x = a[id as keyof DatabaseRow];
  const y = b[id as keyof DatabaseRow];
  return typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
};

/** Sortable, text-filterable, paginated table of vault database rows (read-only). */
export const DatabaseViewTable = ({ rows }: { rows: DatabaseRow[] }) => {
  const [sort, setSort] = useState<SortState | null>(null);
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(1);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const matched = q ? rows.filter((r) => `${r.table} ${r.id} ${r.label} ${r.status} ${r.count}`.toLowerCase().includes(q)) : rows;
    if (!sort) return matched;
    const dir = sort.direction === 'asc' ? 1 : -1;
    return [...matched].sort((a, b) => dir * compare(a, b, sort.columnId));
  }, [rows, filter, sort]);

  const pageCount = Math.max(1, Math.ceil(shown.length / DB_PAGE_SIZE));
  const current = Math.min(page, pageCount);
  const start = (current - 1) * DB_PAGE_SIZE;
  const visible = shown.slice(start, start + DB_PAGE_SIZE);

  return (
    <div className="ds-stack">
      <SearchInput value={filter} onValueChange={(v) => { setFilter(v); setPage(1); }} placeholder="Filter rows…" aria-label="Filter rows" />
      <Table
        caption="Database rows"
        columns={columns}
        rows={visible}
        rowKey={(r) => `${r.table}:${r.id}`}
        sort={sort}
        onSortChange={(next) => { setSort(next); setPage(1); }}
        density="compact"
        stickyHeader
        maxHeight="28rem"
        empty={<EmptyState compact title={filter ? 'No rows match this filter' : 'No rows'} />}
      />
      <Pagination
        page={current}
        pageCount={pageCount}
        onPageChange={setPage}
        summary={shown.length === 0 ? undefined : `Showing ${start + 1}–${start + visible.length} of ${shown.length}`}
      />
    </div>
  );
};
